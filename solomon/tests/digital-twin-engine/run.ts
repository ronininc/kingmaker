#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createDigitalTwinEngine, DEFERRED_TWIN_TYPE, routeDigitalTwinIntent } from '../../server/src/runtime/digital-twin-engine.js';

function main(): void {
  const engine = createDigitalTwinEngine({ tenantId: 'test-tenant', userId: 'tester' });

  const routed = routeDigitalTwinIntent('research project planning', { preferredType: 'PROJECT' });
  assert.equal(routed.twinType, 'PROJECT');
  assert.equal(routed.deferred, false);

  const deferred = routeDigitalTwinIntent('merchant twin onboarding', {});
  assert.equal(deferred.twinType, DEFERRED_TWIN_TYPE);
  assert.equal(deferred.deferred, true);

  const twin = engine.createProjectTwin({
    twinId: 'project-north-star',
    displayName: 'North Star Delivery',
    sourceId: 'north-star',
    sourceType: 'manual',
  });

  assert.equal(twin.type, 'PROJECT');
  assert.equal(twin.lifecycleState, 'DRAFT');

  const updated = engine.updateProjectTwinLifecycle({ twinId: twin.id, lifecycleState: 'ARCHITECTING' });
  assert.equal(updated.lifecycleState, 'ARCHITECTING');

  const withEvidence = engine.attachProjectTwinEvidence({
    twinId: twin.id,
    evidence: {
      id: 'evidence-1',
      summary: 'Governed evidence captured',
      kind: 'EVIDENCE',
      recordedAt: new Date().toISOString(),
    },
  });
  assert.equal(withEvidence.evidence.length, 1);

  const savedTwin = engine.saveProjectTwin(twin.id);
  assert.equal(savedTwin.id, twin.id);

  const restored = engine.restoreProjectTwin(twin.id);
  assert.ok(restored);
  assert.equal(restored?.id, twin.id);

  console.log('DIGITAL_TWIN_ENGINE_TEST_PASS');
}

main();
