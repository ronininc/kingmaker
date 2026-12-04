/**
 * File Catalog — persistent record of uploaded context files.
 *
 * Every uploaded file is cataloged with its hash, MIME type, extraction
 * status, and (for parseable formats) extracted text and structured metadata.
 * Records survive server restarts. Ingestion status values:
 *
 *   PENDING              — uploaded, not yet processed
 *   EXTRACTED            — full text extracted and available for reasoning
 *   PARTIALLY_EXTRACTED  — partial content or metadata extracted (image dims, STL, PDF metadata, etc.)
 *   CATALOGED_ONLY       — stored and referenced but no extraction path available
 *   FAILED               — extraction was attempted and failed
 *   REJECTED             — file was not accepted (safety or policy)
 */
import { getDb, withFailClosed } from './db.js';

export type IngestionStatus =
  | 'PENDING'
  | 'EXTRACTED'
  | 'PARTIALLY_EXTRACTED'
  | 'CATALOGED_ONLY'
  | 'FAILED'
  | 'REJECTED';

export interface FileCatalogEntry {
  id:                 string;
  tenantId:           string;
  userId:             string;
  filename:           string;
  storedPath:         string;
  extension:          string;
  mimeType:           string;
  sizeBytes:          number;
  sha256:             string;
  uploadedAt:         string;
  updatedAt:          string;
  ingestionStatus:    IngestionStatus;
  extractedText:      string | null;
  extractedSummary:   string | null;
  parseNotes:         string | null;
  parserVersion:      string;
  structuredMetadata: Record<string, unknown> | null;
  tags:               string[];
}

interface RawRow {
  id: string;
  tenantId: string;
  userId: string;
  filename: string;
  storedPath: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
  updatedAt: string;
  ingestionStatus: string;
  extractedText: string | null;
  extractedSummary: string | null;
  parseNotes: string | null;
  parserVersion: string;
  structuredMetadata: string | null;
  tags: string;
}

function hydrateRow(row: RawRow): FileCatalogEntry {
  return {
    ...row,
    storedPath:  row.storedPath  ?? '',
    extension:   row.extension   ?? '',
    updatedAt:   row.updatedAt   ?? '',
    ingestionStatus: row.ingestionStatus as IngestionStatus,
    parserVersion: row.parserVersion ?? 'v1',
    structuredMetadata: row.structuredMetadata ? JSON.parse(row.structuredMetadata) as Record<string, unknown> : null,
    tags: JSON.parse(row.tags || '[]'),
  };
}

export function insertFileCatalog(entry: Omit<FileCatalogEntry, 'tags'> & { tags?: string[] }): void {
  withFailClosed('insertFileCatalog', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO file_catalog
        (id, tenantId, userId, filename, storedPath, extension, mimeType, sizeBytes, sha256,
         uploadedAt, updatedAt, ingestionStatus, extractedText, extractedSummary, parseNotes,
         parserVersion, structuredMetadata, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      entry.tenantId,
      entry.userId,
      entry.filename,
      entry.storedPath  ?? '',
      entry.extension   ?? '',
      entry.mimeType,
      entry.sizeBytes,
      entry.sha256,
      entry.uploadedAt,
      entry.updatedAt   ?? entry.uploadedAt,
      entry.ingestionStatus,
      entry.extractedText    ?? null,
      entry.extractedSummary ?? null,
      entry.parseNotes ?? null,
      entry.parserVersion,
      entry.structuredMetadata ? JSON.stringify(entry.structuredMetadata) : null,
      JSON.stringify(entry.tags ?? []),
    );
  });
}

export function updateFileCatalogStatus(
  tenantId:          string,
  id:                string,
  status:            IngestionStatus,
  extractedText:     string | null,
  extractedSummary:  string | null,
  parseNotes:        string | null,
  parserVersion:     string,
  structuredMetadata?: Record<string, unknown> | null,
): void {
  withFailClosed('updateFileCatalogStatus', () => {
    getDb().prepare(`
      UPDATE file_catalog
      SET ingestionStatus = ?, extractedText = ?, extractedSummary = ?,
          parseNotes = ?, parserVersion = ?, structuredMetadata = ?, updatedAt = ?
      WHERE tenantId = ? AND id = ?
    `).run(
      status,
      extractedText,
      extractedSummary,
      parseNotes,
      parserVersion,
      structuredMetadata != null ? JSON.stringify(structuredMetadata) : null,
      new Date().toISOString(),
      tenantId,
      id,
    );
  });
}

export function getFileCatalogEntry(tenantId: string, id: string): FileCatalogEntry | null {
  const row = getDb().prepare(
    `SELECT * FROM file_catalog WHERE tenantId = ? AND id = ?`,
  ).get(tenantId, id) as RawRow | undefined;
  return row ? hydrateRow(row) : null;
}

/** Find an existing file with the same sha256 for this tenant (duplicate detection). */
export function findDuplicateByHash(tenantId: string, sha256: string): FileCatalogEntry | null {
  const row = getDb().prepare(`
    SELECT * FROM file_catalog
    WHERE tenantId = ? AND sha256 = ?
    ORDER BY uploadedAt DESC LIMIT 1
  `).get(tenantId, sha256) as RawRow | undefined;
  return row ? hydrateRow(row) : null;
}

/**
 * Returns files available for context injection: EXTRACTED and PARTIALLY_EXTRACTED.
 * CATALOGED_ONLY files are referenced in the manifest but contribute no text.
 */
export function getFilesForContext(tenantId: string, limit = 20): FileCatalogEntry[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 20;
  const rows = getDb().prepare(`
    SELECT * FROM file_catalog
    WHERE tenantId = ? AND ingestionStatus IN ('EXTRACTED', 'PARTIALLY_EXTRACTED', 'CATALOGED_ONLY')
    ORDER BY uploadedAt DESC
    LIMIT ?
  `).all(tenantId, boundedLimit) as unknown as RawRow[];
  return rows.map(hydrateRow);
}

/** @deprecated Use getFilesForContext — kept for call-site compatibility */
export function getExtractedFilesForTenant(tenantId: string, limit = 20): FileCatalogEntry[] {
  return getFilesForContext(tenantId, limit);
}

/** Returns all files for a tenant (any status), most recent first. */
export function listFilesForTenant(tenantId: string, limit = 50): FileCatalogEntry[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 500)) : 50;
  const rows = getDb().prepare(`
    SELECT * FROM file_catalog
    WHERE tenantId = ?
    ORDER BY uploadedAt DESC
    LIMIT ?
  `).all(tenantId, boundedLimit) as unknown as RawRow[];
  return rows.map(hydrateRow);
}

export function deleteFileCatalogEntry(id: string, tenantId: string): boolean {
  return withFailClosed('deleteFileCatalogEntry', () => {
    const result = getDb().prepare(
      `DELETE FROM file_catalog WHERE id = ? AND tenantId = ?`,
    ).run(id, tenantId) as { changes: number };
    return result.changes > 0;
  });
}
