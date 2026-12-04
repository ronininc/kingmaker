import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

export type DependencyNodeKind =
  | 'PROJECT'
  | 'OBJECTIVE'
  | 'WORKSTREAM'
  | 'RESEARCH'
  | 'DECISION'
  | 'REVIEW'
  | 'PATCH'
  | 'NODE'
  | 'ARTIFACT'
  | 'CUSTOM';

export type DependencyEdgeKind =
  | 'DEPENDS_ON'
  | 'BLOCKS'
  | 'ENABLES'
  | 'GENERATES'
  | 'REQUIRES'
  | 'SUPERSEDES'
  | 'COMPLETES'
  | 'RISKS'
  | 'RELATES_TO';

export type DependencyNodeStatus = 'PLANNED' | 'ACTIVE' | 'BLOCKED' | 'READY_FOR_REVIEW' | 'COMPLETE' | 'ARCHIVED';
export type DependencyImpactLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface DependencyNodeInput {
  tenantId?: string;
  externalId?: string | null;
  kind: DependencyNodeKind;
  title: string;
  summary?: string;
  status?: DependencyNodeStatus;
  progress?: number;
}

export interface DependencyEdgeInput {
  tenantId?: string;
  fromNodeId: string;
  toNodeId: string;
  kind: DependencyEdgeKind;
  summary?: string;
  impact?: DependencyImpactLevel;
}

