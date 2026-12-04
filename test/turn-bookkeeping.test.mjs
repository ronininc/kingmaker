// test/turn-bookkeeping.test.mjs — the governed-turn bookkeeping boundary (2026-10-28 hang):
// a turn's awaited memory-palace fold rode the batch-lane voice-window clearance, which waits
// out the full 120 s gate bound under memory pressure — on the turn's critical path. The fix
// (turn-bookkeeping.ts + the bounded await in governed-conversation-service.ts + the /api/embed
// timeout in sovereign-knowledge-base.ts) is proven against the REAL TS modules in a child
// process (no tsc build exists in this tree — the brain-tools-runner pattern, test/helpers/).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('./helpers/turn-bookkeeping-runner.mjs', import.meta.url));
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('turn bookkeeping: a shut voice-window gate cannot hold a turn, and the fold still lands after', () => {
  const r = spawnSync(process.execPath,
    ['--experimental-sqlite', '--experimental-transform-types', runner],
    { encoding: 'utf8', timeout: 300_000 });
  assert.equal(r.status, 0, `runner failed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /BOOKKEEPING PASS bounded/);
  assert.match(r.stdout, /BOOKKEEPING PASS deferred/);
  assert.match(r.stdout, /BOOKKEEPING PASS fast-path/);
  assert.match(r.stdout, /BOOKKEEPING PASS failure/);
  assert.match(r.stdout, /BOOKKEEPING PASS detached-failure/);
  assert.match(r.stdout, /BOOKKEEPING PASS embed-timeout/);
  assert.match(r.stdout, /BOOKKEEPING PASS embed-clearance/);
  assert.match(r.stdout, /BOOKKEEPING PASS log-dedupe/);
  assert.match(r.stdout, /BOOKKEEPING PASS all/);
});

test('turn bookkeeping: the governed turn awaits its palace fold through the budget, and only there', () => {
  const svc = read('../solomon/server/src/runtime/governed-conversation-service.ts');
  assert.match(svc, /withinBookkeepingBudget\(Promise\.all\(extractableSources\.flatMap/,
    'the accepted-source fold is awaited via withinBookkeepingBudget');
  assert.match(svc, /fold\.settled\.then/, 'a detached fold reports its real outcome when it settles');
  assert.doesNotMatch(svc, /await Promise\.all\(extractableSources\.flatMap/,
    'the raw fold promise is never awaited directly on the turn path');
  assert.match(svc, /govTimer\.record\(fold\.completed \? 'palace-fold' : 'palace-fold-deferred', fold\.waitedMs\)/,
    'the fold — and its deferral — is a named phase in the turn timing');
});

test('turn bookkeeping: the embed provider never inherits the gate 120 s default', () => {
  const skb = read('../solomon/server/src/runtime/sovereign-knowledge-base.ts');
  assert.match(skb, /EMBED_CLEARANCE_MAX_WAIT_MS = Number\(process\.env\.SOLOMON_EMBED_CLEARANCE_WAIT_MS \?\? TURN_BOOKKEEPING_BUDGET_MS\)/,
    'the embed clearance bound defaults to the turn bookkeeping budget, env-overridable');
  assert.match(skb, /requireVoiceWindowLoadClearance\(model, \{ lane, caller: 'knowledge-embedding', maxWaitMs \}\)/,
    'the knowledge-embedding clearance call always passes an explicit bound');
  assert.doesNotMatch(skb, /lane === 'batch' \? \{\} : \{ maxWaitMs: 0 \}/,
    'the old shape — batch lane inheriting the 120 s gate default — is gone');
  const gate = read('../solomon/server/src/runtime/voice-window-load-gate.ts');
  assert.match(gate, /DEFER_LOG_WINDOW_MS = 30_000/, 'deferral log lines dedupe over a window');
  assert.match(gate, /__deferralLogStatsForTests/, 'the dedupe accounting has a test seam');
});

test('turn bookkeeping: the batch clearance keeps its 120 s bound for genuine batch callers', () => {
  const gate = read('../solomon/server/src/runtime/voice-window-load-gate.ts');
  assert.match(gate, /DEFAULT_VOICE_WINDOW_WAIT_MS = 120_000/,
    'the gate itself is unchanged — only the turn stopped awaiting it unbounded');
  const skb = read('../solomon/server/src/runtime/sovereign-knowledge-base.ts');
  assert.match(skb, /signal: AbortSignal\.timeout\(EMBED_FETCH_TIMEOUT_MS\)/,
    'the /api/embed fetch carries its timeout');
});
