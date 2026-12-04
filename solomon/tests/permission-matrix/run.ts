#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-permission-matrix-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON PERMISSION MATRIX VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { evaluateCapabilityPermission } = await import('../../server/src/runtime/control-plane/permission-matrix.js');

  const guestCodegen = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'guest',
    capabilityKey: 'codegen.execute',
    role: 'CUSTOMER',
  });
  harness.check(
    'PERM-01 core code generation is available without ROOT lockout',
    guestCodegen.outcome === 'ALLOWED',
    `${guestCodegen.outcome}/${guestCodegen.reasonCode}`,
  );

  const customerNodeInstall = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'customer',
    capabilityKey: 'node.install',
    role: 'CUSTOMER',
  });
  const rootNodeInstall = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'root',
    capabilityKey: 'node.install',
    role: 'ROOT',
  });
  harness.check(
    'PERM-02 protected node-management actions stay ROOT-protected',
    customerNodeInstall.outcome === 'BLOCKED' && rootNodeInstall.outcome === 'ALLOWED',
    `customer=${customerNodeInstall.reasonCode} root=${rootNodeInstall.reasonCode}`,
  );

  const customerDistributedAttach = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'customer',
    capabilityKey: 'distribution.node.attach',
    role: 'CUSTOMER',
  });
  const rootDistributedAttach = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'root',
    capabilityKey: 'distribution.node.attach',
    role: 'ROOT',
  });
  harness.check(
    'PERM-02B distributed node attachment stays ROOT-protected',
    customerDistributedAttach.outcome === 'BLOCKED' && rootDistributedAttach.outcome === 'ALLOWED',
    `customer=${customerDistributedAttach.reasonCode} root=${rootDistributedAttach.reasonCode}`,
  );

  process.env.SOLOMON_RUNTIME_EDITION = 'FABRICATION_ONLY';
  const fabricationEditionCrm = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'operator',
    capabilityKey: 'crm.capture',
    role: 'OPERATOR',
  });
  process.env.SOLOMON_RUNTIME_EDITION = 'PAID_CORE';
  harness.check(
    'PERM-03 edition boundaries are enforced by the capability matrix',
    fabricationEditionCrm.outcome === 'BLOCKED',
    `${fabricationEditionCrm.outcome}/${fabricationEditionCrm.reasonCode}`,
  );

  const workspaceOpen = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'guest',
    capabilityKey: 'workspace.open',
    role: 'CUSTOMER',
  });
  const protectedUpdate = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'guest',
    capabilityKey: 'update.apply',
    role: 'CUSTOMER',
  });
  harness.check(
    'PERM-04 hidden workspace navigation does not bypass protected authority',
    workspaceOpen.outcome === 'ALLOWED' && protectedUpdate.outcome === 'BLOCKED',
    `workspace=${workspaceOpen.reasonCode} update=${protectedUpdate.reasonCode}`,
  );

  const unknownCapability = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'guest',
    capabilityKey: 'future.unregistered.action',
    role: 'CUSTOMER',
  });
  const misspelledProtectedCapability = evaluateCapabilityPermission({
    tenantId: 'primary',
    userId: 'guest',
    capabilityKey: 'udpate.apply',
    role: 'CUSTOMER',
  });
  harness.check(
    'PERM-05 unknown and misspelled capabilities fail closed',
    unknownCapability.outcome === 'BLOCKED'
      && unknownCapability.reasonCode === 'UNKNOWN_CAPABILITY'
      && misspelledProtectedCapability.outcome === 'BLOCKED'
      && misspelledProtectedCapability.reasonCode === 'UNKNOWN_CAPABILITY',
    `unknown=${unknownCapability.reasonCode} typo=${misspelledProtectedCapability.reasonCode}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
