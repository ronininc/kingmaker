#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createDigitalTwinProjectRecord, routeDigitalTwinIntent, routeDigitalTwinProjectCommand, attachDigitalTwinProjectEvidence, attachDigitalTwinProjectScreenshotMetadata, exportDigitalTwinProjectSummary, restoreDigitalTwinProjectRecord } from '../../server/src/runtime/digital-twin-engine.js';

function main(): void {
  const twin = createDigitalTwinProjectRecord({
    tenantId: 'integration-tenant',
    userId: 'integrator',
    twinId: 'proj-integration',
    displayName: 'Integration Project',
    sourceId: 'integration',
    sourceType: 'manual',
    lifecycleState: 'PLANNING',
  });

  const routed = routeDigitalTwinIntent('begin project north star', { preferredType: 'PROJECT' });
  assert.equal(routed.twinType, 'PROJECT');
  assert.equal(routed.deferred, false);

  const command = routeDigitalTwinProjectCommand('begin project north star');
  assert.equal(command.recognized, true);
  assert.equal(command.operation, 'CREATE');

  attachDigitalTwinProjectEvidence({
    tenantId: 'integration-tenant',
    userId: 'integrator',
    twinId: twin.id,
    evidence: { id: 'evidence-1', summary: 'Governed evidence', kind: 'EVIDENCE', recordedAt: new Date().toISOString() },
  });
  attachDigitalTwinProjectScreenshotMetadata({
    tenantId: 'integration-tenant',
    userId: 'integrator',
    twinId: twin.id,
    screenshot: { id: 'screenshot-1', source: 'https://example.com', status: 'CAPTURED', previewUrl: '/evidence/1.png' },
  });

  const restored = restoreDigitalTwinProjectRecord({ tenantId: 'integration-tenant', userId: 'integrator', twinId: twin.id });
  assert.ok(restored);
  assert.equal(restored?.lifecycleState, 'PLANNING');
  assert.equal(restored?.evidence.length, 1);
  assert.equal(restored?.screenshotMetadata.length, 1);

  const exported = exportDigitalTwinProjectSummary({ tenantId: 'integration-tenant', userId: 'integrator', twinId: twin.id });
  assert.ok(exported);
  assert.equal(exported?.evidenceCount, 1);
  assert.equal(exported?.screenshotCount, 1);

  console.log('DIGITAL_TWIN_INTEGRATION_TEST_PASS');
}

main();
