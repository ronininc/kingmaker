import { createHash } from 'node:crypto';
import {
  extractContextFieldSummary,
  type ContextExtractedField,
  type ContextIgnoredField,
} from '../intelligence/context-signals.js';
import {
  getFileCatalogEntry,
  listFilesForTenant,
  type FileCatalogEntry,
  type IngestionStatus,
} from '../storage/file-catalog.js';
import {
  listGovernedMemory,
  recordGovernedMemory,
  retrieveRelevantMemories,
  type GovernedMemoryRecord,
  type GovernedMemoryRetrievalResult,
} from '../storage/memory.js';
import {
  listInternetSourceRecords,
  type InternetSourceRecord,
} from '../storage/network-proof.js';
import { normalizeTenantId } from './tenant-context.js';

export type KnowledgeSourceKind = 'UPLOAD' | 'INTERNET' | 'MEMORY';
export type KnowledgeFreshness = 'FRESH' | 'AGING' | 'STALE' | 'UNKNOWN';
export type KnowledgeConflictState = 'NO_CONFLICT_DETECTED' | 'CONFLICT_POSSIBLE';

export interface NormalizedKnowledgeEntity {
  entity: string;
  kind: 'ORG' | 'PERSON' | 'MONEY' | 'DATE' | 'TOPIC' | 'UNKNOWN';
  confidence: number;
  sourceId: string;
}

export interface NormalizedKnowledgeRelationship {
  sourceEntity: string;
  targetEntity: string;
  relationshipType: 'MENTIONS' | 'DERIVED_FROM' | 'CONFLICTS_WITH' | 'SUPPORTS';
  confidence: number;
}

export interface KnowledgeSourceRecord {
  sourceId: string;
  sourceKind: KnowledgeSourceKind;
  tenantId: string;
  title: string;
  url: string | null;
  sourceHash: string;
  proofId: string | null;
  timestamp: string;
  extractionState: string;
  freshness: KnowledgeFreshness;
  confidence: number;
  extractedFields: ContextExtractedField[];
  ignoredFields: ContextIgnoredField[];
  entities: NormalizedKnowledgeEntity[];
  relationships: NormalizedKnowledgeRelationship[];
  staleWarning: string | null;
  conflictWarning: string | null;
  summary: string;
}

export interface KnowledgeSearchHit {
  source: KnowledgeSourceRecord;
  score: number;
  matchedTerms: string[];
  disclosure: string;
}

export interface KnowledgeSearchResult {
  query: string;
  tenantId: string;
  hits: KnowledgeSearchHit[];
  uploadedSourcesUsed: string[];
  internetSourcesUsed: string[];
  memorySourcesUsed: string[];
  staleWarnings: string[];
  conflictWarnings: string[];
}

export interface KnowledgeEntityResult {
  entity: string;
  tenantId: string;
  sources: KnowledgeSearchHit[];
  relationships: NormalizedKnowledgeRelationship[];
}

const MAX_TEXT_FOR_MEMORY = 4_000;

function hashText(value: unknown): string {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return createHash('sha256').update(serialized).digest('hex');
}

function normalizeText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value ?? '');
  } catch {
    return String(value ?? '');
  }
}

