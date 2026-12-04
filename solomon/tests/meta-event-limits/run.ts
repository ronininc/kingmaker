#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-meta-event-limits-');

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { listRecentMetaSystemEvents } = await import('../../server/src/storage/meta-governance.js');
  assert.ok(Array.isArray(listRecentMetaSystemEvents(Number.NaN)));
  assert.ok(Array.isArray(listRecentMetaSystemEvents(Number.POSITIVE_INFINITY)));
  assert.ok(Array.isArray(listRecentMetaSystemEvents(1.9)));
  console.log('meta system event limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
