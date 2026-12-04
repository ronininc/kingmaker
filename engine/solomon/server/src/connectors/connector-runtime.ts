import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from '../storage/db.js';
import { createAnchor, createDigitalTwinObject, persistDigitalTwinObject } from '../digital_twin/digital-twin-runtime.js';
import { recordWorkspaceEvent } from '../live_workspace/workspace-stream.js';
import type { Connector, ConnectorAudit, ConnectorConfiguration, ConnectorExecution, ConnectorHealth, ConnectorManifest, ConnectorResource, ConnectorResult } from './connector-model.js';
import { DEMO_NO_TRANSPORT_BANNER, DEMO_NO_TRANSPORT_REASON, connectorId, createConfiguration, now } from './connector-sdk.js';
import { evaluatePolicy, requiredPermissions } from '../policy/policy-runtime.js';
import type { PolicyEvaluation } from '../policy/policy-model.js';
import { referenceConnectors } from './reference-connectors.js';
import { assertTokenOnlyPaymentPayload, PaymentAccountDataBoundaryError } from '../runtime/payment-account-data-boundary.js';
import { assertNoBiometricEgress } from '../runtime/egress-firewall.js';

const registry = new Map<string, Connector>();
let storageInitialized = false;
function json(value: unknown): string { return JSON.stringify(value ?? null); }
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }

