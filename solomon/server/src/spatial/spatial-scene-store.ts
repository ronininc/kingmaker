// Per-node persistence for spatial environments — the first real consumer of the
// per-node DB router (compaction doctrine #2). Every environment's scene graph lives in
// the isolated `spatial` node DB, keyed by environmentId, so a turn pulls ONLY the one
// scene it touches (targeted read) — never a monolith scan.
import { getNodeRecords, putNodeRecord } from '../storage/db.js';
import type { SceneGraph } from './spatial-exploration-engine.js';

const SPATIAL_NODE = 'spatial';

export function saveScene(tenantId: string, graph: SceneGraph): void {
  putNodeRecord(SPATIAL_NODE, { tenantId, kind: 'scene', key: graph.environmentId, value: graph });
}

export function loadScene(tenantId: string, environmentId: string): SceneGraph | null {
  const rows = getNodeRecords<SceneGraph>(SPATIAL_NODE, { tenantId, kind: 'scene', key: environmentId });
  return rows[0] ?? null;
}

export function listEnvironments(tenantId: string): string[] {
  return getNodeRecords<SceneGraph>(SPATIAL_NODE, { tenantId, kind: 'scene' }).map((g) => g.environmentId);
}

// Per-node turn history (undo/audit) — an isolated, append-only time series that lives in
// the SAME node DB as the scene it belongs to. Node-isolated data like this is exactly what
// belongs per-node; the governance spine (decisions/ledger/audit chains) correctly stays in
// the shared DB. Each entry gets a unique recordId so appends never collide.
export interface SpatialTurnHistoryEntry { at: string; objectId?: string; delta?: unknown; escalatedToModel?: boolean }

export function appendTurnHistory(tenantId: string, environmentId: string, entry: Omit<SpatialTurnHistoryEntry, 'at'>): void {
  putNodeRecord(SPATIAL_NODE, {
    tenantId,
    kind: `turnlog:${environmentId}`,
    recordId: `turn:${environmentId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    value: { at: new Date().toISOString(), ...entry },
  });
}

export function getTurnHistory(tenantId: string, environmentId: string): SpatialTurnHistoryEntry[] {
  return getNodeRecords<SpatialTurnHistoryEntry>(SPATIAL_NODE, { tenantId, kind: `turnlog:${environmentId}` })
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
