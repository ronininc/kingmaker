import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { initDb } from '../../server/src/storage/db.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { assignRole, initPolicyRuntimeStorage } from '../../server/src/policy/policy-runtime.js';
import { configureConnector, discoverConnectorResources, executeConnectorOperation, initConnectorRuntimeStorage, installReferenceConnectors, listConnectorAudits, listConnectorHealth, listConnectorManifests, listConnectorResources, storeConnectorCredential } from '../../server/src/connectors/connector-runtime.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'connector-runtime-test';
  initDb(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage(); assignRole({ tenantId, userId: 'operator', role: 'Operator' });
  // The OS temp dir, not a hard-coded /tmp: Windows has no D:\tmp (the Windows smoke job died here).
  const sample = join(tmpdir(), 'solomon-connector-reference.txt');
  writeFileSync(sample, 'Connector reference file\nObservation: Twin Cafe has a follow-up task.');

  const manifests = installReferenceConnectors();
  assert.ok(manifests.some((manifest) => manifest.id === 'filesystem'));
  assert.ok(manifests.some((manifest) => manifest.id === 'http_rest'));
  assert.ok(manifests.some((manifest) => manifest.id === 'local_sqlite'));
  assert.ok(listConnectorManifests().every((manifest) => manifest.capabilities.includes('Read')));

  const config = configureConnector({ tenantId, connectorId: 'filesystem', settings: { paths: [sample] }, auth_type: 'None' });
  assert.equal(config.enabled, true);
  storeConnectorCredential({ tenantId, connectorId: 'filesystem', credentialRef: 'local-reference', authType: 'LocalCredentials' });

  const resources = await discoverConnectorResources(tenantId, 'filesystem', sessionId);
  assert.equal(resources.length, 1);
  assert.ok(resources[0].digital_twin_id);
  const twin = getDigitalTwinObject(tenantId, resources[0].digital_twin_id!);
  assert.equal(twin?.metadata.connector_id, 'filesystem');
  assert.ok(twin?.provenance.includes('connector:filesystem'));
  assert.ok(twin?.evidence_anchors.length);
  assert.ok(listConnectorResources(tenantId, 'filesystem').some((resource) => resource.resource_id === resources[0].resource_id));

  const health = listConnectorHealth(tenantId);
  assert.ok(health.some((item) => item.connector_id === 'filesystem' && item.status === 'healthy'));

  const blocked = await executeConnectorOperation({ tenantId, connectorId: 'filesystem', operationId: 'filesystem_execute', resourceId: resources[0].resource_id, sessionId, approvalState: 'pending' });
  assert.equal(blocked.result.status, 'blocked');
  assert.equal(blocked.execution.state, 'blocked');

  // An APPROVED execution on a reference connector still performs no work: no
  // reference connector implements a transport. It previously returned status 'ok'
  // with verified: true, which is indistinguishable from a real completed operation.
  const executed = await executeConnectorOperation({ tenantId, connectorId: 'filesystem', operationId: 'filesystem_execute', resourceId: resources[0].resource_id, sessionId, approvalState: 'approved', parameters: { dry_run: true } });
  assert.equal(executed.result.status, 'demo_no_transport');
  assert.equal(executed.result.performed_work, false);
  assert.equal(executed.result.verified, false);
  assert.equal(executed.execution.state, 'demo_no_transport');
  assert.equal(executed.execution.verification_state, 'NotVerifiedDemoNoTransport');
  assert.ok(executed.audit.duration_ms >= 0);
  // The audit row is what a reviewer reads later, so it carries the truth itself.
  assert.equal(executed.audit.demo, true);
  assert.equal(executed.audit.performed_work, false);
  assert.equal(executed.audit.transport, 'NONE_DEMO_FIXTURE');
  assert.ok(listConnectorAudits(tenantId).length >= 2);

  const events = listWorkspaceEvents(tenantId, sessionId);
  assert.ok(events.some((event) => event.event_type === 'source_discovered' && event.payload.connector_id === 'filesystem'));
  assert.ok(events.some((event) => event.event_type === 'execution_no_work' && event.payload.connector_execution_id === executed.execution.connector_execution_id));
  // Scoped to this execution: the workspace event store is shared across runs, so a
  // blanket "no execution_completed anywhere" would read another run's history.
  assert.ok(
    !events.some((event) => event.event_type === 'execution_completed' && event.payload.connector_execution_id === executed.execution.connector_execution_id),
    'a no-work execution must never emit execution_completed',
  );

  rmSync(sample, { force: true });
  console.log('universal connector runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