export function initConnectorRuntimeStorage(): void {
  if (storageInitialized) return;
  withGovernedMutation({
    tenantId: 'system',
    userId: 'connector-runtime',
    mutationType: 'connector.initialize',
    entityType: 'connector_schema',
    entityId: 'connector-runtime-v1',
    operation: 'connectorRuntime.initialize',
    payload: { schema: 'connector-runtime-v1' },
  }, (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS connector_manifests (id TEXT PRIMARY KEY, manifestJson TEXT NOT NULL, enabled INTEGER NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_configurations (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, configJson TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_resources (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, resourceType TEXT NOT NULL, resourceJson TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_connector_resources_tenant ON connector_resources(tenantId, connectorId, resourceType, updatedAt);
      CREATE TABLE IF NOT EXISTS connector_health (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, healthJson TEXT NOT NULL, checkedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_executions (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, executionJson TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_audits (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, auditJson TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connector_credentials (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, connectorId TEXT NOT NULL, credentialRef TEXT NOT NULL, authType TEXT NOT NULL, encryptedPlaceholder TEXT NOT NULL, updatedAt TEXT NOT NULL);
    `);
  });
  storageInitialized = true;
}

export function ensureConnectorRuntimeStorage(): void {
  if (!storageInitialized && isGovernanceStorageReady()) initConnectorRuntimeStorage();
}

export function registerConnectorRuntime(connector: Connector): ConnectorManifest {
  ensureConnectorRuntimeStorage();
  withGovernedMutation({
    tenantId: 'system',
    userId: 'connector-runtime',
    mutationType: 'connector.register',
    entityType: 'connector_manifest',
    entityId: connector.manifest.id,
    operation: 'connectorRuntime.register',
    payload: { connectorId: connector.manifest.id, version: connector.manifest.version },
  }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO connector_manifests (id, manifestJson, enabled, updatedAt) VALUES (?, ?, ?, ?)`)
      .run(connector.manifest.id, json(connector.manifest), 1, now());
  });
  registry.set(connector.manifest.id, connector);
  return connector.manifest;
}
export function installReferenceConnectors(): ConnectorManifest[] { return referenceConnectors().map(registerConnectorRuntime); }
export function getConnector(id: string): Connector | null { const existing = registry.get(id); if (existing) return existing; installReferenceConnectors(); return registry.get(id) ?? null; }
export function listConnectorManifests(): ConnectorManifest[] { ensureConnectorRuntimeStorage(); if (registry.size === 0) installReferenceConnectors(); const rows = getGovernanceStorage().read('connectorRuntime.listManifests', (database) => database.prepare(`SELECT manifestJson FROM connector_manifests ORDER BY id`).all()) as Array<{ manifestJson: string }>; return rows.map((row) => parse<ConnectorManifest>(row.manifestJson, null as unknown as ConnectorManifest)).filter(Boolean); }
export function configureConnector(input: { tenantId: string; connectorId: string; enabled?: boolean; auth_type?: ConnectorConfiguration['auth_type']; credential_ref?: string; settings?: Record<string, unknown> }): ConnectorConfiguration {
  assertTokenOnlyPaymentPayload({
    tenantId: input.tenantId,
    surface: 'connector-configuration',
    payload: input.settings ?? {},
    actorId: 'connector-runtime',
  });
  ensureConnectorRuntimeStorage();
  const config = createConfiguration({ connector_id: input.connectorId, tenant_id: input.tenantId, enabled: input.enabled, auth_type: input.auth_type, credential_ref: input.credential_ref, settings: input.settings });
  return withGovernedMutation({ tenantId: input.tenantId, userId: 'connector-runtime', mutationType: 'connector.configure', entityType: 'connector_configuration', entityId: `${input.tenantId}:${input.connectorId}`, operation: 'connectorRuntime.configure', payload: { connectorId: input.connectorId, enabled: config.enabled, authType: config.auth_type } }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO connector_configurations (id, tenantId, connectorId, configJson, updatedAt) VALUES (?, ?, ?, ?, ?)`)
      .run(`${input.tenantId}:${input.connectorId}`, input.tenantId, input.connectorId, json(config), config.updated_at);
    return config;
  }).result;
}
export function getConnectorConfiguration(tenantId: string, connectorId: string): ConnectorConfiguration { ensureConnectorRuntimeStorage(); const row = getGovernanceStorage().read('connectorRuntime.getConfiguration', (database) => database.prepare(`SELECT configJson FROM connector_configurations WHERE id = ?`).get(`${tenantId}:${connectorId}`)) as { configJson: string } | undefined; return row ? parse<ConnectorConfiguration>(row.configJson, createConfiguration({ connector_id: connectorId, tenant_id: tenantId })) : createConfiguration({ connector_id: connectorId, tenant_id: tenantId }); }
export function storeConnectorCredential(input: { tenantId: string; connectorId: string; credentialRef: string; authType: ConnectorConfiguration['auth_type'] }): void { ensureConnectorRuntimeStorage(); withGovernedMutation({ tenantId: input.tenantId, userId: 'connector-runtime', mutationType: 'connector.storeCredentialReference', entityType: 'connector_credential_reference', entityId: `${input.tenantId}:${input.connectorId}`, operation: 'connectorRuntime.storeCredentialReference', payload: { connectorId: input.connectorId, authType: input.authType, credentialReferenceStored: true } }, (database) => { database.prepare(`INSERT OR REPLACE INTO connector_credentials (id, tenantId, connectorId, credentialRef, authType, encryptedPlaceholder, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`${input.tenantId}:${input.connectorId}:${input.credentialRef}`, input.tenantId, input.connectorId, input.credentialRef, input.authType, 'tenant-scoped-secret-reference-only', now()); }); }
export async function authenticateConnector(tenantId: string, connectorId: string): Promise<ConnectorHealth> { const connector = getConnector(connectorId); if (!connector) throw new Error(`Connector not registered: ${connectorId}`); const config = getConnectorConfiguration(tenantId, connectorId); const health = await connector.runtime.authenticate(config); persistHealth(tenantId, health); return health; }
function persistHealth(tenantId: string, health: ConnectorHealth): void { ensureConnectorRuntimeStorage(); withGovernedMutation({ tenantId, userId: 'connector-runtime', mutationType: 'connector.recordHealth', entityType: 'connector_health', entityId: `${tenantId}:${health.connector_id}`, operation: 'connectorRuntime.recordHealth', payload: { connectorId: health.connector_id, status: health.status, checkedAt: health.checked_at } }, (database) => { database.prepare(`INSERT OR REPLACE INTO connector_health (id, tenantId, connectorId, healthJson, checkedAt) VALUES (?, ?, ?, ?, ?)`).run(`${tenantId}:${health.connector_id}`, tenantId, health.connector_id, json(health), health.checked_at); }); }
export async function discoverConnectorResources(tenantId: string, connectorId: string, sessionId = 'connector-discovery'): Promise<ConnectorResource[]> {
  const connector = getConnector(connectorId);
  if (!connector) throw new Error(`Connector not registered: ${connectorId}`);
  const config = getConnectorConfiguration(tenantId, connectorId);
  const health = await connector.runtime.health(config);
  persistHealth(tenantId, health);
  const resources = await connector.runtime.discover(config);
  for (const resource of resources) {
    assertTokenOnlyPaymentPayload({
      tenantId,
      surface: 'connector-resource-ingress',
      payload: resource,
      actorId: 'connector-runtime',
    });
  }
  const withTwins = resources.map((resource) => mapResourceToDigitalTwin(tenantId, connector.manifest, resource));
  for (const resource of withTwins) persistConnectorResource(resource);
  const demoCount = withTwins.filter((resource) => resource.demo).length;
  recordWorkspaceEvent({
    tenant_id: tenantId,
    session_id: sessionId,
    event_type: 'source_discovered',
    runtime_stage: 'connector_resource_discovered',
    title: demoCount
      ? `Connector ${connectorId} produced ${withTwins.length} resource(s), ${demoCount} DEMO with no transport`
      : `Connector ${connectorId} discovered ${withTwins.length} resource(s)`,
    detail: demoCount
      ? `${DEMO_NO_TRANSPORT_BANNER}. ${DEMO_NO_TRANSPORT_REASON}`
      : 'Connector resources became DigitalTwinObject inputs for governed runtime use.',
    payload: {
      connector_id: connectorId,
      connector_lane: connector.manifest.lane,
      connector_transport: connector.manifest.transport,
      demo: connector.manifest.demo,
      demo_resource_count: demoCount,
      resource_ids: withTwins.map((resource) => resource.resource_id),
      digital_twin_ids: withTwins.map((resource) => resource.digital_twin_id).filter(Boolean),
      connector_health: health.status,
    },
  });
  return withTwins;
}
function persistConnectorResource(resource: ConnectorResource): void { ensureConnectorRuntimeStorage(); withGovernedMutation({ tenantId: resource.tenant_id, userId: 'connector-runtime', mutationType: 'connector.persistResource', entityType: 'connector_resource', entityId: resource.resource_id, operation: 'connectorRuntime.persistResource', payload: { connectorId: resource.connector_id, resourceType: resource.resource_type, resourceId: resource.resource_id } }, (database) => { database.prepare(`INSERT OR REPLACE INTO connector_resources (id, tenantId, connectorId, resourceType, resourceJson, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`).run(resource.resource_id, resource.tenant_id, resource.connector_id, resource.resource_type, json(resource), resource.updated_at); }); }
export function listConnectorResources(tenantId: string, connectorId?: string): ConnectorResource[] { ensureConnectorRuntimeStorage(); const rows = getGovernanceStorage().read('connectorRuntime.listResources', (database) => connectorId ? database.prepare(`SELECT resourceJson FROM connector_resources WHERE tenantId = ? AND connectorId = ? ORDER BY updatedAt DESC LIMIT 200`).all(tenantId, connectorId) : database.prepare(`SELECT resourceJson FROM connector_resources WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT 200`).all(tenantId)); return (rows as Array<{ resourceJson: string }>).map((row) => parse<ConnectorResource>(row.resourceJson, null as unknown as ConnectorResource)).filter(Boolean); }
export function listConnectorHealth(tenantId: string): ConnectorHealth[] { ensureConnectorRuntimeStorage(); return getGovernanceStorage().read('connectorRuntime.listHealth', (database) => (database.prepare(`SELECT healthJson FROM connector_health WHERE tenantId = ? ORDER BY checkedAt DESC`).all(tenantId) as Array<{ healthJson: string }>).map((row) => parse<ConnectorHealth>(row.healthJson, null as unknown as ConnectorHealth)).filter(Boolean)); }
function mapResourceToDigitalTwin(tenantId: string, manifest: ConnectorManifest, resource: ConnectorResource): ConnectorResource {
  const mapping = manifest.digital_twin_mappings.find((candidate) => candidate.resource_type === resource.resource_type) ?? manifest.digital_twin_mappings[0];
  const content = resource.content ?? `${resource.display_name}\n${resource.source_reference}`;
  // A twin is the surface evidence is rendered from, and it long outlives this call.
  // Demo provenance therefore travels into the twin itself; without it, fixture repo
  // files and fixture email threads become twins indistinguishable from real ones.
  const provenance = [`connector:${manifest.id}`, resource.source_reference, ...(resource.demo ? [`demo-fixture:no-transport:${resource.transport}`] : [])];
  const twin = createDigitalTwinObject({ tenantId, objectType: mapping?.object_type ?? 'document', displayName: resource.display_name, sourceType: mapping?.source_type ?? manifest.id, sourceReference: resource.source_reference, content, provenance, metadata: { connector_id: manifest.id, resource_id: resource.resource_id, connector_resource_type: resource.resource_type, connector_lane: resource.lane, connector_transport: resource.transport, connector_demo: resource.demo, connector_metadata: resource.metadata } });
  const blueprints = Array.isArray(resource.metadata.anchor_blueprints) ? resource.metadata.anchor_blueprints as Array<Record<string, unknown>> : [];
  if (blueprints.length) {
    const anchors = blueprints.map((blueprint) => createAnchor({
      twin_id: twin.twin_id,
      region_type: String(blueprint.region_type ?? 'paragraph') as Parameters<typeof createAnchor>[0]['region_type'],
      text_span: String(blueprint.text_span ?? ''),
      row_index: typeof blueprint.row_index === 'number' ? blueprint.row_index : undefined,
      column_name: typeof blueprint.column_name === 'string' ? blueprint.column_name : undefined,
      heading_path: Array.isArray(blueprint.heading_path) ? blueprint.heading_path.map(String) : undefined,
      code_symbol: typeof blueprint.code_symbol === 'string' ? blueprint.code_symbol : undefined,
      confidence: typeof blueprint.confidence === 'number' ? blueprint.confidence : 0.8,
    }));
    twin.evidence_anchors = anchors;
    twin.semantic_regions = anchors.map((anchor, index) => ({ region_id: `region_${index + 1}`, region_type: anchor.region_type, text: anchor.text_span ?? '', anchor_id: anchor.anchor_id }));
    twin.render_regions = anchors.map((anchor, index) => ({ region_id: `render_${index + 1}`, render_type: mapping?.object_type === 'code_file' ? 'text' : 'markdown', content: anchor.text_span ?? '', anchor_id: anchor.anchor_id }));
  }
  persistDigitalTwinObject(twin);
  return { ...resource, digital_twin_id: twin.twin_id, updated_at: now() };
}
export async function executeConnectorOperation(input: { tenantId: string; userId?: string; connectorId: string; operationId: string; resourceId?: string; executionGraphId?: string; approvalState?: ConnectorExecution['approval_state']; capacityDecision?: string; verificationState?: string; parameters?: Record<string, unknown>; sessionId?: string }): Promise<{ execution: ConnectorExecution; result: ConnectorResult; audit: ConnectorAudit; policy: PolicyEvaluation }> {
  assertTokenOnlyPaymentPayload({
    tenantId: input.tenantId,
    surface: 'connector-operation-input',
    payload: input.parameters ?? {},
    actorId: input.userId ?? 'connector-runtime',
  });
  const connector = getConnector(input.connectorId);
  if (!connector) throw new Error(`Connector not registered: ${input.connectorId}`);
  const policy = evaluatePolicy({
    tenantId: input.tenantId,
    userId: input.userId ?? 'operator',
    connectorId: input.connectorId,
    resourceId: input.resourceId,
    operation: input.operationId,
    requestedPermissions: requiredPermissions(input.operationId),
    executionGraphId: input.executionGraphId,
    approvalState: input.approvalState,
    capacityDecision: input.capacityDecision,
    verificationState: input.verificationState,
    attributes: input.parameters,
  });
  const execution: ConnectorExecution = {
    connector_execution_id: connectorId('connector_execution'),
    connector_id: input.connectorId,
    tenant_id: input.tenantId,
    execution_graph_id: input.executionGraphId,
    resource_id: input.resourceId,
    operation_id: input.operationId,
    parameters: input.parameters ?? {},
    approval_state: input.approvalState ?? 'pending',
    verification_state: 'VerificationPending',
    state: input.approvalState === 'approved' ? 'running' : 'pending_approval',
  };
  const started = Date.now();
  if (policy.decision === 'Deny' || policy.decision === 'Defer' || policy.decision === 'AllowWithApproval' || execution.approval_state !== 'approved') {
    const result: ConnectorResult = {
      connector_execution_id: execution.connector_execution_id,
      status: 'blocked',
      lane: connector.manifest.lane,
      transport: connector.manifest.transport,
      demo: connector.manifest.demo,
      performed_work: false,
      no_work_reason: connector.manifest.demo
        ? `Blocked by policy before execution; this is also a demo connector. ${DEMO_NO_TRANSPORT_REASON}`
        : 'Blocked by policy before execution, so the connector was never invoked.',
      output: { reason: policy.reason, policy_decision: policy.decision, approval_requirements: policy.approval_requirements, demo: connector.manifest.demo, performed_work: false },
      evidence_reference: `connector://${input.connectorId}/blocked/${execution.connector_execution_id}`,
      verified: false,
      timestamp: now(),
    };
    execution.state = 'blocked';
    const audit = persistConnectorExecution(execution, result, started, ['approval required']);
    streamConnectorExecution(input.tenantId, input.sessionId ?? 'connector-execution', execution, result);
    return { execution, result, audit, policy };
  }
  // Biometric backstop at the governed-connector dispatch funnel: every governed connector
  // runs through here, and not all connector runtimes route through executeConnectorTransport
  // (where the merchant lanes are guarded). Scan the outbound parameters before dispatch so a
  // voiceprint can never leave on ANY connector — approving a connector for business ops is
  // not consent to egress a customer's irrevocable biometric.
  assertNoBiometricEgress('rest', execution.parameters, { reason: `connector execution ${input.connectorId}` });
  let result = await connector.runtime.execute(execution);
  try {
    assertTokenOnlyPaymentPayload({
      tenantId: input.tenantId,
      surface: 'connector-operation-output',
      payload: result.output,
      actorId: input.userId ?? 'connector-runtime',
    });
  } catch (error) {
    if (!(error instanceof PaymentAccountDataBoundaryError)) throw error;
    result = {
      ...result,
      status: 'failed',
      output: { error: 'PAYMENT_ACCOUNT_DATA_BLOCKED' },
      evidence_reference: `connector://${input.connectorId}/blocked/payment-data/${execution.connector_execution_id}`,
      verified: false,
      no_work_reason: result.performed_work
        ? 'Connector work occurred, but the returned data violated the token-only payment boundary and was suppressed.'
        : 'Connector output violated the token-only payment boundary and was suppressed.',
    };
  }
  const demoNoTransport = result.status === 'demo_no_transport';
  // A demo no-op is neither completed nor failed: nothing was attempted. Collapsing it
  // into either one is how a governed execution record came to read as a real action.
  execution.state = demoNoTransport ? 'demo_no_transport' : result.verified ? 'verified' : result.status === 'ok' ? 'completed' : 'failed';
  execution.completed_at = now();
  execution.verification_state = demoNoTransport ? 'NotVerifiedDemoNoTransport' : result.verified ? 'Verified' : 'VerificationFailed';
  const audit = persistConnectorExecution(execution, result, started, result.status === 'failed' ? ['connector execution failed'] : demoNoTransport ? [DEMO_NO_TRANSPORT_BANNER] : []);
  streamConnectorExecution(input.tenantId, input.sessionId ?? 'connector-execution', execution, result);
  return { execution, result, audit, policy };
}
function persistConnectorExecution(execution: ConnectorExecution, result: ConnectorResult, started: number, errors: string[]): ConnectorAudit {
  ensureConnectorRuntimeStorage();
  // The audit row is read long after the result object is gone, so it repeats the
  // lane/transport/no-work truth rather than pointing at the execution blob.
  const audit: ConnectorAudit = { audit_id: connectorId('connector_audit'), tenant_id: execution.tenant_id, connector_id: execution.connector_id, lane: result.lane, transport: result.transport, demo: result.demo, performed_work: result.performed_work, resource_id: execution.resource_id, operation_id: execution.operation_id, execution_graph_id: execution.execution_graph_id, approval: execution.approval_state, verification: execution.verification_state, rollback: execution.rollback_id, duration_ms: Date.now() - started, result: result.status, errors, created_at: now() };
  return withGovernedMutation({
    tenantId: execution.tenant_id,
    userId: 'connector-runtime',
    mutationType: 'connector.persistExecution',
    entityType: 'connector_execution',
    entityId: execution.connector_execution_id,
    operation: 'connectorRuntime.persistExecution',
    payload: { connectorId: execution.connector_id, operationId: execution.operation_id, status: result.status, performedWork: result.performed_work, auditId: audit.audit_id },
  }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO connector_executions (id, tenantId, connectorId, executionJson, updatedAt) VALUES (?, ?, ?, ?, ?)`)
      .run(execution.connector_execution_id, execution.tenant_id, execution.connector_id, json({ execution, result }), now());
    database.prepare(`INSERT OR REPLACE INTO connector_audits (id, tenantId, connectorId, auditJson, createdAt) VALUES (?, ?, ?, ?, ?)`)
      .run(audit.audit_id, audit.tenant_id, audit.connector_id, json(audit), audit.created_at);
    return audit;
  }).result;
}
// event_type stays off 'execution_completed' for a no-work result: a timeline that
// renders only the event type must not show a demo no-op as a completed execution.
function streamConnectorExecution(tenantId: string, sessionId: string, execution: ConnectorExecution, result: ConnectorResult): void { recordWorkspaceEvent({ tenant_id: tenantId, session_id: sessionId, event_type: result.status === 'failed' ? 'execution_failed' : result.performed_work ? 'execution_completed' : 'execution_no_work', runtime_stage: result.performed_work ? 'connector_execution_completed' : 'connector_execution_no_work', title: result.demo ? `Connector ${execution.connector_id} ${result.status} — DEMO, nothing was fetched or sent` : `Connector ${execution.connector_id} ${result.status}`, detail: result.no_work_reason ?? result.evidence_reference, payload: { connector_id: execution.connector_id, connector_execution_id: execution.connector_execution_id, operation_id: execution.operation_id, resource_id: execution.resource_id, status: result.status, lane: result.lane, transport: result.transport, demo: result.demo, performed_work: result.performed_work, no_work_reason: result.no_work_reason, verified: result.verified } }); }
export function listConnectorAudits(tenantId: string): ConnectorAudit[] { ensureConnectorRuntimeStorage(); return getGovernanceStorage().read('connectorRuntime.listAudits', (database) => (database.prepare(`SELECT auditJson FROM connector_audits WHERE tenantId = ? ORDER BY createdAt DESC LIMIT 200`).all(tenantId) as Array<{ auditJson: string }>).map((row) => parse<ConnectorAudit>(row.auditJson, null as unknown as ConnectorAudit)).filter(Boolean)); }
