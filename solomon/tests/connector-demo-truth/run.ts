import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Type-only: erased at runtime, so it does not load the module before SOLOMON_DATA_DIR is set.
import type { ConnectorAudit, ConnectorHealth, ConnectorManifest, ConnectorResult } from '../../server/src/connectors/connector-model.js';

const tenantId = 'primary';

/**
 * There is not one fetch() in server/src/connectors — every connector there is a
 * reference/demo implementation. This suite pins the contract that makes that
 * visible: a caller must be able to reject a demo result using structured fields
 * alone, without parsing prose, and every persisted trace of it must say the same.
 */
function assertCannotReadAsRealIntegration(result: ConnectorResult, context: string): void {
  assert.notEqual(result.status, 'ok', `${context}: a demo connector must never report status 'ok'`);
  assert.equal(result.demo, true, `${context}: result must declare itself demo`);
  assert.equal(result.performed_work, false, `${context}: nothing was performed`);
  assert.equal(result.transport, 'NONE_DEMO_FIXTURE', `${context}: nothing was transported`);
  assert.equal(result.lane, 'demo', `${context}: result belongs to the demo lane`);
  assert.equal(result.verified, false, `${context}: a no-op verifies nothing`);
  assert.ok(
    typeof result.no_work_reason === 'string' && result.no_work_reason.trim().length > 0,
    `${context}: must state why no work happened`,
  );
  // The evidence reference is frequently the only string a surface renders.
  assert.match(result.evidence_reference, /demo-no-transport|blocked/, `${context}: evidence reference must not read as a completed operation`);
  assert.equal(result.output.performed_work, false, `${context}: the output blob must carry the marker too`);
}

/** Wording that asserts a live session, e.g. the old "repository reachable: true". */
const SESSION_WORD = /\breachable\b|\bconnected\b|\bcontacted\b|\bfetched\b|\bsynced\b|\bsent\b/i;
/** A line that also denies is a disclaimer ("requests issued: 0"), not a claim. */
const DENIAL = /\bno\b|\bnot\b|\bnever\b|\bnone\b|:\s*0\b/i;

function claimsALiveSession(line: string): boolean {
  return SESSION_WORD.test(line) && !DENIAL.test(line);
}

function assertHealthCannotReadAsLive(health: ConnectorHealth, context: string): void {
  assert.notEqual(health.status, 'healthy', `${context}: a demo connector never earns 'healthy'`);
  assert.equal(health.status, 'demo_fixture', `${context}: demo health is its own status`);
  assert.equal(health.lane, 'demo', `${context}: health declares the demo lane`);
  assert.equal(health.transport, 'NONE_DEMO_FIXTURE', `${context}: health declares no transport`);
  // Transport metrics describe a transport. There was none, so they must not be invented.
  assert.equal(health.availability, 0, `${context}: availability of a connector that contacts nothing is 0`);
  assert.equal(health.success_rate, 0, `${context}: success_rate must not be fabricated`);
  assert.equal(health.last_sync, undefined, `${context}: nothing ever synced`);
  assert.equal(health.rate_limit_remaining, undefined, `${context}: there is no API budget to report`);
  assert.equal(health.authentication, 'not_required', `${context}: no credential is read or sent`);
  assert.ok(health.diagnostics.some((line) => /DEMO CONNECTOR/.test(line)), `${context}: diagnostics must lead with the demo banner`);
  // The specific regression this guards: "repository reachable: true" was emitted
  // for a repository that was never contacted.
  for (const line of health.diagnostics) {
    assert.ok(!claimsALiveSession(line), `${context}: diagnostic claims a live session: "${line}"`);
  }
}

function assertManifestDeclaresDemo(manifest: ConnectorManifest): void {
  const id = manifest.id;
  assert.equal(manifest.demo, true, `${id}: manifest must declare demo`);
  assert.equal(manifest.lane, 'demo', `${id}: manifest lane`);
  assert.ok(
    typeof manifest.demo_notice === 'string' && manifest.demo_notice.trim().length > 0,
    `${id}: manifest must carry an operator-facing demo notice`,
  );
  // A listing that renders only the name or only the description must still show it.
  assert.match(`${manifest.name} ${manifest.description}`, /DEMO/, `${id}: name or description must say DEMO`);
}

