import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  UsageLedger,
  queryQuotaCycleUsage,
  recordQuotaCycleBoundaries,
  recordQuotaHistorySamples,
} from '../usage.mjs';
import {
  buildQuotaCycleView,
  formatQuotaCycleRange,
  formatQuotaCycleStatus,
} from '../../../src/ui/usage-modal/quota-cycle.ts';
import {
  buildQuotaTrendGeometry,
  clampQuotaTrendView,
  findNearestQuotaTrendPoint,
  focusQuotaTrendView,
  panQuotaTrendView,
  zoomQuotaTrendView,
} from '../../../src/ui/usage-modal/quota-trend-helpers.ts';

const hash = (s) => createHash('sha256').update(s).digest('hex');

const makeGroups = ({ geminiWeeklyReset, gemini5hReset, claudeWeeklyReset, geminiWeeklyRem = 0.72, gemini5hRem = 0.65, claudeWeeklyRem = 0.5 }) => [
  {
    id: 'gemini',
    name: 'Gemini',
    windows: {
      weekly: { available: true, remaining: geminiWeeklyRem, resetAt: geminiWeeklyReset, disabled: false },
      '5h': { available: true, remaining: gemini5hRem, resetAt: gemini5hReset, disabled: false },
    },
  },
  {
    id: '3p',
    name: 'Claude & GPT',
    windows: {
      weekly: { available: true, remaining: claudeWeeklyRem, resetAt: claudeWeeklyReset, disabled: false },
      '5h': { available: true, remaining: 1, resetAt: gemini5hReset, disabled: false },
    },
  },
];

