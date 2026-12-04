import type { DecisionRequest } from '../../../contracts/types.js';
import {
  buildReferenceSetsFromUploadedContext,
  classifyExecutionState,
  classifyOperatorDepth,
  classifySolomonCapability,
  type CanonicalExecutionState,
  type OperatorDepth,
  type ReferenceSetItem,
  type SolomonCapabilityId,
} from '../runtime/capability-taxonomy.js';
import { getDb, withFailClosed } from './db.js';
import { recordGovernedMemory, type GovernedMemoryType } from './memory.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export interface SessionHistoryRecord {
  id: string;
  tenantId: string;
  userId: string;
  sessionId: string;
  timestamp: string;
  prompt: string;
  responseSummary: string;
  fullResponse: Record<string, unknown>;
  uploadedFilesUsed: Array<Record<string, unknown>>;
  imageReferencesUsed: ReferenceSetItem[];
  mediaReferencesUsed: ReferenceSetItem[];
  capabilityClass: SolomonCapabilityId;
  operatorDepth: OperatorDepth;
  executionState: CanonicalExecutionState;
  confidence: number;
  auditEventId: string | null;
  replayStatus: 'AVAILABLE' | 'UNAVAILABLE';
  status: 'COMPLETE' | 'BLOCKED' | 'FAILED';
  title: string;
  memoryRecordIds: string[];
}

interface RawSessionHistoryRow {
  id: string;
  tenantId: string;
  userId: string;
  sessionId: string;
  timestamp: string;
  prompt: string;
  responseSummary: string;
  fullResponseJson: string;
  uploadedFilesJson: string;
  imageReferencesJson: string;
  mediaReferencesJson: string;
  capabilityClass: SolomonCapabilityId;
  operatorDepth: OperatorDepth;
  executionState: CanonicalExecutionState;
  confidence: number;
  auditEventId: string | null;
  replayStatus: 'AVAILABLE' | 'UNAVAILABLE';
  status: 'COMPLETE' | 'BLOCKED' | 'FAILED';
  title: string;
  memoryRecordIdsJson?: string;
}

