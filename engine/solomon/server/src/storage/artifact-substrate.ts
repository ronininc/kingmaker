// THE ARTIFACT SUBSTRATE — one engine's output becomes another engine's input.
//
// ── WHAT THIS FIXES ──────────────────────────────────────────────────────────
//
// route-dispatch returned an artifactId per engine and could revise an artifact
// in place, but nothing could take CodeGen's site and hand it to Titan, or take a
// fabrication part and cite it inside an evidence packet. Each engine's output
// evaporated at the end of the turn. There was no addressable place a downstream
// engine could go and say "give me artifact X" and get back the exact typed
// payload the producer wrote.
//
// This module is that place: a typed, addressable, tenant-scoped store keyed by a
// stable artifactId. putArtifact writes a producer's output; getArtifact and
// listArtifacts let any other engine role retrieve it and consume it as input.
//
// ── WHY READS TAKE A REQUESTING TENANT ───────────────────────────────────────
//
// An artifactId alone is a bearer token — whoever holds it could read across
// tenants. So getArtifact is scoped in the STORAGE layer: it filters on the
// requesting tenant and returns null when the id belongs to a different tenant,
// rather than trusting the caller to check. The tenant is part of the read, not
// an afterthought. A cross-tenant id and a missing id are indistinguishable to
// the caller by design — both return null, never a throw and never a fabricated
// record.

import type { DatabaseSync } from 'node:sqlite';
import { getDb, createEngineArtifactSchema, withGovernedMutation } from './db.js';
import { generateId } from '../utils/ids.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';
import { logger } from '../utils/logging.js';

/**
 * The artifact kinds every engine agrees on. Left open (`string & {}`) so a new
 * engine can introduce its own kind without a schema change, while the four core
 * kinds keep autocomplete and intent.
 */
export type KnownArtifactKind =
  | 'codegen_site'
  | 'fabrication_part'
  | 'titan_media'
  | 'evidence_packet';
export type ArtifactKind = KnownArtifactKind | (string & {});

/** The engine role that produced (or is reading) an artifact. Open for the same reason. */
export type EngineRole =
  | 'codegen'
  | 'fabrication'
  | 'titan'
  | 'evidence'
  | 'decision'
  | 'research'
  | 'crm'
  | 'connector'
  | (string & {});

export interface PutArtifactInput {
  tenantId: string;
  kind: ArtifactKind;
  /** The engine role that produced this artifact. */
  producedBy: EngineRole;
  /** Inline typed payload — the artifact's content, JSON-serializable. */
  payload?: unknown;
  /** External reference (projectId, file path, URL) when the bytes live elsewhere. */
  ref?: string;
  /** Non-authoritative descriptive metadata (title, revision, hints for consumers). */
  metadata?: Record<string, unknown>;
  /** Operator/user attribution for the governed audit event. */
  producedByUserId?: string;
}

