import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from '../storage/db.js';
import { constructReality, initRealityGraphStorage } from '../reality_engine/reality-construction-engine.js';
import { perceiveSources } from '../perception/adaptive-retrieval.js';
import { createPendingEvidenceDashboard, renderEvidenceDashboardState } from '../evidence_dashboard/evidence-dashboard.js';
import { evaluateCapacityGate } from '../capacity_gate/capacity-gate.js';
import { generateGovernedRepairPlan } from '../repair_engine/repair-engine.js';
import { createRepairItemFromPacket, persistCapacityGateDecision, persistEvidencePacket, persistVoiceRuntimeEvent } from '../storage/evidence-runtime.js';
import { applyVerificationToEvidencePacket, createVerificationGraph, initVerificationRuntimeStorage, narrationPrefixForState } from '../verification/verification-runtime.js';
import { buildLiveWorkspaceSnapshot, initWorkspaceStreamStorage, recordWorkspaceEvent, recordWorkspaceEventFromRuntimeEvent } from '../live_workspace/workspace-stream.js';
import { createExecutionGraph, initExecutionRuntimeStorage } from '../execution/execution-runtime.js';
import { analyzeEvidenceAcquisition } from '../active_evidence/evidence-acquisition.js';
import type { RuntimeEvent, RuntimeExecutionTrace, RuntimeNarrationSegment, RuntimeRequest, RuntimeSession, RuntimeStage, RuntimeWorkspaceUpdate } from './runtime-model.js';
import { logger } from '../utils/logging.js';

function now(): string { return new Date().toISOString(); }
function id(prefix: string): string { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }
function json(value: unknown): string { return JSON.stringify(value ?? null); }
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
let storageInitialized = false;

export function initRuntimeOrchestratorStorage(database?: DatabaseSync): void {
  if (storageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) storage.reject('runtimeOrchestrator.initialize', 'Runtime-orchestrator schema initialization must use the active governed database.');
  const governedDb = storage.db();
  initRealityGraphStorage(governedDb);
  initVerificationRuntimeStorage(governedDb);
  initWorkspaceStreamStorage(governedDb);
  initExecutionRuntimeStorage(governedDb);
  withGovernedMutation({ tenantId: 'system', userId: 'runtime-orchestrator', mutationType: 'runtimeOrchestrator.initialize', entityType: 'runtime_orchestrator_schema', entityId: 'runtime-orchestrator-v1', operation: 'runtimeOrchestrator.initialize', payload: { schema: 'runtime-orchestrator-v1' } }, (activeDb) => {
    activeDb.exec(`
      CREATE TABLE IF NOT EXISTS runtime_sessions (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, sessionJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_runtime_sessions_tenant ON runtime_sessions(tenantId, updatedAt);
      CREATE TABLE IF NOT EXISTS runtime_events (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, sessionId TEXT NOT NULL, stage TEXT NOT NULL, eventJson TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_runtime_events_session ON runtime_events(tenantId, sessionId, createdAt);
      CREATE TABLE IF NOT EXISTS runtime_workspace_updates (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, sessionId TEXT NOT NULL, updateJson TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_narration_segments (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, sessionId TEXT NOT NULL, segmentJson TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_execution_traces (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, sessionId TEXT NOT NULL, traceJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
    `);
  });
  storageInitialized = true;
}
function ensure(): void { if (!storageInitialized && isGovernanceStorageReady()) initRuntimeOrchestratorStorage(); }
function emit(trace: RuntimeExecutionTrace, stage: RuntimeStage, message: string, data?: Record<string, unknown>): RuntimeEvent {
  const event = { event_id: id('runtime_event'), session_id: trace.session_id, stage, message, timestamp: now(), data };
  trace.events.push(event); trace.updated_at = event.timestamp;
  if (trace.request?.tenantId) recordWorkspaceEventFromRuntimeEvent(trace.request.tenantId, event);
  return event;
}
function workspace(trace: RuntimeExecutionTrace, stage: RuntimeStage, patch: Partial<RuntimeWorkspaceUpdate>): RuntimeWorkspaceUpdate {
  const previous = trace.workspace_updates[trace.workspace_updates.length - 1];
  const update: RuntimeWorkspaceUpdate = { update_id: id('workspace'), session_id: trace.session_id, active_stage: stage, discovered_sources: previous?.discovered_sources ?? [], retrieval_failures: previous?.retrieval_failures ?? [], fallback_sources: previous?.fallback_sources ?? [], twins_created: previous?.twins_created ?? [], anchors_created: previous?.anchors_created ?? [], observations_extracted: previous?.observations_extracted ?? [], conflicts_detected: previous?.conflicts_detected ?? [], unknowns_detected: previous?.unknowns_detected ?? [], ...patch };
  trace.workspace_updates.push(update); return update;
}
function defaultSources(request: RuntimeRequest) { return request.sources?.length ? request.sources : [{ source_id: 'user_input', source_type: 'transcript_span', source_reference: `runtime:${request.sessionId ?? 'new'}:input`, display_name: 'Runtime user input', content: request.input }]; }
function actionRequested(input: string): boolean { return /outreach|repair|execute|implement|automation|follow[- ]?up|acquisition|route|generate|build/i.test(input); }
function problemDetected(input: string): boolean { return /broken|repair|fail|error|stuck|blocked/i.test(input); }