test('queryQuotaCycleUsage slices weekly cycle by exact timestamps and isolates quota pools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-quota-cycles-'));
  try {
    const scope = hash('acct-weekly');
    const ledger = new UsageLedger(dir, { timeZone: 'Asia/Shanghai' });

    // 周周期：2026-11-15 16:50:00+08:00 -> 2026-11-22 16:50:00+08:00
    const resetAt = '2026-11-22T16:50:00+08:00';
    const convId = '11111111-1111-4111-8111-111111111111';
    await ledger.ingestRows(scope, convId, [
      // 早于周期起点 1 分钟 -> 应排除，且标记 hasOlder = true
      {
        id: hash('before-start'),
        at: Date.parse('2026-11-15T16:49:00+08:00'),
        model: 'gemini-3.1-pro-high',
        uncached: 500,
        cacheRead: 0,
        cacheWrite: 0,
        output: 100,
        partial: false,
        timeBasis: 'request-start',
      },
      // 首日截断后 1 分钟 -> 应计入 2026-11-15
      {
        id: hash('inside-first-day'),
        at: Date.parse('2026-11-15T16:51:00+08:00'),
        model: 'gemini-3.1-pro-high',
        uncached: 1000,
        cacheRead: 2000,
        cacheWrite: 300,
        output: 400,
        partial: false,
        timeBasis: 'request-start',
      },
      // 同一时间段的 Claude 请求 -> 查 Gemini 池时应排除，查 3p 池时应计入
      {
        id: hash('inside-claude'),
        at: Date.parse('2026-11-18T10:00:00+08:00'),
        model: 'claude-sonnet-4-6',
        uncached: 800,
        cacheRead: 1200,
        cacheWrite: 0,
        output: 500,
        partial: false,
        timeBasis: 'request-start',
      },
      // 末日重置前 5 分钟 -> 应计入 2026-11-22
      {
        id: hash('inside-last-day'),
        at: Date.parse('2026-11-22T16:45:00+08:00'),
        model: 'gemini-3-flash',
        uncached: 200,
        cacheRead: 0,
        cacheWrite: 0,
        output: 100,
        partial: false,
        timeBasis: 'request-start',
      },
      // 晚于周期终点 1 分钟 -> 应排除
      {
        id: hash('after-end'),
        at: Date.parse('2026-11-22T16:51:00+08:00'),
        model: 'gemini-3-flash',
        uncached: 9999,
        cacheRead: 0,
        cacheWrite: 0,
        output: 1,
        partial: false,
        timeBasis: 'request-start',
      },
    ]);

    const liveGroups = makeGroups({
      geminiWeeklyReset: resetAt,
      gemini5hReset: '2026-11-22T19:00:00+08:00',
      claudeWeeklyReset: '2026-11-24T12:00:00+08:00',
    });

    const geminiRes = await queryQuotaCycleUsage({
      ledger,
      liveGroups,
      activeScope: scope,
      input: { scope, groupId: 'gemini', window: 'weekly', offset: 0 },
    });

    assert.equal(geminiRes.selectedGroupId, 'gemini');
    assert.equal(geminiRes.totalTokens, 4000);
    assert.equal(geminiRes.requests, 2);
    assert.equal(geminiRes.hasOlder, true);
    assert.equal(geminiRes.cycle?.source, 'live');
    // 跨半天 7 天周期覆盖 8 个自然日（11-15 .. 11-22）
    assert.equal(geminiRes.slices.length, 8);
    assert.equal(geminiRes.slices[0].key, '2026-11-15');
    assert.match(geminiRes.slices[0].rangeLabel, /16:50/);
    assert.equal(geminiRes.slices[0].models['gemini-3.1-pro-high']?.total, 3700);
    assert.equal(geminiRes.slices[7].key, '2026-11-22');
    assert.match(geminiRes.slices[7].rangeLabel, /16:50/);
    assert.equal(geminiRes.slices[7].models['gemini-3-flash']?.total, 300);
    // 24 小时分布只在 16 时累计 4000
    assert.equal(geminiRes.hours[16], 4000);
    assert.equal(geminiRes.hours[10], 0);

    const claudeRes = await queryQuotaCycleUsage({
      ledger,
      liveGroups,
      activeScope: scope,
      input: { scope, groupId: '3p', window: 'weekly', offset: 0 },
    });
    assert.equal(claudeRes.selectedGroupId, '3p');
    assert.equal(claudeRes.totalTokens, 2500);
    assert.equal(claudeRes.requests, 1);
    assert.equal(claudeRes.hours[10], 2500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('queryQuotaCycleUsage slices 5h cycle hourly across midnight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-quota-5h-'));
  try {
    const scope = hash('acct-5h');
    const ledger = new UsageLedger(dir, { timeZone: 'Asia/Shanghai' });
    const convId = '22222222-2222-4222-8222-222222222222';
    // 5h 窗口：2026-11-21 22:30 -> 2026-11-22 03:30
    const resetAt = '2026-11-22T03:30:00+08:00';
    await ledger.ingestRows(scope, convId, [
      {
        id: hash('h-22'),
        at: Date.parse('2026-11-21T22:45:00+08:00'),
        model: 'gemini-3-flash',
        uncached: 600,
        cacheRead: 0,
        cacheWrite: 0,
        output: 400,
        partial: false,
        timeBasis: 'request-start',
      },
      {
        id: hash('h-01'),
        at: Date.parse('2026-11-22T01:15:00+08:00'),
        model: 'gemini-3-flash',
        uncached: 300,
        cacheRead: 0,
        cacheWrite: 0,
        output: 200,
        partial: false,
        timeBasis: 'request-start',
      },
    ]);

    const liveGroups = makeGroups({
      geminiWeeklyReset: '2026-11-28T03:30:00+08:00',
      gemini5hReset: resetAt,
      claudeWeeklyReset: '2026-11-28T03:30:00+08:00',
    });

    const res = await queryQuotaCycleUsage({
      ledger,
      liveGroups,
      activeScope: scope,
      input: { scope, groupId: 'gemini', window: '5h', offset: 0 },
    });

    assert.equal(res.window, '5h');
    assert.equal(res.totalTokens, 1500);
    // 22:30-23:00, 23:00-24:00, 00:00-01:00, 01:00-02:00, 02:00-03:00, 03:00-03:30 -> 6 段
    assert.equal(res.slices.length, 6);
    assert.equal(res.slices[0].label, '22:30');
    assert.match(res.slices[1].rangeLabel, /23:00 – 24:00/);
    assert.equal(res.slices[2].label, '11-22 00:00');
    assert.equal(res.slices[0].models['gemini-3-flash']?.total, 1000);
    assert.equal(res.slices[3].models['gemini-3-flash']?.total, 500);
    assert.equal(res.hours[22], 1000);
    assert.equal(res.hours[1], 500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recordQuotaCycleBoundaries skips idle windows, persists locked cycles, and aligns shifted history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-quota-history-'));
  try {
    const scope = hash('acct-hist');
    const otherScope = hash('acct-other');
    const ledger = new UsageLedger(dir, { timeZone: 'Asia/Shanghai' });

    // 1. 空闲窗口（remaining = 1）不应落盘
    const idleGroups = makeGroups({
      geminiWeeklyReset: '2026-11-10T10:00:00+08:00',
      gemini5hReset: '2026-11-03T15:00:00+08:00',
      claudeWeeklyReset: '2026-11-10T10:00:00+08:00',
      geminiWeeklyRem: 1,
      gemini5hRem: 1,
      claudeWeeklyRem: 1,
    });
    const wroteIdle = await recordQuotaCycleBoundaries(ledger, scope, idleGroups);
    assert.equal(wroteIdle, false);

    // 2. 第一期真实周周期（11-03 10:00 -> 11-10 10:00）已消耗，记录落盘
    const cycle1Groups = makeGroups({
      geminiWeeklyReset: '2026-11-10T10:00:00+08:00',
      gemini5hReset: '2026-11-05T15:00:00+08:00',
      claudeWeeklyReset: '2026-11-10T10:00:00+08:00',
      geminiWeeklyRem: 0.4,
    });
    const wrote1 = await recordQuotaCycleBoundaries(ledger, scope, cycle1Groups);
    assert.equal(wrote1, true);

    // 2 分钟内的微小抖动不应重复写盘
    const jitterGroups = makeGroups({
      geminiWeeklyReset: '2026-11-10T10:01:30+08:00',
      gemini5hReset: '2026-11-05T15:01:00+08:00',
      claudeWeeklyReset: '2026-11-10T10:00:00+08:00',
      geminiWeeklyRem: 0.35,
    });
    const wroteJitter = await recordQuotaCycleBoundaries(ledger, scope, jitterGroups);
    assert.equal(wroteJitter, false);

    // 在第一期与更早之前各写入一条记录
    const convId = '33333333-3333-4333-8333-333333333333';
    await ledger.ingestRows(scope, convId, [
      {
        id: hash('in-cycle-1'),
        at: Date.parse('2026-11-06T12:00:00+08:00'),
        model: 'gemini-3.1-pro-high',
        uncached: 4200,
        cacheRead: 0,
        cacheWrite: 0,
        output: 800,
        partial: false,
        timeBasis: 'request-start',
      },
      {
        id: hash('in-cycle-0-inferred'),
        at: Date.parse('2026-10-30T12:00:00+08:00'),
        model: 'gemini-3.1-pro-high',
        uncached: 1500,
        cacheRead: 0,
        cacheWrite: 0,
        output: 500,
        partial: false,
        timeBasis: 'request-start',
      },
    ]);

    // 3. 下一期因为闲置了 2 天，重置日漂移到了 11-19 18:00（11-12 18:00 -> 11-19 18:00）
    const cycle2Groups = makeGroups({
      geminiWeeklyReset: '2026-11-19T18:00:00+08:00',
      gemini5hReset: '2026-11-14T20:00:00+08:00',
      claudeWeeklyReset: '2026-11-19T18:00:00+08:00',
      geminiWeeklyRem: 0.85,
    });

    // offset = -1 应精准命中本地已记录的第一期（11-03 10:00 -> 11-10 10:00），而非简单减 7 天
    const prevCycle = await queryQuotaCycleUsage({
      ledger,
      liveGroups: cycle2Groups,
      activeScope: scope,
      input: { scope, groupId: 'gemini', window: 'weekly', offset: -1 },
    });
    assert.equal(prevCycle.cycle?.source, 'recorded');
    assert.equal(prevCycle.cycle?.endAt, Date.parse('2026-11-10T10:00:00+08:00'));
    assert.equal(prevCycle.totalTokens, 5000);
    assert.equal(prevCycle.hasOlder, true);

    // offset = -2 超出记录条数，自动从第一期再往前推 7 天（10-27 10:00 -> 11-03 10:00），标记 inferred
    const inferredCycle = await queryQuotaCycleUsage({
      ledger,
      liveGroups: cycle2Groups,
      activeScope: scope,
      input: { scope, groupId: 'gemini', window: 'weekly', offset: -2 },
    });
    assert.equal(inferredCycle.cycle?.source, 'inferred');
    assert.equal(inferredCycle.cycle?.endAt, Date.parse('2026-11-03T10:00:00+08:00'));
    assert.equal(inferredCycle.totalTokens, 2000);
    assert.equal(inferredCycle.hasOlder, false);

    // 4. 查询其他无记录账号时，不得串用当前在线账号的实时额度分组
    const otherRes = await queryQuotaCycleUsage({
      ledger,
      liveGroups: cycle2Groups,
      activeScope: scope,
      input: { scope: otherScope, window: 'weekly', offset: 0 },
    });
    assert.equal(otherRes.groups.length, 0);
    assert.equal(otherRes.cycle, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('usage-modal PAGE_MARKUP only uses ALLOWED_MARKUP_TAGS from shared/dom.ts', async () => {
  const domSrc = await readFile(new URL('../../../src/shared/dom.ts', import.meta.url), 'utf8');
  const allowMatch = domSrc.match(/ALLOWED_MARKUP_TAGS\s*=\s*new Set\(\s*'([^']+)'/);
  assert.ok(allowMatch, 'ALLOWED_MARKUP_TAGS should exist');
  const allowed = new Set(allowMatch[1].split(' '));

  const shellSrc = await readFile(new URL('../../../src/ui/usage-modal/dom-shell.ts', import.meta.url), 'utf8');
  const pageMatch = shellSrc.match(/const PAGE_MARKUP =\s*'([^']+)';/);
  assert.ok(pageMatch, 'PAGE_MARKUP should exist');
  const tags = [...pageMatch[1].matchAll(/<\/?([a-z][\w-]*)/gi)].map((m) => m[1].toLowerCase());
  const disallowed = [...new Set(tags.filter((t) => !allowed.has(t)))];
  assert.deepEqual(disallowed, [], `PAGE_MARKUP contains disallowed tags: ${disallowed.join(', ')}`);
});

test('buildQuotaCycleView computes API USD cost, supports custom pricing overrides and legend filtering', () => {
  const snapshot = {
    accountKey: hash('acct-view'),
    requestedScope: 'all',
    timeZone: 'Asia/Shanghai',
    groups: [],
    selectedGroupId: 'gemini',
    selectedGroupName: 'Gemini',
    window: 'weekly',
    offset: 0,
    hasOlder: false,
    cycle: {
      groupId: 'gemini',
      groupName: 'Gemini',
      window: 'weekly',
      startAt: Date.parse('2026-11-15T16:50:00+08:00'),
      endAt: Date.parse('2026-11-22T16:50:00+08:00'),
      source: 'live',
      remaining: 0.72,
      idle: false,
    },
    slices: [
      {
        key: '2026-11-15',
        date: '2026-11-15',
        label: '11-15',
        rangeLabel: '2026-11-15 (16:50–24:00)',
        startAt: Date.parse('2026-11-15T16:50:00+08:00'),
        endAt: 0,
        models: {
          'gemini-4-neon-high': {
            uncached: 1_000_000,
            cacheRead: 0,
            cacheWrite: 0,
            output: 1_000_000,
            total: 2_000_000,
            requests: 5,
          },
          'gemini-3.8-flash': {
            uncached: 1_000_000,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
            total: 1_000_000,
            requests: 2,
          },
        },
      },
    ],
    quotaHistory: [],
    hours: Array(24).fill(0),
    totalTokens: 3_000_000,
    requests: 7,
    updatedAt: '2026-11-22T08:00:00.000Z',
  };

  assert.equal(formatQuotaCycleRange(snapshot.cycle, 'Asia/Shanghai'), '11/15 16:50 – 11/22 16:50');
  const status = formatQuotaCycleStatus(snapshot, (cn) => cn);
  assert.match(status, /已用 28%/);
  assert.match(status, /当前活跃账号/);

  const baseQuery = {
    dimension: 'model',
    modelViewMode: 'detailed',
    disabledModels: new Set(),
    disabledUsers: new Set(),
    pricingOverrides: {},
  };
  const view = buildQuotaCycleView(snapshot, baseQuery);
  assert.equal(view.buckets.length, 1);
  assert.equal(view.filteredRangeTotals.total, 3_000_000);
  assert.equal(view.filteredRangeTotals.requests, 7);
  // Gemini 4 Neon: $3/1M input + $15/1M output = $18; Gemini 3.8 Flash (2026-11): $0.75/1M input -> $18.75
  assert.ok(Math.abs(view.filteredRangeTotals.costUsd - 18.75) < 1e-6);

  // 自定义单价覆盖生效
  const customView = buildQuotaCycleView(snapshot, {
    ...baseQuery,
    pricingOverrides: {
      'gemini-4-neon': { input: 10, cacheRead: 1, cacheWrite: 0, output: 20 },
    },
  });
  // $10 + $20 + $0.75 = $30.75
  assert.ok(Math.abs(customView.filteredRangeTotals.costUsd - 30.75) < 1e-6);

  // 图例过滤排除 gemini-3.8-flash 后仅剩 Neon 的 $18
  const filteredView = buildQuotaCycleView(snapshot, {
    ...baseQuery,
    disabledModels: new Set(['gemini-3.8-flash']),
  });
  assert.equal(filteredView.filteredRangeTotals.total, 2_000_000);
  assert.ok(Math.abs(filteredView.filteredRangeTotals.costUsd - 18) < 1e-6);
  // allRangeTotals 不受过滤影响，仍保留两模型用于图例展示
  assert.equal(Object.keys(filteredView.allRangeTotals.models).length, 2);
});

test('recordQuotaHistorySamples compresses plateaus, prunes >35d history, and feeds queryQuotaCycleUsage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-quota-hist-'));
  try {
    const scope = hash('acct-hist');
    const ledger = new UsageLedger(dir, { timeZone: 'Asia/Shanghai' });
    const now = Date.now();
    const cycleStart = now - 2 * 60 * 60 * 1000;
    const cycleEnd = now + 3 * 60 * 60 * 1000;
    const resetIso = new Date(cycleEnd).toISOString();

    // 40 天前的陈旧采样点应在后续落盘时被自动裁剪
    const oldAt = now - 40 * 24 * 60 * 60 * 1000;
    assert.equal(
      await recordQuotaHistorySamples(
        ledger,
        scope,
        makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 0.99 }),
        oldAt,
      ),
      true,
    );

    // 周期内变动采样 + 连续 3 次 0.80 平台采样（仅保留首尾两点，避免冗余膨胀）
    const t1 = cycleStart + 10 * 60 * 1000;
    const t2 = cycleStart + 25 * 60 * 1000;
    const t3 = cycleStart + 40 * 60 * 1000;
    const t4 = cycleStart + 55 * 60 * 1000;
    const t5 = cycleStart + 70 * 60 * 1000;
    await recordQuotaHistorySamples(
      ledger,
      scope,
      makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 1.0 }),
      t1,
    );
    await recordQuotaHistorySamples(
      ledger,
      scope,
      makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 0.8 }),
      t2,
    );
    // 短间隔同值将被防抖跳过，超过 10 分钟会顺延平台终点而非新增中间冗余点
    await recordQuotaHistorySamples(
      ledger,
      scope,
      makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 0.8 }),
      t3,
    );
    await recordQuotaHistorySamples(
      ledger,
      scope,
      makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 0.8 }),
      t4,
    );
    await recordQuotaHistorySamples(
      ledger,
      scope,
      makeGroups({ geminiWeeklyReset: resetIso, gemini5hReset: resetIso, claudeWeeklyReset: resetIso, gemini5hRem: 0.55 }),
      t5,
    );

    const raw = JSON.parse(await readFile(join(dir, scope, 'quota-history.json'), 'utf8'));
    const gemini5hStored = raw.samples.filter((s) => s.groupId === 'gemini' && s.window === '5h');
    assert.equal(gemini5hStored.some((s) => s.at === oldAt), false);
    // t1(1.0), t2(0.8), t4(0.8 顺延平台终点), t5(0.55) -> 共 4 条压缩记录
    assert.deepEqual(
      gemini5hStored.map((s) => [s.at, s.remaining]),
      [
        [t1, 1],
        [t2, 0.8],
        [t4, 0.8],
        [t5, 0.55],
      ],
    );

    const queried = await queryQuotaCycleUsage({
      ledger,
      liveGroups: makeGroups({
        geminiWeeklyReset: resetIso,
        gemini5hReset: resetIso,
        claudeWeeklyReset: resetIso,
        gemini5hRem: 0.42,
      }),
      activeScope: scope,
      input: { scope, groupId: 'gemini', window: '5h', offset: 0 },
    });
    assert.ok(queried.quotaHistory.length >= 4);
    assert.equal(queried.quotaHistory.at(-1).remaining, 0.42);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildQuotaTrendGeometry maps coordinates cleanly without overshoot and handles now marker', () => {
  const startAt = Date.parse('2026-12-04T02:00:00Z');
  const endAt = Date.parse('2026-12-04T07:00:00Z');
  const geo = buildQuotaTrendGeometry({
    cycle: { startAt, endAt, window: '5h' },
    points: [
      { at: startAt, remaining: 1 },
      { at: startAt + (endAt - startAt) * 0.5, remaining: 0.5 },
      { at: endAt, remaining: 0 },
    ],
    timeZone: 'Asia/Shanghai',
    nowMs: startAt + (endAt - startAt) * 0.25,
    width: 600,
    height: 120,
    padL: 40,
    padR: 20,
    padT: 10,
    padB: 20,
  });

  assert.equal(geo.points.length, 3);
  assert.equal(geo.points[0].x, 40);
  assert.equal(geo.points[0].y, 10);
  assert.equal(geo.points[1].x, 310);
  assert.equal(geo.points[1].y, 55);
  assert.equal(geo.points[2].x, 580);
  assert.equal(geo.points[2].y, 100);
  assert.equal(geo.points[1].deltaPct, -50);
  assert.equal(geo.tone, 'red');
  assert.ok(geo.nowX !== null && Math.abs(geo.nowX - 175) < 1e-6);
  assert.equal(geo.ticks.length, 5);
  assert.match(geo.ticks[0].label, /^\d{2}:\d{2}$/);
  assert.match(geo.pathD, /^M 40\.0,10\.0 L 310\.0,55\.0 L 580\.0,100\.0$/);
  assert.equal(geo.forecast, null);
  assert.equal(geo.forecastSegment, null);
});

