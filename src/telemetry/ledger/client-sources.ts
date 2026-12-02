/**
 * 客户端来源聚合：依据本地会话元数据 `source` / `workspaceUris` 与远程手动标记，
 * 统计 Antigravity App / IDE / CLI / Remote 的 Token、美元参考成本与主力模型分布。
 */
import type {
  ClientSourceBreakdownSnapshot,
  ClientSourceBucket,
  ClientSourceKind,
  ClientSourceModelEntry,
  ClientSourceRequest,
} from '../../contracts/usage.ts';
import { calculateBucketCost } from '../../shared/model-pricing.ts';
import {
  loadConversationMetaByHash,
  loadScopedLogRecords,
  type RequestLogStoreLike,
} from './request-logs.ts';
import type { UsageLedger } from './summary.ts';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const SOURCE_LABELS: Record<ClientSourceKind, string> = {
  app: 'Antigravity App',
  ide: 'Antigravity IDE',
  cli: 'Antigravity CLI',
  remote: 'Remote',
};

export interface QueryClientSourcesOptions {
  ledger: UsageLedger;
  store?: RequestLogStoreLike | null;
  activeScope?: string | null;
  input?: ClientSourceRequest | null;
  now?: number;
}

function addUtcDays(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function normalizeDateBound(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return DATE_KEY_RE.test(trimmed) ? trimmed : null;
}

/**
 * 将原始会话来源字段与工作区路径归类为标准客户端类型。
 */
export function classifyClientSource(
  rawSource?: string | null,
  workspaceUris?: readonly string[] | string | boolean | null,
  isRemoteManual = false,
): ClientSourceKind {
  if (isRemoteManual) return 'remote';
  if (workspaceUris === true) return 'cli';
  const wsText = Array.isArray(workspaceUris)
    ? workspaceUris.join(' ')
    : typeof workspaceUris === 'string'
      ? workspaceUris
      : '';
  if (/default-cli-project|antigravity-cli/i.test(wsText)) return 'cli';

  const src = String(rawSource || '').trim();
  if (!src) return 'app';
  if (/\bcli\b|antigravity[-_\s]?cli|headless/i.test(src)) return 'cli';
  if (/\bide\b|vscode|windsurf|jetski_ide|editor|extension/i.test(src)) return 'ide';
  if (/remote|cloud/i.test(src)) return 'remote';
  return 'app';
}

function resolveRangeBounds(
  today: string,
  input: ClientSourceRequest | null | undefined,
): { from: string | null; to: string | null } {
  const explicitFrom = normalizeDateBound(input?.from);
  const explicitTo = normalizeDateBound(input?.to);
  if (explicitFrom || explicitTo) {
    return { from: explicitFrom, to: explicitTo ?? today };
  }
  const range = input?.range ?? 'today';
  if (range === 'all') return { from: null, to: null };
  if (range === '7d') return { from: addUtcDays(today, -6), to: today };
  if (range === '30d') return { from: addUtcDays(today, -29), to: today };
  return { from: today, to: today };
}

/**
 * 聚合指定时间范围内的各客户端来源消耗占比、请求数、美元估算与模型分布。
 */
export async function queryClientSourcesBreakdown(
  options: QueryClientSourcesOptions,
): Promise<ClientSourceBreakdownSnapshot> {
  const { ledger, store = null, activeScope = null, input = {}, now = Date.now() } = options;

  const { resolvedScope, today, allRecords } = await loadScopedLogRecords({
    ledger,
    requestedScope: input?.scope ?? null,
    activeScope,
    now,
  });

  const { from, to } = resolveRangeBounds(today, input);
  const metaByHash = await loadConversationMetaByHash(ledger, store);

  interface SourceAcc {
    key: ClientSourceKind;
    requests: number;
    conversations: Set<string>;
    uncached: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    totalTokens: number;
    costUsd: number;
    models: Map<
      string,
      {
        model: string;
        totalTokens: number;
        requests: number;
        uncached: number;
        cacheRead: number;
        cacheWrite: number;
        output: number;
        costUsd: number;
        hasPriced: boolean;
      }
    >;
  }

  const accByKind = new Map<ClientSourceKind, SourceAcc>();
  let totalTokens = 0;
  let totalRequests = 0;
  let totalCostUsd = 0;

  for (const r of allRecords) {
    if (from && r.date < from) continue;
    if (to && r.date > to) continue;

    const meta = r.source === 'local' ? metaByHash.get(r.fileHash) : undefined;
    const kind = classifyClientSource(
      meta?.rawSource,
      meta?.hasCliWorkspace ?? false,
      r.source === 'remote',
    );

    let acc = accByKind.get(kind);
    if (!acc) {
      acc = {
        key: kind,
        requests: 0,
        conversations: new Set(),
        uncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        totalTokens: 0,
        costUsd: 0,
        models: new Map(),
      };
      accByKind.set(kind, acc);
    }

    const reqCost = calculateBucketCost(r.model, r, r.date);
    acc.requests += 1;
    acc.conversations.add(r.fileHash);
    acc.uncached += r.uncached;
    acc.cacheRead += r.cacheRead;
    acc.cacheWrite += r.cacheWrite;
    acc.output += r.output;
    acc.totalTokens += r.total;
    if (reqCost !== null) {
      acc.costUsd += reqCost;
      totalCostUsd += reqCost;
    }
    totalTokens += r.total;
    totalRequests += 1;

    let m = acc.models.get(r.model);
    if (!m) {
      m = {
        model: r.model,
        totalTokens: 0,
        requests: 0,
        uncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        costUsd: 0,
        hasPriced: false,
      };
      acc.models.set(r.model, m);
    }
    m.totalTokens += r.total;
    m.requests += 1;
    m.uncached += r.uncached;
    m.cacheRead += r.cacheRead;
    m.cacheWrite += r.cacheWrite;
    m.output += r.output;
    if (reqCost !== null) {
      m.costUsd += reqCost;
      m.hasPriced = true;
    }
  }

  const sources: ClientSourceBucket[] = [...accByKind.values()]
    .map((acc) => {
      const models: ClientSourceModelEntry[] = [...acc.models.values()]
        .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests)
        .slice(0, 6)
        .map((m) => ({
          model: m.model,
          totalTokens: m.totalTokens,
          requests: m.requests,
          uncached: m.uncached,
          cacheRead: m.cacheRead,
          cacheWrite: m.cacheWrite,
          output: m.output,
          costUsd: m.hasPriced ? m.costUsd : null,
        }));

      return {
        key: acc.key,
        label: SOURCE_LABELS[acc.key],
        requests: acc.requests,
        conversations: acc.conversations.size,
        uncached: acc.uncached,
        cacheRead: acc.cacheRead,
        cacheWrite: acc.cacheWrite,
        output: acc.output,
        totalTokens: acc.totalTokens,
        costUsd: acc.costUsd,
        share: totalTokens > 0 ? acc.totalTokens / totalTokens : 0,
        models,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

  return {
    scope: resolvedScope,
    from,
    to,
    totalTokens,
    totalRequests,
    totalCostUsd,
    sources,
  };
}
