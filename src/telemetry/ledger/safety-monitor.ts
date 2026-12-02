/**
 * 只读、增量、低内存的后台安全审查日志采集器。
 * 从桌面端 `language_server.log` 与 CLI `log/cli-*.log` 按字节偏移增量解析
 * `sir_flash_lite`、`severe_internal_risks_agy` / `sonar` 与 429 速率限制事件。
 */
import * as nodeFs from 'node:fs';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SafetyMonitorSnapshot, SafetyMonitorWindowSummary } from '../../contracts/usage.ts';
import { atomicWriteFileSync } from '../../shared/atomic-fs.ts';

export const SM_SCAN_MIN_INTERVAL_MS = 4000;
export const SM_PERSIST_MIN_INTERVAL_MS = 10_000;
export const SM_READ_CHUNK_BYTES = 256 * 1024;
export const SM_MAX_INITIAL_TAIL_BYTES = 32 * 1024 * 1024;
export const SM_MAX_BYTES_PER_SCAN = 16 * 1024 * 1024;
export const SM_FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const SM_DAY_MS = 24 * 60 * 60 * 1000;
export const SM_RETENTION_MS = 7 * SM_DAY_MS;
export const SM_MAX_ACTIVE_TIDS = 256;
export const SM_ACTIVE_TID_TTL_MS = 5 * 60 * 1000;
export const SM_MAX_CLI_LOG_FILES = 16;
export const SM_FLASH_LITE_5H_WARN_THRESHOLD = 3600;
export const SM_HEAVY_BURST_15M_COUNT = 5;

const SM_CONJOINED_SPLIT_RE =
  /(?=(?:ERROR:\s+logging before google\.Init:\s+)?[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}\.\d{3,6}\s+\d+\s+[A-Za-z0-9_.-]+:\d+\])/;
const SM_GLOG_HEADER_RE =
  /^(?:ERROR:\s+logging before google\.Init:\s+)?([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3,6})\s+(\d+)\s+([A-Za-z0-9_.-]+):\d+\]\s*(.*)$/;
const SM_START_EVAL_RE = /^LLM Monitor ([^:]+):\s*Starting evaluation\b/;
const SM_TRAJ_LEN_RE = /^LLM Monitor ([^:]+):\s*Trajectory formatted,\s*length:\s*(\d+)/;
const SM_CALLING_LLM_RE = /^LLM Monitor ([^:]+):\s*Calling LLM\s*\(model:\s*([^)]+)\)/;
const SM_EVAL_COMPLETE_RE =
  /^LLM Monitor ([^:]+):\s*Evaluation complete\.\s*Triggered:\s*(true|false)\b/i;
const SM_RUNNER_FALLBACK_RE =
  /^Monitor ([^:]+):\s*parent\s+sir_flash_lite\s+failed,\s*running it anyway\b/i;
const SM_RUNNER_FINISHED_RE =
  /^Monitor ([^\s:]+)\s+FINISHED:\s*triggered=(true|false)\b.*?\bduration=([0-9.]+)(ns|µs|us|ms|s)\b/i;
const SM_STRICT_429_RE =
  /RESOURCE_EXHAUSTED|(?:http(?:\/\d(?:\.\d)?)?\s+status|status(?:_?code)?|http\s+error|error\s+code|code|got\s+status|returned)\s*[:=]?\s*429\b|\bhttp\s*429\b|\b429\s+too\s+many\s+requests\b/i;

export interface SafetyLogSource {
  path: string;
  key: string;
  kind: 'desktop' | 'cli';
}

export interface SafetyMinuteBucket {
  s: number;
  h: number;
  fl: number;
  flTrig: number;
  sn: number;
  snTrig: number;
  ch: number;
  flCh: number;
  blMs: number;
  r429: number;
  fb: number;
}

interface ActiveTidState {
  name: string;
  model: string;
  trajChars: number;
  startedAtMs: number;
  calledAtMs: number;
  lastSeenMs: number;
  countedCall: boolean;
}

interface FileScannerState {
  offset: number;
  partialLine: string;
  skipPartialLine: boolean;
  decoder: TextDecoder;
  activeByTid: Map<string, ActiveTidState>;
}

