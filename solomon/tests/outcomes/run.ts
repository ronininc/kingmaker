#!/usr/bin/env tsx
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { recordOutcome, listOutcomesForDecision, summarizeOutcomes } from '../../server/src/storage/outcomes.js';
import { createOutcomeExpectation, getOutcome } from '../../server/src/runtime/outcome-runtime.js';
import { recordOutcomeWithMeasurement } from '../../server/src/runtime/outcome-recording.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  const tenantId = `outcomes-${Date.now()}`;
  console.log('\n============================================================');
  console.log('  SOLOMON OUTCOME TRACKING SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(tenantId, 'Outcome Tenant', 'standard');

  const decision = await evaluateDecision({
    tenantId,
    userId: 'outcome-user',
    query: 'Should we renew the analytics tool for the support team?',
    framework: 'procurement',
    declaredValue: 9000,
  });

  const first = recordOutcome({
    decisionId: decision.decisionId,
    tenantId,
    status: 'pending',
    summary: 'Waiting for the vendor reply.',
    traceId: 'trace-outcome-1',
    operatorId: 'operator-a',
  });

  check(
    'OUT-01 Outcome records attach to a real decision',
    first.outcome.decisionId === decision.decisionId && first.summary.totalRecords === 1,
    `decision=${first.outcome.decisionId} total=${first.summary.totalRecords}`,
  );

  const second = recordOutcome({
    decisionId: decision.decisionId,
    tenantId,
    status: 'success',
    summary: 'Vendor approved the safer terms.',
    notes: 'Signed after legal review.',
    traceId: 'trace-outcome-2',
    operatorId: 'operator-a',
  });

  const outcomes = listOutcomesForDecision(decision.decisionId, tenantId);
  const summary = summarizeOutcomes(outcomes);

  check(
    'OUT-02 Outcome summary reflects the latest record',
    outcomes.length === 2 && summary.latestStatus === 'success' && summary.totalRecords === 2,
    `latest=${summary.latestStatus} total=${summary.totalRecords}`,
  );

  check(
    'OUT-03 Outcome summaries stay plain and readable',
    typeof summary.statusSummaryPlain === 'string' && summary.statusSummaryPlain.includes('Latest outcome'),
    summary.statusSummaryPlain,
  );

  let rejected = false;
  try {
    recordOutcome({
      decisionId: 'missing-decision',
      tenantId,
      status: 'failure',
      summary: 'This should fail.',
      traceId: 'trace-outcome-3',
    });
  } catch (error) {
    rejected = String(error).includes('FAIL_CLOSED');
  }

  check(
    'OUT-04 Missing decisions fail closed',
    rejected,
    'invalid decisionId was rejected',
  );

  // A caller asserting 'success' against an expectation it plainly missed is the defect these
  // checks exist to stop: the measurement, not the claim, has to decide what gets recorded.
  const missedExpectation = createOutcomeExpectation({
    tenantId,
    executionId: 'exec-outcome-measured-1',
    metricName: 'support_tickets_closed',
    expectedValue: 100,
    successThreshold: 100,
    unit: 'tickets',
    comparison: 'GREATER_OR_EQUAL',
  });

  const contradicted = recordOutcomeWithMeasurement({
    decisionId: decision.decisionId,
    tenantId,
    assertedStatus: 'success',
    summary: 'Operator claims the rollout fully succeeded.',
    traceId: 'trace-outcome-measured-1',
    measurement: { outcomeId: missedExpectation.outcomeId, actualValue: 12 },
  });

  check(
    'OUT-05 A contradicted success assertion cannot be recorded',
    contradicted.outcome.status === 'failure'
      && contradicted.status === 'failure'
      && contradicted.assertedStatus === 'success'
      && contradicted.assertionOverridden === true,
    `asserted=${contradicted.assertedStatus} recorded=${contradicted.outcome.status} overridden=${contradicted.assertionOverridden}`,
  );

  check(
    'OUT-06 Measured records say the status was measured, not supplied',
    contradicted.statusSource === 'MEASURED'
      && contradicted.measurement?.status === 'FAILED'
      && contradicted.measurement?.actualValue === 12
      && contradicted.measurement?.successScore === 12
      && contradicted.statusSourcePlain.includes('support_tickets_closed'),
    `source=${contradicted.statusSource} runtimeStatus=${contradicted.measurement?.status} score=${contradicted.measurement?.successScore}`,
  );

  const persistedMeasurement = getOutcome(missedExpectation.outcomeId);
  check(
    'OUT-07 Measurement is persisted on the expectation record',
    persistedMeasurement.status === 'FAILED'
      && persistedMeasurement.actualValue === 12
      && persistedMeasurement.variance === -88
      && persistedMeasurement.measuredAt !== null,
    `status=${persistedMeasurement.status} actual=${persistedMeasurement.actualValue} variance=${persistedMeasurement.variance}`,
  );

  const metExpectation = createOutcomeExpectation({
    tenantId,
    executionId: 'exec-outcome-measured-2',
    metricName: 'support_tickets_closed',
    expectedValue: 100,
    successThreshold: 100,
    unit: 'tickets',
    comparison: 'GREATER_OR_EQUAL',
  });

  const honest = recordOutcomeWithMeasurement({
    decisionId: decision.decisionId,
    tenantId,
    assertedStatus: 'failure',
    summary: 'Operator understated a rollout that actually hit target.',
    traceId: 'trace-outcome-measured-2',
    measurement: { outcomeId: metExpectation.outcomeId, actualValue: 105 },
  });

  check(
    'OUT-08 Measurement also overrides an understated assertion',
    honest.outcome.status === 'success' && honest.assertedStatus === 'failure' && honest.assertionOverridden === true,
    `asserted=${honest.assertedStatus} recorded=${honest.outcome.status}`,
  );

  const unmeasured = recordOutcomeWithMeasurement({
    decisionId: decision.decisionId,
    tenantId,
    assertedStatus: 'success',
    summary: 'No expectation was registered for this one.',
    traceId: 'trace-outcome-measured-3',
  });

  check(
    'OUT-09 An unmeasured assertion is recorded but labelled unverified',
    unmeasured.outcome.status === 'success'
      && unmeasured.statusSource === 'ASSERTED_UNVERIFIED'
      && unmeasured.measurement === null
      && unmeasured.statusSourcePlain.includes('unverified'),
    `source=${unmeasured.statusSource} plain=${unmeasured.statusSourcePlain}`,
  );

  const otherTenantId = `${tenantId}-other`;
  createTenant(otherTenantId, 'Other Outcome Tenant', 'standard');
  const foreignExpectation = createOutcomeExpectation({
    tenantId: otherTenantId,
    executionId: 'exec-outcome-measured-4',
    metricName: 'support_tickets_closed',
    expectedValue: 100,
    successThreshold: 100,
    comparison: 'GREATER_OR_EQUAL',
  });

  let crossTenantRejected = false;
  try {
    recordOutcomeWithMeasurement({
      decisionId: decision.decisionId,
      tenantId,
      assertedStatus: 'success',
      summary: 'Measuring against another tenant expectation.',
      traceId: 'trace-outcome-measured-4',
      measurement: { outcomeId: foreignExpectation.outcomeId, actualValue: 200 },
    });
  } catch (error) {
    crossTenantRejected = String(error).includes('FAIL_CLOSED');
  }

  check(
    'OUT-10 Measuring another tenant expectation fails closed',
    crossTenantRejected && getOutcome(foreignExpectation.outcomeId).status === 'EXPECTED',
    'cross-tenant measurement was rejected and left the expectation untouched',
  );

  console.log('\n============================================================');
  console.log(`  OUTCOMES: ${results.filter((result) => result.pass).length}/${results.length} PASSED`);
  console.log('============================================================\n');

  if (results.some((result) => !result.pass)) {
    process.exit(1);
  }

  void second;
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