export interface SessionHistoryListFilters {
  tenantId: string;
  userId?: string;
  keyword?: string;
  capability?: string;
  status?: string;
  fileName?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export function recordEvaluationSession(
  request: DecisionRequest & Record<string, unknown>,
  response: Record<string, unknown>,
  fallbackSessionId: string,
): SessionHistoryRecord {
  const tenantId = normalizeTenantId(request.tenantId);
  const userId = String(request.userId ?? 'anonymous');
  const prompt = String(request.query ?? '');
  const sessionId = String(request.sessionId ?? readNestedString(request, ['structuredInputs', 'sessionId']) ?? fallbackSessionId);
  const capabilityClass = classifySolomonCapability(request);
  const operatorDepth = classifyOperatorDepth(request, {
    files: readUploadedFiles(response),
    hasFiles: readUploadedFiles(response).length > 0,
  });
  const executionState = classifyExecutionState(request);
  const confidence = normalizeConfidence(response.confidence);
  const uploadedFilesUsed = readUploadedFiles(response);
  const referenceSets = buildReferenceSetsFromUploadedContext(response.uploadedContext);
  const timestamp = typeof response.timestamp === 'string' ? response.timestamp : new Date().toISOString();
  const auditEventId = readEventId(response);
  const replayStatus = response.replayAvailable === true ? 'AVAILABLE' : 'UNAVAILABLE';
  const status = response.policyStatus === 'BLOCKED' || response.verdict === 'BLOCKED' ? 'BLOCKED' : 'COMPLETE';
  const memory = recordGovernedMemory({
    tenantId,
    userId,
    projectId: String(request.projectId ?? sessionId ?? 'default'),
    type: memoryTypeForCapability(capabilityClass),
    source: 'session_history',
    confidence,
    provenance: 'LOCAL_GOVERNED_STORAGE',
    tags: [capabilityClass, operatorDepth, executionState],
    content: {
      sessionId,
      prompt,
      responseSummary: summarizeResponse(response),
      auditEventId,
      replayStatus,
      uploadedFileCount: uploadedFilesUsed.length,
      imageReferenceCount: referenceSets.imageReferenceSet.length,
      mediaReferenceCount: referenceSets.mediaReferenceSet.length,
    },
  });

  const record: SessionHistoryRecord = {
    id: generateId('ses'),
    tenantId,
    userId,
    sessionId,
    timestamp,
    prompt,
    responseSummary: summarizeResponse(response),
    fullResponse: response,
    uploadedFilesUsed,
    imageReferencesUsed: referenceSets.imageReferenceSet,
    mediaReferencesUsed: referenceSets.mediaReferenceSet,
    capabilityClass,
    operatorDepth,
    executionState,
    confidence,
    auditEventId,
    replayStatus,
    status,
    title: inferTitle(prompt, capabilityClass),
    memoryRecordIds: [memory.memoryId],
  };

  withFailClosed('recordEvaluationSession', () => {
    getDb().prepare(`
      INSERT INTO session_history
        (id, tenantId, userId, sessionId, timestamp, prompt, responseSummary, fullResponseJson,
         uploadedFilesJson, imageReferencesJson, mediaReferencesJson, capabilityClass, operatorDepth,
         executionState, confidence, auditEventId, replayStatus, status, title, memoryRecordIdsJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.userId,
      record.sessionId,
      record.timestamp,
      record.prompt,
      record.responseSummary,
      JSON.stringify(record.fullResponse),
      JSON.stringify(record.uploadedFilesUsed),
      JSON.stringify(record.imageReferencesUsed),
      JSON.stringify(record.mediaReferencesUsed),
      record.capabilityClass,
      record.operatorDepth,
      record.executionState,
      record.confidence,
      record.auditEventId,
      record.replayStatus,
      record.status,
      record.title,
      JSON.stringify(record.memoryRecordIds),
    );
  });

  return record;
}

export function listSessionHistory(filters: SessionHistoryListFilters): SessionHistoryRecord[] {
  const tenantId = normalizeTenantId(filters.tenantId);
  const requestedLimit = Number(filters.limit ?? 25);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 100)) : 25;
  const rows = getDb().prepare(`
    SELECT * FROM session_history
    WHERE tenantId = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(tenantId, limit * 3) as unknown as RawSessionHistoryRow[];

  return rows
    .map(hydrate)
    .filter((record) => {
      if (filters.userId && record.userId !== filters.userId) return false;
      if (filters.capability && record.capabilityClass !== filters.capability) return false;
      if (filters.status && record.status !== filters.status) return false;
      if (filters.dateFrom && record.timestamp < filters.dateFrom) return false;
      if (filters.dateTo && record.timestamp > filters.dateTo) return false;
      if (filters.keyword) {
        const keyword = filters.keyword.toLowerCase();
        const haystack = `${record.prompt} ${record.responseSummary} ${record.title}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (filters.fileName) {
        const needle = filters.fileName.toLowerCase();
        const files = record.uploadedFilesUsed
          .map((file) => String(file.filename ?? file.fileName ?? '').toLowerCase())
          .join(' ');
        if (!files.includes(needle)) return false;
      }
      return true;
    })
    .slice(0, limit);
}

export function getSessionHistoryDetail(tenantId: string, id: string): SessionHistoryRecord | null {
  const scopedTenantId = normalizeTenantId(tenantId);
  const row = getDb().prepare(`
    SELECT * FROM session_history
    WHERE tenantId = ? AND id = ?
    LIMIT 1
  `).get(scopedTenantId, id) as RawSessionHistoryRow | undefined;
  return row ? hydrate(row) : null;
}

function hydrate(row: RawSessionHistoryRow): SessionHistoryRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    sessionId: row.sessionId,
    timestamp: row.timestamp,
    prompt: row.prompt,
    responseSummary: row.responseSummary,
    fullResponse: parseJson(row.fullResponseJson, {}),
    uploadedFilesUsed: parseJson(row.uploadedFilesJson, []),
    imageReferencesUsed: parseJson(row.imageReferencesJson, []),
    mediaReferencesUsed: parseJson(row.mediaReferencesJson, []),
    capabilityClass: row.capabilityClass,
    operatorDepth: row.operatorDepth,
    executionState: row.executionState,
    confidence: Number(row.confidence ?? 0),
    auditEventId: row.auditEventId,
    replayStatus: row.replayStatus,
    status: row.status,
    title: row.title,
    memoryRecordIds: parseJson(row.memoryRecordIdsJson ?? '[]', []),
  };
}

function readUploadedFiles(response: Record<string, unknown>): Array<Record<string, unknown>> {
  const uploadedContext = response.uploadedContext as Record<string, unknown> | undefined;
  return Array.isArray(uploadedContext?.files) ? uploadedContext.files as Array<Record<string, unknown>> : [];
}

function summarizeResponse(response: Record<string, unknown>): string {
  const text = String(
    response.answer
      ?? response.plainLanguageSummary
      ?? response.reasoning_summary
      ?? response.executiveSummary
      ?? response.decision
      ?? response.statusSummaryPlain
      ?? 'Evaluation completed.',
  );
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function inferTitle(prompt: string, capabilityClass: SolomonCapabilityId): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (clean.length > 0) return clean.length > 68 ? `${clean.slice(0, 65)}...` : clean;
  return CAPABILITY_TITLE[capabilityClass] ?? 'Untitled session';
}

const CAPABILITY_TITLE: Record<SolomonCapabilityId, string> = {
  BUSINESS_SCALING: 'Business scaling session',
  ENGINEERING_EXECUTION: 'Engineering execution session',
  GENERAL_IDEA_TO_EXECUTION: 'Idea execution session',
  FABRICATION_CORE: 'Fabrication planning session',
  CODE_GENERATION_CORE: 'Code generation session',
  CONNECTOR_MANAGEMENT: 'Connector management session',
  AUDIT_REPLAY: 'Audit replay session',
  RELEASE_MANAGEMENT: 'Release management session',
  TECHNOLOGICAL_SOVEREIGNTY: 'Sovereignty session',
  ENGINEERING_ORCHESTRATION: 'Engineering orchestration session',
  ORGANIZATIONAL_AMPLIFICATION: 'Organizational session',
  HUMAN_CAPABILITY_EXPANSION: 'Human capability session',
  SESSION_HISTORY: 'Session history request',
  ASK_SOLOMON: 'Ask Solomon session',
  MULTI_MODAL_CONTEXT: 'Multi-modal context session',
  RELEASE_VALIDATION: 'Release validation session',
  INFRASTRUCTURE_SURVIVABILITY: 'Infrastructure survivability session',
};

function memoryTypeForCapability(capabilityClass: SolomonCapabilityId): GovernedMemoryType {
  if (capabilityClass === 'BUSINESS_SCALING') return 'decision_memory';
  if (capabilityClass === 'CODE_GENERATION_CORE') return 'codegen_memory';
  if (capabilityClass === 'FABRICATION_CORE') return 'fabrication_memory';
  if (capabilityClass === 'MULTI_MODAL_CONTEXT') return 'uploaded_context_memory';
  if (capabilityClass === 'SESSION_HISTORY') return 'session_memory';
  return 'session_memory';
}

function normalizeConfidence(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(1, value));
  return 0;
}

function readEventId(response: Record<string, unknown>): string | null {
  const trace = response.trace as Record<string, unknown> | undefined;
  const audit = response.audit_record as Record<string, unknown> | undefined;
  const eventId = trace?.event_id ?? audit?.event_id ?? response.eventId;
  return typeof eventId === 'string' && eventId.trim().length > 0 ? eventId : null;
}

function readNestedString(input: Record<string, unknown>, path: string[]): string | null {
  let cursor: unknown = input;
  for (const key of path) {
    if (!cursor || typeof cursor !== 'object') return null;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return typeof cursor === 'string' && cursor.trim().length > 0 ? cursor : null;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