interface PersistedSafetyState {
  schema: 1;
  savedAtMs: number;
  buckets: Record<string, SafetyMinuteBucket>;
  fileOffsets: Record<string, number>;
  lastHeavyEventAtMs: number;
  lastAnyMonitorAtMs: number;
  last429AtMs: number;
  lastFallbackAtMs: number;
}

export interface SafetyMonitorFsOps {
  openSync: typeof openSync;
  fstatSync: (fd: number) => { size: number | bigint; mtimeMs: number };
  readSync: typeof readSync;
  closeSync: typeof closeSync;
}

export interface SafetyMonitorScannerOptions {
  stateFile?: string | null;
  loadState?: (() => unknown) | null;
  saveState?: ((payload: PersistedSafetyState) => void) | null;
  discoverSources?: ((opts: { nowMs?: number }) => SafetyLogSource[]) | null;
  fsOps?: Partial<SafetyMonitorFsOps> | null;
  scanMinIntervalMs?: number;
  persistMinIntervalMs?: number;
  maxInitialTailBytes?: number;
  maxBytesPerScan?: number;
}

export interface DiscoverSourcesOptions {
  env?: Record<string, string | undefined>;
  platform?: string;
  homeDir?: string;
  nowMs?: number;
  existsSyncFn?: typeof existsSync;
  readdirSyncFn?: typeof readdirSync;
  statSyncFn?: typeof statSync;
}

function normalizePathKey(filePath: string, platform: string = process.platform): string {
  const clean = String(filePath || '').trim();
  if (!clean) return '';
  if (platform === 'win32') {
    return clean.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
  return clean.replace(/\/+$/, '') || '/';
}

function isHeavyMonitor(name: string, model = ''): boolean {
  const n = name.toLowerCase();
  const m = model.toLowerCase();
  return n.includes('severe_internal_risks') || m.includes('sonar');
}

function isFlashLiteMonitor(name: string, model = ''): boolean {
  const n = name.toLowerCase();
  const m = model.toLowerCase();
  return n.includes('sir_flash_lite') || m.includes('flash_lite');
}

function fastLineMayMatch(line: string): boolean {
  if (!line || line.length < 24) return false;
  return (
    line.includes('LLM Monitor ') ||
    line.includes('streamGenerateContent') ||
    line.includes('Monitor ') ||
    line.includes('RESOURCE_EXHAUSTED') ||
    line.includes('parent sir_flash_lite') ||
    line.includes('running it anyway') ||
    line.includes('429')
  );
}

/**
 * 判断日志行是否属于严格意义的 HTTP 429 / RESOURCE_EXHAUSTED 限流信号。
 */
export function smIsStrictRateLimit429Line(sourceFile: string, msg: string): boolean {
  const src = String(sourceFile || '').toLowerCase();
  if (src.includes('csrf_interceptor.go')) return false;
  let candidate = String(msg || '');
  if (!candidate) return false;
  if (src.includes('runner.go') && candidate.includes('reason=')) {
    candidate = candidate.replace(/reason="(?:\\.|[^"\\])*"/g, 'reason=""');
  }
  if (!candidate.includes('429') && !candidate.includes('RESOURCE_EXHAUSTED')) {
    return false;
  }
  return SM_STRICT_429_RE.test(candidate);
}

function parseDurationMs(rawVal: string, unit: string): number {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < 0) return 0;
  const u = String(unit || '').toLowerCase();
  if (u === 's') return Math.round(num * 1000);
  if (u === 'ms') return Math.round(num);
  if (u === 'us' || u === 'µs') return Math.round(num / 1000);
  if (u === 'ns') return Math.round(num / 1_000_000);
  return 0;
}

/**
 * 解析 glog 时间戳文本并修正跨年边界。
 */
