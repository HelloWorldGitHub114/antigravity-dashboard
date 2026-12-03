/**
 * 用量弹窗总览页扩展洞察卡片：
 * 1) 客户端来源分布（App / IDE / CLI / Remote 的 Token、美元参考费用与主力模型）
 * 2) 后台安全审查（仅只读本地日志解析的预检、sonar 深度复审估算与阻塞耗时）
 */
import type {
  ClientSourceBreakdownSnapshot,
  ClientSourceKind,
  SafetyMonitorSnapshot,
  SafetyMonitorWindowSummary,
} from '../../contracts/index.ts';
import { percent } from '../../shared/format.ts';
import { formatUsd } from '../../shared/model-pricing.ts';
import { createDomNode, resolveUsageBridge } from './dom-shell.ts';
import type { UsageDashboardOptions, UsageDomContext } from './types.ts';

type ClientRangeKey = 'today' | '7d' | '30d' | 'all';
type SafetyWindowKey = '5h' | '24h' | '7d';

export interface OverviewInsightsController {
  render(): void;
  invalidate(): void;
  dispose(): void;
}

const SOURCE_COLORS: Record<ClientSourceKind, string> = {
  app: 'var(--pulse-accent)',
  ide: '#38bdf8',
  cli: 'var(--pulse-success)',
  remote: 'var(--pulse-warning)',
};

function formatBlockedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export function createOverviewInsightsController(
  ctx: UsageDomContext,
  options: UsageDashboardOptions,
): OverviewInsightsController {
  const { $, state, w, compactNum, full } = ctx;

  let disposed = false;
  let sourceRange: ClientRangeKey = 'today';
  let safetyWindow: SafetyWindowKey = '24h';

  let sourceCacheKey = '';
  let sourceData: ClientSourceBreakdownSnapshot | null = null;
  let sourceError: string | null = null;
  let sourceLoading = false;
  let sourceSeq = 0;

  let safetyLoaded = false;
  let safetyData: SafetyMonitorSnapshot | null = null;
  let safetyError: string | null = null;
  let safetyLoading = false;
  let safetySeq = 0;

  const ensureSourcesLoaded = (): void => {
    const scope = state.value?.viewScope || state.value?.accountKey || '';
    const key = `${scope}|${sourceRange}|${state.value?.updatedAt || ''}`;
    if (key === sourceCacheKey && (sourceData || sourceLoading || sourceError)) return;
    const bridge = resolveUsageBridge(options);
    if (typeof bridge?.getClientSources !== 'function') return;

    sourceCacheKey = key;
    sourceLoading = true;
    sourceError = null;
    const seq = ++sourceSeq;
    void bridge
      .getClientSources({ scope: scope || null, range: sourceRange })
      .then((res) => {
        if (disposed || seq !== sourceSeq) return;
        sourceLoading = false;
        if (!res || 'error' in res) {
          sourceError = res && 'error' in res ? String(res.error) : 'Unavailable';
        } else {
          sourceData = res;
        }
        if (state.tab === 'overview') renderSourcesCard();
      })
      .catch((err: unknown) => {
        if (disposed || seq !== sourceSeq) return;
        sourceLoading = false;
        sourceError = err instanceof Error ? err.message : String(err);
        if (state.tab === 'overview') renderSourcesCard();
      });
  };

  const ensureSafetyLoaded = (): void => {
    if (safetyLoaded || safetyLoading || safetyError) return;
    const bridge = resolveUsageBridge(options);
    if (typeof bridge?.getSafetyAudit !== 'function') return;

    safetyLoading = true;
    safetyError = null;
    const seq = ++safetySeq;
    void bridge
      .getSafetyAudit()
      .then((res) => {
        if (disposed || seq !== safetySeq) return;
        safetyLoading = false;
        safetyLoaded = true;
        if (!res || 'error' in res) {
          safetyError = res && 'error' in res ? String(res.error) : 'Unavailable';
        } else {
          safetyData = res;
        }
        if (state.tab === 'overview') renderSafetyCard();
      })
      .catch((err: unknown) => {
        if (disposed || seq !== safetySeq) return;
        safetyLoading = false;
        safetyLoaded = true;
        safetyError = err instanceof Error ? err.message : String(err);
        if (state.tab === 'overview') renderSafetyCard();
      });
  };

  const makeSegButtons = <T extends string>(
    items: ReadonlyArray<readonly [T, string]>,
    active: T,
    onPick: (val: T) => void,
  ): HTMLElement => {
    const seg = createDomNode('div', 'seg');
    for (const [key, label] of items) {
      const btn = createDomNode('button', '', label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(key === active));
      btn.addEventListener('click', () => {
        if (key !== active) onPick(key);
      });
      seg.append(btn);
    }
    return seg;
  };

  const renderSourcesCard = (): void => {
    const container = $('overview-insights');
    if (!container) return;
    let card = $('insight-sources');
    if (!card) {
      card = createDomNode('section', 'insight-card');
      card.id = 'insight-sources';
      container.append(card);
    }

    const head = createDomNode('div', 'insight-head');
    const titleGroup = createDomNode('div', 'insight-title-group');
    titleGroup.append(createDomNode('h3', '', w('客户端来源', 'Client Sources')));
    const rangeSeg = makeSegButtons<ClientRangeKey>(
      [
        ['today', w('今日', 'Today')],
        ['7d', w('7天', '7d')],
        ['30d', w('30天', '30d')],
        ['all', w('全部', 'All')],
      ],
      sourceRange,
      (next) => {
        sourceRange = next;
        sourceCacheKey = '';
        sourceData = null;
        ensureSourcesLoaded();
        renderSourcesCard();
      },
    );
    head.append(titleGroup, rangeSeg);

    const nodes: HTMLElement[] = [head];
    if (sourceLoading && !sourceData) {
      nodes.push(createDomNode('div', 'insight-empty', w('统计客户端来源中…', 'Loading client sources…')));
    } else if (sourceError && !sourceData) {
      nodes.push(createDomNode('div', 'insight-empty', sourceError));
    } else if (!sourceData || !Array.isArray(sourceData.sources) || sourceData.sources.length === 0) {
      nodes.push(createDomNode('div', 'insight-empty', w('当前时间段暂无客户端调用记录。', 'No requests recorded in this range.')));
    } else {
      const list = createDomNode('div', 'source-list');
      for (const s of sourceData.sources) {
        const item = createDomNode('div', 'source-item');
        const rowTop = createDomNode('div', 'source-row-top');
        const nameWrap = createDomNode('span', 'source-name');
        const dot = createDomNode('span', 'source-dot');
        dot.style.background = SOURCE_COLORS[s.key] || SOURCE_COLORS.app;
        nameWrap.append(dot, createDomNode('span', '', s.label));

        const nums = createDomNode('span', 'source-nums');
        nums.append(
          createDomNode('span', 'source-share', percent(s.share)),
          createDomNode('strong', '', `${compactNum(s.totalTokens)}`),
          createDomNode('span', 'source-cost', formatUsd(s.costUsd, { approx: true })),
        );
        rowTop.append(nameWrap, nums);

        const track = createDomNode('div', 'source-track');
        const fill = createDomNode('i', 'source-fill');
        fill.style.width = `${Math.max(2, Math.round(s.share * 1000) / 10)}%`;
        fill.style.background = SOURCE_COLORS[s.key] || SOURCE_COLORS.app;
        track.append(fill);

        const topModels = s.models
          .slice(0, 3)
          .map((m) => `${m.model} ${s.totalTokens > 0 ? Math.round((m.totalTokens / s.totalTokens) * 100) : 0}%`)
          .join(' · ');
        const metaRow = createDomNode('div', 'source-meta');
        metaRow.append(
          createDomNode('span', '', topModels || '—'),
          createDomNode(
            'span',
            '',
            w(`${full(s.requests)} 次 · ${full(s.conversations)} 会话`, `${full(s.requests)} req · ${full(s.conversations)} chats`),
          ),
        );

        item.append(rowTop, track, metaRow);
        list.append(item);
      }
      nodes.push(list);
    }

    card.replaceChildren(...nodes);
  };

  const renderSafetyCard = (): void => {
    const container = $('overview-insights');
    if (!container) return;
    let card = $('insight-safety');
    if (!card) {
      card = createDomNode('section', 'insight-card');
      card.id = 'insight-safety';
      container.append(card);
    }

    const head = createDomNode('div', 'insight-head');
    const titleGroup = createDomNode('div', 'insight-title-group');
    titleGroup.append(createDomNode('h3', '', w('后台安全审查', 'Safety Audit')));
    titleGroup.title = w(
      '仅只读扫描本机 Antigravity 日志中的后台审查事件，不发起任何网络请求',
      'Read-only scan of local Antigravity logs; zero network traffic.',
    );
    const winSeg = makeSegButtons<SafetyWindowKey>(
      [
        ['5h', '5h'],
        ['24h', w('1天', '24h')],
        ['7d', w('7天', '7d')],
      ],
      safetyWindow,
      (next) => {
        safetyWindow = next;
        renderSafetyCard();
      },
    );
    head.append(titleGroup, winSeg);

    const nodes: HTMLElement[] = [head];
    if (safetyLoading && !safetyData) {
      nodes.push(createDomNode('div', 'insight-empty', w('扫描本地安全日志中…', 'Scanning local logs…')));
    } else if (safetyError && !safetyData) {
      nodes.push(createDomNode('div', 'insight-empty', safetyError));
    } else if (!safetyData || !safetyData.hasActiveSources) {
      nodes.push(createDomNode('div', 'insight-empty', w('未发现本机安全审查日志源文件。', 'No local Antigravity log files detected.')));
    } else {
      const sum: SafetyMonitorWindowSummary =
        safetyWindow === '5h'
          ? safetyData.window5h
          : safetyWindow === '7d'
            ? safetyData.window7d
            : safetyData.window24h;

      const kpis = createDomNode('div', 'insight-kpis');
      const makeKpi = (label: string, val: string, sub: string): HTMLElement => {
        const box = createDomNode('div', 'insight-kpi');
        box.append(
          createDomNode('span', 'insight-kpi-label', label),
          createDomNode('span', 'insight-kpi-val', val),
          createDomNode('span', 'insight-kpi-sub', sub),
        );
        return box;
      };
      const heavyEst =
        sum.heavyCalls > 0
          ? `~${compactNum(sum.estInputTokensLower)}–${compactNum(sum.estInputTokensUpper)}`
          : '0';
      kpis.append(
        makeKpi(
          w('后台审查占比', 'Hidden ratio'),
          percent(sum.hiddenRatio),
          w(`${full(sum.hiddenStreamGen)} / ${full(sum.totalStreamGen)} 次流式`, `${full(sum.hiddenStreamGen)} / ${full(sum.totalStreamGen)} streams`),
        ),
        makeKpi(
          w('深度复审估算', 'Deep review est.'),
          heavyEst,
          w(`${full(sum.heavyTriggered)} 次拦截`, `${full(sum.heavyTriggered)} triggered`),
        ),
        makeKpi(
          w('审查耗时', 'Eval time'),
          formatBlockedMs(sum.blockedMs),
          w(`${safetyData.sourceCount} 份日志`, `${safetyData.sourceCount} log source(s)`),
        ),
      );
      nodes.push(kpis);

      const normalCount = Math.max(0, sum.totalStreamGen - sum.flashLiteCalls - sum.heavyCalls);
      const totalParts = normalCount + sum.flashLiteCalls + sum.heavyCalls;
      const segBar = createDomNode('div', 'safety-seg-bar');
      const segNormal = createDomNode('i', 'safety-seg-normal');
      const segLight = createDomNode('i', 'safety-seg-light');
      const segHeavy = createDomNode('i', 'safety-seg-heavy');
      if (totalParts > 0) {
        segNormal.style.width = `${(normalCount / totalParts) * 100}%`;
        segLight.style.width = `${(sum.flashLiteCalls / totalParts) * 100}%`;
        segHeavy.style.width = `${(sum.heavyCalls / totalParts) * 100}%`;
      } else {
        segNormal.style.width = '100%';
      }
      segBar.append(segNormal, segLight, segHeavy);
      nodes.push(segBar);

      const legend = createDomNode('div', 'safety-legend');
      const makeLeg = (swatchCls: string, lbl: string, val: number): HTMLElement => {
        const el = createDomNode('div', 'safety-legend-item');
        el.append(
          createDomNode('i', `safety-swatch ${swatchCls}`),
          createDomNode('span', '', lbl),
          createDomNode('strong', '', full(val)),
        );
        return el;
      };
      legend.append(
        makeLeg('safety-seg-normal', w('正常对话', 'Normal'), normalCount),
        makeLeg('safety-seg-light', w('轻量预检', 'Flash Lite'), sum.flashLiteCalls),
        makeLeg('safety-seg-heavy', w('深度复审', 'Sonar'), sum.heavyCalls),
      );
      nodes.push(legend);

      if (sum.rateLimit429Count > 0 || sum.fallbackCount > 0) {
        nodes.push(
          createDomNode(
            'div',
            'insight-alert',
            w(
              `检测到 429 限流 ${sum.rateLimit429Count} 次 · 预检失败放行 ${sum.fallbackCount} 次`,
              `Rate-limit 429: ${sum.rateLimit429Count} · Pre-check fallback: ${sum.fallbackCount}`,
            ),
          ),
        );
      }
    }

    card.replaceChildren(...nodes);
  };

  return {
    render(): void {
      if (disposed) return;
      ensureSourcesLoaded();
      ensureSafetyLoaded();
      renderSourcesCard();
      renderSafetyCard();
    },
    invalidate(): void {
      sourceCacheKey = '';
      safetyLoaded = false;
    },
    dispose(): void {
      disposed = true;
      sourceSeq++;
      safetySeq++;
    },
  };
}