export interface ArtifactRecord<T = unknown> {
  artifactId: string;
  tenantId: string;
  kind: ArtifactKind;
  producedBy: EngineRole;
  /** The inline payload, or null when the artifact is a pure reference. */
  payload: T | null;
  /** The external reference, or null when the artifact is inline. */
  ref: string | null;
  /** sha256 over the canonical {kind, producedBy, payload, ref} — integrity + dedupe. */
  contentHash: string;
  metadata: Record<string, unknown>;
  /** The governed mutation event id that recorded this artifact's creation. */
  auditEventId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListArtifactFilter {
  tenantId: string;
  kind?: ArtifactKind;
  producedBy?: EngineRole;
  /** Cap the number of rows returned (most recent first). */
  limit?: number;
}

interface ArtifactRow {
  artifactId: string;
  tenantId: string;
  kind: string;
  producedBy: string;
  payloadJson: string | null;
  ref: string | null;
  contentHash: string;
  metadataJson: string;
  auditEventId: string;
  createdAt: string;
  updatedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function rowToRecord<T>(row: ArtifactRow): ArtifactRecord<T> {
  return {
    artifactId: row.artifactId,
    tenantId: row.tenantId,
    kind: row.kind,
    producedBy: row.producedBy,
    payload: row.payloadJson === null ? null : (JSON.parse(row.payloadJson) as T),
    ref: row.ref,
    contentHash: row.contentHash,
    metadata: row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, unknown>) : {},
    auditEventId: row.auditEventId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Store an engine's output under a fresh, addressable artifactId and return that id.
 *
 * Governed: the write and its hash-chained audit event commit in one transaction,
 * so an artifact can never exist without an audit trail. Fail closed: an artifact
 * that carries neither a payload nor a ref refers to nothing and is rejected.
 */
export function putArtifact(input: PutArtifactInput): string {
  const tenantId = normalizeTenantId(input.tenantId);
  ensureDb();
  const kind = String(input.kind ?? '').trim();
  const producedBy = String(input.producedBy ?? '').trim();
  if (!kind) throw new Error('FAIL_CLOSED: artifact kind is required');
  if (!producedBy) throw new Error('FAIL_CLOSED: artifact producedBy is required');

  const hasPayload = input.payload !== undefined && input.payload !== null;
  const ref = typeof input.ref === 'string' && input.ref.trim().length > 0 ? input.ref.trim() : null;
  if (!hasPayload && !ref) {
    // An artifact that references nothing is worse than no artifact: a downstream
    // engine would consume an empty input and report success on it.
    throw new Error('FAIL_CLOSED: artifact must carry a payload or a ref');
  }

  const artifactId = generateId('art');
  const payloadJson = hasPayload ? canonicalJson(input.payload) : null;
  const metadata = input.metadata && typeof input.metadata === 'object' ? input.metadata : {};
  const metadataJson = canonicalJson(metadata);
  const contentHash = sha256(canonicalJson({ kind, producedBy, payload: input.payload ?? null, ref }));
  const timestamp = nowIso();

  withGovernedMutation(
    {
      tenantId,
      userId: input.producedByUserId ?? producedBy,
      mutationType: 'artifact.put',
      entityType: 'engine_artifact',
      entityId: artifactId,
      operation: 'putArtifact',
      payload: { kind, producedBy, contentHash, hasPayload, hasRef: ref !== null },
    },
    (db, proof) => {
      db.prepare(`
        INSERT INTO engine_artifacts
          (artifactId, tenantId, kind, producedBy, payloadJson, ref, contentHash, metadataJson, auditEventId, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        artifactId,
        tenantId,
        kind,
        producedBy,
        payloadJson,
        ref,
        contentHash,
        metadataJson,
        proof.eventId,
        timestamp,
        timestamp,
      );
    },
  );

  logger.audit('artifact-substrate', 'Artifact stored', { tenantId, artifactId, kind, producedBy });
  return artifactId;
}

/**
 * Retrieve an artifact by id, scoped to the requesting tenant.
 *
 * Returns null for a missing id AND for an id owned by a different tenant — the
 * two are deliberately indistinguishable, so an artifactId cannot be used to
 * probe another tenant's store. Never throws for a not-found; never fabricates.
 */
export function getArtifact<T = unknown>(artifactId: string, requestingTenantId: string): ArtifactRecord<T> | null {
  const tenantId = normalizeTenantId(requestingTenantId);
  const id = String(artifactId ?? '').trim();
  if (!id) return null;
  const db = ensureDb();
  const row = db.prepare(`
    SELECT artifactId, tenantId, kind, producedBy, payloadJson, ref, contentHash, metadataJson, auditEventId, createdAt, updatedAt
    FROM engine_artifacts
    WHERE artifactId = ? AND tenantId = ?
    LIMIT 1
  `).get(id, tenantId) as ArtifactRow | undefined;
  if (!row) return null;
  return rowToRecord<T>(row);
}

/** List artifacts for a tenant, most recent first, optionally filtered by kind and/or producer. */
export function listArtifacts<T = unknown>(filter: ListArtifactFilter): ArtifactRecord<T>[] {
  const tenantId = normalizeTenantId(filter.tenantId);
  const db = ensureDb();
  const clauses = ['tenantId = ?'];
  const params: Array<string | number> = [tenantId];
  if (filter.kind) { clauses.push('kind = ?'); params.push(String(filter.kind)); }
  if (filter.producedBy) { clauses.push('producedBy = ?'); params.push(String(filter.producedBy)); }
  const limit = Number.isFinite(filter.limit) && (filter.limit as number) > 0 ? Math.floor(filter.limit as number) : 200;
  const rows = db.prepare(`
    SELECT artifactId, tenantId, kind, producedBy, payloadJson, ref, contentHash, metadataJson, auditEventId, createdAt, updatedAt
    FROM engine_artifacts
    WHERE ${clauses.join(' AND ')}
    ORDER BY updatedAt DESC, artifactId DESC
    LIMIT ?
  `).all(...params, limit) as unknown as ArtifactRow[];
  return rows.map((row) => rowToRecord<T>(row));
}

/**
 * Get the DB handle, guaranteeing the substrate table exists first. initDb()
 * already creates it as part of the canonical schema; this is defensive so the
 * substrate is usable even if a caller reached it before full bootstrap.
 */
function ensureDb(): DatabaseSync {
  const db = getDb();
  createEngineArtifactSchema(db);
  return db;
}
