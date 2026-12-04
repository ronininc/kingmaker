#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-state-machine-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON STATE MACHINE VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { transitionDeterministicState, validStateTransitionsFor } = await import('../../server/src/runtime/control-plane/state-machine.js');

  const first = transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'tester',
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: 'codegen-1',
    nextState: 'REQUESTED',
    reason: 'request entered',
  });
  const second = transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'tester',
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: 'codegen-1',
    previousState: 'REQUESTED',
    nextState: 'GOVERNANCE_PASSED',
    reason: 'governance passed',
  });

  harness.check(
    'STM-01 valid deterministic transitions succeed and persist',
    first.nextState === 'REQUESTED' && second.nextState === 'GOVERNANCE_PASSED',
    `${first.previousState}->${first.nextState} | ${second.previousState}->${second.nextState}`,
  );

  const inferred = transitionDeterministicState({
    tenantId: 'primary',
    actorId: 'tester',
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: 'codegen-1',
    nextState: 'REQUIREMENTS_EXTRACTED',
    reason: 'persisted state inferred',
  });
  harness.check(
    'STM-01B omitted previous state is inferred from persisted history',
    inferred.previousState === 'GOVERNANCE_PASSED' && inferred.nextState === 'REQUIREMENTS_EXTRACTED',
    `${inferred.previousState}->${inferred.nextState}`,
  );

  let invalidBlocked = false;
  try {
    transitionDeterministicState({
      tenantId: 'primary',
      actorId: 'tester',
      authorityMode: 'CLIENT',
      stateMachine: 'codegen',
      entityType: 'codegen_request',
      entityId: 'codegen-1',
      previousState: 'REQUESTED',
      nextState: 'GOVERNANCE_PASSED',
      reason: 'forged stale transition',
    });
  } catch (error) {
    invalidBlocked = `${error}`.includes('FAIL_CLOSED');
  }

  harness.check(
    'STM-02 stale or forged previous states fail closed',
    invalidBlocked,
    'Caller could not rewind persisted state',
  );

  const allowed = validStateTransitionsFor('runtime_update', 'VALIDATED');
  harness.check(
    'STM-03 allowed transitions are explicit and queryable',
    allowed.length === 2 && allowed.includes('STAGED') && allowed.includes('BLOCKED'),
    allowed.join(','),
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
