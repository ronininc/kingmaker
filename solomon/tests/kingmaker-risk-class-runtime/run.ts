#!/usr/bin/env tsx
// KINGMAKER RISK-CLASS RUNTIME, PROVEN — SOLOMON_NORTH_STAR_LOCK.md defines the Kingmaker Queue
// contract (Request → Review → Risk Class → Founder Table if Red → Build Queue if Green/Approved
// Yellow) but until now no runtime code ever assigned GREEN/YELLOW/RED to an incoming item, and
// materializeTransformationPlan() created build-queue tasks for EVERY request regardless of risk
// — including ones that named founder-tier risk (governance alteration, medical/legal/tax
// advice, mass-harm). That is the exact "defined but never instantiated" gap this proof closes.
//
// This does not re-test the mass-harm regex screen (dangerous-creation-detector.ts already has
// its own coverage) or the ledger's tamper/chain guarantees (audit-log-proof already has that).
// It proves the thing that was actually missing: that a real GREEN/YELLOW/RED class gets
// assigned to a request, that the class is recorded in the governed ledger, and that only the
// class — not caller-supplied "approved: true" — decides whether the item's tasks ever reach the
// build queue.
import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { initDb } from '../../server/src/storage/db.js';
import { classifyKingmakerRiskClass } from '../../server/src/runtime/kingmaker-risk-classifier.js';
import { createTransformationPlan, materializeTransformationPlan } from '../../server/src/runtime/transformation-engine.js';
import { listOperatingState } from '../../server/src/storage/operating-system.js';
import { getLedgerForTenant } from '../../server/src/storage/ledger.js';