test('buildQuotaTrendGeometry computes forecast segment for live cycles and skips archived or idle cycles', () => {
  // 1. 实时 5h 周期高速消耗（1 小时消耗 50%，预计 1 小时后提前耗尽）
  const start5h = Date.parse('2026-12-04T00:00:00Z');
  const end5h = start5h + 5 * 3600_000;
  const now5h = start5h + 1 * 3600_000;
  const liveExhaust = buildQuotaTrendGeometry({
    cycle: { startAt: start5h, endAt: end5h, window: '5h', source: 'live', remaining: 0.5, idle: false },
    points: [
      { at: start5h, remaining: 1 },
      { at: now5h, remaining: 0.5 },
    ],
    nowMs: now5h,
    width: 600,
    height: 120,
    padL: 40,
    padR: 20,
    padT: 10,
    padB: 20,
  });

  assert.equal(liveExhaust.forecast?.willExhaust, true);
  assert.ok(liveExhaust.forecastSegment);
  assert.equal(liveExhaust.forecastSegment.willExhaust, true);
  assert.equal(liveExhaust.forecastSegment.endRemaining, 0);
  assert.equal(liveExhaust.forecastSegment.y2, liveExhaust.baseY);
  assert.ok(liveExhaust.forecastSegment.x2 > liveExhaust.forecastSegment.x1);
  assert.ok(liveExhaust.forecastSegment.x2 < liveExhaust.padL + liveExhaust.plotW);
  assert.equal(liveExhaust.forecastSegment.tone, 'red');

  // 2. 实时周周期温和消耗（第 3 天剩 80%，预计结束不会耗尽，延伸到周期终点）
  const startWeek = Date.parse('2026-12-01T00:00:00Z');
  const endWeek = startWeek + 7 * 86400_000;
  const nowWeek = startWeek + 3 * 86400_000;
  const liveSteady = buildQuotaTrendGeometry({
    cycle: { startAt: startWeek, endAt: endWeek, window: 'weekly', source: 'live', remaining: 0.8, idle: false },
    points: [
      { at: startWeek, remaining: 1 },
      { at: nowWeek, remaining: 0.8 },
    ],
    nowMs: nowWeek,
    width: 600,
    height: 120,
    padL: 40,
    padR: 20,
    padT: 10,
    padB: 20,
  });

  assert.equal(liveSteady.forecast?.willExhaust, false);
  assert.ok(liveSteady.forecastSegment);
  assert.equal(liveSteady.forecastSegment.willExhaust, false);
  assert.equal(liveSteady.forecastSegment.x2, liveSteady.padL + liveSteady.plotW);
  assert.equal(liveSteady.forecastSegment.endRemaining, liveSteady.forecast?.projectedRemaining);

  // 3. 历史归档与满额空闲周期不应生成预测线段
  const archived = buildQuotaTrendGeometry({
    cycle: { startAt: start5h, endAt: end5h, window: '5h', source: 'recorded', remaining: 0.5, idle: false },
    points: [
      { at: start5h, remaining: 1 },
      { at: now5h, remaining: 0.5 },
    ],
    nowMs: now5h,
  });
  assert.equal(archived.forecast, null);
  assert.equal(archived.forecastSegment, null);

  const idle = buildQuotaTrendGeometry({
    cycle: { startAt: start5h, endAt: end5h, window: '5h', source: 'live', remaining: 1, idle: true },
    points: [{ at: start5h, remaining: 1 }],
    nowMs: now5h,
  });
  assert.equal(idle.forecast, null);
  assert.equal(idle.forecastSegment, null);
});

