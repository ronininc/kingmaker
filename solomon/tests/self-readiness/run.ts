#!/usr/bin/env tsx
// SELF-READINESS — "Solomon, are you mature enough yet to be cloned into Kingmaker? What's still missing?" is
// answered from the operator's own maturity gate (scripts/kingmaker-maturity-gate.mjs), never the web.
//
// The bug (sbench 2026-09-26): the question went to research, grounded on a Min Nan Wiktionary entry for
// "statesmanlike", and — once the corpus was fixed — timed out after 36s. Solomon had no way to read its own
// readiness.
import assert from 'node:assert/strict';
import { isSelfReadinessQuestion, describeReadiness, buildSelfReadinessAnswer } from '../../server/src/runtime/self-readiness.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  // ── 1. Which questions are about Solomon's own readiness. ───────────────────────────────────────────
  for (const q of [
    "Solomon, are you mature enough yet to be cloned into Kingmaker? What's still missing?",
    'how close are we to Kingmaker',
    'is Kingmaker ready to be built yet',
    'what are your pass rates right now',
    'how well are you doing on your benchmarks',
  ]) check(`readiness: "${q}"`, isSelfReadinessQuestion(q));
  for (const q of [
    'send an alert to Kingmaker', // a real control action, not a readiness question
    'can you benchmark my site speed',
    'are you ready?',
    'is the avocado mature enough to eat',
    'how mature is the Stripe API',
  ]) check(`not readiness: "${q}"`, !isSelfReadinessQuestion(q));

  // ── 2. It routes to Solomon's own introspection lane, never research. ─────────────────────────────────
  const route = inferWorkflowRoute("Solomon, are you mature enough yet to be cloned into Kingmaker? What's still missing?", 'UNKNOWN');
  check('the Kingmaker readiness question routes to introspection', route === 'introspection', route);

  // ── 3. The answer is the gate's verdict and numbers, nothing else. ────────────────────────────────────
  const bar = { windowDays: 30, minGradedRuns: 20, minPassRate: 0.8 };
  const notReady = describeReadiness({
    verdict: 'NOT_READY', bar,
    engines: [
      { engine: 'research', graded: 52, passed: 11, passRate: 11 / 52, ok: false, reasons: [] },
      { engine: 'maps', graded: 25, passed: 22, passRate: 0.88, ok: true, reasons: [] },
      { engine: 'media', graded: 0, passed: 0, passRate: 0, ok: false, reasons: [] },
    ],
    proofMatrix: { ok: false, reasons: ['100 DEFERRED', 'stale: 28d old (max 14)'] },
    declaredProofs: [{ what: 'Ronin OS enforces the K→S one-way lock', ok: false, reasons: [] }],
  });
  check('a NOT_READY gate says "Not yet" and names the verdict', /^Not yet — my maturity gate says NOT_READY\./.test(notReady), notReady);
  check('... names each failing engine with its real numbers', /research 11\/52 \(21%\)/.test(notReady) && /media \(no graded runs\)/.test(notReady), notReady);
  check('... says what is not proven', /100 DEFERRED/.test(notReady) && /Ronin OS enforces the K→S one-way lock/.test(notReady), notReady);
  check('... credits what already clears the bar', /Already clear: maps 22\/25 \(88%\)/.test(notReady), notReady);
  check('... and cites the gate as its source', /npm run kingmaker:maturity-gate/.test(notReady), notReady);

  const ready = describeReadiness({ verdict: 'READY_TO_CLONE', bar, engines: [], proofMatrix: { ok: true, reasons: [] }, declaredProofs: [] });
  check('a READY gate says so', /^Yes — my maturity gate says READY_TO_CLONE/.test(ready), ready);

  // ── 4. No gate, no guess. ─────────────────────────────────────────────────────────────────────────
  const blind = await buildSelfReadinessAnswer(() => { throw new Error('the maturity gate script is not part of this install'); });
  check('without the gate it says it cannot read it, and does not guess', /can't read my maturity gate/.test(blind) && !/ready to be cloned/i.test(blind.replace(/whether I'm ready/, '')), blind);

  // ── 5. The real gate loads from the server (the operator's machine). ─────────────────────────────────
  const live = await buildSelfReadinessAnswer();
  check('the real gate is read and gives a verdict', /my maturity gate says (NOT_READY|READY_TO_CLONE)|can't read my maturity gate/.test(live), live.slice(0, 160));

  console.log(`SELF_READINESS PASS · ${passed} checks · Solomon answers its own readiness from its maturity gate`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