export interface DependencyNodeRecord {
  nodeId: string;
  tenantId: string;
  externalId: string | null;
  kind: DependencyNodeKind;
  title: string;
  summary: string;
  status: DependencyNodeStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyEdgeRecord {
  edgeId: string;
  tenantId: string;
  fromNodeId: string;
  toNodeId: string;
  kind: DependencyEdgeKind;
  summary: string;
  impact: DependencyImpactLevel;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyImpactReport {
  tenantId: string;
  rootNode: DependencyNodeRecord;
  impactedNodes: DependencyNodeRecord[];
  impactEdges: DependencyEdgeRecord[];
  criticalCount: number;
  highCount: number;
  responsePlain: string;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for dependency graph operations.');
  return raw;
}

function boundedProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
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

function normalizeNodeKind(value: unknown): DependencyNodeKind {
  if (
    value === 'PROJECT' || value === 'OBJECTIVE' || value === 'WORKSTREAM' || value === 'RESEARCH' ||
    value === 'DECISION' || value === 'REVIEW' || value === 'PATCH' || value === 'NODE' ||
    value === 'ARTIFACT' || value === 'CUSTOM'
  ) return value;
  return 'CUSTOM';
}

function normalizeEdgeKind(value: unknown): DependencyEdgeKind {
  if (
    value === 'DEPENDS_ON' || value === 'BLOCKS' || value === 'ENABLES' || value === 'GENERATES' ||
    value === 'REQUIRES' || value === 'SUPERSEDES' || value === 'COMPLETES' || value === 'RISKS' ||
    value === 'RELATES_TO'
  ) return value;
  return 'RELATES_TO';
}

function normalizeNodeStatus(value: unknown): DependencyNodeStatus {
  if (value === 'PLANNED' || value === 'ACTIVE' || value === 'BLOCKED' || value === 'READY_FOR_REVIEW' || value === 'COMPLETE' || value === 'ARCHIVED') return value;
  return 'PLANNED';
}

function normalizeImpact(value: unknown): DependencyImpactLevel {
  if (value === 'LOW' || value === 'MEDIUM' || value === 'HIGH' || value === 'CRITICAL') return value;
  return 'MEDIUM';
}

function mapNode(row: SqlRow): DependencyNodeRecord {
  return {
    nodeId: text(row, 'nodeId'),
    tenantId: text(row, 'tenantId'),
    externalId: nullableText(row, 'externalId'),
    kind: normalizeNodeKind(row.kind),
    title: text(row, 'title'),
    summary: text(row, 'summary'),
    status: normalizeNodeStatus(row.status),
    progress: numberValue(row, 'progress'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapEdge(row: SqlRow): DependencyEdgeRecord {
  return {
    edgeId: text(row, 'edgeId'),
    tenantId: text(row, 'tenantId'),
    fromNodeId: text(row, 'fromNodeId'),
    toNodeId: text(row, 'toNodeId'),
    kind: normalizeEdgeKind(row.kind),
    summary: text(row, 'summary'),
    impact: normalizeImpact(row.impact),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

export function ensureDependencyGraphSchema(): void {
  getGovernanceStorage().write('ensureDependencyGraphSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS kingmaker_dependency_nodes (
        nodeId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        externalId TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_dependency_nodes_tenant ON kingmaker_dependency_nodes(tenantId, kind, status, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_dependency_nodes_external ON kingmaker_dependency_nodes(tenantId, externalId)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS kingmaker_dependency_edges (
        edgeId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        fromNodeId TEXT NOT NULL,
        toNodeId TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        impact TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_dependency_edges_from ON kingmaker_dependency_edges(tenantId, fromNodeId, kind)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_dependency_edges_to ON kingmaker_dependency_edges(tenantId, toNodeId, kind)');
  });
}

export function createDependencyNode(input: DependencyNodeInput): DependencyNodeRecord {
  ensureDependencyGraphSchema();
  const title = input.title.trim();
  if (!title) throw new Error('FAIL_CLOSED: Dependency node title is required.');
  const timestamp = nowIso();
  const record: DependencyNodeRecord = {
    nodeId: generateId('depnode'),
    tenantId: normalizeTenantId(input.tenantId),
    externalId: input.externalId ?? null,
    kind: normalizeNodeKind(input.kind),
    title,
    summary: input.summary ?? '',
    status: normalizeNodeStatus(input.status),
    progress: boundedProgress(input.progress ?? 0),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  getGovernanceStorage().write('createDependencyNode', (db) => {
    db.prepare(`
      INSERT INTO kingmaker_dependency_nodes
        (nodeId, tenantId, externalId, kind, title, summary, status, progress, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.nodeId, record.tenantId, record.externalId, record.kind, record.title, record.summary, record.status, record.progress, record.createdAt, record.updatedAt);
  });
  return record;
}

export function createDependencyEdge(input: DependencyEdgeInput): DependencyEdgeRecord {
  ensureDependencyGraphSchema();
  const timestamp = nowIso();
  const tenantId = normalizeTenantId(input.tenantId);
  if (!input.fromNodeId.trim()) throw new Error('FAIL_CLOSED: fromNodeId is required.');
  if (!input.toNodeId.trim()) throw new Error('FAIL_CLOSED: toNodeId is required.');
  const record: DependencyEdgeRecord = {
    edgeId: generateId('depedge'),
    tenantId,
    fromNodeId: input.fromNodeId,
    toNodeId: input.toNodeId,
    kind: normalizeEdgeKind(input.kind),
    summary: input.summary ?? '',
    impact: normalizeImpact(input.impact),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  getGovernanceStorage().write('createDependencyEdge', (db) => {
    const fromNode = db.prepare('SELECT nodeId FROM kingmaker_dependency_nodes WHERE tenantId = ? AND nodeId = ?').get(tenantId, record.fromNodeId) as SqlRow | undefined;
    const toNode = db.prepare('SELECT nodeId FROM kingmaker_dependency_nodes WHERE tenantId = ? AND nodeId = ?').get(tenantId, record.toNodeId) as SqlRow | undefined;
    if (!fromNode) throw new Error('FAIL_CLOSED: Source dependency node not found.');
    if (!toNode) throw new Error('FAIL_CLOSED: Target dependency node not found.');
    db.prepare(`
      INSERT INTO kingmaker_dependency_edges
        (edgeId, tenantId, fromNodeId, toNodeId, kind, summary, impact, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.edgeId, record.tenantId, record.fromNodeId, record.toNodeId, record.kind, record.summary, record.impact, record.createdAt, record.updatedAt);
  });
  return record;
}

export function listDependencyNodes(input: { tenantId?: string; kind?: DependencyNodeKind; status?: DependencyNodeStatus } = {}): DependencyNodeRecord[] {
  ensureDependencyGraphSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().read('listDependencyNodes', (db) => {
    const rows = db.prepare(`
      SELECT * FROM kingmaker_dependency_nodes
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 500
    `).all(tenantId) as SqlRow[];
    return rows.map(mapNode).filter((node) => {
      if (input.kind && node.kind !== input.kind) return false;
      if (input.status && node.status !== input.status) return false;
      return true;
    });
  });
}

export function listDependencyEdges(input: { tenantId?: string; nodeId?: string; kind?: DependencyEdgeKind } = {}): DependencyEdgeRecord[] {
  ensureDependencyGraphSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().read('listDependencyEdges', (db) => {
    const rows = input.nodeId
      ? db.prepare(`
          SELECT * FROM kingmaker_dependency_edges
          WHERE tenantId = ? AND (fromNodeId = ? OR toNodeId = ?)
          ORDER BY updatedAt DESC
          LIMIT 500
        `).all(tenantId, input.nodeId, input.nodeId) as SqlRow[]
      : db.prepare(`
          SELECT * FROM kingmaker_dependency_edges
          WHERE tenantId = ?
          ORDER BY updatedAt DESC
          LIMIT 500
        `).all(tenantId) as SqlRow[];
    return rows.map(mapEdge).filter((edge) => input.kind ? edge.kind === input.kind : true);
  });
}

export function updateDependencyNodeStatus(input: { tenantId?: string; nodeId: string; status: DependencyNodeStatus; progress?: number }): DependencyNodeRecord {
  ensureDependencyGraphSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const timestamp = nowIso();
  getGovernanceStorage().write('updateDependencyNodeStatus', (db) => {
    const existing = db.prepare('SELECT * FROM kingmaker_dependency_nodes WHERE tenantId = ? AND nodeId = ?').get(tenantId, input.nodeId) as SqlRow | undefined;
    if (!existing) throw new Error('FAIL_CLOSED: Dependency node not found.');
    const nextProgress = input.progress === undefined ? numberValue(existing, 'progress') : boundedProgress(input.progress);
    db.prepare(`
      UPDATE kingmaker_dependency_nodes
      SET status = ?, progress = ?, updatedAt = ?
      WHERE tenantId = ? AND nodeId = ?
    `).run(normalizeNodeStatus(input.status), nextProgress, timestamp, tenantId, input.nodeId);
  });
  return getDependencyNode({ tenantId, nodeId: input.nodeId });
}

export function getDependencyNode(input: { tenantId?: string; nodeId: string }): DependencyNodeRecord {
  ensureDependencyGraphSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().read('getDependencyNode', (db) => {
    const row = db.prepare('SELECT * FROM kingmaker_dependency_nodes WHERE tenantId = ? AND nodeId = ?').get(tenantId, input.nodeId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Dependency node not found.');
    return mapNode(row);
  });
}

export function analyzeDependencyImpact(input: { tenantId?: string; nodeId: string }): DependencyImpactReport {
  ensureDependencyGraphSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const rootNode = getDependencyNode({ tenantId, nodeId: input.nodeId });
  const allNodes = listDependencyNodes({ tenantId });
  const allEdges = listDependencyEdges({ tenantId });
  const nodesById = new Map(allNodes.map((node) => [node.nodeId, node]));
  const impactedNodeIds = new Set<string>();
  const impactEdges: DependencyEdgeRecord[] = [];
  const queue = [rootNode.nodeId];

  while (queue.length) {
    const current = queue.shift();
    if (!current) continue;
    for (const edge of allEdges) {
      const forwardImpact = edge.fromNodeId === current && (edge.kind === 'BLOCKS' || edge.kind === 'ENABLES' || edge.kind === 'GENERATES' || edge.kind === 'COMPLETES' || edge.kind === 'RISKS');
      const dependencyImpact = edge.toNodeId === current && edge.kind === 'DEPENDS_ON';
      const next = forwardImpact ? edge.toNodeId : dependencyImpact ? edge.fromNodeId : null;
      if (!next || impactedNodeIds.has(next) || next === rootNode.nodeId) continue;
      impactedNodeIds.add(next);
      impactEdges.push(edge);
      queue.push(next);
    }
  }

  const impactedNodes = Array.from(impactedNodeIds).map((nodeId) => nodesById.get(nodeId)).filter((node): node is DependencyNodeRecord => Boolean(node));
  const criticalCount = impactEdges.filter((edge) => edge.impact === 'CRITICAL').length;
  const highCount = impactEdges.filter((edge) => edge.impact === 'HIGH').length;
  const responsePlain = [
    `Dependency impact for: ${rootNode.title}`,
    `Impacted nodes: ${impactedNodes.length}`,
    `Critical edges: ${criticalCount}`,
    `High-impact edges: ${highCount}`,
    impactedNodes.length ? `Affected: ${impactedNodes.map((node) => node.title).join(', ')}` : 'No downstream impact currently recorded.',
  ].join('\n');

  return {
    tenantId,
    rootNode,
    impactedNodes,
    impactEdges,
    criticalCount,
    highCount,
    responsePlain,
  };
}
