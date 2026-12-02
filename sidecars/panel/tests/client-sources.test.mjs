import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  UsageLedger,
  classifyClientSource,
  queryClientSourcesBreakdown,
} from '../usage.mjs';

const hash = (s) => createHash('sha256').update(s).digest('hex');

test('classifyClientSource distinguishes App, IDE, CLI, and Remote sources cleanly', () => {
  assert.equal(classifyClientSource('', '', true), 'remote');
  assert.equal(classifyClientSource('desktop', 'default-cli-project'), 'cli');
  assert.equal(classifyClientSource('antigravity-cli', ''), 'cli');
  assert.equal(classifyClientSource('vscode-extension', ''), 'ide');
  assert.equal(classifyClientSource('Antigravity IDE', ''), 'ide');
  assert.equal(classifyClientSource('desktop', ''), 'app');
  assert.equal(classifyClientSource('', ''), 'app');
});

test('queryClientSourcesBreakdown aggregates tokens, conversations, and USD per client source', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-client-src-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const scope = hash('src-user@example.com');
  const ledger = new UsageLedger(dir, { timeZone: 'Asia/Shanghai' });
  const now = Date.parse('2026-12-02T14:00:00+08:00');
  const cidApp = '11111111-1111-4111-8111-111111111111';
  const cidIde = '22222222-2222-4222-8222-222222222222';
  const cidCli = '33333333-3333-4333-8333-333333333333';

  await ledger.ingestRows(scope, cidApp, [
    { id: hash('a1'), at: Date.parse('2026-12-02T10:00:00+08:00'), model: 'Gemini 4 Neon', uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 100_000, partial: false, timeBasis: 'request-start' },
  ]);
  await ledger.ingestRows(scope, cidIde, [
    { id: hash('i1'), at: Date.parse('2026-12-02T11:00:00+08:00'), model: 'Claude Opus 5.5', uncached: 250_000, cacheRead: 0, cacheWrite: 0, output: 50_000, partial: false, timeBasis: 'request-start' },
  ]);
  await ledger.ingestRows(scope, cidCli, [
    { id: hash('c1'), at: Date.parse('2026-12-02T12:00:00+08:00'), model: 'Gemini 3.8 Flash', uncached: 200_000, cacheRead: 0, cacheWrite: 0, output: 0, partial: false, timeBasis: 'request-start' },
  ]);
  await ledger.addManualUsage(scope, {
    projectName: 'gpu-node',
    timestamp: Date.parse('2026-12-02T13:00:00+08:00'),
    model: 'Gemini 4 Neon',
    prompt: 100_000,
    candidates: 0,
    cacheRead: 0,
  });

  const store = {
    rawSummaries: {
      [cidApp]: { summary: 'App session', source: 'desktop', workspaces: [{ workspaceFolderAbsoluteUri: 'file:///E:/Projects/app' }] },
      [cidIde]: { summary: 'IDE session', source: 'ide', workspaces: [{ workspaceFolderAbsoluteUri: 'file:///E:/Projects/ide' }] },
      [cidCli]: { summary: 'CLI session', workspaces: [{ workspaceFolderAbsoluteUri: 'default-cli-project' }] },
    },
  };

  const result = await queryClientSourcesBreakdown({
    ledger,
    store,
    activeScope: scope,
    now,
    input: { scope, range: 'today' },
  });

  assert.equal(result.totalRequests, 4);
  assert.equal(result.totalTokens, 1_700_000);
  assert.equal(result.sources.length, 4);

  const app = result.sources.find((s) => s.key === 'app');
  const ide = result.sources.find((s) => s.key === 'ide');
  const cli = result.sources.find((s) => s.key === 'cli');
  const remote = result.sources.find((s) => s.key === 'remote');

  assert.equal(app?.totalTokens, 1_100_000);
  assert.ok(Math.abs((app?.costUsd ?? 0) - 4.5) < 1e-6);
  assert.equal(ide?.totalTokens, 300_000);
  assert.ok(Math.abs((ide?.costUsd ?? 0) - 2.0) < 1e-6);
  assert.equal(cli?.totalTokens, 200_000);
  assert.equal(remote?.totalTokens, 100_000);
});
