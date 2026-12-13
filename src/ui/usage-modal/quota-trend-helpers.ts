import type { QuotaCycleRecord, QuotaHistoryPoint } from '../../contracts/index.ts';
import { quotaForecast, type QuotaForecastResult } from '../../shared/quota-forecast.ts';

export type QuotaTrendTone = 'green' | 'yellow' | 'red';

export interface QuotaTrendPlotPoint {
  at: number;
  remaining: number;
  pct: number;
  deltaPct: number | null;
  x: number;
  y: number;
  inView: boolean;
}

export interface QuotaTrendTimeWindow {
  startAt: number;
  endAt: number;
}

export interface QuotaTrendAxisTick {
  ratio: number;
  x: number;
  label: string;
}

export interface QuotaTrendForecastSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  endAt: number;
  endRemaining: number;
  endPct: number;
  willExhaust: boolean;
  exhaustInMs: number | null;
  earlyByMs: number | null;
  projectedRemaining: number | null;
  tone: QuotaTrendTone;
}

export interface QuotaTrendGeometry {
  width: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  plotW: number;
  plotH: number;
  baseY: number;
  points: QuotaTrendPlotPoint[];
  pathD: string;
  areaD: string;
  nowX: number | null;
  ticks: QuotaTrendAxisTick[];
  latestRemaining: number | null;
  tone: QuotaTrendTone;
  viewStartAt: number;
  viewEndAt: number;
  isZoomed: boolean;
  forecast: QuotaForecastResult | null;
  forecastSegment: QuotaTrendForecastSegment | null;
}

export interface BuildQuotaTrendGeometryOptions {
  cycle: Pick<QuotaCycleRecord, 'startAt' | 'endAt' | 'window'> &
    Partial<Pick<QuotaCycleRecord, 'source' | 'remaining' | 'idle'>>;
  points: ReadonlyArray<QuotaHistoryPoint>;
  timeZone?: string;
  nowMs?: number;
  viewStartAt?: number | null;
  viewEndAt?: number | null;
  width?: number;
  height?: number;
  padL?: number;
  padR?: number;
  padT?: number;
  padB?: number;
}

const tickFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getTickFormatter(timeZone: string): Intl.DateTimeFormat {
  const tz = timeZone || 'Asia/Shanghai';
  let dtf = tickFormatterCache.get(tz);
  if (!dtf) {
    try {
      dtf = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      dtf = new Intl.DateTimeFormat('en-CA', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    tickFormatterCache.set(tz, dtf);
  }
  return dtf;
}

function formatZonedParts(ms: number, timeZone: string): { md: string; hm: string } {
  let month = '01';
  let day = '01';
  let hour = '00';
  let minute = '00';
  for (const p of getTickFormatter(timeZone).formatToParts(ms)) {
    if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
    else if (p.type === 'hour') hour = p.value.padStart(2, '0');
    else if (p.type === 'minute') minute = p.value.padStart(2, '0');
  }
  return { md: `${month}/${day}`, hm: `${hour}:${minute}` };
}

/**
 * 格式化额度曲线气泡使用的精确时间文本（例如 `12/04 18:30`）。
 */
export function formatQuotaTrendDateTime(ms: number, timeZone = 'Asia/Shanghai'): string {
  const { md, hm } = formatZonedParts(ms, timeZone);
  return `${md} ${hm}`;
}

export function classifyQuotaTone(remaining: number | null | undefined): QuotaTrendTone {
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return 'green';
  if (remaining < 0.05) return 'red';
  if (remaining < 0.2) return 'yellow';
  return 'green';
}

const fmt1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : '0.0');

/**
 * 约束并归一化时间视口；若接近整期（>=99.5%）或入参无效则返回 null 表示完整视口。
 */
export function clampQuotaTrendView(
  cycleStartAt: number,
  cycleEndAt: number,
  startAt: number | null | undefined,
  endAt: number | null | undefined,
  minSpanMs?: number,
): QuotaTrendTimeWindow | null {
  if (
    typeof startAt !== 'number' ||
    typeof endAt !== 'number' ||
    !Number.isFinite(startAt) ||
    !Number.isFinite(endAt)
  ) {
    return null;
  }
  const totalSpan = Math.max(1, cycleEndAt - cycleStartAt);
  const minSpan = Math.min(totalSpan, minSpanMs ?? Math.max(15 * 60_000, Math.round(totalSpan * 0.003)));
  let lo = Math.min(startAt, endAt);
  let hi = Math.max(startAt, endAt);
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  if (lo < cycleStartAt) {
    hi += cycleStartAt - lo;
    lo = cycleStartAt;
  }
  if (hi > cycleEndAt) {
    lo -= hi - cycleEndAt;
    hi = cycleEndAt;
    lo = Math.max(cycleStartAt, lo);
  }
  if (hi - lo >= totalSpan * 0.995) return null;
  return { startAt: Math.round(lo), endAt: Math.round(hi) };
}

/**
 * 围绕鼠标锚点按缩放系数放大或缩小时间视口。
 */
export function zoomQuotaTrendView(
  cycleStartAt: number,
  cycleEndAt: number,
  curStart: number,
  curEnd: number,
  anchorRatio: number,
  factor: number,
  minSpanMs?: number,
): QuotaTrendTimeWindow | null {
  if (!Number.isFinite(factor) || factor <= 0) {
    return clampQuotaTrendView(cycleStartAt, cycleEndAt, curStart, curEnd, minSpanMs);
  }
  const ratio = Math.max(0, Math.min(1, Number.isFinite(anchorRatio) ? anchorRatio : 0.5));
  const curSpan = Math.max(1, curEnd - curStart);
  const anchorTs = curStart + curSpan * ratio;
  const nextSpan = curSpan * factor;
  const nextStart = anchorTs - nextSpan * ratio;
  const nextEnd = nextStart + nextSpan;
  return clampQuotaTrendView(cycleStartAt, cycleEndAt, nextStart, nextEnd, minSpanMs);
}

/**
 * 保持当前时间跨度不变，水平平移时间视口并严格贴边限幅。
 */
export function panQuotaTrendView(
  cycleStartAt: number,
  cycleEndAt: number,
  curStart: number,
  curEnd: number,
  deltaMs: number,
): QuotaTrendTimeWindow | null {
  const totalSpan = Math.max(1, cycleEndAt - cycleStartAt);
  const span = Math.max(1, curEnd - curStart);
  if (span >= totalSpan * 0.995) return null;
  let nextStart = curStart + deltaMs;
  let nextEnd = nextStart + span;
  if (nextStart < cycleStartAt) {
    nextStart = cycleStartAt;
    nextEnd = cycleStartAt + span;
  }
  if (nextEnd > cycleEndAt) {
    nextEnd = cycleEndAt;
    nextStart = Math.max(cycleStartAt, cycleEndAt - span);
  }
  return clampQuotaTrendView(cycleStartAt, cycleEndAt, nextStart, nextEnd);
}

/**
 * 围绕指定时间点聚焦局部视口，用于未缩放状态下点击节点快速展开附近细节。
 */
export function focusQuotaTrendView(
  cycleStartAt: number,
  cycleEndAt: number,
  targetAt: number,
  focusSpanMs?: number,
): QuotaTrendTimeWindow | null {
  const totalSpan = Math.max(1, cycleEndAt - cycleStartAt);
  if (!Number.isFinite(targetAt)) return null;
  const span =
    focusSpanMs ??
    (totalSpan > 24 * 3600_000 ? 16 * 3600_000 : Math.max(45 * 60_000, Math.round(totalSpan * 0.3)));
  const clampedTarget = Math.max(cycleStartAt, Math.min(cycleEndAt, targetAt));
  return clampQuotaTrendView(cycleStartAt, cycleEndAt, clampedTarget - span / 2, clampedTarget + span / 2);
}

/**
 * 按 X 坐标在可见采样点中寻找最近的圆点，用于密集区悬停精确吸附。
 */
export function findNearestQuotaTrendPoint(
  points: ReadonlyArray<QuotaTrendPlotPoint>,
  targetX: number,
  maxDistPx = 36,
): QuotaTrendPlotPoint | null {
  let best: QuotaTrendPlotPoint | null = null;
  let bestDist = Infinity;
  for (const pt of points) {
    if (!pt.inView) continue;
    const dist = Math.abs(pt.x - targetX);
    if (dist <= maxDistPx && dist < bestDist) {
      bestDist = dist;
      best = pt;
    }
  }
  return best;
}

/**
 * 将额度历史采样点线性映射为 0%–100% 不越界的折线 SVG 几何坐标（支持局部时间视口）。
 */
export function buildQuotaTrendGeometry(options: BuildQuotaTrendGeometryOptions): QuotaTrendGeometry {
  const {
    cycle,
    points,
    timeZone = 'Asia/Shanghai',
    nowMs = Date.now(),
    width = 615,
    height = 176,
    padL = 40,
    padR = 15,
    padT = 18,
    padB = 24,
  } = options;

  const plotW = Math.max(1, width - padL - padR);
  const plotH = Math.max(1, height - padT - padB);
  const baseY = padT + plotH;
  const totalSpan = Math.max(1, cycle.endAt - cycle.startAt);
  const zoomedView = clampQuotaTrendView(cycle.startAt, cycle.endAt, options.viewStartAt, options.viewEndAt);
  const viewStartAt = zoomedView ? zoomedView.startAt : cycle.startAt;
  const viewEndAt = zoomedView ? zoomedView.endAt : cycle.endAt;
  const isZoomed = Boolean(zoomedView);
  const span = Math.max(1, viewEndAt - viewStartAt);

  const clamped = [...points]
    .filter((p) => p && Number.isFinite(p.at) && Number.isFinite(p.remaining))
    .map((p) => ({
      at: Math.max(cycle.startAt, Math.min(cycle.endAt, p.at)),
      remaining: Math.max(0, Math.min(1, p.remaining)),
    }))
    .sort((a, b) => a.at - b.at);

  const plotPoints: QuotaTrendPlotPoint[] = clamped.map((p, idx) => {
    const xRatio = (p.at - viewStartAt) / span;
    const prev = idx > 0 ? clamped[idx - 1] : null;
    const pct = Math.round(p.remaining * 1000) / 10;
    const deltaPct = prev ? Math.round((p.remaining - prev.remaining) * 1000) / 10 : null;
    return {
      at: p.at,
      remaining: p.remaining,
      pct,
      deltaPct,
      x: padL + xRatio * plotW,
      y: padT + (1 - p.remaining) * plotH,
      inView: p.at >= viewStartAt && p.at <= viewEndAt,
    };
  });

  let pathD = '';
  let areaD = '';
  if (plotPoints.length >= 2) {
    pathD = plotPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${fmt1(p.x)},${fmt1(p.y)}`).join(' ');
    const last = plotPoints.at(-1)!;
    const first = plotPoints[0];
    areaD = `${pathD} L ${fmt1(last.x)},${fmt1(baseY)} L ${fmt1(first.x)},${fmt1(baseY)} Z`;
  }

  const nowX =
    nowMs > viewStartAt && nowMs < viewEndAt
      ? padL + ((nowMs - viewStartAt) / span) * plotW
      : null;

  const ticks: QuotaTrendAxisTick[] = [0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
    const ts = viewStartAt + span * ratio;
    const parts = formatZonedParts(ts, timeZone);
    const label =
      span <= 12 * 3600_000
        ? idx === 0 && totalSpan > 24 * 3600_000
          ? `${parts.md} ${parts.hm}`
          : parts.hm
        : span <= 72 * 3600_000
          ? `${parts.md} ${parts.hm}`
          : parts.md;
    return {
      ratio,
      x: padL + ratio * plotW,
      label,
    };
  });

  const latestRemaining = plotPoints.at(-1)?.remaining ?? null;
  let forecast: QuotaForecastResult | null = null;
  let forecastSegment: QuotaTrendForecastSegment | null = null;

  if (cycle.source === 'live' && !cycle.idle) {
    const liveRemaining =
      typeof cycle.remaining === 'number' && Number.isFinite(cycle.remaining)
        ? Math.max(0, Math.min(1, cycle.remaining))
        : latestRemaining;
    if (typeof liveRemaining === 'number') {
      forecast = quotaForecast(
        {
          id: `${cycle.window}-trend`,
          amount: liveRemaining,
          available: true,
          remaining: liveRemaining,
          resetAt: new Date(cycle.endAt).toISOString(),
          expired: false,
          description: '',
          disabled: false,
        },
        cycle.window,
        nowMs,
      );
    }
  }

  if (forecast && forecast.forecastReady && forecast.outlook !== 'idle' && plotPoints.length >= 1) {
    const last = plotPoints.at(-1)!;
    if (last.at < cycle.endAt) {
      let endAt: number | null = null;
      let endRemaining: number | null = null;
      if (forecast.willExhaust && forecast.exhaustInMs !== null) {
        endAt = Math.min(cycle.endAt, Math.max(last.at, nowMs + forecast.exhaustInMs));
        endRemaining = 0;
      } else if (typeof forecast.projectedRemaining === 'number') {
        endAt = cycle.endAt;
        endRemaining = Math.max(0, Math.min(1, forecast.projectedRemaining));
      }
      if (endAt !== null && endRemaining !== null) {
        const endRatio = (endAt - viewStartAt) / span;
        const x2 = padL + endRatio * plotW;
        const y2 = padT + (1 - endRemaining) * plotH;
        const segTone: QuotaTrendTone = forecast.willExhaust
          ? 'red'
          : forecast.outlook === 'tight'
            ? 'yellow'
            : 'green';
        forecastSegment = {
          x1: last.x,
          y1: last.y,
          x2,
          y2,
          endAt,
          endRemaining,
          endPct: Math.round(endRemaining * 1000) / 10,
          willExhaust: forecast.willExhaust,
          exhaustInMs: forecast.exhaustInMs,
          earlyByMs: forecast.earlyByMs,
          projectedRemaining: forecast.projectedRemaining,
          tone: segTone,
        };
      }
    }
  }

  return {
    width,
    height,
    padL,
    padR,
    padT,
    padB,
    plotW,
    plotH,
    baseY,
    points: plotPoints,
    pathD,
    areaD,
    nowX,
    ticks,
    latestRemaining,
    tone: classifyQuotaTone(latestRemaining),
    viewStartAt,
    viewEndAt,
    isZoomed,
    forecast,
    forecastSegment,
  };
}
