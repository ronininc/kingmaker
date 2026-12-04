import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the AGNOSTIC win-condition engine: one contract frames any task's win condition by TYPE
// (buildable/verifiable vs adversarial/open vs mixed), sets an HONEST confidence ceiling + the right
// gate (money is never auto), reuses the existing decomposer for the plan, and LEARNS from outcomes
// (the ledger tempers confidence toward the real track record, never above the ceiling).
async function main() {
  initMetaGovernanceTestRuntime('win-condition-'); // isolates getSqliteDir() -> the learning ledger
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const wce = await import(join(root, 'server/src/runtime/win-condition-engine.ts'));

  // ── 1. A build is BUILDABLE + verifiable + high ceiling; money never enters ──
  const build = wce.frameWinCondition('build my CRM a booking page');
  assert.equal(build.type, 'BUILDABLE');
  assert.equal(build.verifiable, true);
  assert.equal(build.confidenceCeiling, 0.95);
  assert.equal(build.touchesMoney, false);
  assert.equal(build.gate, 'AUTO');
  console.log('PASS a build is framed BUILDABLE — verifiable, high ceiling, auto');

  // ── 2. An irreversible build stops for confirmation ──
  assert.equal(wce.frameWinCondition('deploy my landing page and go live').gate, 'PROPOSE_CONFIRM');
  console.log('PASS an irreversible step (deploy/go live) gates on confirmation');

  // ── 3. Chess is ADVERSARIAL: capped confidence, verifiable false, no money gate ──
  const chess = wce.frameWinCondition('win the chess game against the computer');
  assert.equal(chess.type, 'ADVERSARIAL');
  assert.equal(chess.verifiable, false);
  assert.equal(chess.confidenceCeiling, 0.55);
  assert.equal(chess.gate, 'AUTO');
  assert.ok(chess.caveat.length > 0, 'an open win condition carries an honest caveat');
  console.log('PASS chess is ADVERSARIAL — capped confidence, honest caveat, no money gate');

  // ── 4. Trading touches money: capped confidence AND money is NEVER auto ──
  const trade = wce.frameWinCondition('make trades on my Webull account for profit');
  assert.equal(trade.type, 'ADVERSARIAL', '"make trades" is adversarial, not a build');
  assert.equal(trade.touchesMoney, true);
  assert.equal(trade.gate, 'MONEY_NEVER_AUTO');
  assert.ok(trade.confidenceCeiling <= 0.55);
  console.log('PASS trading is capped + money is NEVER auto (propose->confirm, paper first)');

  // ── 5. "build a trading bot that makes money" is MIXED: artifact verifiable, outcome not, money gated ──
  const bot = wce.frameWinCondition('build me a trading bot for coinbase that makes money');
  assert.equal(bot.type, 'MIXED');
  assert.equal(bot.verifiable, false, 'the OUTCOME is not verifiable (the artifact is)');
  assert.equal(bot.touchesMoney, true);
  assert.equal(bot.gate, 'MONEY_NEVER_AUTO');
  assert.match(bot.caveat, /artifact itself is fully verifiable/);
  console.log('PASS "build a profitable bot" is MIXED — build provable, profit not, money gated');

  // ── 6. The SAME entrypoint decomposes any goal into the existing engine hops ──
  const plan = wce.planPursuit('research bullish stocks then build me a dashboard');
  assert.ok(plan.hops.length >= 1, 'reuses the decomposer for the orchestra parts');
  assert.equal(plan.winCondition.type, 'MIXED');
  assert.ok(plan.honestConfidence <= plan.winCondition.confidenceCeiling);
  console.log('PASS one agnostic entrypoint frames + decomposes any task (hops: ' + plan.hops.length + ')');

  // ── 7. Learning: the ledger tempers confidence toward the real track record, never above the ceiling ──
  const before = wce.learnedConfidence(build);
  for (let i = 0; i < 8; i++) wce.recordPursuitOutcome('BUILDABLE', true);   // a strong track record
  const afterWins = wce.learnedConfidence(build);
  assert.ok(afterWins >= before && afterWins <= build.confidenceCeiling, 'a good record raises confidence but never above the ceiling');
  for (let i = 0; i < 10; i++) wce.recordPursuitOutcome('ADVERSARIAL', false); // a losing record
  const adv = wce.learnedConfidence(chess);
  assert.ok(adv < chess.confidenceCeiling, 'a losing record pulls adversarial confidence DOWN from the ceiling');
  console.log('PASS confidence learns from outcomes — up on wins, down on losses, capped by the ceiling');

  // ── 8. A render/3D goal attaches the honest fidelity route (render-fidelity orphan now consumed) ──
  const media = wce.planPursuit('build me a photoreal 3D character like that reference image');
  assert.ok(media.renderPlan, 'a render goal carries a fidelity plan');
  assert.equal(media.renderPlan.target, 'PARITY', 'photoreal → parity tier');
  assert.ok(['BLOCKED', 'HANDOFF', 'LOCAL'].includes(media.renderPlan.route), 'the fidelity route is one of the honest options');
  assert.equal(wce.planPursuit('build my CRM a booking page').renderPlan, null, 'a non-render goal has no fidelity plan');
  console.log('PASS a render goal attaches the honest fidelity route (render-fidelity consumed by win-condition)');

  console.log('\nALL PASS — one agnostic win-condition engine: frame -> gate honestly -> decompose -> learn');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