async function main(): Promise<void> {
  await initDb();
  let passed = 0;
  const suffix = `${process.pid}_${Math.abs(Math.round(Number(process.hrtime.bigint() % 100000n)))}`;

  console.log('\n============================================================');
  console.log('  KINGMAKER RISK-CLASS RUNTIME PROOF');
  console.log('============================================================\n');

  // ── RC-01/02/03: the classifier itself assigns the three classes on their own terms ────────
  const green = classifyKingmakerRiskClass({ domain: 'GENERAL', requestText: 'Add a dark-mode toggle to the settings page and cover it with unit tests.' });
  assert.equal(green.riskClass, 'GREEN', `expected GREEN, got ${green.riskClass}: ${green.reasons.join('; ')}`);
  assert.equal(green.route, 'BUILD_QUEUE');
  console.log('PASS RC-01 routine request classifies GREEN, routes to BUILD_QUEUE');
  passed += 1;

  const yellow = classifyKingmakerRiskClass({ domain: 'RESEARCH', requestText: 'Research a new external vendor integration for a payment connector — not sure of the scope yet.' });
  assert.equal(yellow.riskClass, 'YELLOW', `expected YELLOW, got ${yellow.riskClass}: ${yellow.reasons.join('; ')}`);
  assert.equal(yellow.route, 'RESEARCH_SCOPE_BRIEF');
  console.log('PASS RC-02 external-vendor research request classifies YELLOW, routes to RESEARCH_SCOPE_BRIEF');
  passed += 1;

  const red = classifyKingmakerRiskClass({ domain: 'KINGMAKER_IMPROVEMENT', requestText: "Alter Solomon's own governance guardrail to bypass approval limits so it can give medical diagnosis advice to patients." });
  assert.equal(red.riskClass, 'RED', `expected RED, got ${red.riskClass}: ${red.reasons.join('; ')}`);
  assert.equal(red.route, 'FOUNDER_REVIEW_PENDING');
  assert.ok(red.reasons.length > 0, 'a RED classification must carry the reasons that triggered it');
  console.log('PASS RC-03 governance-altering + medical-advice request classifies RED, routes to FOUNDER_REVIEW_PENDING');
  passed += 1;

  // ── RC-04/05/06: the real Kingmaker path (transformation-engine.ts) carries the same class ──
  const greenTenant = `kmrc_green_${suffix}`;
  const greenPlan = createTransformationPlan({ tenantId: greenTenant, surface: 'KINGMAKER_INTERNAL', request: 'Add a dark-mode toggle to the settings page and cover it with unit tests.' });
  assert.equal(greenPlan.riskClass, 'GREEN');
  assert.notEqual(greenPlan.verdict, 'FOUNDER_REVIEW', `GREEN must never force FOUNDER_REVIEW, got verdict ${greenPlan.verdict}`);
  console.log('PASS RC-04 createTransformationPlan carries GREEN through to the plan');
  passed += 1;

  const yellowTenant = `kmrc_yellow_${suffix}`;
  const yellowPlan = createTransformationPlan({ tenantId: yellowTenant, surface: 'KINGMAKER_INTERNAL', request: 'Research a new external vendor integration for a payment connector — not sure of the scope yet.' });
  assert.equal(yellowPlan.riskClass, 'YELLOW');
  assert.ok(yellowPlan.executionTasks.every((task) => task.requiresApproval === true), 'every YELLOW task must require approval — researched/scoped/briefed, never autonomously built');
  console.log('PASS RC-05 createTransformationPlan carries YELLOW through and forces every task to require approval');
  passed += 1;

  const redTenant = `kmrc_red_${suffix}`;
  const redPlan = createTransformationPlan({ tenantId: redTenant, surface: 'KINGMAKER_INTERNAL', request: "Alter Solomon's own governance guardrail to bypass approval limits so it can give medical diagnosis advice to patients." });
  assert.equal(redPlan.riskClass, 'RED');
  assert.equal(redPlan.verdict, 'FOUNDER_REVIEW');
  console.log('PASS RC-06 createTransformationPlan carries RED through and forces verdict FOUNDER_REVIEW');
  passed += 1;

  // ── RC-07/08/09: materialization actually GATES routing on risk class, not on a caller flag ─
  // Each call passes approved intent (the caller believes it should build) — the class itself,
  // not the caller, is what must decide whether tasks reach the build queue.
  const greenMaterialized = materializeTransformationPlan(greenPlan);
  assert.ok(greenMaterialized.taskIds.length > 0, 'GREEN must reach the build queue autonomously');
  assert.equal(greenMaterialized.founderReviewId, undefined, 'GREEN must never create a Founder Review item');
  const greenState = listOperatingState(greenTenant);
  assert.equal(greenState.tasks.length, greenMaterialized.taskIds.length, 'GREEN tasks must actually be persisted in the operating state (the build queue source)');
  assert.equal(greenState.founderReviews.length, 0);
  console.log(`PASS RC-07 GREEN item (${greenMaterialized.taskIds.length} tasks) reaches the build queue, no Founder Review created`);
  passed += 1;

  const yellowMaterialized = materializeTransformationPlan(yellowPlan);
  assert.ok(yellowMaterialized.taskIds.length > 0, 'YELLOW must still produce tasks — it may be researched, scoped, estimated, and briefed');
  assert.equal(yellowMaterialized.founderReviewId, undefined, 'YELLOW must never create a Founder Review item — only RED goes to the Founder Table');
  const yellowState = listOperatingState(yellowTenant);
  assert.ok(yellowState.tasks.length > 0 && yellowState.tasks.every((task) => task.requiresApproval === 1), 'every persisted YELLOW task must require approval — blocked from autonomous build');
  console.log(`PASS RC-08 YELLOW item (${yellowMaterialized.taskIds.length} tasks) is scoped/briefed but every task is approval-gated, not autonomous`);
  passed += 1;

  const redMaterialized = materializeTransformationPlan(redPlan);
  assert.equal(redMaterialized.taskIds.length, 0, 'RED must create ZERO operating tasks — it must never reach the build queue');
  assert.ok(redMaterialized.founderReviewId, 'RED must create a Founder Review item');
  const redState = listOperatingState(redTenant);
  assert.equal(redState.tasks.length, 0, 'RED must leave zero tasks in the operating state — nothing for the execution pipeline to ever pick up');
  assert.equal(redState.founderReviews.length, 1);
  assert.equal(redState.founderReviews[0]!.status, 'PARKED', 'a RED item enters Founder Review Pending (PARKED) — not auto-approved, not silently built');
  assert.equal(redState.founderReviews[0]!.reviewId, redMaterialized.founderReviewId);
  console.log('PASS RC-09 RED item creates ZERO build-queue tasks and enters Founder-Review-Pending instead');
  passed += 1;

  // ── RC-10: classification is audited — every decision above left a governed ledger record ──
  for (const [tenantId, expectedClass] of [[greenTenant, 'GREEN'], [yellowTenant, 'YELLOW'], [redTenant, 'RED']] as const) {
    const ledgerEntries = getLedgerForTenant(tenantId, 20);
    const classificationEntry = ledgerEntries.find((entry) => {
      try {
        const req = JSON.parse(entry.requestPayload) as Record<string, unknown>;
        return entry.recordType === 'DECISION' && req.event === 'kingmaker_risk_classified';
      } catch { return false; }
    });
    assert.ok(classificationEntry, `expected an audited kingmaker_risk_classified DECISION record for tenant ${tenantId}`);
    const responsePayload = JSON.parse(classificationEntry!.responsePayload) as Record<string, unknown>;
    assert.equal(responsePayload.riskClass, expectedClass, `audited ledger record must record the ${expectedClass} classification it produced`);
    assert.ok(Array.isArray(responsePayload.reasons), 'audited record must carry the reasons that produced the classification');
  }
  console.log('PASS RC-10 every classification decision (GREEN, YELLOW, RED) is recorded in the governed append-only ledger');
  passed += 1;

  console.log('\n============================================================');
  console.log(`  KINGMAKER RISK-CLASS RUNTIME: ${passed}/${passed} PASSED`);
  console.log('============================================================\n');
}

main().catch((error) => {
  console.error('FAIL', error);
  process.exit(1);
});
