// The album snapshot: workflows + decisions + evidence + edges for ONE tenant,
// whole or as a delta after a cursor. Pure read; nothing here schedules work.

import { listWorkflowsWithReport, type AdapterReport, type WorkflowRecord } from './workflow-registry.js';
import { snapshotEvidenceGraph, type DecisionNode, type EvidenceEdge, type EvidenceNode } from './evidence-decision-graph.js';

export const WORKFLOW_ALBUM_SCHEMA = 'workflow-album-v1' as const;

export interface WorkflowAlbumSnapshot {
  schema: typeof WORKFLOW_ALBUM_SCHEMA;
  tenantId: string;
  /** Pass back as ?since= to receive only what changed after this snapshot. */
  cursor: string;
  /** false when this is a delta (a `since` was honoured). */
  full: boolean;
  workflows: WorkflowRecord[];
  decisions: DecisionNode[];
  evidence: EvidenceNode[];
  edges: EvidenceEdge[];
  sources: AdapterReport[];
}

/** Accepts an ISO timestamp or epoch milliseconds; anything else means "full". */
export function parseAlbumSince(value: unknown): string | undefined {
  const raw = String(value ?? '').trim();
  if (!raw) return undefined;
  if (/^\d{10,16}$/.test(raw)) {
    const ms = Number(raw);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

export function buildWorkflowAlbumSnapshot(tenantId: string, since?: string): WorkflowAlbumSnapshot {
  // Cursor taken BEFORE reading and backed off 1 ms: a write landing mid-read is
  // re-sent next time (the client merges by id) instead of being skipped forever.
  const cursor = new Date(Date.now() - 1).toISOString();
  const { workflows, sources } = listWorkflowsWithReport(tenantId);
  const graph = snapshotEvidenceGraph(tenantId, since);
  return {
    schema: WORKFLOW_ALBUM_SCHEMA,
    tenantId,
    cursor,
    full: !since,
    workflows: since ? workflows.filter((w) => w.updatedAt > since) : workflows,
    decisions: graph.decisions,
    evidence: graph.evidence,
    edges: graph.edges,
    sources,
  };
}
