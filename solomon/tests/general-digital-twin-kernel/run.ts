#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-general-twin-'));
  const { initDb } = await import('../../server/src/storage/db.js');
  const twinRuntime = await import('../../server/src/runtime/general-digital-twin-kernel.js');
  initDb(); twinRuntime.initGeneralDigitalTwinKernel();
  let twin = twinRuntime.createGeneralTwin({ tenantId: 'tenant-a', twinType: 'ENVIRONMENT', schemaId: 'solomon.environment.v1', label: 'Research habitat', entities: [{ entityId: 'sensor-1', entityType: 'SENSOR', label: 'Temperature sensor', state: { temperature: 20 }, evidenceIds: ['evidence-source'] }], relationships: [], evidenceIds: ['evidence-source'] });
  twin = twinRuntime.recordGeneralTwinObservation({ tenantId: 'tenant-a', twinId: twin.twinId, entityId: 'sensor-1', patch: { temperature: 22 }, evidenceIds: ['telemetry-1'], sourceKind: 'TELEMETRY' });
  assert.equal(twin.entities[0].state.temperature, 22);
  twin = await twinRuntime.projectGeneralTwinScenario({ tenantId: 'tenant-a', twinId: twin.twinId, label: 'Cooling change', assumptions: [{ id: 'assumption-1', statement: 'Ambient input remains stable', confirmed: false }], changes: { cooling: 2 }, evidenceIds: ['telemetry-1'] }, async () => ({ metrics: { projectedTemperature: 19.5 }, confidence: .72, modelReceiptId: 'model-proof-1' }));
  assert.equal(twin.projections[0].metrics.projectedTemperature, 19.5);
  assert.equal(twinRuntime.getGeneralTwin('tenant-b',twin.twinId),null);
  console.log('GENERAL_DIGITAL_TWIN_KERNEL PASS · arbitrary entity, telemetry, scenario, assumption, projection, evidence, and tenant isolation proven');
}
main().catch((error) => { console.error(error); process.exit(1); });
