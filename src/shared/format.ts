export type FormatLanguage = 'en' | 'zh-CN';
export type TokenUnitMode = 'international' | 'chinese' | 'auto';

export interface CompactOptions {
  fallback?: string;
  localeFallback?: string;
  maxUnit?: 'B' | 'M';
  unit?: TokenUnitMode;
  language?: FormatLanguage;
}

let activeCompactUnit: TokenUnitMode = 'international';
let activeCompactLanguage: FormatLanguage = 'en';

/**
 * Configures global token compacting unit (`international` / `chinese` / `auto`) and active UI language.
 */
export function setCompactUnitConfig(
  unit?: TokenUnitMode | null,
  language?: FormatLanguage | null,
): void {
  if (unit === 'international' || unit === 'chinese' || unit === 'auto') {
    activeCompactUnit = unit;
  }
  if (language === 'en' || language === 'zh-CN') {
    activeCompactLanguage = language;
  }
}

export function getCompactUnitConfig(): { unit: TokenUnitMode; language: FormatLanguage } {
  return { unit: activeCompactUnit, language: activeCompactLanguage };
}

const rateFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});
const countFormatters = new Map<string, Intl.NumberFormat>();
const resetDateFormatters = new Map<FormatLanguage, Intl.DateTimeFormat>();

function getCountFormatter(locale: string): Intl.NumberFormat | null {
  let formatter = countFormatters.get(locale);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(locale);
      if (countFormatters.size >= 16) countFormatters.clear();
      countFormatters.set(locale, formatter);
    } catch {
      return null;
    }
  }
  return formatter;
}

function getResetDateFormatter(language: FormatLanguage): Intl.DateTimeFormat {
  let formatter = resetDateFormatters.get(language);
  if (!formatter) {
    const locale = language === 'en' ? 'en-GB' : 'zh-CN';
    formatter = new Intl.DateTimeFormat(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Shanghai',
    });
    resetDateFormatters.set(language, formatter);
  }
  return formatter;
}

/**
 * Formats a `0..1` fraction as a percentage string with 1 decimal place (or `'—'`).
 */
export function percent(fraction: number | null | undefined): string {
  return typeof fraction === 'number' && Number.isFinite(fraction)
    ? `${(fraction * 100).toFixed(1)}%`
    : '—';
}

/**
 * Alias for {@link percent}.
 */
export function pct(fraction: number | null | undefined): string {
  return percent(fraction);
}

/**
 * Formats a throughput/rate value with fixed 1-decimal `en-US` grouping (or `'—'`).
 */
export function rate(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? rateFormatter.format(value)
    : '—';
}

/**
 * Formats an integer/count value using locale grouping (default `'en-US'`, or `'—'`).
 */
export function count(value: number | null | undefined, locale = 'en-US'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const formatter = getCountFormatter(locale);
  return formatter ? formatter.format(value) : value.toLocaleString(locale);
}

/**
 * Formats an elapsed duration in seconds in Chinese (`zh-CN`, default) or English (`en`).
 */
export function elapsed(
  seconds: number | null | undefined,
  language: FormatLanguage = 'zh-CN',
): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) {
    return `${seconds.toFixed(2)}${language === 'en' ? 's' : ' 秒'}`;
  }
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return language === 'en'
    ? `${h ? `${h}h ` : ''}${m}m ${s}s`
    : `${h ? `${h}小时` : ''}${m}分${s}秒`;
}

/**
 * Formats a countdown timer until `resetAt`, matching panel and i18n formatting rules.
 */
export function countdown(
  resetAt: string | number | Date | null | undefined,
  now = Date.now(),
  compactMode = false,
  language: FormatLanguage = 'zh-CN',
): string {
  const end =
    typeof resetAt === 'number'
      ? resetAt
      : resetAt instanceof Date
        ? resetAt.getTime()
        : typeof resetAt === 'string'
          ? Date.parse(resetAt)
          : NaN;
  if (!Number.isFinite(end)) return '—';
  if (end <= now) return language === 'en' ? 'Waiting for refresh' : '等待刷新';
  const left = Math.ceil((end - now) / 1000);
  const d = Math.floor(left / 86400);
  const h = Math.floor((left % 86400) / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const dayUnit = language === 'en' ? 'd' : '天';
  return `${d ? `${d}${dayUnit} ` : ''}${pad(h)}:${pad(m)}${compactMode && d ? '' : `:${pad(s)}`}`;
}

/**
 * Formats a reset timestamp in `Asia/Shanghai` (`MM/DD HH:MM`, 24-hour).
 */
export function resetDate(
  value: string | number | Date | null | undefined,
  language: FormatLanguage = 'zh-CN',
): string {
  if (value === null || value === undefined) return '—';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime())
    ? getResetDateFormatter(language).format(date)
    : '—';
}

/**
 * Formats a large numeric token/count value into compact `B`/`M`/`K` or Chinese `亿`/`万` units.
 */
export function compact(
  value: number | null | undefined,
  options: CompactOptions = {},
): string {
  const fallback = options.fallback ?? '—';
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const mode = options.unit ?? activeCompactUnit;
  const lang = options.language ?? activeCompactLanguage;
  const useChinese = mode === 'chinese' || (mode === 'auto' && lang === 'zh-CN');
  if (useChinese) {
    if (options.maxUnit !== 'M' && value >= 1e8) {
      return `${(value / 1e8).toFixed(1).replace(/\.0$/, '')}亿`;
    }
    if (value >= 1e4) {
      return `${(value / 1e4).toFixed(1).replace(/\.0$/, '')}万`;
    }
  } else {
    if (options.maxUnit !== 'M' && value >= 1e9) {
      return `${(value / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
    }
    if (value >= 1e6) {
      return `${(value / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
    }
    if (value >= 1e3) {
      return `${(value / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
    }
  }
  if (options.localeFallback) {
    const formatter = getCountFormatter(options.localeFallback);
    return formatter ? formatter.format(value) : value.toLocaleString(options.localeFallback);
  }
  return String(value);
}

/**
 * Formats a `0..100` percentage value for CLI statusline output (or `fallback`).
 */
export function percentage(
  value: number | null | undefined,
  fallback = '--',
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return `${Number(value.toFixed(1))}%`;
}

/**
 * Formats a compact CLI quota reset countdown from an absolute timestamp or relative seconds.
 */
export function cliCountdown(
  resetTimeMs: number | null | undefined,
  resetInSeconds: number | null | undefined,
  now = Date.now(),
): string | null {
  const seconds =
    typeof resetTimeMs === 'number' && Number.isFinite(resetTimeMs)
      ? Math.max(0, (resetTimeMs - now) / 1000)
      : typeof resetInSeconds === 'number' && Number.isFinite(resetInSeconds)
        ? resetInSeconds
        : null;
  if (seconds === null) return null;
  if (seconds < 60) return '<1m';
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`;
  }
  return `${Math.floor(seconds / 86400)}d${Math.floor((seconds % 86400) / 3600)}h`;
}