async function main(): Promise<void> {
  // Isolate the governance DB so this suite never mutates the operator's runtime data.
  process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-connector-demo-truth-'));

  // Imported after the env override because the DB path is resolved at module load.
  const { initDb } = await import('../../server/src/storage/db.js');
  const { initDigitalTwinStorage, getDigitalTwinObject } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage, listWorkspaceEvents } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { assignRole, initPolicyRuntimeStorage } = await import('../../server/src/policy/policy-runtime.js');
  const {
    authenticateConnector, configureConnector, discoverConnectorResources, executeConnectorOperation,
    initConnectorRuntimeStorage, installReferenceConnectors, listConnectorAudits, listConnectorHealth,
  } = await import('../../server/src/connectors/connector-runtime.js');
  const { CONNECTOR_RUNTIME_ADAPTERS } = await import('../../server/src/runtime/connector-orchestration-runtime.js');

  initDb(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage();
  assignRole({ tenantId, userId: 'operator', role: 'Owner' });

  const manifests = installReferenceConnectors();
  const demoManifests = manifests.filter((manifest) => manifest.demo);
  assert.ok(demoManifests.length >= 5, 'every shipped reference connector is a demo implementation');
  for (const manifest of demoManifests) assertManifestDeclaresDemo(manifest);
  console.log('  every reference manifest declares DEMO in structured fields and in its rendered text passed');

  for (const manifest of demoManifests) {
    configureConnector({ tenantId, connectorId: manifest.id, auth_type: 'BearerToken', credential_ref: 'tenant-secret-ref', settings: {} });
  }

  // Read paths: health must not describe a session that never opened. Scoped to the
  // connectors that genuinely have no transport — `filesystem` reads real local files,
  // and calling THAT a fixture would be the same dishonesty in the other direction.
  const noTransportManifests = demoManifests.filter((manifest) => manifest.transport === 'NONE_DEMO_FIXTURE');
  assert.ok(noTransportManifests.length >= 4);
  for (const manifest of noTransportManifests) {
    assertHealthCannotReadAsLive(await authenticateConnector(tenantId, manifest.id), `${manifest.id} authenticate`);
  }
  console.log('  authenticate() on a credentialed demo connector still reports demo_fixture, never healthy passed');

  // The mixed case, pinned so it cannot silently drift either way: filesystem reads
  // are real local I/O, while its execute/rollback remain no-ops.
  const filesystemManifest = demoManifests.find((manifest) => manifest.id === 'filesystem')!;
  assert.equal(filesystemManifest.transport, 'LOCAL_PROCESS', 'filesystem reads are real local I/O');
  assert.match(filesystemManifest.demo_notice!, /execute and rollback are no-ops/i, 'the notice must name which operations do nothing');
  const filesystemHealth = await authenticateConnector(tenantId, 'filesystem');
  assert.equal(filesystemHealth.lane, 'live', 'a real local probe is not a fixture');
  assert.equal(filesystemHealth.transport, 'LOCAL_PROCESS');
  console.log('  filesystem reports its real local reads as live and its no-op writes as demo passed');

  // Write/execute paths: an APPROVED operation on a demo connector performs no work.
  for (const manifest of demoManifests) {
    const executed = await executeConnectorOperation({
      tenantId, userId: 'operator', connectorId: manifest.id,
      operationId: `${manifest.id}_read`, approvalState: 'approved', sessionId: 'connector-demo-truth',
    });
    assertCannotReadAsRealIntegration(executed.result, `${manifest.id} approved execute`);
    assert.notEqual(executed.execution.state, 'completed', `${manifest.id}: execution must not be COMPLETED`);
    assert.notEqual(executed.execution.state, 'verified', `${manifest.id}: execution must not be VERIFIED`);
    // The audit row outlives the result object and is what a reviewer reads.
    const audit: ConnectorAudit = executed.audit;
    assert.equal(audit.demo, true, `${manifest.id}: audit must record demo`);
    assert.equal(audit.performed_work, false, `${manifest.id}: audit must record that no work happened`);
    assert.equal(audit.transport, 'NONE_DEMO_FIXTURE', `${manifest.id}: audit must record no transport`);
    assert.notEqual(audit.result, 'ok', `${manifest.id}: the persisted audit result must not read as success`);
  }
  console.log('  approved execution on every demo connector returns a no-work result and a no-work audit passed');

  // Reload from storage: the persisted audit, not the in-memory object, is the trace.
  const storedAudits = listConnectorAudits(tenantId).filter((audit) => demoManifests.some((manifest) => manifest.id === audit.connector_id));
  assert.ok(storedAudits.length >= demoManifests.length, 'audits persisted for every demo connector');
  for (const audit of storedAudits) {
    assert.equal(audit.demo, true, `${audit.connector_id}: reloaded audit lost the demo marker`);
    assert.equal(audit.performed_work, false, `${audit.connector_id}: reloaded audit lost the no-work marker`);
  }
  console.log('  demo markers survive a round trip through the audit store passed');

  // Fixture resources become DigitalTwinObjects, which are the evidence surface.
  const resources = await discoverConnectorResources(tenantId, 'github_readonly', 'connector-demo-truth');
  assert.ok(resources.length > 0);
  for (const resource of resources) {
    assert.equal(resource.demo, true, `${resource.resource_id}: fixture resource must declare demo`);
    assert.equal(resource.transport, 'NONE_DEMO_FIXTURE');
    assert.equal(resource.metadata.fetched_from_github, false, 'metadata must deny the fetch explicitly');
    const twin = getDigitalTwinObject(tenantId, resource.digital_twin_id!);
    assert.ok(
      twin?.provenance.some((entry) => /demo-fixture:no-transport/.test(entry)),
      `${resource.resource_id}: the twin built from a fixture must carry demo provenance`,
    );
    assert.equal(twin?.metadata.connector_demo, true, 'twin metadata must carry the demo marker');
  }
  console.log('  fixture resources and the twins built from them carry demo provenance passed');

  // A timeline that renders only event types must not show a completed execution.
  const events = listWorkspaceEvents(tenantId, 'connector-demo-truth');
  assert.ok(events.some((event) => event.event_type === 'execution_no_work'), 'a no-work execution emits execution_no_work');
  assert.ok(!events.some((event) => event.event_type === 'execution_completed'), 'no demo path may emit execution_completed');
  console.log('  workspace timeline reports execution_no_work, never execution_completed passed');

  // Health as the UI reads it (from storage, tenant-scoped).
  for (const health of listConnectorHealth(tenantId).filter((item) => noTransportManifests.some((manifest) => manifest.id === item.connector_id))) {
    assertHealthCannotReadAsLive(health, `${health.connector_id} stored health`);
  }
  console.log('  stored connector health cannot read as a live session passed');

  // The listing must separate these from the genuinely credentialed transports in
  // server/src/runtime/connector-transports.ts (Clover/Gmail/Twilio).
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { connectorsRouter } = await import('../../server/src/routes/connectors.js');
  const app = express();
  app.use('/api/connectors', express.json(), connectorsRouter);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/connectors`;
    const body = (await (await fetch(`${base}/manifests`, { headers: { 'x-tenant-id': tenantId } })).json()) as {
      data: { manifests: ConnectorManifest[]; demo_connector_ids: string[]; live_connector_ids: string[]; notice: string | null };
    };
    for (const manifest of demoManifests) {
      assert.ok(body.data.demo_connector_ids.includes(manifest.id), `${manifest.id} must be listed as demo over the wire`);
      assert.ok(!body.data.live_connector_ids.includes(manifest.id), `${manifest.id} must not be listed as live`);
    }
    assert.ok(body.data.notice && /DEMO/.test(body.data.notice), 'the listing must carry a demo notice');
    // No demo connector may share an id with a real credentialed adapter.
    const realAdapterIds = new Set(CONNECTOR_RUNTIME_ADAPTERS.map((adapter) => adapter.adapterId as string));
    for (const id of body.data.demo_connector_ids) {
      assert.ok(!realAdapterIds.has(id), `${id} collides with a real credentialed adapter id`);
    }
    console.log('  /connectors/manifests separates demo ids from the credentialed transport lane passed');
  } finally {
    server.close();
  }

  console.log('connector demo truth validation passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
