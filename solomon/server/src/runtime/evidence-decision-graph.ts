// EVIDENCE → DECISION: the many-to-many line the album draws.
//
// A decision (a turn's verdict, a governed choice) rests on evidence; one piece
// of evidence can hold up several decisions, across workflows. Nothing stored
// that relation before — sources carried a proofId and decisions lived in the
// ledger, with no edge between them. This module is that edge set.
//
// Bounded: each tenant keeps at most MAX_NODES_PER_TENANT nodes; past that the
// least-recently-updated nodes (and every edge touching them) are dropped. No
// timers. Labels pass through sanitizeAlbumLabel, URLs lose their query/hash, and
// no excerpt or body text is stored — the album is a map, not a copy of the data.

import { createHash } from 'node:crypto';
import type { AnswerEvidence, EvidenceSource } from '../../../contracts/types.js';
import { albumNow, emitWorkflowAlbumChange, sanitizeAlbumLabel } from './workflow-registry.js';

export type EvidenceRelation = 'supports' | 'contradicts' | 'context';

export interface DecisionNode {
  id: string;
  tenantId: string;
  workflowId: string;
  label: string;
  verdict: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceNode {
  id: string;
  tenantId: string;
  /** Every workflow this evidence has been attached through. */
  workflowIds: string[];
  label: string;
  url?: string;
  /** Bare host ("theguardian.com") — the spoken-handle anchor for a source. */
  domain?: string;
  kind: string;
  state: string;
  /** Folded into the mem-palace by the turn that cited it. */
  held?: boolean;
  updatedAt: string;
}

export interface EvidenceEdge {
  id: string;
  tenantId: string;
  evidenceId: string;
  decisionId: string;
  relation: EvidenceRelation;
  updatedAt: string;
}

export const MAX_NODES_PER_TENANT = 1500;

interface TenantGraph {
  decisions: Map<string, DecisionNode>;
  evidence: Map<string, EvidenceNode>;
  edges: Map<string, EvidenceEdge>;
}
const graphs = new Map<string, TenantGraph>();

function graph(tenantId: string): TenantGraph {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) throw new Error('EVIDENCE_GRAPH_TENANT_REQUIRED');
  let g = graphs.get(tenant);
  if (!g) { g = { decisions: new Map(), evidence: new Map(), edges: new Map() }; graphs.set(tenant, g); }
  return g;
}

function cleanUrl(url: unknown): { url?: string; domain?: string } {
  const raw = String(url ?? '').trim();
  if (!raw) return {};
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return {};
    return { url: `${parsed.origin}${parsed.pathname}`, domain: parsed.hostname.replace(/^www\./, '') };
  } catch {
    return {};
  }
}

function evict(tenantId: string, g: TenantGraph): void {
  const total = g.decisions.size + g.evidence.size;
  if (total <= MAX_NODES_PER_TENANT) return;
  // Drop ~10% at a time so eviction is amortised, not paid on every write.
  const drop = total - Math.floor(MAX_NODES_PER_TENANT * 0.9);
  const all: Array<{ kind: 'd' | 'e'; id: string; at: string }> = [];
  for (const d of g.decisions.values()) all.push({ kind: 'd', id: d.id, at: d.updatedAt });
  for (const e of g.evidence.values()) all.push({ kind: 'e', id: e.id, at: e.updatedAt });
  all.sort((a, b) => a.at.localeCompare(b.at));
  const gone = new Set<string>();
  for (const node of all.slice(0, drop)) {
    if (node.kind === 'd') g.decisions.delete(node.id); else g.evidence.delete(node.id);
    gone.add(node.id);
  }
  for (const [key, edge] of g.edges) if (gone.has(edge.evidenceId) || gone.has(edge.decisionId)) g.edges.delete(key);
  void tenantId;
}

export function recordDecision(input: {
  tenantId: string; workflowId: string; decisionId: string; label: string; verdict?: string; createdAt?: string;
}): DecisionNode {
  const g = graph(input.tenantId);
  const id = String(input.decisionId ?? '').trim();
  if (!id) throw new Error('DECISION_ID_REQUIRED');
  const prior = g.decisions.get(id);
  const now = albumNow();
  const node: DecisionNode = {
    id,
    tenantId: input.tenantId,
    workflowId: String(input.workflowId || prior?.workflowId || ''),
    label: sanitizeAlbumLabel(input.label || prior?.label || 'Decision', 72),
    verdict: sanitizeAlbumLabel(input.verdict ?? prior?.verdict ?? '', 40),
    createdAt: prior?.createdAt ?? input.createdAt ?? now,
    updatedAt: now,
  };
  g.decisions.set(id, node);
  evict(input.tenantId, g);
  emitWorkflowAlbumChange(input.tenantId);
  return node;
}