export async function executeRuntimeRequest(request: RuntimeRequest) {
  ensure();
  const created = now();
  const sessionId = request.sessionId || id('runtime_session');
  const trace: RuntimeExecutionTrace = { trace_id: id('runtime_trace'), session_id: sessionId, request: { ...request, sessionId }, events: [], workspace_updates: [], narration_segments: [], digital_twin_ids: [], anchor_ids: [], created_at: created, updated_at: created };
  emit(trace, 'session_started', `Runtime session ${sessionId} started.`);
  emit(trace, 'input_received', `${request.inputMode} input received.`);
  emit(trace, 'intent_classified', actionRequested(request.input) ? 'Action-capable intent classified.' : 'Informational/diagnostic intent classified.');
  emit(trace, 'retrieval_scheduled', 'Runtime scheduled source/object retrieval.');
  const requestedSources = defaultSources(request);
  const perceived = await perceiveSources({ tenantId: request.tenantId, requestId: trace.trace_id, sources: requestedSources });
  const sources = perceived.sources;
  workspace(trace, 'retrieval_scheduled', { discovered_sources: sources.map((source) => source.source_reference) });
  for (const diagnostic of perceived.diagnostics) emit(trace, 'retrieval_started', `Perception adapter ${diagnostic.adapter_used} inspected ${diagnostic.source_reference}.`, { perception_diagnostics: diagnostic });
  for (const source of sources) {
    emit(trace, 'retrieval_started', `Retrieval started for ${source.source_reference}.`);
    if (source.retrieval_status === 'failed') {
      emit(trace, 'retrieval_retrying', `Retrying failed source ${source.source_reference}.`);
      if (source.fallback_sources?.length) emit(trace, 'retrieval_fallback_started', `Fallback started for ${source.source_reference}.`);
      emit(trace, 'retrieval_failed_visible', `Failed retrieval is visible for ${source.source_reference}.`);
      workspace(trace, 'retrieval_failed_visible', { retrieval_failures: [source.source_reference], fallback_sources: source.fallback_sources?.map((fallback) => fallback.source_reference) ?? [] });
    } else {
      emit(trace, 'retrieval_completed', `Retrieval completed for ${source.source_reference}.`);
    }
  }
  emit(trace, 'reality_construction_started', 'Reality Construction started.');
  const { graph, evidencePacket } = constructReality({ tenantId: request.tenantId, question: request.input, sources });
  const verificationGraph = createVerificationGraph({ tenantId: request.tenantId, realityGraph: graph });
  applyVerificationToEvidencePacket(evidencePacket, verificationGraph);
  emit(trace, 'reality_graph_updated', `VerificationGraph ready: ${verificationGraph.verification_graph_id}.`, { verification_graph_id: verificationGraph.verification_graph_id, verification_summary: verificationGraph.summary });
  const visibleRetrievalFailures = sources.filter((source) => source.retrieval_status === 'failed').map((source) => source.source_reference);
  const visibleRenderFailures = [...new Set([...perceived.diagnostics.filter((diagnostic) => diagnostic.final_status === 'render_failed' || diagnostic.failures.length > 0).map((diagnostic) => diagnostic.source_reference), ...sources.filter((source) => source.render_status === 'partial' || source.render_status === 'failed' || source.render_status === 'unavailable').map((source) => source.source_reference)])];
  evidencePacket.retrieval_failures = [...new Set([...(evidencePacket.retrieval_failures ?? []), ...visibleRetrievalFailures])];
  evidencePacket.render_failures = [...new Set([...(evidencePacket.render_failures ?? []), ...visibleRenderFailures])];
  if (visibleRetrievalFailures.length || visibleRenderFailures.length) {
    evidencePacket.missing_information = [...new Set([...evidencePacket.missing_information, ...visibleRetrievalFailures.map((source) => `Retrieval failed and required fallback handling: ${source}`), ...visibleRenderFailures.map((source) => `Render/perception limitation recorded for: ${source}`)])];
    evidencePacket.confidence_score = Math.min(evidencePacket.confidence_score, 0.72);
    evidencePacket.confidence_label = evidencePacket.confidence_score >= 0.8 ? 'high' : evidencePacket.confidence_score >= 0.55 ? 'medium' : 'low';
  }
  const evidenceAcquisition = analyzeEvidenceAcquisition({ tenantId: request.tenantId, packet: evidencePacket });
  emit(trace, 'retrieval_scheduled', `Active evidence acquisition planned ${evidenceAcquisition.retrieval_plan.ordered_actions.length} high-gain retrieval action(s).`, { uncertainty_score: evidenceAcquisition.uncertainty.uncertainty_score, expected_information_gain: evidenceAcquisition.retrieval_plan.expected_gain, evidence_gap_count: evidenceAcquisition.gaps.length, retrieval_plan_id: evidenceAcquisition.retrieval_plan.plan_id });
  recordWorkspaceEvent({ tenant_id: request.tenantId, session_id: sessionId, event_type: 'retrieval_progress', runtime_stage: 'active_evidence_acquisition_planned', title: 'Active evidence acquisition planned', detail: 'Uncertainty, evidence gaps, information gain, retrieval plan, and stop criteria are visible in the workspace.', evidence_packet_id: evidencePacket.conclusion_id, payload: { uncertainty: evidenceAcquisition.uncertainty, evidence_gaps: evidenceAcquisition.gaps, retrieval_plan: evidenceAcquisition.retrieval_plan, executive_uncertainty_summary: evidenceAcquisition.executive_summary } });
  trace.reality_graph_id = graph.graph_id; trace.evidence_packet_id = evidencePacket.conclusion_id; trace.digital_twin_ids = graph.related_twin_ids; trace.anchor_ids = evidencePacket.highlighted_anchors;
  emit(trace, 'twin_created', `${graph.related_twin_ids.length} DigitalTwinObject(s) ready.`, { digital_twin_ids: graph.related_twin_ids });
  emit(trace, 'anchors_created', `${trace.anchor_ids.length} anchor(s) linked.`);
  emit(trace, 'observations_extracted', `${graph.observations.length} observation(s) extracted.`);
  emit(trace, 'reality_graph_updated', `RealityGraph ready: ${graph.graph_id}.`);
  persistEvidencePacket({ tenantId: request.tenantId, packet: evidencePacket, conversationId: request.conversationId ?? sessionId, sessionId });
  emit(trace, 'evidence_packet_created', `EvidencePacket created: ${evidencePacket.conclusion_id}.`);
  let capacity = null;
  if (actionRequested(request.input)) {
    emit(trace, 'capacity_gate_started', 'Capacity gate started.');
    capacity = evaluateCapacityGate({ requestedWork: request.input, owner: request.userId, resourcesRequired: ['operator capacity'], resourcesAvailable: [], demandRisk: 'medium' });
    evidencePacket.operational_constraints.push(capacity.explanation, ...capacity.bottlenecks);
    evidencePacket.recommended_actions = [capacity.feasible_alternative];
    persistCapacityGateDecision(request.tenantId, capacity, evidencePacket.conclusion_id);
    emit(trace, 'capacity_gate_completed', `Capacity gate decision: ${capacity.decision}.`);
  }
  if (problemDetected(request.input) && !evidencePacket.repair_plan) {
    evidencePacket.repair_plan = generateGovernedRepairPlan({ problem: request.input, components: ['runtime orchestrator', 'digital twin workspace'], capacity: { requestedWork: request.input, owner: request.userId, resourcesRequired: ['operator capacity'], resourcesAvailable: [], currentBottlenecks: capacity?.bottlenecks ?? ['capacity not confirmed'] } });
    evidencePacket.validation_steps = [...new Set([...evidencePacket.validation_steps, ...evidencePacket.repair_plan.validation_steps])];
    evidencePacket.success_criteria = [...new Set([...evidencePacket.success_criteria, ...evidencePacket.repair_plan.success_criteria])];
    persistEvidencePacket({ tenantId: request.tenantId, packet: evidencePacket, conversationId: request.conversationId ?? sessionId, sessionId });
  }
  const repairItem = problemDetected(request.input) ? createRepairItemFromPacket(request.tenantId, evidencePacket) : null;
  if (repairItem) { trace.repair_item_id = repairItem.repair_item_id; emit(trace, 'repair_plan_created', `Repair item created: ${repairItem.repair_item_id}.`); }
  const executionGraph = createExecutionGraph({ tenantId: request.tenantId, sessionId, requestText: request.input, packet: evidencePacket, capacity, repairItemId: repairItem?.repair_item_id ?? null, realityGraphId: graph.graph_id, verificationGraphId: verificationGraph.verification_graph_id });
  if (executionGraph) emit(trace, 'workspace_updated', `ExecutionGraph ready: ${executionGraph.execution_graph_id}.`, { execution_graph_id: executionGraph.execution_graph_id, execution_state: executionGraph.plan.actions[0].state });
  const dashboard = renderEvidenceDashboardState(evidencePacket, request.inputMode === 'voice' ? 'narrating' : 'ready_to_narrate');
  const finalWorkspace = workspace(trace, 'workspace_updated', { twins_created: graph.related_twin_ids, anchors_created: evidencePacket.highlighted_anchors, observations_extracted: graph.observations.map((obs) => obs.observation_id), conflicts_detected: graph.conflicts.map((conflict) => conflict.conflict_id), unknowns_detected: graph.unknowns.map((unknown) => unknown.unknown_id), capacity_decision: capacity, repair_plan: repairItem, evidence_packet_id: evidencePacket.conclusion_id });
  emit(trace, 'workspace_updated', 'Digital Twin Workspace updated.', { dashboard_id: dashboard.dashboard_id });
  // Voice replies are spoken cue-by-cue (each segment = one Kokoro synth + playback),
  // so cap voice to the 2 most salient observations for a concise, fast turnaround;
  // typed/chat keeps the fuller 4-observation narration.
  const maxSegments = request.inputMode === 'voice' ? 2 : 4;
  const transcriptOnly = requestedSources.length === 1
    && requestedSources[0]?.source_type === 'transcript_span'
    && requestedSources[0]?.content?.trim() === request.input.trim();
  const segments: RuntimeNarrationSegment[] = transcriptOnly
    ? [{
        segment_id: id('segment'),
        text: evidencePacket.final_conclusion,
        related_claim_ids: graph.claims.map((claim) => claim.claim_id),
        related_observation_ids: graph.observations.map((observation) => observation.observation_id),
        twin_id: graph.observations[0]?.twin_id,
        anchor_id: graph.observations[0]?.anchor_id,
        highlight_event: 'anchor_highlight_requested',
        sequence_index: 0,
      }]
    : graph.observations.slice(0, maxSegments).map((obs, index) => { const verificationNode = verificationGraph.nodes.find((node) => node.observation_id === obs.observation_id); const prefix = verificationNode ? narrationPrefixForState(verificationNode.primary_state) : 'I observed'; return { segment_id: id('segment'), text: `${prefix}: ${obs.text}`, related_claim_ids: graph.claims.filter((claim) => claim.observation_id === obs.observation_id).map((claim) => claim.claim_id), related_observation_ids: [obs.observation_id], twin_id: obs.twin_id, anchor_id: obs.anchor_id, highlight_event: 'anchor_highlight_requested', sequence_index: index }; });
  trace.narration_segments.push(...segments);
  emit(trace, 'narration_started', 'Narration plan started.');
  for (const segment of segments) {
    emit(trace, 'narration_anchor_highlighted', `Anchor highlighted for segment ${segment.sequence_index}.`, { anchor_id: segment.anchor_id, twin_id: segment.twin_id });
    persistVoiceRuntimeEvent({ session_id: sessionId, tenant_id: request.tenantId, conversation_id: request.conversationId ?? sessionId, turn_index: segment.sequence_index + 1, previous_state: 'speaking', next_state: 'speaking', event: 'anchor_highlight_requested', reason: segment.text, timestamp: now(), evidence_packet_id: evidencePacket.conclusion_id, dashboard_id: dashboard.dashboard_id, runtime_context: { segment } });
  }
  if (request.simulateTtsFailure) emit(trace, 'session_recovered', 'TTS failed; workspace and EvidencePacket preserved for text fallback.', { recovery_action: 'text_fallback' });
  emit(trace, 'narration_completed', request.simulateTtsFailure ? 'Narration completed by text fallback.' : 'Narration completed.');
  emit(trace, 'request_completed', 'Runtime request completed.');
  const session: RuntimeSession = { session_id: sessionId, tenant_id: request.tenantId, user_id: request.userId, conversation_id: request.conversationId ?? sessionId, current_stage: 'request_completed', latest_evidence_packet_id: evidencePacket.conclusion_id, latest_reality_graph_id: graph.graph_id, workspace: finalWorkspace, created_at: created, updated_at: now() };
  persistRuntimeCheckpoint(session, trace);
  return { session, trace, realityGraph: graph, verificationGraph, executionGraph, evidencePacket, evidenceDashboard: dashboard, pendingEvidenceDashboard: createPendingEvidenceDashboard(request.input), liveWorkspace: buildLiveWorkspaceSnapshot({ tenantId: request.tenantId, sessionId, lastWorkspaceUpdate: finalWorkspace }), workspace: finalWorkspace, narrationSegments: segments, capacityDecision: capacity, repairItem, solomonResponse: evidencePacket.final_conclusion, answer: evidencePacket.final_conclusion, confidence: evidencePacket.confidence_score, sessionHistory: { sessionId } };
}

