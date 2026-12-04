// test/helpers/turn-bookkeeping-runner.mjs — the child process test/turn-bookkeeping.test.mjs spawns
// (with --experimental-sqlite --experimental-transform-types). It drives the REAL TS modules —
// voice-window-load-gate.ts, turn-bookkeeping.ts, sovereign-knowledge-base.ts — through the exact
// failure shape of 2026-10-28: memory pressure holds the batch-lane voice-window gate shut, and a
// governed turn's awaited palace fold used to sit in that clearance for the full 120 s default.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createServer } from 'node:http';

register('./ts-js-to-ts-loader.mjs', { parentURL: import.meta.url });
register('./native-stub-loader.mjs', { parentURL: import.meta.url });

// Read at sovereign-knowledge-base module load: shrink the embed fetch bound so the hung-endpoint
// case runs in milliseconds, not at the 15 s production default.
process.env.SOLOMON_EMBED_TIMEOUT_MS = '400';
// Same for the embed provider's batch-lane clearance bound (Case 6): 300 ms here, the turn
// bookkeeping budget (5 s) in production — never the gate's 120 s default.
process.env.SOLOMON_EMBED_CLEARANCE_WAIT_MS = '300';

const root = new URL('../../', import.meta.url);
const gate = await import(new URL('solomon/server/src/runtime/voice-window-load-gate.ts', root));
const { withinBookkeepingBudget, TURN_BOOKKEEPING_BUDGET_MS } = await import(
  new URL('solomon/server/src/runtime/turn-bookkeeping.ts', root));
const skb = await import(new URL('solomon/server/src/runtime/sovereign-knowledge-base.ts', root));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pressure = true;
const setGate = () => gate.__setVoiceWindowLoadGateDepsForTests({
  enabled: () => true,
  inVoiceTurn: () => false,
  voiceWindowOpen: () => false,
  voiceWindowClosesAt: () => 0,
  floorTier: () => true,
  pressure: () => pressure,
  pinnedModels: () => [],
});
setGate();
assert.ok(TURN_BOOKKEEPING_BUDGET_MS > 0 && TURN_BOOKKEEPING_BUDGET_MS <= 10_000,
  `the bookkeeping budget is a small bound, got ${TURN_BOOKKEEPING_BUDGET_MS}`);

// ── Case 1 — THE REGRESSION: gate shut, the turn-side wait is bounded, the fold still lands ──────
// The fold below performs the EXACT clearance sovereign-knowledge-base's batch embedding performs
// (requireVoiceWindowLoadClearance, lane 'batch', no maxWaitMs — the 120 s default). Before the
// fix, the governed turn awaited this promise directly.
let foldLanded = false;
const foldWork = (async () => {
  await gate.requireVoiceWindowLoadClearance('nomic-embed-text', { lane: 'batch', caller: 'knowledge-embedding', pollMs: 20 });
  foldLanded = true;
  return ['proof-1'];
})();
const t0 = Date.now();
const outcome = await withinBookkeepingBudget(foldWork, 300);
const waited = Date.now() - t0;
assert.equal(outcome.completed, false, 'a shut gate must NOT complete inside the bookkeeping budget');
assert.ok(waited < 2_000, `the turn-side wait is bounded (waited ${waited} ms, not the 120 s gate bound)`);
assert.equal(foldLanded, false, 'the fold has not landed yet — the turn proceeded without it');
console.log(`BOOKKEEPING PASS bounded: turn proceeded after ${waited} ms with the gate shut (PRESSURE_SHED)`);

// The pressure clears (the operator stops talking / the episode ends): the DETACHED fold — never
// cancelled — now lands, and its settlement is the truth the turn reports after the fact.
pressure = false;
const settlement = await outcome.settled;
assert.equal(settlement.ok, true, 'the detached fold settles ok once the gate opens');
assert.deepEqual(settlement.value, ['proof-1']);
assert.equal(foldLanded, true, 'the deferred bookkeeping still happened after the response');
console.log('BOOKKEEPING PASS deferred: bookkeeping landed after the response once the gate opened');

// ── Case 2 — gate open: the fold lands inside the budget and the receipt is synchronous ─────────
setGate(); pressure = false;
const fast = await withinBookkeepingBudget((async () => { await sleep(30); return 'folded'; })(), 2_000);
assert.equal(fast.completed, true);
assert.deepEqual(fast.settlement, { ok: true, value: 'folded' });
console.log('BOOKKEEPING PASS fast-path: in-budget work completes with its settlement');

// ── Case 3 — fast failure inside the budget: settlement carries the error, nothing throws ───────
const failed = await withinBookkeepingBudget((async () => { throw new Error('index offline'); })(), 2_000);
assert.equal(failed.completed, true);
assert.equal(failed.settlement.ok, false);
assert.match(String(failed.settlement.error?.message), /index offline/);
console.log('BOOKKEEPING PASS failure: an in-budget failure is a settlement, not a throw');