function tokenize(value: unknown): string[] {
  return [...new Set(
    normalizeText(value)
      .toLowerCase()
      .replace(/[^a-z0-9$.\s-]/g, ' ')
      .split(/\s+/)
      .map((token) => token.trim())
      .filter((token) => token.length >= 3)
      .slice(0, 100),
  )];
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function daysSince(timestamp: string): number | null {
  const then = Date.parse(timestamp);
  if (!Number.isFinite(then)) return null;
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}

function freshnessFor(timestamp: string): { state: KnowledgeFreshness; warning: string | null } {
  const days = daysSince(timestamp);
  if (days === null) return { state: 'UNKNOWN', warning: 'Source timestamp is not parseable; freshness is unknown.' };
  if (days > 180) return { state: 'STALE', warning: `Source is ${days} days old and should be revalidated before high-risk decisions.` };
  if (days > 60) return { state: 'AGING', warning: `Source is ${days} days old; verify it if the decision depends on current conditions.` };
  return { state: 'FRESH', warning: null };
}

function statusConfidence(status: IngestionStatus): number {
  switch (status) {
    case 'EXTRACTED': return 0.84;
    case 'PARTIALLY_EXTRACTED': return 0.62;
    case 'CATALOGED_ONLY': return 0.35;
    case 'PENDING': return 0.2;
    case 'FAILED':
    case 'REJECTED':
      return 0.1;
    default:
      return 0.25;
  }
}

function internetConfidence(source: InternetSourceRecord): number {
  if (source.extractionStatus === 'SOURCE_EXTRACTED' && source.statusCode >= 200 && source.statusCode < 300) return 0.82;
  if (source.extractionStatus === 'SOURCE_EXTRACTED') return 0.64;
  if (source.extractionStatus === 'SOURCE_REJECTED') return 0.2;
  return 0.12;
}

function kindForEntity(value: string): NormalizedKnowledgeEntity['kind'] {
  if (/^\$?\d/.test(value)) return value.startsWith('$') ? 'MONEY' : 'UNKNOWN';
  if (/^(?:20\d{2}|19\d{2})-\d{2}-\d{2}$/.test(value)) return 'DATE';
  if (/\b(Inc|LLC|Corp|Company|Restaurant|Dashboard|Solomon|Ronin)\b/.test(value)) return 'ORG';
  return 'TOPIC';
}

function extractEntitiesFromText(text: string, sourceId: string): NormalizedKnowledgeEntity[] {
  const seen = new Set<string>();
  const entities: NormalizedKnowledgeEntity[] = [];
  const patterns = [
    /\$?\b\d+(?:,\d{3})*(?:\.\d+)?\b/g,
    /\b(?:20\d{2}|19\d{2})-\d{2}-\d{2}\b/g,
    /\b[A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,3}\b/g,
  ];

  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const entity = match[0].trim();
      if (entity.length < 2 || seen.has(entity.toLowerCase())) continue;
      if (/^(The|This|That|With|When|What|Should|Columns|Rows|Row)$/i.test(entity)) continue;
      seen.add(entity.toLowerCase());
      const kind = kindForEntity(entity);
      entities.push({
        entity,
        kind,
        confidence: kind === 'UNKNOWN' ? 0.45 : 0.7,
        sourceId,
      });
      if (entities.length >= 25) return entities;
    }
  }

  return entities;
}

function relationshipsForEntities(entities: NormalizedKnowledgeEntity[], sourceId: string): NormalizedKnowledgeRelationship[] {
  const primary = entities[0];
  if (!primary) return [];
  return entities.slice(1, 12).map((entity) => ({
    sourceEntity: primary.entity,
    targetEntity: entity.entity,
    relationshipType: 'MENTIONS',
    confidence: Math.min(primary.confidence, entity.confidence, 0.64),
  }));
}

function textForFile(file: FileCatalogEntry): string {
  return [
    file.filename,
    file.extractedSummary ?? '',
    file.extractedText ?? '',
    file.parseNotes ?? '',
    file.structuredMetadata ? JSON.stringify(file.structuredMetadata) : '',
  ].filter(Boolean).join('\n');
}

function textForInternetSource(source: InternetSourceRecord): string {
  return [
    source.url,
    source.purpose,
    source.extractionStatus,
    source.extractedTextSample,
    source.contentType,
    source.state.join(' '),
  ].filter(Boolean).join('\n');
}

function textForMemory(memory: GovernedMemoryRecord): string {
  return [
    memory.source,
    memory.type,
    JSON.stringify(memory.content),
    memory.tags.join(' '),
  ].filter(Boolean).join('\n');
}