export function recordEvidence(input: {
  tenantId: string; workflowId?: string; evidenceId: string; label: string; url?: string; kind?: string; state?: string; held?: boolean;
}): EvidenceNode {
  const g = graph(input.tenantId);
  const id = String(input.evidenceId ?? '').trim();
  if (!id) throw new Error('EVIDENCE_ID_REQUIRED');
  const prior = g.evidence.get(id);
  const { url, domain } = cleanUrl(input.url ?? prior?.url);
  const workflowIds = new Set(prior?.workflowIds ?? []);
  if (input.workflowId) workflowIds.add(String(input.workflowId));
  const node: EvidenceNode = {
    id,
    tenantId: input.tenantId,
    workflowIds: [...workflowIds].slice(0, 16),
    label: sanitizeAlbumLabel(input.label || prior?.label || domain || 'Evidence', 72),
    url,
    domain,
    kind: sanitizeAlbumLabel(input.kind ?? prior?.kind ?? 'source', 24),
    state: sanitizeAlbumLabel(input.state ?? prior?.state ?? 'UNVERIFIED', 24),
    // Once folded into memory it stays marked; a later turn that did not re-hold it does not unmark it.
    held: input.held || prior?.held || undefined,
    updatedAt: albumNow(),
  };
  g.evidence.set(id, node);
  evict(input.tenantId, g);
  emitWorkflowAlbumChange(input.tenantId);
  return node;
}

/** Tenant-scoped: an edge can only join two nodes of the SAME tenant graph. */
export function linkEvidenceToDecision(input: {
  tenantId: string; evidenceId: string; decisionId: string; relation?: EvidenceRelation;
}): EvidenceEdge | null {
  const g = graph(input.tenantId);
  if (!g.evidence.has(input.evidenceId) || !g.decisions.has(input.decisionId)) return null;
  const relation: EvidenceRelation = input.relation === 'contradicts' || input.relation === 'context' ? input.relation : 'supports';
  const id = `${input.evidenceId}->${input.decisionId}`;
  const edge: EvidenceEdge = { id, tenantId: input.tenantId, evidenceId: input.evidenceId, decisionId: input.decisionId, relation, updatedAt: albumNow() };
  g.edges.set(id, edge);
  emitWorkflowAlbumChange(input.tenantId);
  return edge;
}

/** Stable id for a source: its proofId, else a hash of url + excerpt (the excerpt itself is NOT stored). */
export function evidenceIdForSource(source: Pick<EvidenceSource, 'proofId' | 'url' | 'excerpt' | 'label'>): string {
  const proof = String(source.proofId ?? '').trim();
  if (proof) return proof;
  const basis = `${source.url ?? ''}\n${source.excerpt ?? ''}\n${source.url || source.excerpt ? '' : source.label ?? ''}`;
  return `ev_${createHash('sha256').update(basis).digest('hex').slice(0, 20)}`;
}

/**
 * Fold one turn's AnswerEvidence into the graph: the decision node (created if
 * absent), one evidence node per source, and a 'supports' edge from each.
 */
export function ingestTurnEvidence(input: {
  tenantId: string;
  workflowId: string;
  decisionId: string;
  decisionLabel?: string;
  verdict?: string;
  answerEvidence: Pick<AnswerEvidence, 'sources'> & Partial<Pick<AnswerEvidence, 'memPalaceHeld' | 'sufficiency' | 'rationale'>>;
}): { decision: DecisionNode; evidence: EvidenceNode[]; edges: EvidenceEdge[] } {
  const g = graph(input.tenantId);
  const decision = g.decisions.get(input.decisionId) && !input.decisionLabel && input.verdict === undefined
    ? g.decisions.get(input.decisionId)!
    : recordDecision({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      decisionId: input.decisionId,
      label: input.decisionLabel ?? input.answerEvidence.rationale ?? 'Decision',
      verdict: input.verdict ?? input.answerEvidence.sufficiency ?? '',
    });
  const held = new Set(input.answerEvidence.memPalaceHeld ?? []);
  const evidence: EvidenceNode[] = [];
  const edges: EvidenceEdge[] = [];
  const sources = Array.isArray(input.answerEvidence.sources) ? input.answerEvidence.sources : [];
  for (const source of sources.slice(0, 64)) {
    const evidenceId = evidenceIdForSource(source);
    const node = recordEvidence({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      evidenceId,
      label: source.label,
      url: source.url,
      kind: source.provenance,
      state: source.state,
      held: source.proofId && held.has(source.proofId) ? true : undefined,
    });
    evidence.push(node);
    const edge = linkEvidenceToDecision({ tenantId: input.tenantId, evidenceId, decisionId: decision.id, relation: 'supports' });
    if (edge) edges.push(edge);
  }
  return { decision, evidence, edges };
}

export interface GraphSnapshot {
  decisions: DecisionNode[];
  evidence: EvidenceNode[];
  edges: EvidenceEdge[];
}

/** Everything for a tenant, or only what changed after `sinceIso`. */
export function snapshotEvidenceGraph(tenantId: string, sinceIso?: string): GraphSnapshot {
  const g = graph(tenantId);
  const newer = <T extends { updatedAt: string }>(item: T) => !sinceIso || item.updatedAt > sinceIso;
  return {
    decisions: [...g.decisions.values()].filter(newer),
    evidence: [...g.evidence.values()].filter(newer),
    edges: [...g.edges.values()].filter(newer),
  };
}

export function evidenceGraphSize(tenantId: string): number {
  const g = graphs.get(tenantId);
  return g ? g.decisions.size + g.evidence.size : 0;
}

export function __resetEvidenceGraphForTests(): void { graphs.clear(); }