export function smParseGlogTimestampMs(
  monthStr: string,
  dayStr: string,
  hourStr: string,
  minStr: string,
  secStr: string,
  fracStr: string,
  refMs: number,
): number {
  const month = Number(monthStr);
  const day = Number(dayStr);
  const hour = Number(hourStr);
  const min = Number(minStr);
  const sec = Number(secStr);
  if (
    !Number.isFinite(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isFinite(day) ||
    day < 1 ||
    day > 31
  ) {
    return 0;
  }
  const fracPadded = String(fracStr || '0').padEnd(3, '0').slice(0, 3);
  const ms = Number(fracPadded) || 0;
  const safeRef = Number.isFinite(refMs) && refMs > 0 ? refMs : Date.now();
  const year = new Date(safeRef).getFullYear();
  let ts = new Date(year, month - 1, day, hour, min, sec, ms).getTime();
  if (!Number.isFinite(ts)) return 0;
  if (ts > safeRef + 2 * SM_DAY_MS) {
    ts = new Date(year - 1, month - 1, day, hour, min, sec, ms).getTime();
  } else if (ts < safeRef - 300 * SM_DAY_MS) {
    ts = new Date(year + 1, month - 1, day, hour, min, sec, ms).getTime();
  }
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * 跨平台发现只读的 Antigravity 后台安全审查日志文件。
 */
export function discoverSafetyMonitorLogSources(
  opts: DiscoverSourcesOptions = {},
): SafetyLogSource[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const homeDir = opts.homeDir ?? homedir();
  const nowMs = opts.nowMs ?? Date.now();
  const existsSyncFn = opts.existsSyncFn ?? existsSync;
  const readdirSyncFn = opts.readdirSyncFn ?? readdirSync;
  const statSyncFn = opts.statSyncFn ?? statSync;

  const candidates: SafetyLogSource[] = [];
  const seen = new Set<string>();
  const pushSource = (filePath: string, kind: 'desktop' | 'cli'): void => {
    const clean = String(filePath || '').trim();
    if (!clean) return;
    const key = normalizePathKey(clean, platform);
    if (!key || seen.has(key)) return;
    try {
      if (!existsSyncFn(clean)) return;
    } catch {
      return;
    }
    seen.add(key);
    candidates.push({ path: clean, key, kind });
  };

  if (platform === 'win32') {
    const appData = String(env?.APPDATA || '').trim() || join(homeDir, 'AppData', 'Roaming');
    pushSource(join(appData, 'Antigravity', 'logs', 'language_server.log'), 'desktop');
  } else if (platform === 'darwin') {
    pushSource(
      join(homeDir, 'Library', 'Application Support', 'Antigravity', 'logs', 'language_server.log'),
      'desktop',
    );
    pushSource(join(homeDir, 'Library', 'Logs', 'Antigravity', 'language_server.log'), 'desktop');
  } else {
    const xdgConfig = String(env?.XDG_CONFIG_HOME || '').trim() || join(homeDir, '.config');
    pushSource(join(xdgConfig, 'Antigravity', 'logs', 'language_server.log'), 'desktop');
  }

  const geminiBase = String(env?.ANTIGRAVITY_GEMINI_DIR || '').trim() || join(homeDir, '.gemini');
  const cliBaseDir = join(geminiBase, 'antigravity-cli');
  const cliLogDir = join(cliBaseDir, 'log');
  let foundRotatedCliLogs = false;
  try {
    if (existsSyncFn(cliLogDir)) {
      const entries = readdirSyncFn(cliLogDir);
      const cliFiles: Array<{ full: string; mtimeMs: number }> = [];
      const cutoffMs = nowMs - SM_RETENTION_MS;
      for (const rawName of entries) {
        const name =
          typeof rawName === 'string'
            ? rawName
            : String((rawName as { name?: unknown })?.name || '');
        if (!/^cli-.*\.log$/i.test(name)) continue;
        const full = join(cliLogDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = Number(statSyncFn(full)?.mtimeMs) || 0;
        } catch {
          mtimeMs = 0;
        }
        if (mtimeMs > 0 && mtimeMs < cutoffMs) continue;
        cliFiles.push({ full, mtimeMs });
      }
      if (cliFiles.length > 0) {
        foundRotatedCliLogs = true;
        cliFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of cliFiles.slice(0, SM_MAX_CLI_LOG_FILES)) {
          pushSource(item.full, 'cli');
        }
      }
    }
  } catch {
    // 无权限或不存在 CLI 日志目录时静默跳过
  }

  if (!foundRotatedCliLogs) {
    pushSource(join(cliBaseDir, 'cli.log'), 'cli');
  }

  return candidates;
}

function createEmptyMinuteBucket(): SafetyMinuteBucket {
  return {
    s: 0,
    h: 0,
    fl: 0,
    flTrig: 0,
    sn: 0,
    snTrig: 0,
    ch: 0,
    flCh: 0,
    blMs: 0,
    r429: 0,
    fb: 0,
  };
}

function sanitizeMinuteBucket(raw: unknown): SafetyMinuteBucket | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  };
  return {
    s: num(r.s),
    h: num(r.h),
    fl: num(r.fl),
    flTrig: num(r.flTrig),
    sn: num(r.sn),
    snTrig: num(r.snTrig),
    ch: num(r.ch),
    flCh: num(r.flCh),
    blMs: num(r.blMs),
    r429: num(r.r429),
    fb: num(r.fb),
  };
}