// ── Case 4 — detached failure AFTER the budget: reported via settled, never unhandled ───────────
pressure = true; setGate();
const lateWork = (async () => {
  await gate.requireVoiceWindowLoadClearance('nomic-embed-text', { lane: 'batch', caller: 'knowledge-embedding', pollMs: 20 });
  throw new Error('vector store gone');
})();
const late = await withinBookkeepingBudget(lateWork, 200);
assert.equal(late.completed, false);
pressure = false;
const lateSettlement = await late.settled;
assert.equal(lateSettlement.ok, false);
assert.match(String(lateSettlement.error?.message), /vector store gone/);
await sleep(50);   // an unhandled rejection would kill the child here; reaching the next line is the proof
console.log('BOOKKEEPING PASS detached-failure: a late failure settles as a value, the process survives');

// ── Case 5 — the /api/embed fetch is bounded: a hung Ollama cannot hold its caller ──────────────
assert.equal(skb.EMBED_FETCH_TIMEOUT_MS, 400, 'the embed bound reads SOLOMON_EMBED_TIMEOUT_MS');
const hangServer = createServer((req, res) => { /* accept and never answer */ });
await new Promise((r) => hangServer.listen(0, '127.0.0.1', r));
const port = hangServer.address().port;
pressure = false; setGate();   // clearance admits at once (background lane, maxWaitMs 0) — the FETCH is what hangs
const provider = skb.createOllamaEmbeddingProvider({ SOLOMON_OLLAMA_URL: `http://127.0.0.1:${port}`, SOLOMON_EMBEDDING_MODEL: 'nomic-embed-text' });
const e0 = Date.now();
let embedError = null;
try { await provider.embed(['hello'], { lane: 'background' }); } catch (e) { embedError = e; }
const embedElapsed = Date.now() - e0;
assert.ok(embedError, 'a hung /api/embed must reject, not hang');
assert.ok(embedElapsed < 5_000, `the embed fetch is bounded (rejected after ${embedElapsed} ms)`);
assert.match(`${embedError?.name ?? ''} ${embedError?.message ?? ''}`, /abort|timeout/i, `the rejection is the timeout: ${embedError}`);
hangServer.closeAllConnections?.();
await new Promise((r) => hangServer.close(r));
console.log(`BOOKKEEPING PASS embed-timeout: hung /api/embed rejected after ${embedElapsed} ms`);

// ── Case 6 — the embed provider's OWN batch wait is bounded (the second 2026-10-28 occurrence) ──
// Case 1 bounded the TURN's await of a fold built on the raw gate clearance. But the fold's
// embedding step itself inherited the gate's 120 s default (batch lane, no maxWaitMs): any chain
// that awaited the embed without the bookkeeping wrapper — the Mac daemon's pre-fix turn did —
// sat in requireVoiceWindowLoadClearance for the full bound. The provider now caps its batch
// wait at EMBED_CLEARANCE_MAX_WAIT_MS and fails with the retryable deferral instead.
assert.equal(skb.EMBED_CLEARANCE_MAX_WAIT_MS, 300, 'the embed clearance bound reads SOLOMON_EMBED_CLEARANCE_WAIT_MS');
pressure = true; setGate();
const c0 = Date.now();
let clearanceError = null;
try { await provider.embed(['hello'], { lane: 'batch' }); } catch (e) { clearanceError = e; }
const clearanceElapsed = Date.now() - c0;
assert.equal(clearanceError?.code, 'VOICE_WINDOW_LOAD_DEFERRED', `a shut gate defers the batch embed, got: ${clearanceError}`);
assert.ok(clearanceElapsed >= 250 && clearanceElapsed < 2_000,
  `the batch embed wait is the embed bound, not the gate's 120 s (waited ${clearanceElapsed} ms)`);
console.log(`BOOKKEEPING PASS embed-clearance: batch embed deferred after ${clearanceElapsed} ms at a shut gate`);

// ── Case 7 — deferral LOG dedupe: thirteen identical deferrals, one log line ────────────────────
// The second occurrence's fold fan-out printed the identical PRESSURE_SHED line 13 times in one
// millisecond. Records are never deduped (recentVoiceWindowLoadDeferrals keeps every deferral for
// diagnostics); log LINES are, per (model, lane, caller, reason) inside the dedupe window.
gate.__resetVoiceWindowLoadGate();
setGate(); pressure = true;
for (let i = 0; i < 13; i += 1) gate.gateVoiceWindowLoad('nomic-embed-text', { lane: 'batch', caller: 'knowledge-embedding' });
let stats = gate.__deferralLogStatsForTests();
assert.deepEqual(stats, { logged: 1, suppressed: 12 }, `13 identical deferrals log once, got ${JSON.stringify(stats)}`);
assert.equal(gate.recentVoiceWindowLoadDeferrals().length, 13, 'every deferral is still recorded — only the log line dedupes');
gate.gateVoiceWindowLoad('nomic-embed-text', { lane: 'batch', caller: 'local-vector-index' });
stats = gate.__deferralLogStatsForTests();
assert.deepEqual(stats, { logged: 2, suppressed: 12 }, 'a different caller is a different key and logs');
console.log('BOOKKEEPING PASS log-dedupe: 13 identical deferrals → 1 log line, 12 suppressed, all 13 recorded');

gate.__resetVoiceWindowLoadGate();
console.log('BOOKKEEPING PASS all');
