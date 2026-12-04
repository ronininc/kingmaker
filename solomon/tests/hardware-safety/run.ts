#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-hardware-safety-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON HARDWARE SAFETY VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { evaluateHardwareSafety } = await import('../../server/src/runtime/control-plane/hardware-safety.js');

  const blocked = evaluateHardwareSafety({
    tenantId: 'primary',
    userId: 'tester',
    deviceClass: 'fabrication_runtime',
    actionType: 'start_job',
    readinessState: 'UNAVAILABLE',
    confirmed: true,
  });
  const confirmRequired = evaluateHardwareSafety({
    tenantId: 'primary',
    userId: 'tester',
    deviceClass: 'fabrication_runtime',
    actionType: 'start_job',
    readinessState: 'READY',
    confirmed: false,
  });
  const allowed = evaluateHardwareSafety({
    tenantId: 'primary',
    userId: 'tester',
    deviceClass: 'fabrication_runtime',
    actionType: 'start_job',
    readinessState: 'READY',
    confirmed: true,
  });

  harness.check(
    'HWS-01 unsafe device commands block from ambiguous or unready states',
    blocked.outcome === 'BLOCKED',
    `${blocked.outcome}/${blocked.reasonPlain}`,
  );
  harness.check(
    'HWS-02 safe actuation still requires explicit confirmation where needed',
    confirmRequired.outcome === 'CONFIRM_REQUIRED',
    `${confirmRequired.outcome}/${confirmRequired.reasonPlain}`,
  );
  harness.check(
    'HWS-03 ready and confirmed hardware actions are allowed',
    allowed.outcome === 'ALLOWED',
    `${allowed.outcome}/${allowed.reasonPlain}`,
  );

  const invalidFields = ['tenantId', 'userId', 'deviceClass', 'actionType'] as const;
  let rejectedIdentifiers = 0;
  for (const field of invalidFields) {
    try {
      evaluateHardwareSafety({
        tenantId: 'primary',
        userId: 'tester',
        deviceClass: 'fabrication_runtime',
        actionType: 'start_job',
        readinessState: 'READY',
        confirmed: true,
        [field]: '   ',
      });
    } catch (error) {
      if (`${error}`.includes(`non-empty ${field}`)) rejectedIdentifiers += 1;
    }
  }
  harness.check(
    'HWS-04 unattributable hardware actions fail before ledger persistence',
    rejectedIdentifiers === invalidFields.length,
    `rejected=${rejectedIdentifiers}/${invalidFields.length}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
