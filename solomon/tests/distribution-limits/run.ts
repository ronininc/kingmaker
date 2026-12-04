#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-distribution-limits-');

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { listDistributionDeploymentValidations, listDistributionUsageEvents } = await import('../../server/src/storage/distribution.js');
  assert.ok(Array.isArray(listDistributionUsageEvents(Number.NaN)));
  assert.ok(Array.isArray(listDistributionUsageEvents(Number.POSITIVE_INFINITY)));
  assert.ok(Array.isArray(listDistributionDeploymentValidations(1.9)));
  console.log('distribution list limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