function buildUploadSource(file: FileCatalogEntry): KnowledgeSourceRecord {
  const text = textForFile(file);
  const filesForSummary = [{
    id: file.id,
    filename: file.filename,
    status: file.ingestionStatus === 'PARTIALLY_EXTRACTED'
      ? 'PARTIALLY_EXTRACTED' as const
      : file.ingestionStatus === 'CATALOGED_ONLY'
        ? 'CATALOGED_ONLY' as const
        : 'EXTRACTED' as const,
  }];
  const fields = extractContextFieldSummary(text, filesForSummary);
  const fresh = freshnessFor(file.updatedAt || file.uploadedAt);
  const entities = extractEntitiesFromText(text, file.id);

  return {
    sourceId: file.id,
    sourceKind: 'UPLOAD',
    tenantId: file.tenantId,
    title: file.filename,
    url: null,
    sourceHash: file.sha256,
    proofId: file.id,
    timestamp: file.updatedAt || file.uploadedAt,
    extractionState: file.ingestionStatus,
    freshness: fresh.state,
    confidence: statusConfidence(file.ingestionStatus),
    extractedFields: fields.extractedFields,
    ignoredFields: fields.ignoredFields,
    entities,
    relationships: relationshipsForEntities(entities, file.id),
    staleWarning: fresh.warning,
    conflictWarning: file.ingestionStatus === 'FAILED' || file.ingestionStatus === 'REJECTED'
      ? `Upload ${file.filename} is not usable for reasoning because extraction state is ${file.ingestionStatus}.`
      : null,
    summary: file.extractedSummary ?? file.parseNotes ?? `${file.filename} cataloged as ${file.ingestionStatus}`,
  };
}

function buildInternetSource(source: InternetSourceRecord): KnowledgeSourceRecord {
  const text = textForInternetSource(source);
  const fresh = freshnessFor(source.timestamp);
  const entities = extractEntitiesFromText(text, source.id);
  const sourceHash = hashText({
    url: source.url,
    timestamp: source.timestamp,
    extractionStatus: source.extractionStatus,
    sample: source.extractedTextSample,
  });

  return {
    sourceId: source.id,
    sourceKind: 'INTERNET',
    tenantId: source.tenantId,
    title: source.url,
    url: source.url,
    sourceHash,
    proofId: source.networkProofId ?? source.auditEventId ?? source.id,
    timestamp: source.timestamp,
    extractionState: source.extractionStatus,
    freshness: fresh.state,
    confidence: internetConfidence(source),
    extractedFields: [],
    ignoredFields: source.extractionStatus !== 'SOURCE_EXTRACTED'
      ? [{ sourceId: source.id, sourceName: source.url, field: 'internet_source', reason: source.extractionStatus }]
      : [],
    entities,
    relationships: relationshipsForEntities(entities, source.id),
    staleWarning: fresh.warning,
    conflictWarning: source.extractionStatus === 'INTERNET_FAILED'
      ? `Internet source ${source.url} failed and cannot support an online claim.`
      : null,
    summary: source.extractedTextSample.slice(0, 500) || source.purpose,
  };
}

function buildMemorySource(memory: GovernedMemoryRecord): KnowledgeSourceRecord {
  const text = textForMemory(memory);
  const fresh = freshnessFor(memory.updatedAt || memory.createdAt);
  const entities = extractEntitiesFromText(text, memory.memoryId);

  return {
    sourceId: memory.memoryId,
    sourceKind: 'MEMORY',
    tenantId: memory.tenantId,
    title: `${memory.type}:${memory.source}`,
    url: null,
    sourceHash: hashText(memory.content),
    proofId: memory.auditEventId,
    timestamp: memory.updatedAt || memory.createdAt,
    extractionState: memory.stale ? 'STALE_MEMORY' : 'ACTIVE_MEMORY',
    freshness: memory.stale ? 'STALE' : fresh.state,
    confidence: clampConfidence(memory.stale ? memory.confidence * 0.5 : memory.confidence),
    extractedFields: [],
    ignoredFields: [],
    entities,
    relationships: relationshipsForEntities(entities, memory.memoryId),
    staleWarning: memory.stale ? `Memory ${memory.memoryId} is explicitly stale.` : fresh.warning,
    conflictWarning: null,
    summary: text.slice(0, 500),
  };
}

function scoreSource(queryTokens: string[], source: KnowledgeSourceRecord): { score: number; matchedTerms: string[] } {
  const haystack = normalizeText({
    title: source.title,
    summary: source.summary,
    fields: source.extractedFields,
    entities: source.entities.map((entity) => entity.entity),
    state: source.extractionState,
  }).toLowerCase();
  const matchedTerms = queryTokens.filter((token) => haystack.includes(token));
  const base = matchedTerms.length / Math.max(queryTokens.length, 1);
  const confidenceBoost = source.confidence * 0.35;
  const stalePenalty = source.freshness === 'STALE' ? 0.25 : source.freshness === 'AGING' ? 0.1 : 0;
  return {
    score: Math.max(0, Number((base + confidenceBoost - stalePenalty).toFixed(4))),
    matchedTerms,
  };
}

