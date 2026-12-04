#!/usr/bin/env tsx
/**
 * AUTONOMY MEASUREMENT — read-only instrumentation for the documented release gates.
 *
 * The doctrine names two prose gates ("99.99% → auto responses, 100% → auto money").
 * This proves the MEASUREMENT scaffolding for them observes the real trust-ladder
 * audit trail WITHOUT ever claiming a gate is earned:
 *   1. It reads the REAL AutonomyGraduationRuntime audit trail + class states.
 *   2. A graduated, reversible class that auto-executed EVERY run shows a measured
 *      observedAutonomyRate of 1.0 — and the instrument STILL reports the gate as
 *      NOT earned and thresholdReportedAsMet:false (measurement ≠ a grant).
 *   3. A money class never auto-executes; moneyAutoExecutionAllowed is always false.
 *   4. The instrument mutates nothing (the audit trail is identical before/after).
 *   5. The disclosure explains why the accuracy gate is not derivable here.
 *
 * Local store only — a temp file per run. Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/autonomy-measurement/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AutonomyGraduationRuntime,
  REVERSIBLE_READ_SAFETY,
  MONEY_MOVEMENT_SAFETY,
} from '../../server/src/runtime/autonomy-graduation-runtime.ts';
import {
  measureAutonomyRate,
  AUTO_RESPONSE_TARGET_RATE,
  AUTO_MONEY_TARGET_RATE,
} from '../../server/src/runtime/autonomy-measurement.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

const rt = new AutonomyGraduationRuntime(join(mkdtempSync(join(tmpdir(), 'autonomy-measure-')), 'store.json'), 3);
rt.resetForTests();

// Reference constants are the documented prose targets, exposed for disclosure only.
assert.equal(AUTO_RESPONSE_TARGET_RATE, 0.9999);
assert.equal(AUTO_MONEY_TARGET_RATE, 1.0);
ok('AM-00 documented release targets are exposed as reference constants');

// ── Drive a reversible class all the way to AUTO, then auto-execute several runs ──
rt.ensureClass({ classId: 'read-summarize', safety: REVERSIBLE_READ_SAFETY, label: 'Read & summarize local docs' });
for (let i = 0; i < 3; i += 1) rt.recordConfirmedSuccess({ classId: 'read-summarize' });
assert.equal(rt.level('read-summarize'), 'AUTO');
const AUTO_RUNS = 5;
for (let i = 0; i < AUTO_RUNS; i += 1) {
  const auth = rt.authorizeRun({ classId: 'read-summarize', runSummary: `auto run ${i}` });
  assert.equal(auth.decision, 'AUTO_EXECUTE');
}

// ── A money class: climb the counter, but it NEVER auto-executes ──────────────────
rt.ensureClass({ classId: 'money-transfer', safety: MONEY_MOVEMENT_SAFETY, label: 'Move money' });
for (let i = 0; i < 10; i += 1) rt.recordConfirmedSuccess({ classId: 'money-transfer' });
const moneyRun = rt.authorizeRun({ classId: 'money-transfer' });
assert.equal(moneyRun.decision, 'REQUIRE_CONFIRM', 'money never auto-executes');

// ── MEASURE ───────────────────────────────────────────────────────────────────────
const auditBefore = JSON.stringify(rt.auditTrail());
const measurement = measureAutonomyRate(rt.auditTrail(), rt.list());
const auditAfter = JSON.stringify(rt.auditTrail());

// 1) It read the real trail.
assert.ok(measurement.totalAuditRecords > 0, 'measured a non-empty real audit trail');
assert.equal(measurement.classes.length, 2, 'measured both registered classes');
ok('AM-01 measures the REAL autonomy audit trail + class states');

// 2) The reversible class auto-executed every decided run → observedAutonomyRate 1.0,
//    yet the gate is STILL not earned and no threshold is reported as met.
const readM = measurement.classes.find((c) => c.classId === 'read-summarize')!;
assert.equal(readM.autoExecutions, AUTO_RUNS);
assert.equal(readM.decidedRuns, AUTO_RUNS);
assert.equal(readM.observedAutonomyRate, 1.0, 'observed autonomy rate is a true 1.0 here');
assert.equal(measurement.gateStatus, 'NOT_EARNED_MEASUREMENT_ONLY', 'gate never earned by the instrument');
assert.equal(measurement.thresholdReportedAsMet as boolean, false, 'no threshold reported as met — even at a measured 1.0');
ok('AM-02 a measured 1.0 autonomy rate is NEVER reported as a met gate');

// 3) Money auto-execution is never allowed, at any layer of the readout.
const moneyM = measurement.classes.find((c) => c.classId === 'money-transfer')!;
assert.equal(moneyM.autoGraduatable, false, 'money class is not graduatable');
assert.equal(moneyM.autoExecutions, 0, 'money class never auto-executed');
assert.equal(moneyM.moneyAutoExecutionAllowed as boolean, false);
assert.equal(measurement.moneyAutoExecutionAllowed as boolean, false, 'money auto-execution never allowed');
ok('AM-03 money auto-execution is never allowed and never observed');

// 4) The instrument is read-only — the audit trail is byte-identical before/after.
assert.equal(auditBefore, auditAfter, 'measurement mutates nothing');
ok('AM-04 measurement is purely read-only — the ladder is untouched');

// 5) It advertises itself as advisory/measurement-only and discloses the accuracy gap.
assert.equal(measurement.advisoryOnly as boolean, true);
assert.equal(measurement.measurementOnly as boolean, true);
assert.match(measurement.disclosure, /MEASUREMENT ONLY/);
assert.match(measurement.disclosure, /never.*reported as met|neither gate is/i);
ok('AM-05 the readout discloses it is measurement-only and never a grant');

console.log(`\nAUTONOMY_MEASUREMENT PASS · ${passed} checks · instruments the 99.99%/100% targets without ever claiming a gate earned`);
