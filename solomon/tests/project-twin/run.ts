#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createDigitalTwinEngine, DEFERRED_TWIN_TYPE, routeDigitalTwinIntent } from '../../server/src/runtime/digital-twin-engine.js';

function main(): void {
  const engine = createDigitalTwinEngine({ tenantId: 'test-tenant', userId: 'tester' });
  const twin = engine.createProjectTwin({
    twinId: 'project-test',
    displayName: 'Project Twin Proof',
    sourceId: 'proof',
    sourceType: 'manual',
  });

  engine.attachProjectTwinEvidence({ twinId: twin.id, evidence: { id: 'evidence-1', summary: 'Evidence', kind: 'EVIDENCE', recordedAt: new Date().toISOString() } });
  engine.attachProjectTwinScreenshotMetadata({ twinId: twin.id, screenshot: { id: 'screenshot-1', source: 'https://example.com', status: 'CAPTURED', previewUrl: '/evidence/1.png' } });
  engine.attachProjectTwinBuildTree({ twinId: twin.id, buildTree: [{ id: 'root', label: 'Root', status: 'PLANNED' }] });
  engine.attachProjectTwinRequirements({ twinId: twin.id, requirements: [{ id: 'req-1', text: 'Document the engine' }] });
  engine.attachProjectTwinArtifacts({ twinId: twin.id, artifacts: [{ id: 'artifact-1', label: 'README', kind: 'DOCUMENT' }] });
  engine.recordProjectTwinActivity({ twinId: twin.id, action: 'created', detail: 'Initial project twin' });
  engine.saveProjectTwin(twin.id);

  const exported = engine.exportProjectTwinSummary(twin.id);
  assert.equal(exported.id, twin.id);
  assert.equal(exported.evidenceCount, 1);
  assert.equal(exported.screenshotCount, 1);
  assert.equal(exported.requirementCount, 1);
  assert.ok(exported.activityCount >= 2);
  assert.equal(exported.lifecycleState, 'DRAFT');

  const restored = engine.restoreProjectTwin(twin.id);
  assert.ok(restored);
  assert.equal(restored?.type, 'PROJECT');

  const reserved = routeDigitalTwinIntent('merchant twin onboarding', {});
  assert.equal(reserved.twinType, DEFERRED_TWIN_TYPE);

  console.log('PROJECT_TWIN_TEST_PASS');
}

main();