/**
 * Compact trace for a read-only tool that has already produced its observation
 * and source proof. It preserves the same render-before-speak packet contract and
 * durable audit checkpoint without constructing unrelated CRM/reality/capacity
 * graphs. This is a separate graph lane, not a fabricated reconstruction: every
 * event below is emitted as the corresponding transition occurs.
 */
export function executeCompactReadOnlyRuntimeRequest(request: RuntimeRequest, observation: { answer: string; sourceRef: string; proofId: string }) {
  ensure();
  const created = now();
  const sessionId = request.sessionId || id('runtime_session');
  const trace: RuntimeExecutionTrace = { trace_id:id('runtime_trace'), session_id:sessionId, request:{...request,sessionId}, events:[], workspace_updates:[], narration_segments:[], digital_twin_ids:[], anchor_ids:[], created_at:created, updated_at:created };
  emit(trace, 'session_started', `Runtime session ${sessionId} started.`);
  emit(trace, 'input_received', `${request.inputMode} input received.`);
  emit(trace, 'intent_classified', 'Read-only live-tool intent classified.');
  emit(trace, 'retrieval_scheduled', 'Live-tool source retrieval scheduled.');
  emit(trace, 'retrieval_started', `Retrieval started for ${observation.sourceRef}.`);
  emit(trace, 'retrieval_completed', `Retrieval completed for ${observation.sourceRef}.`);
  const observationId = id('observation');
  trace.evidence_packet_id = observation.proofId;
  trace.anchor_ids = [observationId];
  const update = workspace(trace, 'workspace_updated', {
    discovered_sources:[observation.sourceRef], observations_extracted:[observationId],
    evidence_packet_id:observation.proofId,
  });
  emit(trace, 'evidence_packet_created', `Live proof attached: ${observation.proofId}.`);
  emit(trace, 'workspace_updated', 'Live evidence workspace updated.');
  trace.narration_segments.push({ segment_id:id('segment'), text:observation.answer, related_claim_ids:[], related_observation_ids:[observationId], highlight_event:'anchor_highlight_requested', sequence_index:0 });
  emit(trace, 'narration_started', 'Narration plan started.');
  emit(trace, 'narration_anchor_highlighted', 'Live evidence highlighted for narration.', { observation_id:observationId });
  emit(trace, 'narration_completed', 'Narration plan completed.');
  emit(trace, 'request_completed', 'Runtime request completed.');
  const session: RuntimeSession = { session_id:sessionId, tenant_id:request.tenantId, user_id:request.userId, conversation_id:request.conversationId ?? sessionId, current_stage:'request_completed', latest_evidence_packet_id:observation.proofId, workspace:update, created_at:created, updated_at:now() };
  // The trace already exists and the response packet can render immediately.
  // SQLite checkpointing is durable work, not a prerequisite for speaking a
  // read-only observation. Defer it off the voice critical path; failures remain
  // visible in the normal governed mutation audit rather than delaying audio.
  setImmediate(() => {
    try { persistRuntimeCheckpoint(session, trace); }
    catch (error) { logger.failClosed('runtime-orchestrator', 'Compact read-only checkpoint failed', error); }
  });
  return { session, trace };
}