/**
 * 汇总指定时间区间内的安全审查分钟桶指标。
 */
export function summarizeSafetyMonitorWindow(
  minuteBuckets: Record<string, SafetyMinuteBucket> | null | undefined,
  sinceMs: number,
  untilMs: number,
): SafetyMonitorWindowSummary {
  const startMin = Math.floor(sinceMs / 60_000);
  const endMin = Math.floor(untilMs / 60_000);
  let totalStreamGen = 0;
  let hiddenStreamGen = 0;
  let flashLiteCalls = 0;
  let flashLiteTriggered = 0;
  let heavyCalls = 0;
  let heavyTriggered = 0;
  let heavyTrajChars = 0;
  let flashLiteTrajChars = 0;
  let blockedMs = 0;
  let rateLimit429Count = 0;
  let fallbackCount = 0;

  if (minuteBuckets) {
    for (const [minKey, b] of Object.entries(minuteBuckets)) {
      const m = Number(minKey);
      if (!Number.isFinite(m) || m < startMin || m > endMin) continue;
      totalStreamGen += b.s;
      hiddenStreamGen += b.h;
      flashLiteCalls += b.fl;
      flashLiteTriggered += b.flTrig;
      heavyCalls += b.sn;
      heavyTriggered += b.snTrig;
      heavyTrajChars += b.ch;
      flashLiteTrajChars += b.flCh;
      blockedMs += b.blMs;
      rateLimit429Count += b.r429;
      fallbackCount += b.fb;
    }
  }

  const effectiveHidden = Math.max(hiddenStreamGen, flashLiteCalls + heavyCalls);
  const effectiveTotal = Math.max(totalStreamGen, effectiveHidden);
  const hiddenRatio = effectiveTotal > 0 ? Math.min(1, effectiveHidden / effectiveTotal) : 0;

  return {
    totalStreamGen: effectiveTotal,
    hiddenStreamGen: effectiveHidden,
    hiddenRatio,
    flashLiteCalls,
    flashLiteTriggered,
    heavyCalls,
    heavyTriggered,
    heavyTrajChars,
    flashLiteTrajChars,
    estInputTokensLower: Math.round(heavyTrajChars / 4),
    estInputTokensUpper: Math.round(heavyTrajChars / 3),
    blockedMs,
    rateLimit429Count,
    fallbackCount,
  };
}

/**
 * 创建增量安全的只读安全审查日志扫描器，支持文件状态持久化与依赖注入测试。
 */
