#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-workflow-engine-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON WORKFLOW ENGINE VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const {
    startDeterministicWorkflow,
    advanceDeterministicWorkflow,
    pauseDeterministicWorkflow,
    resumeDeterministicWorkflow,
    completeDeterministicWorkflow,
  } = await import('../../server/src/runtime/control-plane/workflow-engine.js');

  const workflow = startDeterministicWorkflow({
    tenantId: 'primary',
    workflowType: 'codegen',
    subjectType: 'codegen_request',
    subjectId: 'proj-1',
  });

  const advanced = advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'requirements_extraction',
    status: 'COMPLETED',
    result: { extracted: true },
  });
  harness.check(
    'WF-01 workflows advance deterministically through declared steps',
    advanced.workflow.currentStep === 'requirements_extraction' && advanced.step.status === 'COMPLETED',
    `${advanced.workflow.currentStep}/${advanced.step.status}`,
  );

  const paused = pauseDeterministicWorkflow(workflow.id, { reason: 'awaiting input' });
  const resumed = resumeDeterministicWorkflow(workflow.id);
  harness.check(
    'WF-02 workflows support governed pause and resume',
    paused.status === 'PAUSED' && resumed.status === 'ACTIVE',
    `paused=${paused.status} resumed=${resumed.status}`,
  );

  let invalidBlocked = false;
  try {
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'request_intake',
      status: 'ACTIVE',
    });
  } catch (error) {
    invalidBlocked = `${error}`.includes('FAIL_CLOSED');
  }
  harness.check(
    'WF-03 workflow engine blocks backward or hidden step skipping',
    invalidBlocked,
    'Backward step movement was rejected',
  );

  let skippedStepBlocked = false;
  try {
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'code_generation',
      status: 'ACTIVE',
    });
  } catch (error) {
    skippedStepBlocked = `${error}`.includes('cannot skip');
  }
  harness.check(
    'WF-03B workflow engine rejects undeclared forward jumps',
    skippedStepBlocked,
    'Hidden forward steps cannot be bypassed',
  );

  const completed = completeDeterministicWorkflow(workflow.id, { done: true });
  harness.check(
    'WF-04 workflow completion remains explicit and persisted',
    completed.status === 'COMPLETED',
    completed.status,
  );

  let terminalAdvanceBlocked = false;
  try {
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'contract_selection',
      status: 'ACTIVE',
    });
  } catch (error) {
    terminalAdvanceBlocked = `${error}`.includes('Terminal workflow');
  }
  harness.check(
    'WF-05 completed workflows cannot be silently reactivated',
    terminalAdvanceBlocked,
    'Terminal workflow advancement was rejected',
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