function sourceDisclosure(source: KnowledgeSourceRecord): string {
  if (source.sourceKind === 'UPLOAD') {
    return `Uploaded source ${source.title} (${source.extractionState}) was available with proof ${source.proofId}.`;
  }
  if (source.sourceKind === 'INTERNET') {
    return source.extractionState === 'SOURCE_EXTRACTED'
      ? `Internet source ${source.url} was fetched with proof ${source.proofId}.`
      : `Internet source ${source.url} was not usable because ${source.extractionState}.`;
  }
  return `Governed memory ${source.sourceId} was available with audit proof ${source.proofId}.`;
}

export function normalizeKnowledgeSources(params: {
  tenantId: string;
  limit?: number;
  includeMemory?: boolean;
}): KnowledgeSourceRecord[] {
  const tenantId = normalizeTenantId(params.tenantId);
  const limit = Math.max(1, Math.min(Number(params.limit ?? 50), 200));
  const uploadSources = listFilesForTenant(tenantId, limit).map(buildUploadSource);
  const internetSources = listInternetSourceRecords(tenantId, limit).map(buildInternetSource);
  const memorySources = params.includeMemory === false
    ? []
    : listGovernedMemory({ tenantId, limit }).map(buildMemorySource);
  return [...uploadSources, ...internetSources, ...memorySources]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, limit * 3);
}

export function detectKnowledgeConflicts(sources: KnowledgeSourceRecord[]): string[] {
  const warnings: string[] = [];
  const text = sources.map((source) => `${source.title} ${source.summary} ${source.extractionState}`.toLowerCase()).join('\n');
  const pairs = [
    ['local_only', 'online_enabled', 'LOCAL_ONLY and ONLINE_ENABLED both appear in knowledge sources. Verify runtime truth before relying on this evidence.'],
    ['not cad', 'cad_generated', 'CAD generated and NOT_CAD both appear. Treat fabrication readiness as blocked until artifact proof resolves it.'],
    ['not deployed', 'deployed', 'Deployment and NOT_DEPLOYED both appear. Verify deployment proof before claiming release status.'],
  ] as const;
  for (const [left, right, message] of pairs) {
    if (text.includes(left) && text.includes(right)) warnings.push(message);
  }
  return warnings;
}

export function searchKnowledge(params: {
  tenantId: string;
  query: string;
  limit?: number;
}): KnowledgeSearchResult {
  const tenantId = normalizeTenantId(params.tenantId);
  const query = params.query.trim();
  const limit = Math.max(1, Math.min(Number(params.limit ?? 10), 50));
  const queryTokens = tokenize(query);
  const sources = normalizeKnowledgeSources({ tenantId, limit: 75, includeMemory: true });
  const memoryResults = retrieveRelevantMemories({ tenantId, query, limit });
  const memoryIds = new Set(memoryResults.map((result) => result.memory.memoryId));

  const hits = sources
    .map((source) => {
      const score = scoreSource(queryTokens, source);
      const memoryBoost = source.sourceKind === 'MEMORY' && memoryIds.has(source.sourceId) ? 0.35 : 0;
      return {
        source,
        score: Number((score.score + memoryBoost).toFixed(4)),
        matchedTerms: score.matchedTerms,
        disclosure: sourceDisclosure(source),
      };
    })
    .filter((hit) => hit.score > 0 || queryTokens.length === 0)
    .sort((a, b) => b.score - a.score || b.source.timestamp.localeCompare(a.source.timestamp))
    .slice(0, limit);

  const conflictWarnings = [
    ...hits.map((hit) => hit.source.conflictWarning).filter((warning): warning is string => Boolean(warning)),
    ...memoryResults.map((result: GovernedMemoryRetrievalResult) => result.conflictWarning).filter((warning): warning is string => Boolean(warning)),
    ...detectKnowledgeConflicts(hits.map((hit) => hit.source)),
  ];

  return {
    query,
    tenantId,
    hits,
    uploadedSourcesUsed: hits.filter((hit) => hit.source.sourceKind === 'UPLOAD').map((hit) => hit.source.sourceId),
    internetSourcesUsed: hits.filter((hit) => hit.source.sourceKind === 'INTERNET').map((hit) => hit.source.sourceId),
    memorySourcesUsed: hits.filter((hit) => hit.source.sourceKind === 'MEMORY').map((hit) => hit.source.sourceId),
    staleWarnings: hits.map((hit) => hit.source.staleWarning).filter((warning): warning is string => Boolean(warning)),
    conflictWarnings: [...new Set(conflictWarnings)],
  };
}

