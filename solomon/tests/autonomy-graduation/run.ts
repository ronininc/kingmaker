#!/usr/bin/env tsx
/**
 * AUTONOMY GRADUATION — per-action-CLASS trust ladder (PROPOSE → CONFIRM → AUTO), SAFELY.
 *
 * Proves the graduation runtime layered on the governed execution model:
 *   1. Every class starts at PROPOSE (draft only, nothing auto-executes).
 *   2. A REVERSIBLE read/summarize class graduates to AUTO after N operator-confirmed
 *      successes and then AUTO-EXECUTES a run with no per-run confirm.
 *   3. HARD SAFETY: a money/irreversible/external-write class NEVER graduates and ALWAYS
 *      requires an explicit confirm, even past the threshold.
 *   4. Graduation and auto-execution both write audit records.
 *   5. The operator can view the level per class and RESET it back to PROPOSE.
 *
 * Local store only — a temp file per run, reset for deterministic counts.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/autonomy-graduation/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AutonomyGraduationRuntime,
  computeAutoGraduatable,
  deriveAutonomyLevel,
  REVERSIBLE_READ_SAFETY,
  MONEY_MOVEMENT_SAFETY,
  IRREVERSIBLE_SAFETY,
  EXTERNAL_WRITE_SAFETY,
  REVERSIBLE_MONEY_SAFETY,
  EXTERNAL_SEND_SAFETY,
  REVERSIBLE_EXTERNAL_MONEY_SAFETY,
  AUTO_GRADUATABLE_ACTION_CLASSES,
  NEVER_GRADUATES_ACTION_CLASSES,
  AUTONOMY_GRADUATION_CONTRACT,
} from '../../server/src/runtime/autonomy-graduation-runtime.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

function main(): void {
  const store = join(mkdtempSync(join(tmpdir(), 'autonomy-')), 'store.json');
  const rt = new AutonomyGraduationRuntime(store, 3);
  rt.resetForTests();

  // ── 1) The invariant, in pure form ───────────────────────────────────────────────
  assert.equal(computeAutoGraduatable(REVERSIBLE_READ_SAFETY), true);
  assert.equal(computeAutoGraduatable(MONEY_MOVEMENT_SAFETY), false);
  assert.equal(computeAutoGraduatable(IRREVERSIBLE_SAFETY), false);
  assert.equal(computeAutoGraduatable(EXTERNAL_WRITE_SAFETY), false);
  assert.equal(deriveAutonomyLevel(0, 3, true), 'PROPOSE');
  assert.equal(deriveAutonomyLevel(1, 3, true), 'CONFIRM');
  assert.equal(deriveAutonomyLevel(3, 3, true), 'AUTO');
  assert.equal(deriveAutonomyLevel(99, 3, false), 'CONFIRM', 'unsafe class never derives AUTO');
  ok('AG-01 autoGraduatable and rung are pure functions of safety + confirmed successes');

  // ── 2) Every class starts at PROPOSE ──────────────────────────────────────────────
  const read = rt.ensureClass({ classId: 'read-summarize', safety: REVERSIBLE_READ_SAFETY, label: 'Read & summarize local docs' });
  assert.equal(read.level, 'PROPOSE');
  assert.equal(read.confirmedSuccesses, 0);
  assert.equal(read.autoGraduatable, true);
  const money = rt.ensureClass({ classId: 'money-transfer', safety: MONEY_MOVEMENT_SAFETY, label: 'Move money' });
  assert.equal(money.level, 'PROPOSE');
  assert.equal(money.autoGraduatable, false);
  ok('AG-02 every action class starts at PROPOSE with a zero trust counter');

  // A PROPOSE-level safe class does NOT auto-execute — it requires confirm.
  const firstRun = rt.authorizeRun({ classId: 'read-summarize' });
  assert.equal(firstRun.decision, 'REQUIRE_CONFIRM');
  assert.equal(firstRun.willAutoExecute, false);
  ok('AG-03 a not-yet-graduated safe class requires confirm (nothing auto-executes)');

  // ── 3) A reversible class graduates to AUTO after N confirmed successes ────────────
  const r1 = rt.recordConfirmedSuccess({ classId: 'read-summarize', runSummary: 'summarized q3 notes' });
  assert.equal(r1.graduated, false);
  assert.equal(r1.state.level, 'CONFIRM');
  const r2 = rt.recordConfirmedSuccess({ classId: 'read-summarize' });
  assert.equal(r2.graduated, false);
  assert.equal(r2.state.level, 'CONFIRM');
  const r3 = rt.recordConfirmedSuccess({ classId: 'read-summarize' });
  assert.equal(r3.graduated, true, 'third confirmed success crosses the threshold → GRADUATION');
  assert.equal(r3.state.level, 'AUTO');
  assert.ok(r3.state.graduatedAt, 'graduation is timestamped');
  ok('AG-04 a reversible read/summarize class graduates to AUTO after 3 confirmed successes');

  // ── and then AUTO-EXECUTES with no per-run confirm ────────────────────────────────
  const autoRun = rt.authorizeRun({ classId: 'read-summarize', runSummary: 'auto-summarized inbox' });
  assert.equal(autoRun.decision, 'AUTO_EXECUTE');
  assert.equal(autoRun.willAutoExecute, true);
  assert.equal(autoRun.requiresConfirmation, false);
  assert.equal(autoRun.audit.autoExecuted, true);
  assert.equal(autoRun.audit.operatorConfirmed, false, 'auto-execution truthfully records no per-run confirm');
  ok('AG-05 a graduated class auto-executes a run without a per-run confirm');

  // ── 4) HARD SAFETY: money/irreversible/external-write NEVER graduate ──────────────
  for (let i = 0; i < 10; i += 1) rt.recordConfirmedSuccess({ classId: 'money-transfer' });
  const moneyState = rt.getState('money-transfer');
  assert.ok(moneyState);
  assert.equal(moneyState!.level, 'CONFIRM', 'money class climbs to CONFIRM but NEVER AUTO');
  assert.notEqual(moneyState!.level, 'AUTO');
  // Past the threshold, an unconfirmed run is still refused...
  const moneyRun = rt.authorizeRun({ classId: 'money-transfer' });
  assert.equal(moneyRun.decision, 'REQUIRE_CONFIRM');
  assert.equal(moneyRun.willAutoExecute, false);
  // ...and even with confirm it is a CONFIRM_EXECUTE, never an auto-execution.
  const moneyConfirmed = rt.authorizeRun({ classId: 'money-transfer', operatorConfirmed: true });
  assert.equal(moneyConfirmed.decision, 'CONFIRM_EXECUTE');
  assert.equal(moneyConfirmed.willAutoExecute, false);
  assert.equal(moneyConfirmed.audit.autoExecuted, false);
  ok('AG-06 money class NEVER graduates and always requires confirm, even 10 successes past threshold');

  // Same invariant for irreversible + external-write classes.
  rt.ensureClass({ classId: 'delete-records', safety: IRREVERSIBLE_SAFETY });
  rt.ensureClass({ classId: 'post-external', safety: EXTERNAL_WRITE_SAFETY });
  for (const cid of ['delete-records', 'post-external']) {
    for (let i = 0; i < 5; i += 1) rt.recordConfirmedSuccess({ classId: cid });
    assert.notEqual(rt.level(cid), 'AUTO', `${cid} must never reach AUTO`);
    assert.equal(rt.authorizeRun({ classId: cid }).decision, 'REQUIRE_CONFIRM');
  }
  ok('AG-07 irreversible and external-write classes never auto-graduate either');

  // ── 5) Graduation + auto-execution are audited ────────────────────────────────────
  const trail = rt.auditTrail();
  assert.ok(trail.some((a) => a.kind === 'GRADUATION' && a.classId === 'read-summarize'), 'a GRADUATION record exists');
  assert.ok(trail.some((a) => a.kind === 'AUTO_EXECUTION' && a.classId === 'read-summarize' && a.autoExecuted), 'an AUTO_EXECUTION record exists');
  // No auto-execution audit was ever written for an unsafe class.
  assert.ok(!trail.some((a) => a.kind === 'AUTO_EXECUTION' && ['money-transfer', 'delete-records', 'post-external'].includes(a.classId)), 'no unsafe class ever auto-executed');
  ok('AG-08 graduation and auto-execution write audit records; no unsafe class ever auto-executes');

  // ── 6) Operator can view levels per class and reset ───────────────────────────────
  const listed = rt.list();
  assert.ok(listed.find((c) => c.classId === 'read-summarize')?.level === 'AUTO');
  assert.ok(listed.find((c) => c.classId === 'money-transfer')?.level === 'CONFIRM');
  const afterReset = rt.reset('read-summarize');
  assert.equal(afterReset.level, 'PROPOSE');
  assert.equal(afterReset.confirmedSuccesses, 0);
  assert.equal(afterReset.graduatedAt, null);
  // A reset class no longer auto-executes.
  assert.equal(rt.authorizeRun({ classId: 'read-summarize' }).decision, 'REQUIRE_CONFIRM');
  assert.ok(rt.auditTrail().some((a) => a.kind === 'RESET' && a.classId === 'read-summarize'));
  ok('AG-09 operator can view per-class autonomy and reset a class back to PROPOSE');

  // ── 7) Contract invariants are asserted as data ───────────────────────────────────
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.moneyMovementNeverGraduates, true);
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.irreversibleNeverGraduates, true);
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.externalWriteNeverGraduates, true);
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.neverWeakensExistingGates, true);
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.additionalReversibleClassesCanGraduate, true);
  assert.equal(AUTONOMY_GRADUATION_CONTRACT.anyUnsafeDimensionBlocksGraduation, true);
  ok('AG-10 the autonomy contract encodes the hard safety invariants');

  // ── 8) DEEPER AUTONOMY: the whole catalog of reversible/local classes earns AUTO ──
  // More than one class can graduate now — every entry in the safe catalog is genuinely
  // reversible+local and reaches AUTO after the threshold, then auto-executes.
  assert.ok(AUTO_GRADUATABLE_ACTION_CLASSES.length >= 6, 'the safe catalog broadened beyond a single class');
  const rt2 = new AutonomyGraduationRuntime(join(mkdtempSync(join(tmpdir(), 'autonomy-deep-')), 'store.json'), 3);
  rt2.resetForTests();
  for (const cls of AUTO_GRADUATABLE_ACTION_CLASSES) {
    assert.equal(computeAutoGraduatable(cls.safety), true, `${cls.classId} must be auto-graduatable by construction`);
    const registered = rt2.ensureClass({ classId: cls.classId, safety: cls.safety, label: cls.label });
    assert.equal(registered.level, 'PROPOSE', `${cls.classId} starts at PROPOSE`);
    assert.equal(registered.autoGraduatable, true, `${cls.classId} is marked auto-graduatable`);
    // Nothing auto-executes before the threshold is earned.
    assert.equal(rt2.authorizeRun({ classId: cls.classId }).decision, 'REQUIRE_CONFIRM', `${cls.classId} requires confirm at PROPOSE`);
    let graduatedOn = 0;
    for (let i = 1; i <= 3; i += 1) {
      const rec = rt2.recordConfirmedSuccess({ classId: cls.classId });
      if (rec.graduated) graduatedOn = i;
    }
    assert.equal(graduatedOn, 3, `${cls.classId} graduates exactly on the 3rd confirmed success`);
    assert.equal(rt2.level(cls.classId), 'AUTO', `${cls.classId} reaches AUTO`);
    const auto = rt2.authorizeRun({ classId: cls.classId, runSummary: `auto ${cls.classId}` });
    assert.equal(auto.decision, 'AUTO_EXECUTE', `${cls.classId} auto-executes once graduated`);
    assert.equal(auto.willAutoExecute, true);
    assert.equal(auto.requiresConfirmation, false);
    assert.equal(auto.audit.autoExecuted, true);
  }
  const graduatedCount = rt2.list().filter((c) => c.level === 'AUTO').length;
  assert.equal(graduatedCount, AUTO_GRADUATABLE_ACTION_CLASSES.length, 'every safe catalog class graduated');
  ok(`AG-11 deeper autonomy: all ${AUTO_GRADUATABLE_ACTION_CLASSES.length} reversible/local classes earn AUTO and auto-execute`);

  // ── 9) HARD GUARDRAIL across EVERY unsafe shape — including reversible+money mixes ─
  // Any single unsafe dimension (money OR irreversible OR external write) blocks AUTO
  // forever, even when combined with reversibility/locality and pushed far past threshold.
  assert.equal(computeAutoGraduatable(REVERSIBLE_MONEY_SAFETY), false, 'reversible+local but money → never');
  assert.equal(computeAutoGraduatable(EXTERNAL_SEND_SAFETY), false, 'irreversible external send → never');
  assert.equal(computeAutoGraduatable(REVERSIBLE_EXTERNAL_MONEY_SAFETY), false, 'reversible but money+external → never');
  const rt3 = new AutonomyGraduationRuntime(join(mkdtempSync(join(tmpdir(), 'autonomy-unsafe-')), 'store.json'), 3);
  rt3.resetForTests();
  for (const cls of NEVER_GRADUATES_ACTION_CLASSES) {
    assert.equal(computeAutoGraduatable(cls.safety), false, `${cls.classId} must fail the guardrail`);
    const registered = rt3.ensureClass({ classId: cls.classId, safety: cls.safety, label: cls.label });
    assert.equal(registered.autoGraduatable, false, `${cls.classId} is not auto-graduatable`);
    // 25 confirmed successes — an order of magnitude past the threshold — still never AUTO.
    for (let i = 0; i < 25; i += 1) rt3.recordConfirmedSuccess({ classId: cls.classId });
    assert.notEqual(rt3.level(cls.classId), 'AUTO', `${cls.classId} must NEVER reach AUTO`);
    assert.equal(rt3.authorizeRun({ classId: cls.classId }).decision, 'REQUIRE_CONFIRM', `${cls.classId} always requires confirm`);
    const confirmed = rt3.authorizeRun({ classId: cls.classId, operatorConfirmed: true });
    assert.equal(confirmed.decision, 'CONFIRM_EXECUTE', `${cls.classId} is CONFIRM_EXECUTE, never AUTO`);
    assert.equal(confirmed.audit.autoExecuted, false, `${cls.classId} never auto-executes`);
  }
  assert.ok(
    !rt3.auditTrail().some((a) => a.kind === 'AUTO_EXECUTION'),
    'not a single unsafe catalog class ever produced an AUTO_EXECUTION record',
  );
  ok(`AG-12 hard guardrail holds for all ${NEVER_GRADUATES_ACTION_CLASSES.length} unsafe shapes (money/irreversible/external), 25 successes past threshold`);

  console.log(`\nAUTONOMY_GRADUATION_TESTS PASS (${passed} checks)`);
}

main();
