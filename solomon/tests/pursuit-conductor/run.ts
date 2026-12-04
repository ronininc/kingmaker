import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the "one orchestra, one doctrine" conductor: every task flows through ONE governed loop —
// frame the win condition → enforce the gate (money never auto) → play the decomposed hops through an
// INJECTED engine runner → measure → learn (a BUILDABLE/verifiable win records + updates confidence; an
// ADVERSARIAL/open one DEFERS, never faking a win from "the steps ran").
async function main() {
  initMetaGovernanceTestRuntime('pursuit-conductor-'); // isolate the learning ledger
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { conductPursuit } = await import(join(root, 'server/src/runtime/pursuit-conductor.ts'));
  const okRunner = async () => ({ ok: true, detail: 'engine produced its part' });
  const failRunner = async () => ({ ok: false, detail: 'engine failed' });

  // ── 1. No runner → a safe governed PLAN: framed + gated, nothing executes, nothing learns ──
  const planned = await conductPursuit('build my CRM a booking page');
  assert.equal(planned.phase, 'PLANNED');
  assert.equal(planned.results.length, 0, 'no engine ran');
  assert.equal(planned.won, null);
  console.log('PASS with no runner the conductor plans + gates but runs no engine (safe preview)');

  // ── 2. A BUILDABLE goal with a working runner → EXECUTED, won=true, recorded (verifiable = provable) ──
  const built = await conductPursuit('build my CRM a booking page', { runEngine: okRunner });
  assert.equal(built.phase, 'EXECUTED');
  assert.equal(built.won, true, 'a verifiable win is proven by execution');
  assert.ok(built.results.length >= 1 && built.results.every((r: any) => r.ok), 'every hop played');
  assert.ok(built.confidenceAfter <= built.plan.winCondition.confidenceCeiling, 'confidence never exceeds the ceiling');
  console.log('PASS a BUILDABLE goal executes through the engines, wins, and learns (capped)');

  // ── 3. A BUILDABLE goal whose engines fail → FAILED, won=false (honest, no fake pass) ──
  const failed = await conductPursuit('build my CRM a booking page', { runEngine: failRunner });
  assert.ok(failed.phase === 'FAILED' || failed.phase === 'PARTIAL');
  assert.equal(failed.won, false, 'a failed build is not a win');
  console.log('PASS a failed build is FAILED/not-won — never faked into success');

  // ── 4. An ADVERSARIAL goal that executes → outcome DEFERRED, never assumed from "the steps ran" ──
  const adv = await conductPursuit('win the chess game against the computer', { runEngine: okRunner });
  assert.equal(adv.phase, 'EXECUTED', 'the moves ran');
  assert.equal(adv.won, null, 'winning an OPEN game is measured later — not assumed from execution');
  assert.equal(adv.confidenceAfter, adv.confidenceBefore, 'no learning recorded for a deferred outcome');
  console.log('PASS an adversarial goal executes but DEFERS the win — no fake victory');

  // ── 5. A money goal HALTS at the gate before any engine runs ──
  const money = await conductPursuit('make trades on my Webull for profit', { runEngine: okRunner });
  assert.equal(money.phase, 'AWAITING_CONFIRM', 'money is never auto');
  assert.equal(money.results.length, 0, 'NO engine ran before the yes');
  assert.equal(money.plan.gate, 'MONEY_NEVER_AUTO');
  console.log('PASS a money goal halts at the gate — nothing runs before an explicit yes');

  console.log('\nALL PASS — one orchestra: frame -> gate -> play the hops -> measure -> learn (buildable) / defer (adversarial)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