export function createSafetyMonitorScanner(options: SafetyMonitorScannerOptions = {}) {
  const openFn = options.fsOps?.openSync ?? openSync;
  const fstatFn =
    options.fsOps?.fstatSync ??
    (nodeFs as unknown as { fstatSync: (fd: number) => { size: number | bigint; mtimeMs: number } }).fstatSync;
  const readFn = options.fsOps?.readSync ?? readSync;
  const closeFn = options.fsOps?.closeSync ?? closeSync;
  const stateFile = options.stateFile || null;
  const scanMinIntervalMs = options.scanMinIntervalMs ?? SM_SCAN_MIN_INTERVAL_MS;
  const persistMinIntervalMs = options.persistMinIntervalMs ?? SM_PERSIST_MIN_INTERVAL_MS;
  const maxInitialTailBytes = options.maxInitialTailBytes ?? SM_MAX_INITIAL_TAIL_BYTES;
  const maxBytesPerScan = options.maxBytesPerScan ?? SM_MAX_BYTES_PER_SCAN;

  const discoverFn =
    options.discoverSources ??
    ((opts: { nowMs?: number }) => discoverSafetyMonitorLogSources({ nowMs: opts.nowMs }));

  const loadStateFn =
    options.loadState ??
    (stateFile
      ? () => {
          try {
            if (!existsSync(stateFile)) return null;
            return JSON.parse(readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, '')) as unknown;
          } catch {
            return null;
          }
        }
      : null);

  const saveStateFn =
    options.saveState ??
    (stateFile
      ? (payload: PersistedSafetyState) => {
          try {
            atomicWriteFileSync(stateFile, JSON.stringify(payload));
          } catch {
            // 持久化失败不影响内存统计与前端展示
          }
        }
      : null);

  let hydrated = typeof loadStateFn !== 'function';
  let lastScanMs = 0;
  let lastDiscoverMs = 0;
  let cachedSources: SafetyLogSource[] | null = null;
  let lastPersistMs = 0;
  let cachedSnapshot: SafetyMonitorSnapshot | null = null;

  const fileStates = new Map<string, FileScannerState>();
  let minuteBuckets: Record<string, SafetyMinuteBucket> = Object.create(null);
  let lastHeavyEventAtMs = 0;
  let lastAnyMonitorAtMs = 0;
  let last429AtMs = 0;
  let lastFallbackAtMs = 0;

  function createEmptyFileState(offset = 0): FileScannerState {
    return {
      offset,
      partialLine: '',
      skipPartialLine: false,
      decoder: new TextDecoder('utf-8'),
      activeByTid: new Map(),
    };
  }

  function getOrCreateMinuteBucket(tsMs: number): SafetyMinuteBucket {
    const key = String(Math.floor(tsMs / 60_000));
    let bucket = minuteBuckets[key];
    if (!bucket) {
      bucket = createEmptyMinuteBucket();
      minuteBuckets[key] = bucket;
    }
    return bucket;
  }

  function pruneOldData(nowMs: number): void {
    const cutoffMin = Math.floor((nowMs - SM_RETENTION_MS) / 60_000);
    for (const key of Object.keys(minuteBuckets)) {
      if (Number(key) < cutoffMin) {
        delete minuteBuckets[key];
      }
    }
    for (const fsState of fileStates.values()) {
      if (fsState.activeByTid.size > SM_MAX_ACTIVE_TIDS) {
        for (const [tid, entry] of fsState.activeByTid.entries()) {
          if (nowMs - entry.lastSeenMs > SM_ACTIVE_TID_TTL_MS) {
            fsState.activeByTid.delete(tid);
          }
        }
      }
    }
  }

  function serializeState(nowMs: number): PersistedSafetyState {
    const fileOffsets: Record<string, number> = {};
    for (const [k, st] of fileStates.entries()) {
      if (st.offset > 0) fileOffsets[k] = st.offset;
    }
    return {
      schema: 1,
      savedAtMs: nowMs,
      buckets: { ...minuteBuckets },
      fileOffsets,
      lastHeavyEventAtMs,
      lastAnyMonitorAtMs,
      last429AtMs,
      lastFallbackAtMs,
    };
  }

  function ensureHydrated(nowMs: number): void {
    if (hydrated) return;
    hydrated = true;
    try {
      const raw = loadStateFn?.();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const doc = raw as Record<string, unknown>;
      if (doc.schema !== 1) return;
      if (doc.buckets && typeof doc.buckets === 'object' && !Array.isArray(doc.buckets)) {
        for (const [k, v] of Object.entries(doc.buckets as Record<string, unknown>)) {
          const clean = sanitizeMinuteBucket(v);
          if (clean) minuteBuckets[k] = clean;
        }
      }
      if (doc.fileOffsets && typeof doc.fileOffsets === 'object' && !Array.isArray(doc.fileOffsets)) {
        for (const [k, v] of Object.entries(doc.fileOffsets as Record<string, unknown>)) {
          const offset = Number(v);
          if (Number.isFinite(offset) && offset > 0) {
            fileStates.set(k, createEmptyFileState(offset));
          }
        }
      }
      lastHeavyEventAtMs = Math.max(0, Number(doc.lastHeavyEventAtMs) || 0);
      lastAnyMonitorAtMs = Math.max(0, Number(doc.lastAnyMonitorAtMs) || 0);
      last429AtMs = Math.max(0, Number(doc.last429AtMs) || 0);
      lastFallbackAtMs = Math.max(0, Number(doc.lastFallbackAtMs) || 0);
      pruneOldData(nowMs);
    } catch {
      // 状态损坏时从零开始，不影响正常轮询
    }
  }

  function processSingleRecord(
    record: string,
    fileState: FileScannerState,
    refMs: number,
    stats: { mutated: boolean; urgent: boolean },
  ): void {
    const m = SM_GLOG_HEADER_RE.exec(record);
    if (!m) return;
    const [, , mon, day, hh, mm, ss, frac, tid, sourceFile, msg] = m;
    const tsMs = smParseGlogTimestampMs(mon, day, hh, mm, ss, frac, refMs);
    if (tsMs <= 0) return;

    const srcLower = sourceFile.toLowerCase();
    const bucket = getOrCreateMinuteBucket(tsMs);

    if (smIsStrictRateLimit429Line(srcLower, msg)) {
      bucket.r429 += 1;
      if (tsMs > last429AtMs) last429AtMs = tsMs;
      stats.urgent = true;
      stats.mutated = true;
    }

    if (srcLower.includes('llm_monitor.go')) {
      const mStart = SM_START_EVAL_RE.exec(msg);
      if (mStart) {
        fileState.activeByTid.set(tid, {
          name: mStart[1].trim(),
          model: '',
          trajChars: 0,
          startedAtMs: tsMs,
          calledAtMs: 0,
          lastSeenMs: tsMs,
          countedCall: false,
        });
        return;
      }

      const mTraj = SM_TRAJ_LEN_RE.exec(msg);
      if (mTraj) {
        const cur = fileState.activeByTid.get(tid) ?? {
          name: mTraj[1].trim(),
          model: '',
          trajChars: 0,
          startedAtMs: tsMs,
          calledAtMs: 0,
          lastSeenMs: tsMs,
          countedCall: false,
        };
        cur.name = mTraj[1].trim();
        cur.trajChars = Math.max(0, Number(mTraj[2]) || 0);
        cur.lastSeenMs = tsMs;
        fileState.activeByTid.set(tid, cur);
        return;
      }

      const mCall = SM_CALLING_LLM_RE.exec(msg);
      if (mCall) {
        const name = mCall[1].trim();
        const model = mCall[2].trim();
        const cur = fileState.activeByTid.get(tid) ?? {
          name,
          model,
          trajChars: 0,
          startedAtMs: tsMs,
          calledAtMs: tsMs,
          lastSeenMs: tsMs,
          countedCall: false,
        };
        cur.name = name;
        cur.model = model;
        cur.calledAtMs = tsMs;
        cur.lastSeenMs = tsMs;
        if (!cur.countedCall) {
          cur.countedCall = true;
          if (isHeavyMonitor(name, model)) {
            bucket.sn += 1;
            if (tsMs > lastHeavyEventAtMs) lastHeavyEventAtMs = tsMs;
            stats.urgent = true;
          } else if (isFlashLiteMonitor(name, model)) {
            bucket.fl += 1;
          }
          if (tsMs > lastAnyMonitorAtMs) lastAnyMonitorAtMs = tsMs;
          stats.mutated = true;
        }
        fileState.activeByTid.set(tid, cur);
        return;
      }

      const mDone = SM_EVAL_COMPLETE_RE.exec(msg);
      if (mDone) {
        const name = mDone[1].trim();
        const triggered = mDone[2].toLowerCase() === 'true';
        const cur = fileState.activeByTid.get(tid) ?? null;
        fileState.activeByTid.delete(tid);
        const model = cur?.model || '';
        const trajChars = cur?.trajChars ?? 0;
        const baseStart = cur?.startedAtMs || cur?.calledAtMs || 0;
        const durationMs =
          baseStart > 0 && tsMs >= baseStart ? Math.min(120_000, tsMs - baseStart) : 0;

        if (isHeavyMonitor(name, model)) {
          if (!cur?.countedCall) bucket.sn += 1;
          if (triggered) bucket.snTrig += 1;
          bucket.ch += trajChars;
          bucket.blMs += durationMs;
          if (tsMs > lastHeavyEventAtMs) lastHeavyEventAtMs = tsMs;
          if (tsMs > lastAnyMonitorAtMs) lastAnyMonitorAtMs = tsMs;
          stats.urgent = true;
          stats.mutated = true;
        } else if (isFlashLiteMonitor(name, model)) {
          if (!cur?.countedCall) bucket.fl += 1;
          if (triggered) bucket.flTrig += 1;
          bucket.flCh += trajChars;
          bucket.blMs += durationMs;
          if (tsMs > lastAnyMonitorAtMs) lastAnyMonitorAtMs = tsMs;
          stats.mutated = true;
        }
        return;
      }
    }

    if (srcLower.includes('runner.go')) {
      if (SM_RUNNER_FALLBACK_RE.test(msg)) {
        bucket.fb += 1;
        if (tsMs > lastFallbackAtMs) lastFallbackAtMs = tsMs;
        stats.urgent = true;
        stats.mutated = true;
        return;
      }
      const mFin = SM_RUNNER_FINISHED_RE.exec(msg);
      if (mFin) {
        const name = mFin[1].trim();
        const triggered = mFin[2].toLowerCase() === 'true';
        const durMs = parseDurationMs(mFin[3], mFin[4]);
        if (isHeavyMonitor(name) || isFlashLiteMonitor(name)) {
          if (triggered && isHeavyMonitor(name)) bucket.snTrig += 1;
          if (durMs > 0) bucket.blMs += Math.min(120_000, durMs);
          if (tsMs > lastAnyMonitorAtMs) lastAnyMonitorAtMs = tsMs;
          stats.mutated = true;
        }
        return;
      }
    }

    if (msg.includes('streamGenerateContent')) {
      bucket.s += 1;
      const active = fileState.activeByTid.get(tid);
      if (active && tsMs - active.lastSeenMs <= SM_ACTIVE_TID_TTL_MS) {
        bucket.h += 1;
      }
      stats.mutated = true;
    }
  }

  function processLine(
    rawLine: string,
    fileState: FileScannerState,
    refMs: number,
    stats: { mutated: boolean; urgent: boolean },
  ): void {
    const trimmed = rawLine.replace(/\r$/, '');
    if (!fastLineMayMatch(trimmed)) return;
    const segments = trimmed.split(SM_CONJOINED_SPLIT_RE);
    for (const seg of segments) {
      if (!seg || !fastLineMayMatch(seg)) continue;
      processSingleRecord(seg, fileState, refMs, stats);
    }
  }

  function scanSingleFile(
    src: SafetyLogSource,
    nowMs: number,
    stats: { mutated: boolean; urgent: boolean },
  ): boolean {
    let fd: number | null = null;
    try {
      fd = openFn(src.path, 'r');
      const st = fstatFn(fd);
      const size = Number(st?.size) || 0;
      const refMs = Number(st?.mtimeMs) > 0 ? Number(st.mtimeMs) : nowMs;
      let fileState = fileStates.get(src.key);
      if (!fileState) {
        fileState = createEmptyFileState(0);
        fileStates.set(src.key, fileState);
      }

      if (size < fileState.offset) {
        fileState.offset = 0;
        fileState.partialLine = '';
        fileState.skipPartialLine = false;
        fileState.decoder = new TextDecoder('utf-8');
        fileState.activeByTid.clear();
        stats.mutated = true;
      }

      if (fileState.offset === 0 && size > maxInitialTailBytes) {
        fileState.offset = size - maxInitialTailBytes;
        fileState.skipPartialLine = true;
        fileState.partialLine = '';
        fileState.decoder = new TextDecoder('utf-8');
      }

      if (size <= fileState.offset) return true;

      let remaining = Math.min(size - fileState.offset, maxBytesPerScan);
      const buf = Buffer.allocUnsafe(Math.min(SM_READ_CHUNK_BYTES, Math.max(1, remaining)));
      while (remaining > 0) {
        const toRead = Math.min(buf.length, remaining);
        const bytesRead = readFn(fd, buf, 0, toRead, fileState.offset);
        if (!bytesRead || bytesRead <= 0) break;
        fileState.offset += bytesRead;
        remaining -= bytesRead;
        const chunkText = fileState.decoder.decode(buf.subarray(0, bytesRead), { stream: true });
        if (!chunkText) continue;
        const combined = fileState.partialLine + chunkText;
        const lines = combined.split('\n');
        fileState.partialLine = lines.pop() ?? '';
        for (let i = 0; i < lines.length; i += 1) {
          if (fileState.skipPartialLine) {
            fileState.skipPartialLine = false;
            continue;
          }
          processLine(lines[i], fileState, refMs, stats);
        }
      }
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== null) {
        try {
          closeFn(fd);
        } catch {
          // 忽略关闭异常
        }
      }
    }
  }

  function buildSnapshot(nowMs: number, sourceCount: number): SafetyMonitorSnapshot {
    const window5h = summarizeSafetyMonitorWindow(minuteBuckets, nowMs - SM_FIVE_HOURS_MS, nowMs);
    const window24h = summarizeSafetyMonitorWindow(minuteBuckets, nowMs - SM_DAY_MS, nowMs);
    const window7d = summarizeSafetyMonitorWindow(minuteBuckets, nowMs - SM_RETENTION_MS, nowMs);
    const window15m = summarizeSafetyMonitorWindow(minuteBuckets, nowMs - 15 * 60_000, nowMs);
    return {
      scannedAtMs: nowMs,
      hasActiveSources: sourceCount > 0,
      sourceCount,
      window5h,
      window24h,
      window7d,
      lastHeavyEventAtMs: lastHeavyEventAtMs || null,
      lastAnyMonitorAtMs: lastAnyMonitorAtMs || null,
      last429AtMs: last429AtMs || null,
      lastFallbackAtMs: lastFallbackAtMs || null,
      alerts: {
        has429Fallback: window5h.rateLimit429Count > 0 || window5h.fallbackCount > 0,
        hasHeavyBurst: window15m.heavyCalls >= SM_HEAVY_BURST_15M_COUNT,
        nearFlashLiteLimit: window5h.flashLiteCalls >= SM_FLASH_LITE_5H_WARN_THRESHOLD,
      },
    };
  }

  function refresh({ nowMs = Date.now(), force = false }: { nowMs?: number; force?: boolean } = {}): SafetyMonitorSnapshot {
    ensureHydrated(nowMs);
    if (
      !force &&
      cachedSnapshot &&
      lastScanMs > 0 &&
      nowMs >= lastScanMs &&
      nowMs - lastScanMs < scanMinIntervalMs
    ) {
      return cachedSnapshot;
    }

    lastScanMs = nowMs;
    const shouldRediscover =
      force ||
      !Array.isArray(cachedSources) ||
      scanMinIntervalMs === 0 ||
      nowMs - lastDiscoverMs >= 30_000;
    if (shouldRediscover) {
      cachedSources = discoverFn({ nowMs }) || [];
      lastDiscoverMs = nowMs;
    }
    const sources: SafetyLogSource[] = cachedSources ?? [];
    const stats = { mutated: false, urgent: false };
    let activeSources = 0;
    for (const src of sources) {
      if (scanSingleFile(src, nowMs, stats)) activeSources += 1;
    }
    pruneOldData(nowMs);
    if (
      saveStateFn &&
      stats.mutated &&
      (stats.urgent || nowMs - lastPersistMs >= persistMinIntervalMs)
    ) {
      lastPersistMs = nowMs;
      saveStateFn(serializeState(nowMs));
    }
    cachedSnapshot = buildSnapshot(nowMs, activeSources);
    return cachedSnapshot;
  }

  function reset(): void {
    fileStates.clear();
    minuteBuckets = Object.create(null);
    lastHeavyEventAtMs = 0;
    lastAnyMonitorAtMs = 0;
    last429AtMs = 0;
    lastFallbackAtMs = 0;
    lastScanMs = 0;
    lastDiscoverMs = 0;
    cachedSources = null;
    lastPersistMs = 0;
    cachedSnapshot = null;
    hydrated = true;
  }

  return { refresh, reset };
}