test('quota trend zoom, pan, nearest-point snap, and zoomed geometry behave accurately', () => {
  const startAt = Date.parse('2026-12-01T00:00:00Z');
  const endAt = startAt + 7 * 86400_000;

  // 1. 接近整期范围（>=99.5%）或无效输入返回 null，超出边界贴边保留跨度
  assert.equal(clampQuotaTrendView(startAt, endAt, startAt, endAt), null);
  assert.deepEqual(clampQuotaTrendView(startAt, endAt, startAt, startAt + 1000 * 60), {
    startAt,
    endAt: startAt + Math.round(7 * 86400_000 * 0.003),
  });

  // 2. 围绕中心锚点缩放后，平移不缩水且贴边限幅
  const zoomed = zoomQuotaTrendView(startAt, endAt, startAt, endAt, 0.5, 0.25);
  assert.ok(zoomed);
  const zoomedSpan = zoomed.endAt - zoomed.startAt;
  assert.ok(Math.abs(zoomedSpan - 7 * 86400_000 * 0.25) < 5000);
  const pannedLeft = panQuotaTrendView(startAt, endAt, zoomed.startAt, zoomed.endAt, -10 * 86400_000);
  assert.ok(pannedLeft);
  assert.equal(pannedLeft.startAt, startAt);
  assert.equal(pannedLeft.endAt - pannedLeft.startAt, zoomedSpan);
  const pannedRight = panQuotaTrendView(startAt, endAt, zoomed.startAt, zoomed.endAt, 10 * 86400_000);
  assert.ok(pannedRight);
  assert.equal(pannedRight.endAt, endAt);
  assert.equal(pannedRight.endAt - pannedRight.startAt, zoomedSpan);

  // 3. 局部视口几何与细化刻度 + 最近点吸附（忽略视口外点）
  const vStart = startAt + 2 * 86400_000;
  const vEnd = vStart + 8 * 3600_000; // 8 小时局部窗口 -> ticks 应显示时分
  const geo = buildQuotaTrendGeometry({
    cycle: { startAt, endAt, window: 'weekly', source: 'live', remaining: 0.4, idle: false },
    points: [
      { at: startAt + 1 * 86400_000, remaining: 0.9 },
      { at: vStart + 2 * 3600_000, remaining: 0.7 },
      { at: vStart + 4 * 3600_000, remaining: 0.5 },
      { at: startAt + 6 * 86400_000, remaining: 0.4 },
    ],
    timeZone: 'Asia/Shanghai',
    nowMs: vStart + 6 * 3600_000,
    viewStartAt: vStart,
    viewEndAt: vEnd,
    width: 640,
    height: 320,
    padL: 40,
    padR: 20,
    padT: 20,
    padB: 20,
  });

  assert.equal(geo.isZoomed, true);
  assert.equal(geo.viewStartAt, vStart);
  assert.equal(geo.viewEndAt, vEnd);
  assert.deepEqual(
    geo.points.map((p) => p.inView),
    [false, true, true, false],
  );
  // 首刻度带 MM/DD HH:mm，后续显示 HH:mm
  assert.match(geo.ticks[0].label, /^\d{2}\/\d{2} \d{2}:\d{2}$/);
  assert.match(geo.ticks[2].label, /^\d{2}:\d{2}$/);
  assert.ok(geo.nowX !== null && geo.nowX > geo.padL && geo.nowX < geo.padL + geo.plotW);
  assert.ok(geo.forecast);

  // 最近点吸附仅命中可见点
  const snapped = findNearestQuotaTrendPoint(geo.points, geo.points[2].x + 5, 40);
  assert.equal(snapped?.at, geo.points[2].at);
  const miss = findNearestQuotaTrendPoint(geo.points, geo.padL + 1, 8);
  assert.equal(miss, null);

  // 4. 点击节点聚焦：周周期围绕目标点展开 16h（靠边贴合），5h 周期展开 1.5h
  const midTarget = startAt + 3 * 86400_000;
  const focusedMid = focusQuotaTrendView(startAt, endAt, midTarget);
  assert.deepEqual(focusedMid, {
    startAt: midTarget - 8 * 3600_000,
    endAt: midTarget + 8 * 3600_000,
  });
  const focusedEdge = focusQuotaTrendView(startAt, endAt, startAt + 60_000);
  assert.deepEqual(focusedEdge, {
    startAt,
    endAt: startAt + 16 * 3600_000,
  });
  const start5h = Date.parse('2026-12-01T10:00:00Z');
  const end5h = start5h + 5 * 3600_000;
  const focused5h = focusQuotaTrendView(start5h, end5h, start5h + 2.5 * 3600_000);
  assert.ok(focused5h);
  assert.equal(focused5h.endAt - focused5h.startAt, 1.5 * 3600_000);
});