export function getKnowledgeEntity(params: {
  tenantId: string;
  entity: string;
  limit?: number;
}): KnowledgeEntityResult {
  const entity = params.entity.trim();
  const result = searchKnowledge({
    tenantId: params.tenantId,
    query: entity,
    limit: params.limit ?? 10,
  });
  const relationships = result.hits.flatMap((hit) =>
    hit.source.relationships.filter((relationship) =>
      relationship.sourceEntity.toLowerCase().includes(entity.toLowerCase()) ||
      relationship.targetEntity.toLowerCase().includes(entity.toLowerCase()),
    ),
  );

  return {
    entity,
    tenantId: result.tenantId,
    sources: result.hits,
    relationships,
  };
}

export function recordKnowledgeFromFile(entry: FileCatalogEntry): GovernedMemoryRecord | null {
  if (entry.ingestionStatus === 'FAILED' || entry.ingestionStatus === 'REJECTED') return null;
  const source = buildUploadSource(entry);
  const contentText = textForFile(entry).slice(0, MAX_TEXT_FOR_MEMORY);
  return recordGovernedMemory({
    tenantId: entry.tenantId,
    userId: entry.userId || 'upload-runtime',
    projectId: 'default',
    type: 'uploaded_context_memory',
    source: `upload:${entry.id}`,
    confidence: source.confidence,
    provenance: 'UPLOAD_INGESTION_NORMALIZED_KNOWLEDGE',
    tags: ['phase2', 'upload', entry.extension.replace('.', '') || 'file'].filter(Boolean),
    content: {
      sourceRecord: {
        sourceId: source.sourceId,
        sourceKind: source.sourceKind,
        title: source.title,
        sourceHash: source.sourceHash,
        proofId: source.proofId,
        timestamp: source.timestamp,
        extractionState: source.extractionState,
        freshness: source.freshness,
      },
      extractedFields: source.extractedFields,
      ignoredFields: source.ignoredFields,
      entities: source.entities,
      relationships: source.relationships,
      summary: source.summary,
      contentText,
    },
  });
}

export function recordKnowledgeFromInternetSource(sourceRecord: InternetSourceRecord): GovernedMemoryRecord | null {
  if (sourceRecord.extractionStatus !== 'SOURCE_EXTRACTED') return null;
  const source = buildInternetSource(sourceRecord);
  return recordGovernedMemory({
    tenantId: sourceRecord.tenantId,
    userId: sourceRecord.userId || 'internet-runtime',
    projectId: 'default',
    type: 'source_memory',
    source: `internet:${sourceRecord.id}`,
    confidence: source.confidence,
    provenance: 'GOVERNED_WORLD_ACQUISITION_NORMALIZED_KNOWLEDGE',
    tags: ['phase2', 'internet', 'source'],
    content: {
      sourceRecord: {
        sourceId: source.sourceId,
        sourceKind: source.sourceKind,
        title: source.title,
        url: source.url,
        sourceHash: source.sourceHash,
        proofId: source.proofId,
        timestamp: source.timestamp,
        extractionState: source.extractionState,
        freshness: source.freshness,
      },
      entities: source.entities,
      relationships: source.relationships,
      summary: source.summary,
    },
  });
}

export function recordKnowledgeForFileId(params: {
  tenantId: string;
  fileId: string;
}): GovernedMemoryRecord | null {
  const entry = getFileCatalogEntry(params.tenantId, params.fileId);
  if (!entry) return null;
  return recordKnowledgeFromFile(entry);
}
