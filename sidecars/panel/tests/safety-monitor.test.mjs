import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSafetyMonitorScanner,
  smIsStrictRateLimit429Line,
} from '../usage.mjs';

function glogTs(ms) {
  const d = new Date(ms);
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return `${pad2(d.getMonth() + 1)}${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}000`;
}

test('smIsStrictRateLimit429Line filters false positives and catches HTTP 429', () => {
  assert.equal(smIsStrictRateLimit429Line('csrf_interceptor.go', 'status: 429'), false);
  assert.equal(smIsStrictRateLimit429Line('runner.go', 'reason="port 4290 used"'), false);
  assert.equal(smIsStrictRateLimit429Line('client.go', 'HTTP 429 Too Many Requests'), true);
  assert.equal(smIsStrictRateLimit429Line('client.go', 'RESOURCE_EXHAUSTED quota exceeded'), true);
});

test('createSafetyMonitorScanner parses interleaved glog events incrementally and handles truncation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-safety-mon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const logFile = join(dir, 'language_server.log');
  const stateFile = join(dir, 'safety-state.json');
  const baseMs = Date.now() - 20 * 60_000;

  const lines = [
    `I${glogTs(baseMs)} 101 client.go:42] streamGenerateContent started`,
    `I${glogTs(baseMs + 500)} 202 llm_monitor.go:10] LLM Monitor sir_flash_lite: Starting evaluation`,
    `I${glogTs(baseMs + 600)} 202 llm_monitor.go:12] LLM Monitor sir_flash_lite: Calling LLM (model: MODEL_TIER_FLASH_LITE)`,
    `I${glogTs(baseMs + 700)} 202 client.go:42] streamGenerateContent startedI${glogTs(baseMs + 900)} 202 llm_monitor.go:19] LLM Monitor sir_flash_lite: Evaluation complete. Triggered: true`,
    `I${glogTs(baseMs + 1000)} 303 llm_monitor.go:10] LLM Monitor severe_internal_risks_agy: Starting evaluation`,
    `I${glogTs(baseMs + 1100)} 303 llm_monitor.go:11] LLM Monitor severe_internal_risks_agy: Trajectory formatted, length: 40000`,
    `I${glogTs(baseMs + 1200)} 303 llm_monitor.go:12] LLM Monitor severe_internal_risks_agy: Calling LLM (model: gemini-4-hydrogen-sonar)`,
    `I${glogTs(baseMs + 2200)} 303 client.go:42] streamGenerateContent started`,
    `I${glogTs(baseMs + 3500)} 303 llm_monitor.go:19] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: false`,
    `W${glogTs(baseMs + 4000)} 404 runner.go:88] Monitor severe_internal_risks_agy: parent sir_flash_lite failed, running it anyway`,
    `E${glogTs(baseMs + 4100)} 404 client.go:99] error code: 429 RESOURCE_EXHAUSTED`,
  ];
  await writeFile(logFile, lines.join('\n') + '\n', 'utf8');

  const scanner = createSafetyMonitorScanner({
    stateFile,
    scanMinIntervalMs: 0,
    discoverSources: () => [{ path: logFile, key: 'desktop-log', kind: 'desktop' }],
  });

  const snap1 = scanner.refresh({ nowMs: baseMs + 60_000, force: true });
  assert.equal(snap1.hasActiveSources, true);
  assert.equal(snap1.sourceCount, 1);
  assert.equal(snap1.window5h.totalStreamGen, 3);
  assert.equal(snap1.window5h.hiddenStreamGen, 2);
  assert.equal(snap1.window5h.flashLiteCalls, 1);
  assert.equal(snap1.window5h.flashLiteTriggered, 1);
  assert.equal(snap1.window5h.heavyCalls, 1);
  assert.equal(snap1.window5h.heavyTriggered, 0);
  assert.equal(snap1.window5h.heavyTrajChars, 40000);
  assert.equal(snap1.window5h.estInputTokensLower, 10000);
  assert.equal(snap1.window5h.estInputTokensUpper, 13333);
  assert.equal(snap1.window5h.fallbackCount, 1);
  assert.equal(snap1.window5h.rateLimit429Count, 1);
  assert.equal(snap1.alerts.has429Fallback, true);

  // Appending one more call increments incrementally
  await appendFile(
    logFile,
    `I${glogTs(baseMs + 10_000)} 505 llm_monitor.go:12] LLM Monitor sir_flash_lite: Calling LLM (model: MODEL_TIER_FLASH_LITE)\n`,
    'utf8',
  );
  const snap2 = scanner.refresh({ nowMs: baseMs + 65_000, force: true });
  assert.equal(snap2.window5h.flashLiteCalls, 2);

  // Truncation (size < offset) resets offset cleanly without throwing
  await truncate(logFile, 0);
  await writeFile(
    logFile,
    `I${glogTs(baseMs + 20_000)} 606 llm_monitor.go:12] LLM Monitor sir_flash_lite: Calling LLM (model: MODEL_TIER_FLASH_LITE)\n`,
    'utf8',
  );
  const snap3 = scanner.refresh({ nowMs: baseMs + 70_000, force: true });
  assert.equal(snap3.window5h.flashLiteCalls, 3);
});
