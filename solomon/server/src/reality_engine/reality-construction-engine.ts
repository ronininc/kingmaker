import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from '../storage/db.js';
import { createDigitalTwinObject, failedDigitalTwin, persistDigitalTwinObject } from '../digital_twin/digital-twin-runtime.js';
import type { DigitalTwinObject } from '../digital_twin/digital-twin-model.js';
import { createEvidencePacket } from '../evidence_engine/evidence-engine.js';
import type { EvidencePacket, EvidenceRecord } from '../evidence_engine/evidence-model.js';
import type { ObservationOriginGroup, RealityConstructSource, RealityConstructionStage, RealityGraph, RealityObservation } from './reality-model.js';

function now(): string { return new Date().toISOString(); }
function json(value: unknown): string { return JSON.stringify(value ?? null); }
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
function id(prefix: string): string { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }
function normalize(text: string): string { return text.toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^a-z0-9$%./ -]+/g, '').replace(/\s+/g, ' ').trim(); }
let storageInitialized = false;

export function initRealityGraphStorage(database?: DatabaseSync): void {
  if (storageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) storage.reject('realityGraph.initialize', 'Reality-graph schema initialization must use the active governed database.');
  withGovernedMutation({ tenantId: 'system', userId: 'reality-construction-engine', mutationType: 'realityGraph.initialize', entityType: 'reality_graph_schema', entityId: 'reality-graph-runtime-v1', operation: 'realityGraph.initialize', payload: { schema: 'reality-graph-runtime-v1' } }, (governedDb) => {
    governedDb.exec(`
      CREATE TABLE IF NOT EXISTS reality_graphs (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, graphJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_reality_graphs_tenant ON reality_graphs(tenantId, updatedAt);
      CREATE TABLE IF NOT EXISTS reality_observations (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, graphId TEXT NOT NULL, twinId TEXT NOT NULL, anchorId TEXT NOT NULL, observationJson TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_reality_observations_graph ON reality_observations(tenantId, graphId);
      CREATE TABLE IF NOT EXISTS reality_construct_status (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, statusJson TEXT NOT NULL, updatedAt TEXT NOT NULL);
    `);
  });
  storageInitialized = true;
}
export function ensureRealityGraphStorage(): void { if (!storageInitialized && isGovernanceStorageReady()) initRealityGraphStorage(); }

function event(graph: RealityGraph, stage: RealityConstructionStage, message: string, data?: Record<string, unknown>): void {
  graph.construction_events.push({ stage, message, timestamp: now(), data });
  graph.updated_at = now();
}

