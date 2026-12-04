import { getGovernanceStorage, getNodeDb, listNodeIds, putNodeRecord } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

export type NodeKind = 'PHONE' | 'DESKTOP' | 'SERVER' | 'CRM' | 'CODEGEN' | 'FABRICATION' | 'ACCOUNTING' | 'EMAIL' | 'SMS' | 'HUD' | 'VEHICLE' | 'WEARABLE' | 'KNOWLEDGE' | 'CUSTOM';
export type NodeStatus = 'ONLINE' | 'OFFLINE' | 'DEGRADED' | 'BLOCKED';
export type WorkflowStatus = 'REQUESTED' | 'APPROVAL_REQUIRED' | 'ROUTED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'BLOCKED';
export type WorkflowAuthority = 'READ_ONLY' | 'PLAN_ONLY' | 'EXECUTE_WITH_APPROVAL' | 'EXECUTE_AUTONOMOUS';

export interface RegisterNodeInput {
  tenantId?: string;
  nodeKind: NodeKind;
  displayName: string;
  capabilities: string[];
  authority?: WorkflowAuthority;
  locationHint?: string;
  healthScore?: number;
}

export interface SolomonNodeRecord {
  nodeId: string;
  tenantId: string;
  nodeKind: NodeKind;
  displayName: string;
  capabilitiesJson: string;
  authority: WorkflowAuthority;
  status: NodeStatus;
  locationHint: string;
  healthScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWorkflowInput {
  tenantId?: string;
  originNodeId: string;
  targetNodeId: string;
  objective: string;
  requiredCapability: string;
  payload?: Record<string, unknown>;
  requiresApproval?: boolean;
}

export interface NodeWorkflowRecord {
  workflowId: string;
  tenantId: string;
  originNodeId: string;
  targetNodeId: string;
  objective: string;
  requiredCapability: string;
  payloadJson: string;
  status: WorkflowStatus;
  requiresApproval: number;
  approvedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NodeRoutingDecision {
  allowed: boolean;
  reason: string;
  requiredApproval: boolean;
  origin?: SolomonNodeRecord;
  target?: SolomonNodeRecord;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for node registry operations.');
  return raw;
}

function text(row: SqlRow, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function nullableText(row: SqlRow, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberValue(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function bounded(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeAuthority(value: unknown): WorkflowAuthority {
  if (value === 'READ_ONLY' || value === 'PLAN_ONLY' || value === 'EXECUTE_AUTONOMOUS' || value === 'EXECUTE_WITH_APPROVAL') return value;
  return 'EXECUTE_WITH_APPROVAL';
}

function normalizeNodeKind(value: unknown): NodeKind {
  if (
    value === 'PHONE' || value === 'DESKTOP' || value === 'SERVER' || value === 'CRM' || value === 'CODEGEN' ||
    value === 'FABRICATION' || value === 'ACCOUNTING' || value === 'EMAIL' || value === 'SMS' || value === 'HUD' ||
    value === 'VEHICLE' || value === 'WEARABLE' || value === 'KNOWLEDGE' || value === 'CUSTOM'
  ) return value;
  return 'CUSTOM';
}

function parseCapabilities(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(String).map((item) => item.trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

function mapWorkflow(row: SqlRow): NodeWorkflowRecord {
  return {
    workflowId: text(row, 'workflowId'),
    tenantId: text(row, 'tenantId'),
    originNodeId: text(row, 'originNodeId'),
    targetNodeId: text(row, 'targetNodeId'),
    objective: text(row, 'objective'),
    requiredCapability: text(row, 'requiredCapability'),
    payloadJson: text(row, 'payloadJson', '{}'),
    status: text(row, 'status', 'REQUESTED') as WorkflowStatus,
    requiresApproval: numberValue(row, 'requiresApproval'),
    approvedAt: nullableText(row, 'approvedAt'),
    startedAt: nullableText(row, 'startedAt'),
    completedAt: nullableText(row, 'completedAt'),
    failureReason: nullableText(row, 'failureReason'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

// Node identity/registry rows (`registerNode` et al.) are genuinely single-node data — exactly
// one record, owned by exactly the node it describes — so they live in that node's own isolated
// `nodes/<id>.db` via the per-node router (storage/db.ts), not the shared governance monolith.
// `solomon_node_workflows` stays here deliberately: a workflow spans an origin AND a target node,
// so it isn't any single node's record — it's cross-node coordination, the same shape as the
// ledger/outcomes spine, and belongs in the shared store.
const NODE_REGISTRY_KIND = 'registry';
const NODE_REGISTRY_KEY = 'self';

export function ensureNodeRegistrySchema(): void {
  getGovernanceStorage().write('ensureNodeRegistrySchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_node_workflows (
        workflowId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        originNodeId TEXT NOT NULL,
        targetNodeId TEXT NOT NULL,
        objective TEXT NOT NULL,
        requiredCapability TEXT NOT NULL,
        payloadJson TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL,
        requiresApproval INTEGER NOT NULL DEFAULT 1,
        approvedAt TEXT,
        startedAt TEXT,
        completedAt TEXT,
        failureReason TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_solomon_node_workflows_tenant ON solomon_node_workflows(tenantId, status, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_solomon_node_workflows_nodes ON solomon_node_workflows(originNodeId, targetNodeId, updatedAt DESC)');
  });
}

/** Persist a node's own registry row into ITS isolated `nodes/<nodeId>.db` (upsert by node+key). */
function saveNodeRegistryRecord(node: SolomonNodeRecord): void {
  putNodeRecord(node.nodeId, {
    tenantId: node.tenantId,
    kind: NODE_REGISTRY_KIND,
    key: NODE_REGISTRY_KEY,
    value: node,
  });
}

export function registerNode(input: RegisterNodeInput): SolomonNodeRecord {
  const timestamp = nowIso();
  const displayName = input.displayName.trim();
  if (!displayName) throw new Error('FAIL_CLOSED: Node display name is required.');
  const capabilities = input.capabilities.map((capability) => capability.trim().toLowerCase()).filter(Boolean);
  if (capabilities.length === 0) throw new Error('FAIL_CLOSED: Node requires at least one capability.');

  const node: SolomonNodeRecord = {
    nodeId: generateId('node'),
    tenantId: normalizeTenantId(input.tenantId),
    nodeKind: normalizeNodeKind(input.nodeKind),
    displayName,
    capabilitiesJson: JSON.stringify(Array.from(new Set(capabilities)).sort()),
    authority: normalizeAuthority(input.authority),
    status: 'ONLINE',
    locationHint: input.locationHint ?? '',
    healthScore: bounded(input.healthScore ?? 100),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  saveNodeRegistryRecord(node);
  return node;
}

export function updateNodeStatus(nodeId: string, status: NodeStatus, healthScore?: number): SolomonNodeRecord {
  const existing = getNode(nodeId);
  const updated: SolomonNodeRecord = {
    ...existing,
    status,
    healthScore: bounded(healthScore ?? existing.healthScore),
    updatedAt: nowIso(),
  };
  saveNodeRegistryRecord(updated);
  return updated;
}

/** Read a node's registry row straight out of its own isolated DB — targeted, no monolith scan. */
export function getNode(nodeId: string): SolomonNodeRecord {
  const db = getNodeDb(nodeId);
  const row = db.prepare('SELECT valueJson FROM node_records WHERE kind = ? AND recordKey = ? LIMIT 1')
    .get(NODE_REGISTRY_KIND, NODE_REGISTRY_KEY) as { valueJson: string } | undefined;
  if (!row) throw new Error('FAIL_CLOSED: Node not found.');
  return JSON.parse(row.valueJson) as SolomonNodeRecord;
}

// There is no central index of "which node ids belong to this tenant" once each node's record
// lives in its own file — that index doesn't exist ANYWHERE, isolated or shared, so listing has
// to discover candidate ids from the `nodes/` directory and open each one's own isolated DB.
export function listNodes(tenantIdInput?: string): SolomonNodeRecord[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const nodes: SolomonNodeRecord[] = [];
  for (const nodeId of listNodeIds()) {
    try {
      const node = getNode(nodeId);
      if (node.tenantId === tenantId) nodes.push(node);
    } catch {
      // Not every nodes/<id>.db holds a registry record (e.g. feature-namespaced stores like
      // `spatial.db`/`code.db`) — skip anything that isn't a registered mesh node.
    }
  }
  nodes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return nodes.slice(0, 200);
}

export function evaluateNodeRoute(input: CreateWorkflowInput): NodeRoutingDecision {
  const origin = getNode(input.originNodeId);
  const target = getNode(input.targetNodeId);
  const capability = input.requiredCapability.trim().toLowerCase();
  if (!capability) return { allowed: false, reason: 'Required capability is missing.', requiredApproval: true, origin, target };
  if (origin.tenantId !== target.tenantId) return { allowed: false, reason: 'Cross-tenant routing is blocked.', requiredApproval: true, origin, target };
  if (origin.status !== 'ONLINE') return { allowed: false, reason: `Origin node is ${origin.status}.`, requiredApproval: true, origin, target };
  if (target.status !== 'ONLINE') return { allowed: false, reason: `Target node is ${target.status}.`, requiredApproval: true, origin, target };
  const targetCapabilities = parseCapabilities(target.capabilitiesJson);
  if (!targetCapabilities.includes(capability)) return { allowed: false, reason: `Target node lacks capability: ${capability}.`, requiredApproval: true, origin, target };
  if (origin.authority === 'READ_ONLY' || origin.authority === 'PLAN_ONLY') return { allowed: false, reason: `Origin node authority ${origin.authority} cannot execute workflows.`, requiredApproval: true, origin, target };
  const autonomousBlocked = origin.authority !== 'EXECUTE_AUTONOMOUS' || target.authority !== 'EXECUTE_AUTONOMOUS';
  const requiredApproval = input.requiresApproval ?? autonomousBlocked;
  return { allowed: true, reason: requiredApproval ? 'Route allowed after approval.' : 'Route allowed for autonomous execution.', requiredApproval, origin, target };
}

export function createNodeWorkflow(input: CreateWorkflowInput): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  const decision = evaluateNodeRoute(input);
  const timestamp = nowIso();
  const objective = input.objective.trim();
  if (!objective) throw new Error('FAIL_CLOSED: Workflow objective is required.');
  if (!decision.allowed) throw new Error(`FAIL_CLOSED: Node route blocked. ${decision.reason}`);

  const workflow: NodeWorkflowRecord = {
    workflowId: generateId('wf'),
    tenantId: normalizeTenantId(input.tenantId ?? decision.origin?.tenantId),
    originNodeId: input.originNodeId,
    targetNodeId: input.targetNodeId,
    objective,
    requiredCapability: input.requiredCapability.trim().toLowerCase(),
    payloadJson: JSON.stringify(input.payload ?? {}),
    status: decision.requiredApproval ? 'APPROVAL_REQUIRED' : 'ROUTED',
    requiresApproval: decision.requiredApproval ? 1 : 0,
    approvedAt: null,
    startedAt: null,
    completedAt: null,
    failureReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  getGovernanceStorage().write('createNodeWorkflow', (db) => {
    db.prepare(`
      INSERT INTO solomon_node_workflows
        (workflowId, tenantId, originNodeId, targetNodeId, objective, requiredCapability, payloadJson, status, requiresApproval, approvedAt, startedAt, completedAt, failureReason, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(workflow.workflowId, workflow.tenantId, workflow.originNodeId, workflow.targetNodeId, workflow.objective, workflow.requiredCapability, workflow.payloadJson, workflow.status, workflow.requiresApproval, workflow.approvedAt, workflow.startedAt, workflow.completedAt, workflow.failureReason, workflow.createdAt, workflow.updatedAt);
  });

  return workflow;
}

export function approveNodeWorkflow(workflowId: string): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  const timestamp = nowIso();
  getGovernanceStorage().write('approveNodeWorkflow', (db) => {
    const row = db.prepare('SELECT * FROM solomon_node_workflows WHERE workflowId = ?').get(workflowId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Node workflow not found.');
    db.prepare('UPDATE solomon_node_workflows SET status = ?, approvedAt = ?, updatedAt = ? WHERE workflowId = ?')
      .run('ROUTED', timestamp, timestamp, workflowId);
  });
  return getNodeWorkflow(workflowId);
}

export function startNodeWorkflow(workflowId: string): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  const timestamp = nowIso();
  getGovernanceStorage().write('startNodeWorkflow', (db) => {
    const row = db.prepare('SELECT * FROM solomon_node_workflows WHERE workflowId = ?').get(workflowId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Node workflow not found.');
    const workflow = mapWorkflow(row);
    if (workflow.requiresApproval && workflow.status !== 'ROUTED') throw new Error('FAIL_CLOSED: Node workflow requires approval before start.');
    db.prepare('UPDATE solomon_node_workflows SET status = ?, startedAt = COALESCE(startedAt, ?), updatedAt = ? WHERE workflowId = ?')
      .run('RUNNING', timestamp, timestamp, workflowId);
  });
  return getNodeWorkflow(workflowId);
}

export function completeNodeWorkflow(workflowId: string): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  const timestamp = nowIso();
  getGovernanceStorage().write('completeNodeWorkflow', (db) => {
    const row = db.prepare('SELECT * FROM solomon_node_workflows WHERE workflowId = ?').get(workflowId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Node workflow not found.');
    const workflow = mapWorkflow(row);
    if (workflow.status !== 'RUNNING' && workflow.status !== 'ROUTED') throw new Error(`FAIL_CLOSED: Cannot complete workflow from ${workflow.status}.`);
    db.prepare('UPDATE solomon_node_workflows SET status = ?, completedAt = ?, updatedAt = ? WHERE workflowId = ?')
      .run('COMPLETED', timestamp, timestamp, workflowId);
  });
  return getNodeWorkflow(workflowId);
}

export function failNodeWorkflow(workflowId: string, reason: string): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  const timestamp = nowIso();
  getGovernanceStorage().write('failNodeWorkflow', (db) => {
    db.prepare('UPDATE solomon_node_workflows SET status = ?, failureReason = ?, updatedAt = ? WHERE workflowId = ?')
      .run('FAILED', reason.trim() || 'Node workflow failed.', timestamp, workflowId);
  });
  return getNodeWorkflow(workflowId);
}

export function getNodeWorkflow(workflowId: string): NodeWorkflowRecord {
  ensureNodeRegistrySchema();
  return getGovernanceStorage().read('getNodeWorkflow', (db) => {
    const row = db.prepare('SELECT * FROM solomon_node_workflows WHERE workflowId = ?').get(workflowId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Node workflow not found.');
    return mapWorkflow(row);
  });
}

export function listNodeWorkflows(tenantIdInput?: string): NodeWorkflowRecord[] {
  ensureNodeRegistrySchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listNodeWorkflows', (db) => (db.prepare(`
    SELECT * FROM solomon_node_workflows
    WHERE tenantId = ?
    ORDER BY updatedAt DESC
    LIMIT 200
  `).all(tenantId) as SqlRow[]).map(mapWorkflow));
}