function writeRuntimeSession(db: DatabaseSync, session: RuntimeSession): void {
  const existing = db.prepare(`SELECT tenantId FROM runtime_sessions WHERE id = ?`).get(session.session_id) as { tenantId: string } | undefined;
  if (existing && existing.tenantId !== session.tenant_id) throw new Error('TENANT_ENTITY_ID_COLLISION: runtime session ID is already owned by another tenant');
  db.prepare(`INSERT OR REPLACE INTO runtime_sessions (id, tenantId, sessionJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`).run(session.session_id, session.tenant_id, json(session), session.created_at, session.updated_at);
}
function writeRuntimeTrace(db: DatabaseSync, tenantId: string, trace: RuntimeExecutionTrace): void {
  const traceOwner = db.prepare(`SELECT tenantId, sessionId FROM runtime_execution_traces WHERE id = ?`).get(trace.trace_id) as { tenantId: string; sessionId: string } | undefined;
  if (traceOwner && (traceOwner.tenantId !== tenantId || traceOwner.sessionId !== trace.session_id)) throw new Error('TENANT_ENTITY_ID_COLLISION: runtime trace ID is already bound to another tenant or session');
  for (const event of trace.events) {
    const owner = db.prepare(`SELECT tenantId, sessionId FROM runtime_events WHERE id = ?`).get(event.event_id) as { tenantId: string; sessionId: string } | undefined;
    if (owner && (owner.tenantId !== tenantId || owner.sessionId !== trace.session_id)) throw new Error('TENANT_ENTITY_ID_COLLISION: runtime event ID is already bound to another tenant or session');
    db.prepare(`INSERT OR REPLACE INTO runtime_events (id, tenantId, sessionId, stage, eventJson, createdAt) VALUES (?, ?, ?, ?, ?, ?)`).run(event.event_id, tenantId, trace.session_id, event.stage, json(event), event.timestamp);
  }
  for (const update of trace.workspace_updates) {
    const owner = db.prepare(`SELECT tenantId, sessionId FROM runtime_workspace_updates WHERE id = ?`).get(update.update_id) as { tenantId: string; sessionId: string } | undefined;
    if (owner && (owner.tenantId !== tenantId || owner.sessionId !== trace.session_id)) throw new Error('TENANT_ENTITY_ID_COLLISION: runtime workspace-update ID is already bound to another tenant or session');
    db.prepare(`INSERT OR REPLACE INTO runtime_workspace_updates (id, tenantId, sessionId, updateJson, createdAt) VALUES (?, ?, ?, ?, ?)`).run(update.update_id, tenantId, trace.session_id, json(update), now());
  }
  for (const segment of trace.narration_segments) {
    const owner = db.prepare(`SELECT tenantId, sessionId FROM runtime_narration_segments WHERE id = ?`).get(segment.segment_id) as { tenantId: string; sessionId: string } | undefined;
    if (owner && (owner.tenantId !== tenantId || owner.sessionId !== trace.session_id)) throw new Error('TENANT_ENTITY_ID_COLLISION: runtime narration-segment ID is already bound to another tenant or session');
    db.prepare(`INSERT OR REPLACE INTO runtime_narration_segments (id, tenantId, sessionId, segmentJson, createdAt) VALUES (?, ?, ?, ?, ?)`).run(segment.segment_id, tenantId, trace.session_id, json(segment), now());
  }
  db.prepare(`INSERT OR REPLACE INTO runtime_execution_traces (id, tenantId, sessionId, traceJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`).run(trace.trace_id, tenantId, trace.session_id, json(trace), trace.created_at, trace.updated_at);
}
export function persistRuntimeSession(session: RuntimeSession): void { ensure(); withGovernedMutation({ tenantId: session.tenant_id, userId: 'runtime-orchestrator', mutationType: 'runtimeOrchestrator.persistSession', entityType: 'runtime_session', entityId: session.session_id, operation: 'runtimeOrchestrator.persistSession', payload: { sessionId: session.session_id, stage: session.current_stage, updatedAt: session.updated_at } }, (database) => { writeRuntimeSession(database, session); }); }
export function persistRuntimeTrace(tenantId: string, trace: RuntimeExecutionTrace): void { ensure(); if (tenantId !== trace.request.tenantId || trace.request.sessionId && trace.request.sessionId !== trace.session_id) getGovernanceStorage().reject('runtimeOrchestrator.persistTrace', 'Runtime trace authority does not match its tenant or session.'); withGovernedMutation({ tenantId, userId: 'runtime-orchestrator', mutationType: 'runtimeOrchestrator.persistTrace', entityType: 'runtime_execution_trace', entityId: trace.trace_id, operation: 'runtimeOrchestrator.persistTrace', payload: { traceId: trace.trace_id, sessionId: trace.session_id, eventCount: trace.events.length, workspaceUpdateCount: trace.workspace_updates.length, narrationSegmentCount: trace.narration_segments.length } }, (database) => { writeRuntimeTrace(database, tenantId, trace); }); }
export function persistRuntimeCheckpoint(session: RuntimeSession, trace: RuntimeExecutionTrace): void { ensure(); if (session.tenant_id !== trace.request.tenantId || session.session_id !== trace.session_id) getGovernanceStorage().reject('runtimeOrchestrator.persistCheckpoint', 'Runtime checkpoint session and trace authority do not match.'); withGovernedMutation({ tenantId: session.tenant_id, userId: 'runtime-orchestrator', mutationType: 'runtimeOrchestrator.persistCheckpoint', entityType: 'runtime_checkpoint', entityId: trace.trace_id, operation: 'runtimeOrchestrator.persistCheckpoint', payload: { sessionId: session.session_id, traceId: trace.trace_id, stage: session.current_stage, eventCount: trace.events.length, workspaceUpdateCount: trace.workspace_updates.length, narrationSegmentCount: trace.narration_segments.length } }, (database) => { writeRuntimeSession(database, session); writeRuntimeTrace(database, session.tenant_id, trace); }); }
export function listRuntimeSessions(tenantId: string): RuntimeSession[] { ensure(); return (getGovernanceStorage().read('runtimeOrchestrator.listSessions', (database) => database.prepare(`SELECT sessionJson FROM runtime_sessions WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT 50`).all(tenantId)) as Array<{ sessionJson: string }>).map((row) => parse<RuntimeSession>(row.sessionJson, null as unknown as RuntimeSession)).filter(Boolean); }
export function getRuntimeSession(tenantId: string, sessionId: string): RuntimeSession | null { return listRuntimeSessions(tenantId).find((session) => session.session_id === sessionId) ?? null; }
export function listRuntimeEvents(tenantId: string, sessionId: string): RuntimeEvent[] { ensure(); return (getGovernanceStorage().read('runtimeOrchestrator.listEvents', (database) => database.prepare(`SELECT eventJson FROM runtime_events WHERE tenantId = ? AND sessionId = ? ORDER BY createdAt`).all(tenantId, sessionId)) as Array<{ eventJson: string }>).map((row) => parse<RuntimeEvent>(row.eventJson, null as unknown as RuntimeEvent)).filter(Boolean); }
export function listRuntimeWorkspaceUpdates(tenantId: string, sessionId: string): RuntimeWorkspaceUpdate[] { ensure(); return (getGovernanceStorage().read('runtimeOrchestrator.listWorkspaceUpdates', (database) => database.prepare(`SELECT updateJson FROM runtime_workspace_updates WHERE tenantId = ? AND sessionId = ? ORDER BY createdAt`).all(tenantId, sessionId)) as Array<{ updateJson: string }>).map((row) => parse<RuntimeWorkspaceUpdate>(row.updateJson, null as unknown as RuntimeWorkspaceUpdate)).filter(Boolean); }