function sourceToTwin(tenantId: string, source: RealityConstructSource, graph: RealityGraph): DigitalTwinObject {
  event(graph, 'source_discovered', `Source discovered: ${source.display_name}`, { source_reference: source.source_reference });
  event(graph, 'retrieval_started', `Retrieval started: ${source.source_reference}`);
  if (source.retrieval_status === 'failed' || !source.content?.trim()) {
    event(graph, 'retrieval_failed', source.failure_reason || 'Source unavailable', { source_reference: source.source_reference });
    if (source.fallback_sources?.length) event(graph, 'fallback_started', `Trying ${source.fallback_sources.length} fallback source(s).`);
    const fallback = source.fallback_sources?.find((candidate) => candidate.content?.trim());
    if (fallback) return sourceToTwin(tenantId, { ...fallback, provenance: [...(source.provenance ?? []), source.source_reference, ...(fallback.provenance ?? [])] }, graph);
    const failed = failedDigitalTwin({ tenantId, sourceReference: source.source_reference, attemptedSource: source.display_name, failureReason: source.failure_reason || String(source.perception_diagnostics?.failures ?? 'Retrieval failed and no equivalent observation was available.'), fallbackAttempts: source.fallback_sources?.map((item) => item.source_reference) ?? [] });
    failed.metadata = { ...failed.metadata, perceptionDiagnostics: source.perception_diagnostics };
    event(graph, 'twin_created', `Failed DigitalTwinObject created: ${failed.twin_id}`, { twin_id: failed.twin_id });
    return failed;
  }
  const objectType = source.object_type ?? (source.source_type.includes('spreadsheet') ? 'spreadsheet' : source.source_type.includes('code') ? 'code_file' : source.source_type.includes('web') ? 'web_article' : source.source_type.includes('pdf') ? 'pdf' : source.source_type.includes('email') ? 'email' : source.source_type.includes('crm') ? 'crm_record' : 'document');
  const twin = createDigitalTwinObject({ tenantId, objectType, displayName: source.display_name, sourceType: source.source_type, sourceReference: source.source_reference, content: source.content, provenance: source.provenance ?? [source.source_reference], linkedOperationalObjects: source.related_operational_objects ?? [], metadata: { perceptionDiagnostics: source.perception_diagnostics, canonicalUrl: source.perception_diagnostics?.canonical_url, adapterConfidence: source.adapter_confidence }, retrievalStatus: source.retrieval_status ?? 'ready', renderStatus: source.render_status, normalizationStatus: source.normalization_status, anchors: source.anchors });
  persistDigitalTwinObject(twin);
  event(graph, 'twin_created', `DigitalTwinObject created: ${twin.twin_id}`, { twin_id: twin.twin_id });
  event(graph, 'anchors_created', `${twin.evidence_anchors.length} anchor(s) created.`, { twin_id: twin.twin_id });
  return twin;
}

function observationsFromTwin(graph: RealityGraph, twin: DigitalTwinObject): RealityObservation[] {
  const observations = twin.evidence_anchors.map((anchor) => {
    const text = anchor.text_span || twin.display_name;
    const normalized = normalize(text);
    const lower = normalized;
    const observation_type: RealityObservation['observation_type'] = /missing|unknown|needed|need /.test(lower) ? 'unknown' : /assum|likely|probably/.test(lower) ? 'assumption' : /risk|danger|churn/.test(lower) ? 'risk' : /block|stuck|cannot|failed|unavailable/.test(lower) ? 'blocker' : /opportun|revenue|cash|profit|deal/.test(lower) ? 'opportunity' : /repair|broken|bug|fix/.test(lower) ? 'repair_signal' : /capacity|owner|resource|bottleneck/.test(lower) ? 'capacity_signal' : /\b\d+(?:\.\d+)?%?|\$\d+/.test(lower) ? 'numeric_fact' : /\b20\d{2}-\d{2}-\d{2}\b|\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(lower) ? 'date' : 'claim';
    return { observation_id: id('obs'), graph_id: graph.graph_id, twin_id: twin.twin_id, anchor_id: anchor.anchor_id, source_reference: twin.source_reference, provenance: twin.provenance, extraction_method: 'anchor_text_rules_v1', observation_type, text, normalized_text: normalized, confidence: Math.min(anchor.confidence, twin.retrieval_status === 'failed' ? 0.25 : 0.75), timestamp: now(), related_operational_objects: twin.linked_operational_objects, related_evidence_records: [] } satisfies RealityObservation;
  });
  event(graph, 'observations_extracted', `${observations.length} observation(s) extracted.`, { twin_id: twin.twin_id });
  return observations;
}

function originGroups(observations: RealityObservation[], graph: RealityGraph): ObservationOriginGroup[] {
  const groups = new Map<string, RealityObservation[]>();
  for (const observation of observations.filter((item) => item.observation_type !== 'unknown')) {
    const key = observation.normalized_text.replace(/\b\d+(?:\.\d+)?\b/g, '#').slice(0, 120);
    groups.set(key, [...(groups.get(key) ?? []), observation]);
  }
  const result: ObservationOriginGroup[] = [];
  for (const [key, items] of groups.entries()) {
    if (items.length < 2) continue;
    result.push({ origin_group_id: id('origin'), normalized_origin_claim: key, observation_ids: items.map((item) => item.observation_id), canonical_observation_id: items[0].observation_id, duplicate_count: items.length, confidence_ceiling: 0.68 });
  }
  if (result.length) event(graph, 'duplicate_group_detected', `${result.length} repeated-origin group(s) detected.`);
  return result;
}

