import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'crypto';
import { getGovernanceStorage, isGovernanceStorageReady, withGovernedMutation } from '../storage/db.js';
import type { OperationalObject } from '../operational_objects/operational-objects.js';
import type { DigitalTwinAnchor, DigitalTwinObject, DigitalTwinObjectType, DigitalTwinRenderSnapshot } from './digital-twin-model.js';

function now(): string { return new Date().toISOString(); }
function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function json(value: unknown): string { return JSON.stringify(value ?? null); }
function parse<T>(value: unknown, fallback: T): T { try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
function slug(value: string): string { return value.toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'object'; }
let storageInitialized = false;

export function initDigitalTwinStorage(database?: DatabaseSync): void {
  if (storageInitialized) return;
  const storage = getGovernanceStorage();
  if (database && database !== storage.db()) storage.reject('digitalTwin.initialize', 'Digital-twin schema initialization must use the active governed database.');
  withGovernedMutation({
    tenantId: 'system',
    userId: 'digital-twin-runtime',
    mutationType: 'digitalTwin.initialize',
    entityType: 'digital_twin_schema',
    entityId: 'digital-twin-runtime-v1',
    operation: 'digitalTwin.initialize',
    payload: { schema: 'digital-twin-runtime-v1' },
  }, (governedDb) => {
    governedDb.exec(`
      CREATE TABLE IF NOT EXISTS digital_twin_objects (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, objectType TEXT NOT NULL, displayName TEXT NOT NULL,
        sourceType TEXT NOT NULL, sourceReference TEXT NOT NULL, retrievalStatus TEXT NOT NULL,
        renderStatus TEXT NOT NULL, normalizationStatus TEXT NOT NULL, contentHash TEXT NOT NULL,
        objectJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_digital_twin_tenant_type ON digital_twin_objects(tenantId, objectType, updatedAt);
      CREATE INDEX IF NOT EXISTS idx_digital_twin_source ON digital_twin_objects(tenantId, sourceReference);
      CREATE TABLE IF NOT EXISTS digital_twin_anchors (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, twinId TEXT NOT NULL, regionType TEXT NOT NULL,
        anchorJson TEXT NOT NULL, createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_digital_twin_anchors_twin ON digital_twin_anchors(tenantId, twinId);
      CREATE TABLE IF NOT EXISTS digital_twin_relationships (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, fromTwinId TEXT NOT NULL, toTwinId TEXT NOT NULL,
        relationshipJson TEXT NOT NULL, createdAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS digital_twin_render_snapshots (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, twinId TEXT NOT NULL, snapshotJson TEXT NOT NULL, createdAt TEXT NOT NULL
      );
    `);
  });
  storageInitialized = true;
}

export function ensureDigitalTwinStorage(): void { if (!storageInitialized && isGovernanceStorageReady()) initDigitalTwinStorage(); }

export function createAnchor(input: Partial<DigitalTwinAnchor> & { twin_id: string; region_type: DigitalTwinAnchor['region_type']; text_span?: string; row_index?: number; column_name?: string }): DigitalTwinAnchor {
  const created = now();
  const normalized = (input.normalized_text ?? input.text_span ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const locatorDigest = hash(json({
    twinId: input.twin_id,
    regionType: input.region_type,
    normalizedText: normalized,
    pageNumber: input.page_number ?? null,
    rowIndex: input.row_index ?? null,
    columnName: input.column_name ?? null,
    headingPath: input.heading_path ?? [],
    codeSymbol: input.code_symbol ?? null,
    figureId: input.figure_id ?? null,
    tableId: input.table_id ?? null,
    boundingBox: input.bounding_box ?? null,
  })).slice(0, 24);
  const readableTwin = slug(input.twin_id).slice(0, 64);
  const readableLocator = slug(`${input.region_type}_${input.row_index ?? ''}_${input.column_name ?? ''}_${input.code_symbol ?? ''}_${normalized.slice(0, 48)}`).slice(0, 72);
  return {
    anchor_id: input.anchor_id ?? `anchor_${readableTwin}_${readableLocator}_${locatorDigest}`,
    twin_id: input.twin_id,
    region_type: input.region_type,
    text_span: input.text_span,
    normalized_text: normalized,
    page_number: input.page_number,
    row_index: input.row_index,
    column_name: input.column_name,
    heading_path: input.heading_path,
    code_symbol: input.code_symbol,
    figure_id: input.figure_id,
    table_id: input.table_id,
    bounding_box: input.bounding_box,
    confidence: Math.max(0, Math.min(1, input.confidence ?? 0.7)),
    claim_ids: input.claim_ids ?? [],
    evidence_record_ids: input.evidence_record_ids ?? [],
    created_at: input.created_at ?? created,
  };
}

export function createDigitalTwinObject(input: {
  tenantId: string; objectType: DigitalTwinObjectType; displayName: string; sourceType: string; sourceReference: string;
  content: string; provenance?: string[]; linkedOperationalObjects?: string[]; linkedEvidencePackets?: string[];
  metadata?: Record<string, unknown>; retrievalStatus?: DigitalTwinObject['retrieval_status']; renderStatus?: DigitalTwinObject['render_status']; normalizationStatus?: DigitalTwinObject['normalization_status']; anchors?: DigitalTwinAnchor[];
}): DigitalTwinObject {
  const created = now();
  const twinId = `twin_${input.tenantId}_${input.objectType}_${slug(input.sourceReference || input.displayName)}`;
  const text = input.content || input.displayName;
  const anchors = input.anchors?.length ? input.anchors : text.split('\n')
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => Boolean(line.trim()))
    .slice(0, 20)
    .map(({ line, lineNumber }) => createAnchor({
      twin_id: twinId,
      region_type: input.objectType === 'spreadsheet_row' ? 'spreadsheet_row' : 'paragraph',
      text_span: line,
      row_index: lineNumber,
    }));
  return {
    twin_id: twinId,
    tenant_id: input.tenantId,
    object_type: input.objectType,
    display_name: input.displayName,
    source_type: input.sourceType,
    source_reference: input.sourceReference,
    provenance: input.provenance ?? [input.sourceReference],
    retrieval_status: input.retrievalStatus ?? 'ready',
    render_status: input.renderStatus ?? 'ready',
    normalization_status: input.normalizationStatus ?? 'ready',
    content_hash: hash(text),
    created_at: created,
    updated_at: created,
    semantic_regions: anchors.map((anchor, index) => ({ region_id: `region_${index + 1}`, region_type: anchor.region_type, text: anchor.text_span ?? '', anchor_id: anchor.anchor_id })),
    render_regions: anchors.map((anchor, index) => ({ region_id: `render_${index + 1}`, render_type: 'markdown', content: anchor.text_span ?? '', anchor_id: anchor.anchor_id })),
    entities: [],
    relationships: [],
    evidence_anchors: anchors,
    linked_operational_objects: input.linkedOperationalObjects ?? [],
    linked_evidence_packets: input.linkedEvidencePackets ?? [],
    metadata: input.metadata ?? {},
  };
}

export function persistDigitalTwinObject(twin: DigitalTwinObject): void {
  ensureDigitalTwinStorage();
  withGovernedMutation({
    tenantId: twin.tenant_id,
    userId: 'digital-twin-runtime',
    mutationType: 'digitalTwin.persistObject',
    entityType: 'digital_twin_object',
    entityId: twin.twin_id,
    operation: 'digitalTwin.persistObject',
    payload: { twinId: twin.twin_id, objectType: twin.object_type, anchorCount: twin.evidence_anchors.length, contentHash: twin.content_hash },
  }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO digital_twin_objects (id, tenantId, objectType, displayName, sourceType, sourceReference, retrievalStatus, renderStatus, normalizationStatus, contentHash, objectJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(twin.twin_id, twin.tenant_id, twin.object_type, twin.display_name, twin.source_type, twin.source_reference, twin.retrieval_status, twin.render_status, twin.normalization_status, twin.content_hash, json(twin), twin.created_at, twin.updated_at);
    database.prepare(`DELETE FROM digital_twin_anchors WHERE tenantId = ? AND twinId = ?`).run(twin.tenant_id, twin.twin_id);
    for (const anchor of twin.evidence_anchors) {
      database.prepare(`INSERT INTO digital_twin_anchors (id, tenantId, twinId, regionType, anchorJson, createdAt) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(anchor.anchor_id, twin.tenant_id, twin.twin_id, anchor.region_type, json(anchor), anchor.created_at);
    }
  });
}

export function getDigitalTwinObject(tenantId: string, twinId: string): DigitalTwinObject | null {
  ensureDigitalTwinStorage();
  const row = getGovernanceStorage().read('digitalTwin.getObject', (database) => database.prepare(`SELECT objectJson FROM digital_twin_objects WHERE tenantId = ? AND id = ?`).get(tenantId, twinId)) as { objectJson: string } | undefined;
  return row ? parse<DigitalTwinObject>(row.objectJson, null as unknown as DigitalTwinObject) : null;
}

export function listDigitalTwinObjects(tenantId: string, filters: { objectType?: string; sourceReference?: string; limit?: number } = {}): DigitalTwinObject[] {
  ensureDigitalTwinStorage();
  const requestedLimit = Number(filters.limit ?? 100);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(500, Math.trunc(requestedLimit))) : 100;
  const all = getGovernanceStorage().read('digitalTwin.listObjects', (database) => database.prepare(`SELECT objectJson FROM digital_twin_objects WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT ?`).all(tenantId, limit)) as Array<{ objectJson: string }>;
  return all.map((row) => parse<DigitalTwinObject>(row.objectJson, null as unknown as DigitalTwinObject)).filter((twin) => twin && (!filters.objectType || twin.object_type === filters.objectType) && (!filters.sourceReference || twin.source_reference.includes(filters.sourceReference)));
}

export function listDigitalTwinAnchors(tenantId: string, twinId: string): DigitalTwinAnchor[] {
  ensureDigitalTwinStorage();
  return (getGovernanceStorage().read('digitalTwin.listAnchors', (database) => database.prepare(`SELECT anchorJson FROM digital_twin_anchors WHERE tenantId = ? AND twinId = ? ORDER BY createdAt`).all(tenantId, twinId)) as Array<{ anchorJson: string }>).map((row) => parse<DigitalTwinAnchor>(row.anchorJson, null as unknown as DigitalTwinAnchor)).filter(Boolean);
}

export function renderDigitalTwinSnapshot(tenantId: string, twinId: string, highlightedAnchorId?: string): DigitalTwinRenderSnapshot | null {
  const twin = getDigitalTwinObject(tenantId, twinId);
  if (!twin) return null;
  const created = now();
  const html = twin.render_regions.map((region) => `<section data-anchor-id="${region.anchor_id ?? ''}"${region.anchor_id === highlightedAnchorId ? ' data-highlighted="true"' : ''}>${region.content.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char] ?? char))}</section>`).join('\n');
  const snapshot: DigitalTwinRenderSnapshot = { snapshot_id: `render_${twinId}_${Date.now().toString(36)}`, tenant_id: tenantId, twin_id: twinId, render_status: twin.render_status, surrogate_html: html, surrogate_markdown: twin.render_regions.map((region) => region.content).join('\n\n'), highlighted_anchor_id: highlightedAnchorId, created_at: created };
  withGovernedMutation({
    tenantId,
    userId: 'digital-twin-runtime',
    mutationType: 'digitalTwin.persistRenderSnapshot',
    entityType: 'digital_twin_render_snapshot',
    entityId: snapshot.snapshot_id,
    operation: 'digitalTwin.persistRenderSnapshot',
    payload: { twinId, snapshotId: snapshot.snapshot_id, highlightedAnchorId: highlightedAnchorId ?? null },
  }, (database) => {
    database.prepare(`INSERT OR REPLACE INTO digital_twin_render_snapshots (id, tenantId, twinId, snapshotJson, createdAt) VALUES (?, ?, ?, ?, ?)`).run(snapshot.snapshot_id, tenantId, twinId, json(snapshot), created);
  });
  return snapshot;
}

export function digitalTwinFromOperationalObject(tenantId: string, object: OperationalObject): DigitalTwinObject {
  const lines = [`${object.entity_type}: ${object.display_name}`, `Status: ${object.operational_status}`, `Notes: ${object.notes}`, `Source: ${object.source_reference}`, `Keywords: ${object.retrieval_keywords.join(', ')}`];
  const typeMap: Record<string, DigitalTwinObjectType> = { Merchant: 'merchant', Prospect: 'prospect', Project: 'project', Install: 'install', RepairItem: 'repair_item', SourceRecord: 'document' };
  const twin = createDigitalTwinObject({ tenantId, objectType: typeMap[object.entity_type] ?? 'crm_record', displayName: object.display_name, sourceType: object.entity_type, sourceReference: object.source_reference, content: lines.join('\n'), linkedOperationalObjects: [object.entity_id], metadata: { operationalObject: object } });
  persistDigitalTwinObject(twin);
  return twin;
}

export function failedDigitalTwin(input: { tenantId: string; sourceReference: string; attemptedSource: string; failureReason: string; fallbackAttempts?: string[] }): DigitalTwinObject {
  const twin = createDigitalTwinObject({ tenantId: input.tenantId, objectType: 'document', displayName: `Unavailable source: ${input.attemptedSource}`, sourceType: 'retrieval_failure', sourceReference: input.sourceReference, content: input.failureReason, retrievalStatus: 'failed', renderStatus: 'unavailable', normalizationStatus: 'failed', metadata: { failureReason: input.failureReason, attemptedSource: input.attemptedSource, fallbackAttempts: input.fallbackAttempts ?? [] } });
  persistDigitalTwinObject(twin);
  return twin;
}
