import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from './db.js';
import type { EvidencePacket } from '../evidence_engine/evidence-model.js';
import type { OperationalObject } from '../operational_objects/operational-objects.js';
import type { CapacityGateResult } from '../capacity_gate/capacity-gate.js';
import type { ConversationRetrievalResult } from '../retrieval/conversation-aware-retrieval.js';
import type { ExecutiveOperationsBrief } from '../executive_brief/executive-brief.js';
import { sha256 } from '../utils/hashing.js';

function now(): string { return new Date().toISOString(); }
function json(value: unknown): string { return JSON.stringify(value ?? null); }
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
let evidenceStorageInitialized = false;
let commandStorageInitialized = false;

export function initEvidenceRuntimeStorage(database?: DatabaseSync): void {
  if (evidenceStorageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) storage.reject('evidenceRuntime.initialize', 'Evidence schema initialization must use the active governed database.');
  withGovernedMutation({ tenantId: 'system', userId: 'evidence-runtime', mutationType: 'evidenceRuntime.initialize', entityType: 'evidence_schema', entityId: 'evidence-runtime-v1', operation: 'evidenceRuntime.initialize', payload: { schema: 'evidence-runtime-v1' } }, (governedDb) => {
    governedDb.exec(`
      CREATE TABLE IF NOT EXISTS evidence_packets (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        conversationId TEXT,
        sessionId TEXT,
        userQuestion TEXT NOT NULL,
        finalConclusion TEXT NOT NULL,
        packetJson TEXT NOT NULL,
        integrityHash TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evidence_packets_tenant_recent ON evidence_packets(tenantId, updatedAt);
      CREATE INDEX IF NOT EXISTS idx_evidence_packets_conversation ON evidence_packets(tenantId, conversationId, updatedAt);
      CREATE TABLE IF NOT EXISTS evidence_records (
        id TEXT PRIMARY KEY,
        packetId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        sourceType TEXT NOT NULL,
        sourceReference TEXT NOT NULL,
        relatedEntitiesJson TEXT NOT NULL,
        recordJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evidence_records_source ON evidence_records(tenantId, sourceType, updatedAt);
      CREATE TABLE IF NOT EXISTS operational_objects (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        entityType TEXT NOT NULL,
        displayName TEXT NOT NULL,
        sourceReference TEXT NOT NULL,
        relatedEntitiesJson TEXT NOT NULL,
        keywordsJson TEXT NOT NULL,
        objectJson TEXT NOT NULL,
        confidence REAL NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_operational_objects_tenant_type ON operational_objects(tenantId, entityType, updatedAt);
      CREATE INDEX IF NOT EXISTS idx_operational_objects_source ON operational_objects(tenantId, sourceReference);
      CREATE TABLE IF NOT EXISTS capacity_gate_decisions (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        packetId TEXT,
        decision TEXT NOT NULL,
        resultJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_retrieval_results (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        conversationId TEXT,
        query TEXT NOT NULL,
        resultJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS executive_brief_snapshots (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        briefJson TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
    `);
  });
  evidenceStorageInitialized = true;
}

export function ensureEvidenceRuntimeStorage(): void { if (!evidenceStorageInitialized && isGovernanceStorageReady()) initEvidenceRuntimeStorage(); }