function buildGraph(tenantId: string, question: string): RealityGraph {
  const created = now();
  return { graph_id: id('reality'), tenant_id: tenantId, question, observations: [], claims: [], conflicts: [], unknowns: [], assumptions: [], relationships: [], edges: [], origin_groups: [], related_twin_ids: [], unavailable_twin_ids: [], construction_events: [], created_at: created, updated_at: created };
}

export function constructReality(input: { tenantId: string; question: string; sources: RealityConstructSource[] }): { graph: RealityGraph; evidencePacket: EvidencePacket } {
  if (!input.sources.length) throw new Error('REALITY_CONSTRUCTION_REQUIRED: Raw reasoning requires at least one source or explicit failed source twin.');
  const graph = buildGraph(input.tenantId, input.question);
  const twins = input.sources.map((source) => sourceToTwin(input.tenantId, source, graph));
  graph.related_twin_ids = twins.map((twin) => twin.twin_id);
  graph.unavailable_twin_ids = twins.filter((twin) => twin.retrieval_status === 'failed' || twin.render_status === 'unavailable').map((twin) => twin.twin_id);
  graph.observations = twins.flatMap((twin) => observationsFromTwin(graph, twin));
  graph.origin_groups = originGroups(graph.observations, graph);
  if (graph.origin_groups.length === 0) {
    const seen = new Map<string, RealityObservation[]>();
    for (const obs of graph.observations) {
      const key = obs.normalized_text.replace(/\b\d+(?:\.\d+)?\b/g, '#').slice(0, 120);
      seen.set(key, [...(seen.get(key) ?? []), obs]);
    }
    graph.origin_groups = [...seen.entries()].filter(([, items]) => items.length > 1).map(([key, items]) => ({ origin_group_id: id('origin'), normalized_origin_claim: key, observation_ids: items.map((item) => item.observation_id), canonical_observation_id: items[0].observation_id, duplicate_count: items.length, confidence_ceiling: 0.68 }));
  }
  for (const group of graph.origin_groups) for (const observation of graph.observations) if (group.observation_ids.includes(observation.observation_id)) observation.origin_group_id = group.origin_group_id;
  graph.claims = graph.observations.filter((obs) => obs.observation_type === 'claim' || obs.observation_type === 'numeric_fact' || obs.observation_type === 'opportunity').map((obs) => ({ claim_id: id('claim'), observation_id: obs.observation_id, normalized_claim: obs.normalized_text, confidence: obs.origin_group_id ? Math.min(obs.confidence, 0.68) : obs.confidence }));
  graph.unknowns = graph.observations.filter((obs) => obs.observation_type === 'unknown').map((obs) => ({ unknown_id: id('unknown'), summary: obs.text, related_observation_ids: [obs.observation_id] }));
  graph.assumptions = graph.observations.filter((obs) => obs.observation_type === 'assumption').map((obs) => ({ assumption_id: id('assumption'), summary: obs.text, related_observation_ids: [obs.observation_id] }));
  const support = graph.observations.filter((obs) => ['claim', 'numeric_fact', 'opportunity', 'date', 'entity'].includes(obs.observation_type));
  const conflict = graph.observations.filter((obs) => ['risk', 'blocker', 'repair_signal', 'capacity_signal'].includes(obs.observation_type));
  if (conflict.length) { graph.conflicts = [{ conflict_id: id('conflict'), observation_ids: conflict.map((obs) => obs.observation_id), summary: 'Operational risk/blocker observations conflict with immediate execution certainty.', severity: 'medium' }]; event(graph, 'conflict_detected', graph.conflicts[0].summary); }
  graph.edges = graph.observations.flatMap((obs) => [{ edge_id: id('edge'), from_id: obs.twin_id, to_id: obs.observation_id, edge_type: 'twin_observation', confidence: obs.confidence }, { edge_id: id('edge'), from_id: obs.anchor_id, to_id: obs.observation_id, edge_type: 'anchor_observation', confidence: obs.confidence }]);
  event(graph, 'evidence_graph_updated', `${graph.edges.length} graph edge(s) created.`);
  persistRealityGraph(graph);
  const records: EvidenceRecord[] = [...support, ...conflict].map((obs) => ({ evidence_id: id('ev'), source_type: 'RealityObservation', source_title: obs.source_reference, source_uri_or_reference: obs.source_reference, excerpt_or_summary: obs.text, relevance_score: obs.confidence, supports_or_conflicts: conflict.includes(obs) ? 'conflicts' : 'supports', freshness: obs.timestamp, reliability: obs.confidence, entity_links: obs.related_operational_objects, timestamp: obs.timestamp, twin_id: obs.twin_id, anchor_id: obs.anchor_id, claim_id: graph.claims.find((claim) => claim.observation_id === obs.observation_id)?.claim_id, render_target: `/api/digital-twins/${encodeURIComponent(obs.twin_id)}/render`, highlight_target: obs.anchor_id, retrieval_status: graph.unavailable_twin_ids.includes(obs.twin_id) ? 'failed' : 'ready', render_status: graph.unavailable_twin_ids.includes(obs.twin_id) ? 'unavailable' : 'ready' }));
  const packet = createEvidencePacket({ userQuestion: input.question, finalConclusion: support.length ? 'Reality graph constructed from anchored observations. Treat sources as observations, not automatic truth.' : 'Reality graph has unresolved retrieval or missing-information state.', evidence: records, assumptions: graph.assumptions.map((item) => item.summary), missingInformation: graph.unknowns.map((item) => item.summary), constraints: graph.conflicts.map((item) => item.summary), relatedEntities: [...new Set(graph.observations.flatMap((obs) => obs.related_operational_objects))], realityGraph: graph });
  event(graph, 'packet_ready', `EvidencePacket ready: ${packet.conclusion_id}`, { evidence_packet_id: packet.conclusion_id });
  persistRealityGraph(graph);
  return { graph, evidencePacket: packet };
}

