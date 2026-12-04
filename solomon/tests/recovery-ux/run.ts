#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-recovery-ux-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON RECOVERY UX VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const {
    startDeterministicWorkflow,
    pauseDeterministicWorkflow,
    resumeDeterministicWorkflow,
  } = await import('../../server/src/runtime/control-plane/workflow-engine.js');
  const { buildMetaGovernanceStatus } = await import('../../server/src/runtime/control-plane/overview.js');

  const workflow = startDeterministicWorkflow({
    tenantId: 'primary',
    workflowType: 'codegen',
    subjectType: 'codegen_request',
    subjectId: 'proj-recovery',
  });
  pauseDeterministicWorkflow(workflow.id, { reason: 'awaiting operator input' });
  const pausedStatus = buildMetaGovernanceStatus();

  harness.check(
    'RCV-01 paused work surfaces as user-attention recovery state',
    pausedStatus.recoveryAttention.some((item) => item.workflowId === workflow.id),
    JSON.stringify(pausedStatus.recoveryAttention),
  );

  resumeDeterministicWorkflow(workflow.id);
  const resumedStatus = buildMetaGovernanceStatus();
  harness.check(
    'RCV-02 resumed work clears the attention backlog truthfully',
    !resumedStatus.recoveryAttention.some((item) => item.workflowId === workflow.id),
    JSON.stringify(resumedStatus.recoveryAttention),
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