export function persistEvidencePacket(input: { tenantId: string; packet: EvidencePacket; conversationId?: string; sessionId?: string }): void {
  ensureEvidenceRuntimeStorage();
  const createdAt = input.packet.created_at || now();
  const updatedAt = now();
  const packetJson = json(input.packet);
  const integrityHash = sha256(packetJson);
  const records = [...input.packet.supporting_evidence, ...input.packet.conflicting_evidence];
  withGovernedMutation({ tenantId: input.tenantId, userId: 'evidence-runtime', mutationType: 'evidenceRuntime.persistPacket', entityType: 'evidence_packet', entityId: input.packet.conclusion_id, operation: 'evidenceRuntime.persistPacket', payload: { packetId: input.packet.conclusion_id, conversationId: input.conversationId ?? null, sessionId: input.sessionId ?? null, recordCount: records.length, integrityHash } }, (database) => {
    const existingPacket = database.prepare(`SELECT tenantId FROM evidence_packets WHERE id = ?`).get(input.packet.conclusion_id) as { tenantId: string } | undefined;
    if (existingPacket && existingPacket.tenantId !== input.tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION: evidence packet ID is already owned by another tenant');
    for (const record of records) {
      const existingRecord = database.prepare(`SELECT tenantId, packetId FROM evidence_records WHERE id = ?`).get(record.evidence_id) as { tenantId: string; packetId: string } | undefined;
      if (existingRecord && existingRecord.tenantId !== input.tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION: evidence record ID is already owned by another tenant');
    }
    database.prepare(`INSERT OR REPLACE INTO evidence_packets (id, tenantId, conversationId, sessionId, userQuestion, finalConclusion, packetJson, integrityHash, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.packet.conclusion_id, input.tenantId, input.conversationId ?? null, input.sessionId ?? null, input.packet.user_question, input.packet.final_conclusion, packetJson, integrityHash, createdAt, updatedAt);
    database.prepare(`DELETE FROM evidence_records WHERE tenantId = ? AND packetId = ?`).run(input.tenantId, input.packet.conclusion_id);
    for (const record of records) database.prepare(`INSERT OR REPLACE INTO evidence_records (id, packetId, tenantId, sourceType, sourceReference, relatedEntitiesJson, recordJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(record.evidence_id, input.packet.conclusion_id, input.tenantId, record.source_type, record.source_uri_or_reference, json(record.entity_links), json(record), record.timestamp || createdAt, updatedAt);
  });
}

export function getLatestEvidencePacket(tenantId: string, conversationId?: string): EvidencePacket | null {
  ensureEvidenceRuntimeStorage();
  const row = getGovernanceStorage().read('evidenceRuntime.getLatestPacket', (database) => database.prepare(conversationId ? `SELECT packetJson FROM evidence_packets WHERE tenantId = ? AND conversationId = ? ORDER BY updatedAt DESC LIMIT 1` : `SELECT packetJson FROM evidence_packets WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT 1`).get(...(conversationId ? [tenantId, conversationId] : [tenantId]))) as { packetJson: string } | undefined;
  return row ? parse<EvidencePacket>(row.packetJson, null as unknown as EvidencePacket) : null;
}

export function persistOperationalObjects(tenantId: string, objects: OperationalObject[]): void {
  ensureEvidenceRuntimeStorage();
  if (objects.length === 0) return;
  const timestamp = now();
  const batchId = `operational-object-batch:${sha256(objects.map((object) => object.entity_id).sort().join('\n'))}`;
  withGovernedMutation({ tenantId, userId: 'evidence-runtime', mutationType: 'evidenceRuntime.persistOperationalObjects', entityType: 'operational_object_batch', entityId: batchId, operation: 'evidenceRuntime.persistOperationalObjects', payload: { batchId, objectCount: objects.length, entityTypes: [...new Set(objects.map((object) => object.entity_type))] } }, (database) => {
    for (const object of objects) {
      const existing = database.prepare(`SELECT tenantId FROM operational_objects WHERE id = ?`).get(object.entity_id) as { tenantId: string } | undefined;
      if (existing && existing.tenantId !== tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION: operational object ID is already owned by another tenant');
      database.prepare(`INSERT OR REPLACE INTO operational_objects (id, tenantId, entityType, displayName, sourceReference, relatedEntitiesJson, keywordsJson, objectJson, confidence, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT createdAt FROM operational_objects WHERE id = ? AND tenantId = ?), ?), ?)`).run(object.entity_id, tenantId, object.entity_type, object.display_name, object.source_reference, json(object.related_entities), json(object.retrieval_keywords), json(object), object.confidence, object.entity_id, tenantId, object.last_updated || timestamp, timestamp);
    }
  });
}

export function listOperationalObjects(tenantId: string, filters: { entityType?: string; sourceType?: string; limit?: number } = {}): OperationalObject[] {
  ensureEvidenceRuntimeStorage();
  const requestedLimit = Number(filters.limit ?? 100);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(250, Math.trunc(requestedLimit))) : 100;
  const rows = getGovernanceStorage().read('evidenceRuntime.listOperationalObjects', (database) => filters.entityType || filters.sourceType
    ? database.prepare(`SELECT objectJson FROM operational_objects WHERE tenantId = ? AND entityType = ? ORDER BY updatedAt DESC LIMIT ?`).all(tenantId, (filters.entityType ?? filters.sourceType) as string, limit)
    : database.prepare(`SELECT objectJson FROM operational_objects WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT ?`).all(tenantId, limit));
  return (rows as Array<{ objectJson: string }>).map((row) => parse<OperationalObject>(row.objectJson, null as unknown as OperationalObject)).filter(Boolean);
}

export function searchOperationalObjects(tenantId: string, query: string, limit = 25): OperationalObject[] {
  const tokens = query.toLowerCase().split(/\W+/).filter((token) => token.length > 2);
  return listOperationalObjects(tenantId, { limit: 250 })
    .map((object) => ({ object, score: [object.display_name, object.notes, ...object.retrieval_keywords].join(' ').toLowerCase().split(/\W+/).filter((token) => tokens.includes(token)).length }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.object);
}

export function persistCapacityGateDecision(tenantId: string, result: CapacityGateResult, packetId?: string): void {
  ensureEvidenceRuntimeStorage();
  const timestamp = now();
  const decisionId = `cap_${timestamp}_${Math.random().toString(36).slice(2, 8)}`;
  withGovernedMutation({ tenantId, userId: 'evidence-runtime', mutationType: 'evidenceRuntime.persistCapacityDecision', entityType: 'capacity_gate_decision', entityId: decisionId, operation: 'evidenceRuntime.persistCapacityDecision', payload: { decisionId, packetId: packetId ?? null, decision: result.decision } }, (database) => { database.prepare(`INSERT INTO capacity_gate_decisions (id, tenantId, packetId, decision, resultJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(decisionId, tenantId, packetId ?? null, result.decision, json(result), timestamp, timestamp); });
}

export function persistConversationRetrieval(input: { tenantId: string; conversationId?: string; result: ConversationRetrievalResult }): void {
  ensureEvidenceRuntimeStorage();
  const timestamp = now();
  const retrievalId = `retr_${timestamp}_${Math.random().toString(36).slice(2, 8)}`;
  withGovernedMutation({ tenantId: input.tenantId, userId: 'evidence-runtime', mutationType: 'evidenceRuntime.persistConversationRetrieval', entityType: 'conversation_retrieval_result', entityId: retrievalId, operation: 'evidenceRuntime.persistConversationRetrieval', payload: { retrievalId, conversationId: input.conversationId ?? null, queryHash: sha256(input.result.query) } }, (database) => { database.prepare(`INSERT INTO conversation_retrieval_results (id, tenantId, conversationId, query, resultJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(retrievalId, input.tenantId, input.conversationId ?? null, input.result.query, json(input.result), timestamp, timestamp); });
}

export function persistExecutiveBriefSnapshot(tenantId: string, brief: ExecutiveOperationsBrief): void {
  ensureEvidenceRuntimeStorage();
  const timestamp = now();
  const snapshotId = `brief_${timestamp}_${Math.random().toString(36).slice(2, 8)}`;
  withGovernedMutation({ tenantId, userId: 'evidence-runtime', mutationType: 'evidenceRuntime.persistExecutiveBrief', entityType: 'executive_brief_snapshot', entityId: snapshotId, operation: 'evidenceRuntime.persistExecutiveBrief', payload: { snapshotId } }, (database) => { database.prepare(`INSERT INTO executive_brief_snapshots (id, tenantId, briefJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`).run(snapshotId, tenantId, json(brief), timestamp, timestamp); });
}

export interface VoiceRuntimeEventRecord {
  session_id: string;
  tenant_id: string;
  conversation_id?: string | null;
  turn_index: number;
  previous_state: string;
  next_state: string;
  event: string;
  reason: string;
  timestamp: string;
  error_code?: string | null;
  recovery_action?: string | null;
  evidence_packet_id?: string | null;
  dashboard_id?: string | null;
  user_visible_message?: string | null;
  runtime_context?: Record<string, unknown>;
}

export interface RepairItemRecord {
  repair_item_id: string;
  tenant_id: string;
  problem_statement: string;
  root_cause: string[];
  affected_components: string[];
  blockers: string[];
  repair_sequence: string[];
  validation_steps: string[];
  success_criteria: string[];
  rollback_plan: string[];
  risk_level: string;
  owner: string;
  status: 'proposed' | 'blocked' | 'approved' | 'in_progress' | 'validating' | 'completed' | 'failed' | 'deferred';
  evidence_packet_id?: string | null;
  capacity_decision_id?: string | null;
  validation_notes?: string | null;
  created_at: string;
  updated_at: string;
}

export function initCommandRuntimeStorage(database?: DatabaseSync): void {
  if (commandStorageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) storage.reject('commandRuntime.initialize', 'Command schema initialization must use the active governed database.');
  initEvidenceRuntimeStorage(storage.db());
  withGovernedMutation({ tenantId: 'system', userId: 'command-runtime', mutationType: 'commandRuntime.initialize', entityType: 'command_schema', entityId: 'command-runtime-v1', operation: 'commandRuntime.initialize', payload: { schema: 'command-runtime-v1' } }, (governedDb) => {
    governedDb.exec(`
      CREATE TABLE IF NOT EXISTS voice_runtime_events (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        conversationId TEXT,
        turnIndex INTEGER NOT NULL,
        previousState TEXT NOT NULL,
        nextState TEXT NOT NULL,
        event TEXT NOT NULL,
        reason TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        errorCode TEXT,
        recoveryAction TEXT,
        evidencePacketId TEXT,
        dashboardId TEXT,
        userVisibleMessage TEXT,
        runtimeContextJson TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_voice_runtime_session ON voice_runtime_events(tenantId, sessionId, timestamp);
      CREATE INDEX IF NOT EXISTS idx_voice_runtime_recent ON voice_runtime_events(tenantId, timestamp);
      CREATE TABLE IF NOT EXISTS repair_items (
        id TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        problemStatement TEXT NOT NULL,
        rootCauseJson TEXT NOT NULL,
        affectedComponentsJson TEXT NOT NULL,
        blockersJson TEXT NOT NULL,
        repairSequenceJson TEXT NOT NULL,
        validationStepsJson TEXT NOT NULL,
        successCriteriaJson TEXT NOT NULL,
        rollbackPlanJson TEXT NOT NULL,
        riskLevel TEXT NOT NULL,
        owner TEXT NOT NULL,
        status TEXT NOT NULL,
        evidencePacketId TEXT,
        capacityDecisionId TEXT,
        validationNotes TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_repair_items_tenant_status ON repair_items(tenantId, status, updatedAt);
    `);
  });
  commandStorageInitialized = true;
}

export function persistVoiceRuntimeEvent(event: VoiceRuntimeEventRecord): void {
  ensureEvidenceRuntimeStorage();
  initCommandRuntimeStorage();
  const eventId = `voice_${event.session_id}_${event.timestamp}_${event.event}_${Math.random().toString(36).slice(2, 8)}`;
  withGovernedMutation({ tenantId: event.tenant_id, userId: 'voice-runtime', mutationType: 'evidenceRuntime.persistVoiceEvent', entityType: 'voice_runtime_event', entityId: eventId, operation: 'evidenceRuntime.persistVoiceEvent', payload: { eventId, sessionId: event.session_id, turnIndex: event.turn_index, previousState: event.previous_state, nextState: event.next_state, event: event.event, evidencePacketId: event.evidence_packet_id ?? null } }, (database) => {
    database.prepare(`INSERT INTO voice_runtime_events (id, sessionId, tenantId, conversationId, turnIndex, previousState, nextState, event, reason, timestamp, errorCode, recoveryAction, evidencePacketId, dashboardId, userVisibleMessage, runtimeContextJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(eventId, event.session_id, event.tenant_id, event.conversation_id ?? null, event.turn_index, event.previous_state, event.next_state, event.event, event.reason, event.timestamp, event.error_code ?? null, event.recovery_action ?? null, event.evidence_packet_id ?? null, event.dashboard_id ?? null, event.user_visible_message ?? null, json(event.runtime_context ?? {}));
  });
}

function voiceRow(row: Record<string, unknown>): VoiceRuntimeEventRecord {
  return {
    session_id: String(row.sessionId), tenant_id: String(row.tenantId), conversation_id: row.conversationId ? String(row.conversationId) : null,
    turn_index: Number(row.turnIndex), previous_state: String(row.previousState), next_state: String(row.nextState), event: String(row.event), reason: String(row.reason), timestamp: String(row.timestamp),
    error_code: row.errorCode ? String(row.errorCode) : null, recovery_action: row.recoveryAction ? String(row.recoveryAction) : null,
    evidence_packet_id: row.evidencePacketId ? String(row.evidencePacketId) : null, dashboard_id: row.dashboardId ? String(row.dashboardId) : null, user_visible_message: row.userVisibleMessage ? String(row.userVisibleMessage) : null,
    runtime_context: parse<Record<string, unknown>>(row.runtimeContextJson, {}),
  };
}

export function listVoiceSessions(tenantId: string): Array<{ session_id: string; latest_event: string; latest_state: string; latest_timestamp: string; turn_index: number; stuck_state_warning: boolean }> {
  initCommandRuntimeStorage();
  return getGovernanceStorage().read('evidenceRuntime.listVoiceSessions', (database) => {
    const rows = database.prepare(`SELECT sessionId, MAX(timestamp) as latestTimestamp FROM voice_runtime_events WHERE tenantId = ? GROUP BY sessionId ORDER BY latestTimestamp DESC LIMIT 50`).all(tenantId) as Array<{ sessionId: string; latestTimestamp: string }>;
    return rows.map((row) => {
      const latest = database.prepare(`SELECT * FROM voice_runtime_events WHERE tenantId = ? AND sessionId = ? ORDER BY timestamp DESC LIMIT 1`).get(tenantId, row.sessionId) as Record<string, unknown>;
      const state = String(latest.nextState);
      const ageMs = Date.now() - Date.parse(String(latest.timestamp));
      return { session_id: row.sessionId, latest_event: String(latest.event), latest_state: state, latest_timestamp: String(latest.timestamp), turn_index: Number(latest.turnIndex), stuck_state_warning: ['listening', 'thinking', 'speaking', 'transcribing'].includes(state) && ageMs > 120000 };
    });
  });
}

export function listVoiceEvents(tenantId: string, sessionId: string, limit = 100): VoiceRuntimeEventRecord[] {
  initCommandRuntimeStorage();
  const boundedLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Math.trunc(Number(limit)))) : 100;
  return (getGovernanceStorage().read('evidenceRuntime.listVoiceEvents', (database) => database.prepare(`SELECT * FROM voice_runtime_events WHERE tenantId = ? AND sessionId = ? ORDER BY timestamp DESC LIMIT ?`).all(tenantId, sessionId, boundedLimit)) as Array<Record<string, unknown>>).map(voiceRow);
}

export function getEvidencePacketById(tenantId: string, id: string): EvidencePacket | null {
  ensureEvidenceRuntimeStorage();
  const row = getGovernanceStorage().read('evidenceRuntime.getPacketById', (database) => database.prepare(`SELECT packetJson FROM evidence_packets WHERE tenantId = ? AND id = ?`).get(tenantId, id)) as { packetJson: string } | undefined;
  return row ? parse<EvidencePacket>(row.packetJson, null as unknown as EvidencePacket) : null;
}

export function listEvidencePackets(tenantId: string, limit = 50): EvidencePacket[] {
  ensureEvidenceRuntimeStorage();
  const boundedLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Math.trunc(Number(limit)))) : 50;
  return (getGovernanceStorage().read('evidenceRuntime.listPackets', (database) => database.prepare(`SELECT packetJson FROM evidence_packets WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT ?`).all(tenantId, boundedLimit)) as Array<{ packetJson: string }>).map((row) => parse<EvidencePacket>(row.packetJson, null as unknown as EvidencePacket)).filter(Boolean);
}

export function updateOperationalObject(tenantId: string, id: string, patch: Partial<OperationalObject>): OperationalObject | null {
  const existing = listOperationalObjects(tenantId, { limit: 250 }).find((object) => object.entity_id === id);
  if (!existing) return null;
  const updated: OperationalObject = { ...existing, ...patch, entity_id: existing.entity_id, entity_type: existing.entity_type, source_reference: existing.source_reference, last_updated: now() };
  persistOperationalObjects(tenantId, [updated]);
  return updated;
}

export function createRepairItemFromPacket(tenantId: string, packet: EvidencePacket): RepairItemRecord | null {
  if (!packet.repair_plan) return null;
  const created = now();
  const repair: RepairItemRecord = {
    repair_item_id: `repair_${packet.conclusion_id}`,
    tenant_id: tenantId,
    problem_statement: packet.repair_plan.problem_statement,
    root_cause: packet.repair_plan.root_cause_analysis,
    affected_components: packet.repair_plan.affected_components,
    blockers: packet.repair_plan.dependency_blockers,
    repair_sequence: packet.repair_plan.repair_sequence,
    validation_steps: packet.repair_plan.validation_steps,
    success_criteria: packet.repair_plan.success_criteria,
    rollback_plan: packet.repair_plan.rollback_plan,
    risk_level: packet.repair_plan.risk_level,
    owner: packet.repair_plan.owner_or_required_role,
    status: packet.repair_plan.defer_or_execute_decision === 'proceed' ? 'proposed' : 'deferred',
    evidence_packet_id: packet.conclusion_id,
    capacity_decision_id: null,
    created_at: created,
    updated_at: created,
  };
  upsertRepairItem(repair);
  return repair;
}

export function upsertRepairItem(repair: RepairItemRecord): void {
  initCommandRuntimeStorage();
  withGovernedMutation({ tenantId: repair.tenant_id, userId: 'repair-runtime', mutationType: 'evidenceRuntime.upsertRepairItem', entityType: 'repair_item', entityId: repair.repair_item_id, operation: 'evidenceRuntime.upsertRepairItem', payload: { repairItemId: repair.repair_item_id, status: repair.status, riskLevel: repair.risk_level, evidencePacketId: repair.evidence_packet_id ?? null } }, (database) => {
    const existing = database.prepare(`SELECT tenantId FROM repair_items WHERE id = ?`).get(repair.repair_item_id) as { tenantId: string } | undefined;
    if (existing && existing.tenantId !== repair.tenant_id) throw new Error('TENANT_ENTITY_ID_COLLISION: repair item ID is already owned by another tenant');
    database.prepare(`INSERT OR REPLACE INTO repair_items (id, tenantId, problemStatement, rootCauseJson, affectedComponentsJson, blockersJson, repairSequenceJson, validationStepsJson, successCriteriaJson, rollbackPlanJson, riskLevel, owner, status, evidencePacketId, capacityDecisionId, validationNotes, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(repair.repair_item_id, repair.tenant_id, repair.problem_statement, json(repair.root_cause), json(repair.affected_components), json(repair.blockers), json(repair.repair_sequence), json(repair.validation_steps), json(repair.success_criteria), json(repair.rollback_plan), repair.risk_level, repair.owner, repair.status, repair.evidence_packet_id ?? null, repair.capacity_decision_id ?? null, repair.validation_notes ?? null, repair.created_at, repair.updated_at);
  });
}

function repairRow(row: Record<string, unknown>): RepairItemRecord {
  return { repair_item_id: String(row.id), tenant_id: String(row.tenantId), problem_statement: String(row.problemStatement), root_cause: parse<string[]>(row.rootCauseJson, []), affected_components: parse<string[]>(row.affectedComponentsJson, []), blockers: parse<string[]>(row.blockersJson, []), repair_sequence: parse<string[]>(row.repairSequenceJson, []), validation_steps: parse<string[]>(row.validationStepsJson, []), success_criteria: parse<string[]>(row.successCriteriaJson, []), rollback_plan: parse<string[]>(row.rollbackPlanJson, []), risk_level: String(row.riskLevel), owner: String(row.owner), status: String(row.status) as RepairItemRecord['status'], evidence_packet_id: row.evidencePacketId ? String(row.evidencePacketId) : null, capacity_decision_id: row.capacityDecisionId ? String(row.capacityDecisionId) : null, validation_notes: row.validationNotes ? String(row.validationNotes) : null, created_at: String(row.createdAt), updated_at: String(row.updatedAt) };
}

export function listRepairItems(tenantId: string): RepairItemRecord[] {
  initCommandRuntimeStorage();
  return (getGovernanceStorage().read('evidenceRuntime.listRepairItems', (database) => database.prepare(`SELECT * FROM repair_items WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT 100`).all(tenantId)) as Array<Record<string, unknown>>).map(repairRow);
}

export function getRepairItem(tenantId: string, id: string): RepairItemRecord | null {
  initCommandRuntimeStorage();
  const row = getGovernanceStorage().read('evidenceRuntime.getRepairItem', (database) => database.prepare(`SELECT * FROM repair_items WHERE tenantId = ? AND id = ?`).get(tenantId, id)) as Record<string, unknown> | undefined;
  return row ? repairRow(row) : null;
}