export function persistRealityGraph(graph: RealityGraph): void {
  ensureRealityGraphStorage();
  withGovernedMutation({
    tenantId: graph.tenant_id,
    userId: 'reality-construction-engine',
    mutationType: 'realityGraph.persist',
    entityType: 'reality_graph',
    entityId: graph.graph_id,
    operation: 'realityGraph.persist',
    payload: { graphId: graph.graph_id, observationCount: graph.observations.length, relatedTwinCount: graph.related_twin_ids.length, updatedAt: graph.updated_at },
  }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO reality_graphs (id, tenantId, graphJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`).run(graph.graph_id, graph.tenant_id, json(graph), graph.created_at, graph.updated_at);
    database.prepare(`DELETE FROM reality_observations WHERE tenantId = ? AND graphId = ?`).run(graph.tenant_id, graph.graph_id);
    for (const observation of graph.observations) {
      database.prepare(`INSERT INTO reality_observations (id, tenantId, graphId, twinId, anchorId, observationJson, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(observation.observation_id, graph.tenant_id, graph.graph_id, observation.twin_id, observation.anchor_id, json(observation), observation.timestamp);
    }
  });
}
export function getRealityGraph(tenantId: string, graphId: string): RealityGraph | null { ensureRealityGraphStorage(); const row = getGovernanceStorage().read('realityGraph.get', (database) => database.prepare(`SELECT graphJson FROM reality_graphs WHERE tenantId = ? AND id = ?`).get(tenantId, graphId)) as { graphJson: string } | undefined; return row ? parse<RealityGraph>(row.graphJson, null as unknown as RealityGraph) : null; }
export function getRealityConstructStatus(tenantId: string, graphId: string): RealityGraph | null { return getRealityGraph(tenantId, graphId); }
