import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'path';
import { logger } from '../utils/logging.js';
import { getSqliteDir } from '../utils/runtime-paths.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { GENESIS_HASH, sha256 } from '../utils/hashing.js';
import { publishStorageCommit } from './commit-events.js';

const DB_PATH = join(getSqliteDir(), 'solomon.db');
const SQLITE_BUSY_TIMEOUT_MS = 10_000;

let _db: DatabaseSync | null = null;
let _storage: GovernanceStorage | null = null;
let transactionDepth = 0;
const commitObservers: Array<() => void> = [];

/** Publish storage changes only once the enclosing governed transaction commits. */
export function afterGovernedCommit(observer: () => void): void {
  if (transactionDepth > 0) commitObservers.push(observer);
  else { try { observer(); } catch { /* observation never changes a committed write */ } }
}

export interface GovernanceStorage {
  readonly path: string;
  db(): DatabaseSync;
  read<T>(operation: string, fn: (db: DatabaseSync) => T): T;
  write<T>(operation: string, fn: (db: DatabaseSync) => T): T;
  transaction<T>(operation: string, fn: (db: DatabaseSync) => T): T;
  reject(operation: string, message: string, meta?: Record<string, unknown>): never;
}

export interface IsolatedGovernanceStorage {
  readonly path: string;
  read<T>(operation: string, fn: (db: DatabaseSync) => T): T;
  mutate<T>(input: GovernedMutationInput, fn: (db: DatabaseSync, proof: GovernedMutationProof) => T): GovernedMutationResult<T>;
  close(): void;
}

export interface GovernedMutationProof {
  eventId: string;
  prevHash: string;
  newHash: string;
  merkleRoot: string;
  mutationType: string;
  entityType: string;
  entityId: string;
  tenantId: string;
  timestamp: string;
  deterministicPayloadHash: string;
}

export interface GovernedMutationResult<T> {
  result: T;
  auditProof: GovernedMutationProof;
}

export interface GovernedMutationInput {
  tenantId?: string;
  userId?: string;
  mutationType: string;
  entityType?: string;
  entityId?: string;
  operation?: string;
  payload?: unknown;
}

export interface AuditChainVerification {
  valid: boolean;
  checkedEvents: number;
  merkleRoot: string;
  brokenAt: string[];
  blocker: string | null;
}

class GovernanceStorageImpl implements GovernanceStorage {
  readonly path = DB_PATH;

  db(): DatabaseSync {
    if (!_db) {
      throw new Error('Database not initialized. Call initDb() first.');
    }
    return _db;
  }

  read<T>(operation: string, fn: (db: DatabaseSync) => T): T {
    try {
      return fn(this.db());
    } catch (error) {
      logger.failClosed('db', `Storage read failed: ${operation}`, error);
      throw new Error(`FAIL_CLOSED: Storage read "${operation}" failed: ${(error as Error).message}`);
    }
  }

  write<T>(operation: string, fn: (db: DatabaseSync) => T): T {
    return withGovernedMutation({
      tenantId: 'system',
      userId: 'storage-runtime',
      mutationType: `storage.write.${operation}`,
      entityType: 'storage_operation',
      entityId: operation,
      operation,
      payload: { operation },
    }, (db) => fn(db)).result;
  }

  transaction<T>(operation: string, fn: (db: DatabaseSync) => T): T {
    return withGovernedMutation({
      tenantId: 'system',
      userId: 'storage-runtime',
      mutationType: `storage.transaction.${operation}`,
      entityType: 'storage_transaction',
      entityId: operation,
      operation,
      payload: { operation },
    }, (db) => fn(db)).result;
  }

  reject(operation: string, message: string, meta: Record<string, unknown> = {}): never {
    logger.failClosed('db', `Rejected storage operation: ${operation}`, { message, ...meta });
    throw new Error(`FAIL_CLOSED: ${message}`);
  }
}

export function getGovernanceStorage(): GovernanceStorage {
  if (!_storage) {
    _storage = new GovernanceStorageImpl();
  }
  return _storage;
}

export function getDb(): DatabaseSync {
  return getGovernanceStorage().db();
}

function configureOperationalSqlite(db: DatabaseSync): void {
  // WAL keeps readers moving during writes. FULL synchronous mode is deliberate here:
  // acknowledged governance/payment-adjacent records must survive an OS crash, not only a
  // clean process restart. The busy timeout absorbs short writer contention instead of
  // turning it into an avoidable operational failure.
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};
    PRAGMA wal_autocheckpoint = 1000;
    -- PHASE-7 (8GB density): make the SQLite memory footprint EXPLICIT + bounded instead of relying
    -- on silent engine defaults. cache_size = -8000 pins the page cache at ~8 MiB (negative = KiB),
    -- and mmap_size = 64 MiB memory-maps reads (file-backed, not heap) to cut syscall overhead. Both
    -- are hard bounds, so per-connection memory is deterministic across the main DB and every
    -- isolated per-node/vault/connector store this function configures.
    PRAGMA cache_size = -8000;
    PRAGMA mmap_size = 67108864;
    -- 8GB density: keep transient temp tables/indexes (ORDER BY / GROUP BY spills, temp b-trees)
    -- in RAM instead of writing them to a temp FILE. This is an ephemeral-scratch choice only — it
    -- never touches durability of committed rows (synchronous = FULL above stays the ledger-integrity
    -- authority) and is bounded by the same page cache; it only removes temp-file syscall churn.
    PRAGMA temp_store = MEMORY;
  `);
}

// A per-connection prepared-statement cache. node:sqlite recompiles a statement on every
// db.prepare(sql); one governed turn was measured re-preparing the same ~13 SQL strings ~118
// times (each mutation event re-compiled the audit-chain INSERT/SELECTs). Memoizing by SQL
// text makes it one compile each. This is correctness-preserving: SQLite automatically
// re-prepares a cached statement if the schema version changes (SQLITE_SCHEMA), and a
// StatementSync is safe to reuse — every run/get/all rebinds its parameters and SQLite is
// synchronous, so there is no concurrent/re-entrant use of a single handle.
function installStatementCache(db: DatabaseSync): void {
  const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const compile = db.prepare.bind(db);
  (db as { prepare: DatabaseSync['prepare'] }).prepare = ((sql: string) => {
    let stmt = cache.get(sql);
    if (!stmt) { stmt = compile(sql); cache.set(sql, stmt); }
    return stmt;
  }) as DatabaseSync['prepare'];
}

function createGovernanceAuditSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS governed_mutation_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      eventId TEXT NOT NULL UNIQUE,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      mutationType TEXT NOT NULL,
      entityType TEXT NOT NULL,
      entityId TEXT NOT NULL,
      operation TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      deterministicPayloadHash TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      prevHash TEXT NOT NULL,
      newHash TEXT NOT NULL UNIQUE,
      merkleRoot TEXT NOT NULL,
      merkleAlgorithm TEXT NOT NULL DEFAULT 'tree-v1'
    );
    CREATE INDEX IF NOT EXISTS idx_governed_mutation_tenant_sequence
      ON governed_mutation_events(tenantId, sequence);
    CREATE INDEX IF NOT EXISTS idx_governed_mutation_event
      ON governed_mutation_events(eventId);
    CREATE TABLE IF NOT EXISTS governed_merkle_state (
      tenantId TEXT PRIMARY KEY,
      merkleRoot TEXT NOT NULL,
      eventCount INTEGER NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);
  // Existing operator databases predate the append-only rolling accumulator.
  // SQLite has no portable ADD COLUMN IF NOT EXISTS, so migrate exactly once.
  const eventColumns = db.prepare('PRAGMA table_info(governed_mutation_events)').all() as Array<{ name: string }>;
  if (!eventColumns.some((column) => column.name === 'merkleAlgorithm')) {
    db.exec("ALTER TABLE governed_mutation_events ADD COLUMN merkleAlgorithm TEXT NOT NULL DEFAULT 'tree-v1'");
  }
}

/**
 * The engine artifact substrate table. Kept as its own function so the substrate
 * module can guarantee the table exists before it touches it, without depending
 * on full-schema bootstrap ordering. Idempotent (CREATE ... IF NOT EXISTS).
 */
export function createEngineArtifactSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS engine_artifacts (
      artifactId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      kind TEXT NOT NULL,
      producedBy TEXT NOT NULL,
      payloadJson TEXT,
      ref TEXT,
      contentHash TEXT NOT NULL,
      metadataJson TEXT NOT NULL DEFAULT '{}',
      auditEventId TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_engine_artifacts_tenant_kind
      ON engine_artifacts(tenantId, kind, updatedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_engine_artifacts_tenant_producer
      ON engine_artifacts(tenantId, producedBy, updatedAt DESC);
  `);
}

// ── Per-node database router (compaction doctrine #2) ────────────────────────
// Each node under the Decision Console owns an ISOLATED SQLite file (nodes/<id>.db).
// Nodes don't talk to each other; Solomon jumps into exactly the node a request touches
// and pulls only what it needs — no sifting the monolith, no Postgres server. Handles are
// opened lazily and cached, so a request pays for one small node DB, not the whole spine.
const _nodeDbs = new Map<string, DatabaseSync>();
const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function normalizeNodeId(nodeId: string): string {
  const id = String(nodeId ?? '').trim().toLowerCase();
  if (!NODE_ID_RE.test(id)) throw new Error(`FAIL_CLOSED: invalid node id "${nodeId}"`);
  return id;
}

/** Open (lazily, cached) the isolated SQLite DB for one node. O(1) targeted access. */
export function getNodeDb(nodeId: string): DatabaseSync {
  const id = normalizeNodeId(nodeId);
  let db = _nodeDbs.get(id);
  if (!db) {
    const dir = join(getSqliteDir(), 'nodes');
    mkdirSync(dir, { recursive: true });
    db = new DatabaseSync(join(dir, `${id}.db`));
    configureOperationalSqlite(db);
    db.exec(`CREATE TABLE IF NOT EXISTS node_records (
      recordId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      kind TEXT NOT NULL,
      recordKey TEXT,
      valueJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_node_records_lookup ON node_records(tenantId, kind, recordKey);`);
    _nodeDbs.set(id, db);
  }
  return db;
}

/** Upsert one record into a node's isolated store (targeted write, no monolith touch). */
export function putNodeRecord(nodeId: string, input: { tenantId: string; kind: string; key?: string; value: unknown; recordId?: string }): string {
  const db = getNodeDb(nodeId);
  const now = new Date().toISOString();
  // Tenant-scope the default recordId: without tenantId two tenants sharing a node collide
  // on the PRIMARY KEY, and ON CONFLICT would overwrite one tenant's value while leaving the
  // row's tenantId unchanged — a cross-tenant leak. The tenant is part of the identity.
  const recordId = input.recordId ?? `${input.tenantId}:${input.kind}:${input.key ?? sha256(canonicalJson(input.value)).slice(0, 16)}`;
  db.prepare(`INSERT INTO node_records (recordId, tenantId, kind, recordKey, valueJson, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(recordId) DO UPDATE SET valueJson = excluded.valueJson, updatedAt = excluded.updatedAt`)
    .run(recordId, input.tenantId, input.kind, input.key ?? null, JSON.stringify(input.value), now, now);
  return recordId;
}

/** Read ONLY the records a request needs from one node — targeted by kind (+ optional key). */
export function getNodeRecords<T = unknown>(nodeId: string, query: { tenantId: string; kind: string; key?: string }): T[] {
  const db = getNodeDb(nodeId);
  const rows = query.key
    ? db.prepare(`SELECT valueJson FROM node_records WHERE tenantId = ? AND kind = ? AND recordKey = ?`).all(query.tenantId, query.kind, query.key)
    : db.prepare(`SELECT valueJson FROM node_records WHERE tenantId = ? AND kind = ?`).all(query.tenantId, query.kind);
  return (rows as Array<{ valueJson: string }>).map((r) => JSON.parse(r.valueJson) as T);
}

/** Close all cached per-node handles (test/shutdown hygiene). */
export function closeNodeDbs(): void {
  for (const db of _nodeDbs.values()) { try { db.close(); } catch { /* */ } }
  _nodeDbs.clear();
}

/**
 * Enumerate every node id that has an isolated DB on disk. A tenant-wide listing over
 * per-node stores has no central index to query, so it discovers node ids from the
 * `nodes/` directory itself instead of scanning the governance monolith.
 */
export function listNodeIds(): string[] {
  const dir = join(getSqliteDir(), 'nodes');
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.endsWith('.db') && !name.endsWith('-wal') && !name.endsWith('-shm'))
    .map((name) => name.slice(0, -'.db'.length))
    .filter((id) => NODE_ID_RE.test(id));
}

export function isGovernanceStorageReady(): boolean {
  return _db !== null;
}

export function initDb(): void {
  if (_db) {
    createSchema(_db);
    return;
  }
  const db = new DatabaseSync(DB_PATH);
  try {
    configureOperationalSqlite(db);
    installStatementCache(db);
    createSchema(db);
    _db = db;
  } catch (error) {
    db.close();
    throw error;
  }
  logger.info('db', 'SQLite database initialized', { path: DB_PATH });
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function governanceKeysNeedsRotationMigration(db: DatabaseSync): boolean {
  try {
    const indexes = db.prepare('PRAGMA index_list(governance_keys)').all() as Array<{
      name: string;
      unique: number;
      origin?: string;
    }>;
    for (const index of indexes) {
      if (index.unique !== 1) continue;
      const columns = db.prepare(`PRAGMA index_info(${index.name})`).all() as Array<{ name: string }>;
      if (columns.length === 1 && columns[0]?.name === 'keyPath') {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function migrateGovernanceKeysForRotation(db: DatabaseSync): void {
  if (!governanceKeysNeedsRotationMigration(db)) return;

  db.exec(`
    CREATE TABLE governance_keys_v2 (
      id TEXT PRIMARY KEY,
      keyPath TEXT NOT NULL,
      role TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      purpose TEXT NOT NULL,
      publicKey TEXT,
      secretRef TEXT,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      activatedAt TEXT NOT NULL,
      rotatedFrom TEXT,
      revokedAt TEXT,
      metadataJson TEXT NOT NULL DEFAULT '{}'
    )
  `);
  db.exec(`
    INSERT INTO governance_keys_v2
      (id, keyPath, role, algorithm, purpose, publicKey, secretRef, status, createdAt, activatedAt, rotatedFrom, revokedAt, metadataJson)
    SELECT
      id, keyPath, role, algorithm, purpose, publicKey, secretRef, status, createdAt, activatedAt, rotatedFrom, revokedAt, metadataJson
    FROM governance_keys
  `);
  db.exec('DROP TABLE governance_keys');
  db.exec('ALTER TABLE governance_keys_v2 RENAME TO governance_keys');
}

function createSchema(db: DatabaseSync): void {
  configureOperationalSqlite(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      governanceMode TEXT NOT NULL DEFAULT 'standard',
      policyConfig TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      requestPayload TEXT NOT NULL,
      responsePayload TEXT NOT NULL,
      canonicalPayload TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      previousHash TEXT NOT NULL,
      recordType TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_ledger_tenant ON ledger(tenantId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_ledger_timestamp ON ledger(timestamp)');

  createGovernanceAuditSchema(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      framework TEXT NOT NULL,
      verdict TEXT NOT NULL,
      policyStatus TEXT NOT NULL,
      confidence REAL NOT NULL,
      providerUsed TEXT NOT NULL,
      ledgerId TEXT NOT NULL,
      auditHash TEXT NOT NULL,
      timestamp TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_decisions_tenant ON decisions(tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS decision_records (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      decisionId TEXT NOT NULL UNIQUE,
      traceId TEXT NOT NULL,
      eventId TEXT NOT NULL UNIQUE,
      timestamp TEXT NOT NULL,
      payloadJson TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_records_tenant ON decision_records(tenantId, timestamp)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_records_trace ON decision_records(traceId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS session_history (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      sessionId TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      prompt TEXT NOT NULL,
      responseSummary TEXT NOT NULL,
      fullResponseJson TEXT NOT NULL,
      uploadedFilesJson TEXT NOT NULL DEFAULT '[]',
      imageReferencesJson TEXT NOT NULL DEFAULT '[]',
      mediaReferencesJson TEXT NOT NULL DEFAULT '[]',
      capabilityClass TEXT NOT NULL,
      operatorDepth TEXT NOT NULL,
      executionState TEXT NOT NULL,
      confidence REAL NOT NULL,
      auditEventId TEXT,
      replayStatus TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      memoryRecordIdsJson TEXT NOT NULL DEFAULT '[]'
    )
  `);
  ensureColumn(db, 'session_history', 'memoryRecordIdsJson', `TEXT NOT NULL DEFAULT '[]'`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_history_tenant_time ON session_history(tenantId, timestamp DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_history_tenant_user ON session_history(tenantId, userId, timestamp DESC)');

  // Interaction memory is part of the authoritative conversation runtime, so
  // its schema belongs in the canonical database bootstrap. Keeping these
  // tables only in the HTTP-server startup hook made direct/library and clean
  // packaged runtimes fail the first time an ordinary question consulted
  // retained camera/audio-derived context.
  db.exec(`
    CREATE TABLE IF NOT EXISTS solomon_interaction_sessions (
      sessionId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      subjectUserId TEXT NOT NULL,
      operatorUserId TEXT NOT NULL,
      state TEXT NOT NULL,
      retentionMode TEXT NOT NULL,
      twinId TEXT,
      startedAt TEXT NOT NULL,
      stoppedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS solomon_interaction_observations (
      observationId TEXT PRIMARY KEY,
      sessionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      modality TEXT NOT NULL,
      task TEXT NOT NULL,
      relevance REAL NOT NULL,
      sealedSecretId TEXT NOT NULL,
      payloadHash TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      FOREIGN KEY(sessionId) REFERENCES solomon_interaction_sessions(sessionId)
    );

    CREATE INDEX IF NOT EXISTS idx_interaction_sessions_tenant
      ON solomon_interaction_sessions(tenantId, startedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_interaction_observations_session
      ON solomon_interaction_observations(sessionId, createdAt);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS governed_memory (
      memoryId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      projectId TEXT NOT NULL,
      type TEXT NOT NULL,
      contentJson TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL NOT NULL,
      provenance TEXT NOT NULL,
      stale INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      auditEventId TEXT NOT NULL,
      tagsJson TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_governed_memory_tenant_type ON governed_memory(tenantId, type, updatedAt DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_governed_memory_project ON governed_memory(tenantId, projectId, updatedAt DESC)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS governed_memory_entities (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      memoryId TEXT NOT NULL,
      entityText TEXT NOT NULL,
      entityType TEXT NOT NULL,
      confidence REAL NOT NULL,
      createdAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_entities_tenant ON governed_memory_entities(tenantId, entityText)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS governed_memory_relationships (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      sourceMemoryId TEXT NOT NULL,
      targetMemoryId TEXT NOT NULL,
      relationshipType TEXT NOT NULL,
      confidence REAL NOT NULL,
      evidenceJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_relationships_source ON governed_memory_relationships(tenantId, sourceMemoryId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS local_vector_index (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      sourceType TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      chunkText TEXT NOT NULL,
      lexicalTokensJson TEXT NOT NULL DEFAULT '[]',
      embeddingJson TEXT,
      embeddingProvider TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_local_vector_source ON local_vector_index(tenantId, sourceType, sourceId)');
  // Which embedder produced this row's vector (e.g. 'nomic-embed-text', 'static-embedding-256d').
  // NULL on rows written before this column existed — retrieveLocalVectorContext treats a NULL the
  // same as a model match against the legacy Ollama default (no forced re-embed), and only refuses a
  // cross-embedder cosine compare when both sides carry a tag and the tags differ. This is what makes
  // switching the default embedder safe: a stored vector from one embedder can never be silently
  // compared against a query vector from another.
  ensureColumn(db, 'local_vector_index', 'embeddingModel', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS internet_source_records (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      url TEXT NOT NULL,
      purpose TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      statusCode INTEGER NOT NULL,
      contentType TEXT NOT NULL,
      contentLength INTEGER NOT NULL,
      extractionStatus TEXT NOT NULL,
      extractedTextSample TEXT NOT NULL,
      stateJson TEXT NOT NULL,
      auditHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_internet_source_records_tenant_time ON internet_source_records(tenantId, timestamp DESC)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS ghost_network_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      destination TEXT NOT NULL,
      purpose TEXT NOT NULL,
      policyDecision TEXT NOT NULL,
      ghostStatus TEXT NOT NULL,
      profileId TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      detailsJson TEXT NOT NULL,
      auditHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_ghost_network_events_tenant_time ON ghost_network_events(tenantId, timestamp DESC)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS spatial_objects (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      sessionId TEXT NOT NULL,
      sourceType TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      stateJson TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_spatial_objects_session ON spatial_objects(tenantId, sessionId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS solomon_node_registry (
      nodeId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      nodeType TEXT NOT NULL,
      trustState TEXT NOT NULL,
      status TEXT NOT NULL,
      profileJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_solomon_nodes_tenant ON solomon_node_registry(tenantId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS solomon_device_profiles (
      deviceId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      deviceType TEXT NOT NULL,
      displayName TEXT NOT NULL,
      hardwareState TEXT NOT NULL,
      profileJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_solomon_devices_tenant ON solomon_device_profiles(tenantId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS device_capability_enrollments (
      enrollmentId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      deviceFingerprintDigest TEXT NOT NULL,
      deviceType TEXT NOT NULL,
      displayName TEXT NOT NULL,
      transport TEXT NOT NULL,
      status TEXT NOT NULL,
      discoveredCapabilitiesJson TEXT NOT NULL,
      eligibleConnectorsJson TEXT NOT NULL,
      adapterBuildProposalsJson TEXT NOT NULL DEFAULT '[]',
      deviceProfileId TEXT,
      operatorApprovedAt TEXT,
      revokedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_device_enrollment_fingerprint ON device_capability_enrollments(tenantId, deviceFingerprintDigest)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_device_enrollment_tenant ON device_capability_enrollments(tenantId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS governed_orchestration_plans (
      planId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL,
      stepsJson TEXT NOT NULL,
      blockersJson TEXT NOT NULL DEFAULT '[]',
      rollbackPlanJson TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_orchestration_plans_tenant ON governed_orchestration_plans(tenantId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS review_queue (
      id TEXT PRIMARY KEY,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      verdict TEXT NOT NULL,
      query TEXT NOT NULL,
      framework TEXT NOT NULL,
      confidence REAL NOT NULL,
      escalationReasons TEXT NOT NULL DEFAULT '[]'
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_review_tenant ON review_queue(tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS action_plans (
      id TEXT PRIMARY KEY,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      rationale TEXT NOT NULL,
      riskLevel TEXT NOT NULL,
      capability TEXT NOT NULL,
      preferredConnectorType TEXT,
      preferredConnectorId TEXT,
      payloadTemplate TEXT NOT NULL,
      autoSafe INTEGER NOT NULL DEFAULT 0,
      requiresApproval INTEGER NOT NULL DEFAULT 1,
      approvalState TEXT NOT NULL DEFAULT 'PENDING',
      executionState TEXT NOT NULL DEFAULT 'NOT_EXECUTED',
      warnings TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      traceId TEXT NOT NULL,
      approvedBy TEXT,
      approvedAt TEXT,
      lastExecutionAt TEXT,
      lastExecutionConnectorId TEXT,
      lastExecutionMessage TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_action_plans_decision ON action_plans(decisionId, tenantId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_action_plans_tenant ON action_plans(tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS action_approvals (
      id TEXT PRIMARY KEY,
      actionId TEXT NOT NULL,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      operatorId TEXT NOT NULL,
      approvalState TEXT NOT NULL,
      rationale TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      traceId TEXT NOT NULL,
      ledgerHash TEXT NOT NULL,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_action_approvals_action ON action_approvals(actionId, tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS action_executions (
      id TEXT PRIMARY KEY,
      actionId TEXT NOT NULL,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      operatorId TEXT NOT NULL,
      connectorId TEXT NOT NULL,
      connectorType TEXT NOT NULL,
      executionState TEXT NOT NULL,
      requestPayload TEXT NOT NULL,
      responsePayload TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      traceId TEXT NOT NULL,
      message TEXT NOT NULL,
      ledgerHash TEXT NOT NULL,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_action_executions_action ON action_executions(actionId, tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS outcomes (
      id TEXT PRIMARY KEY,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      actionId TEXT,
      operatorId TEXT,
      traceId TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      notes TEXT,
      timestamp TEXT NOT NULL,
      ledgerHash TEXT NOT NULL,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_outcomes_decision ON outcomes(decisionId, tenantId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_outcomes_action ON outcomes(actionId, tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS first_run_state (
      id TEXT PRIMARY KEY,
      installed INTEGER NOT NULL DEFAULT 0,
      installedAt TEXT,
      termsAccepted INTEGER NOT NULL DEFAULT 0,
      termsAcceptedAt TEXT,
      termsVersion TEXT NOT NULL DEFAULT '',
      onboardingComplete INTEGER NOT NULL DEFAULT 0,
      onboardingCompletedAt TEXT,
      setupAccelerationComplete INTEGER NOT NULL DEFAULT 0,
      setupAccelerationCompletedAt TEXT,
      firstConnectorConfigured INTEGER NOT NULL DEFAULT 0,
      firstConnectorId TEXT,
      firstActivationTimestamp TEXT,
      lastUpdatedAt TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'first_run_state', 'setupAccelerationComplete', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'first_run_state', 'setupAccelerationCompletedAt', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_accounts (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL,
      accountStatus TEXT NOT NULL DEFAULT 'ACTIVE',
      entitlementState TEXT NOT NULL DEFAULT 'ACTIVE',
      defaultTenantId TEXT NOT NULL DEFAULT 'primary',
      statusReason TEXT,
      suspendedUntil TEXT,
      bannedAt TEXT,
      exportAvailable INTEGER NOT NULL DEFAULT 0,
      exportExpiresAt TEXT,
      exportConsumedAt TEXT,
      lastLoginAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_auth_accounts_role ON auth_accounts(role, accountStatus)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_auth_accounts_status ON auth_accounts(accountStatus, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      accountId TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      createdAt TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      lastSeenAt TEXT NOT NULL,
      revokedAt TEXT,
      metadataJson TEXT NOT NULL DEFAULT '{}'
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions(accountId, revokedAt, expiresAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_audit_events (
      id TEXT PRIMARY KEY,
      actorAccountId TEXT,
      targetAccountId TEXT,
      eventType TEXT NOT NULL,
      payloadJson TEXT NOT NULL DEFAULT '{}',
      previousHash TEXT NOT NULL DEFAULT '',
      eventHash TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      keyId TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'auth_audit_events', 'previousHash', `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'auth_audit_events', 'eventHash', `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'auth_audit_events', 'signature', `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'auth_audit_events', 'keyId', `TEXT NOT NULL DEFAULT ''`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_auth_audit_created ON auth_audit_events(createdAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_auth_audit_hash ON auth_audit_events(eventHash)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_login_controls (
      loginKey TEXT PRIMARY KEY,
      failedCount INTEGER NOT NULL DEFAULT 0,
      firstFailedAt TEXT,
      lastFailedAt TEXT,
      lockedUntil TEXT,
      updatedAt TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_profile_state (
      id TEXT PRIMARY KEY,
      companyName TEXT NOT NULL DEFAULT '',
      industry TEXT NOT NULL DEFAULT '',
      industryProfile TEXT NOT NULL DEFAULT 'general',
      website TEXT NOT NULL DEFAULT '',
      monthlyRevenue REAL,
      activeCustomers INTEGER,
      monthlyChurnRate REAL,
      repeatPurchaseRate REAL,
      topGoal TEXT NOT NULL DEFAULT '',
      updatedAt TEXT
    )
  `);
  try {
    db.exec(`ALTER TABLE merchant_profile_state ADD COLUMN industryProfile TEXT NOT NULL DEFAULT 'general'`);
  } catch {
    // Column already present — safe to ignore.
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_preferences (
      id TEXT PRIMARY KEY,
      internetMode TEXT NOT NULL DEFAULT 'LOCAL_ONLY',
      updatedAt TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_locations (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      phone TEXT NOT NULL,
      timezone TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_customers (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      locationId TEXT NOT NULL,
      fullName TEXT NOT NULL,
      phone TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      lastMessageAt TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_customers_location ON crm_customers(locationId, updatedAt)');

  // CRM FULFILLMENT SPINE — leads + note-reports + write-backs. A LEAD is distinct from a waitlist
  // customer (crm_customers): it can have no phone (a map opportunity is often just a name + site),
  // and it belongs to an attached CRM (`crmId`) whose account (`accountRef`) drives deploy routing.
  // A note-report IS the command Solomon runs; `processedAt IS NULL` makes the notes table a durable
  // work queue (an unprocessed note = a pending command), so the pull side survives restarts.
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_leads (
      id TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      crmId TEXT NOT NULL,
      name TEXT NOT NULL,
      business TEXT,
      phone TEXT,
      email TEXT,
      domain TEXT,
      lat REAL,
      lng REAL,
      locationLabel TEXT,
      accountRef TEXT,
      source TEXT,
      metaJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, crmId, id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_leads_crm ON crm_leads(tenantId, crmId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_lead_notes (
      id TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      crmId TEXT NOT NULL,
      leadId TEXT NOT NULL,
      text TEXT NOT NULL,
      authorLabel TEXT,
      processedAt TEXT,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, crmId, id)
    )
  `);
  // Partial-style index for the pull side: leads with a note still awaiting dispatch.
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_lead_notes_pending ON crm_lead_notes(tenantId, crmId, processedAt, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_lead_writebacks (
      id TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      crmId TEXT NOT NULL,
      leadId TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      devLinksJson TEXT,
      estimatedMarketPriceUsd REAL,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, crmId, id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_lead_writebacks_lead ON crm_lead_writebacks(tenantId, crmId, leadId, createdAt)');

  // CRM WORKFORCE PRODUCTIVITY — an append-only ledger of REAL work events per employee, so a CRM
  // admin sees who is working and who is not in real time. It records WORK OUTPUT that already flows
  // through the CRM (a lead added, a note filed, a message sent, a deal moved), NOT keystrokes or
  // screens — activity-derived, never surveillance. Productivity = weighted events over the employee's
  // ACTIVE hours; live status = recency of the last event. Append-only (audit doctrine): nothing is
  // edited or deleted, so the dataset can never be quietly rewritten.
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_activity_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      employeeId TEXT NOT NULL,
      employeeName TEXT NOT NULL,
      kind TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1,
      occurredAt TEXT NOT NULL,
      metaJson TEXT NOT NULL DEFAULT '{}'
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_activity_tenant_time ON crm_activity_events(tenantId, occurredAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_activity_employee ON crm_activity_events(tenantId, employeeId, occurredAt)');

  // CRM COMMAND WALL pins — presentation geo for the idle-surface merchant map. City-level
  // placement only (a metro map, not surveillance): coordinates come from a fixed metro-city
  // registry at seed time, never from tracking. Keyed to merchant_accounts rows.
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_wall_pins (
      tenantId TEXT NOT NULL,
      merchantId TEXT NOT NULL,
      city TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, merchantId)
    )
  `);

  // COMMS AUTOPILOT ledger — every inbound communication the autopilot saw while armed, and what
  // it did about it. This is what "solomon report" reads. Events are appended by channel watchers
  // (iMessage first) and marked REPORTED when a check-in delivers them; nothing is ever deleted.
  db.exec(`
    CREATE TABLE IF NOT EXISTS comms_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('imessage', 'sms', 'gmail', 'whatsapp', 'clover', 'instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'discord', 'telegram', 'google_business', 'yelp', 'nextdoor')),
      direction TEXT NOT NULL CHECK(direction IN ('IN', 'OUT')),
      contactHandle TEXT NOT NULL,
      contactLabel TEXT,
      threadKey TEXT NOT NULL,
      summary TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('NEW', 'ACK_QUEUED', 'ACK_SENT', 'ACK_FAILED', 'REPORTED')),
      ackDraft TEXT,
      receivedAt TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  // v1 shipped without the ACK_SENT/ACK_FAILED states — recreate in place (identical columns).
  const commsEventsSql = String((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='comms_events'").get() as { sql?: string } | undefined)?.sql ?? '');
  if (commsEventsSql && !commsEventsSql.includes('ACK_SENT')) {
    db.exec('ALTER TABLE comms_events RENAME TO comms_events_v1');
    db.exec(`CREATE TABLE comms_events (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('imessage', 'sms', 'gmail', 'whatsapp')),
      direction TEXT NOT NULL CHECK(direction IN ('IN', 'OUT')),
      contactHandle TEXT NOT NULL, contactLabel TEXT, threadKey TEXT NOT NULL, summary TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('NEW', 'ACK_QUEUED', 'ACK_SENT', 'ACK_FAILED', 'REPORTED')),
      ackDraft TEXT, receivedAt TEXT NOT NULL, createdAt TEXT NOT NULL
    )`);
    db.exec('INSERT INTO comms_events SELECT * FROM comms_events_v1');
    db.exec('DROP TABLE comms_events_v1');
  }
  // v2 adds the 'clover' business-feed channel to the channel CHECK — same in-place
  // recreate (identical columns; rows preserved). The sql is RE-READ because the v1
  // recreate above may just have replaced it.
  const commsEventsSqlV2 = String((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='comms_events'").get() as { sql?: string } | undefined)?.sql ?? '');
  if (commsEventsSqlV2 && !commsEventsSqlV2.includes("'clover'")) {
    db.exec('ALTER TABLE comms_events RENAME TO comms_events_v2');
    db.exec(`CREATE TABLE comms_events (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('imessage', 'sms', 'gmail', 'whatsapp', 'clover')),
      direction TEXT NOT NULL CHECK(direction IN ('IN', 'OUT')),
      contactHandle TEXT NOT NULL, contactLabel TEXT, threadKey TEXT NOT NULL, summary TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('NEW', 'ACK_QUEUED', 'ACK_SENT', 'ACK_FAILED', 'REPORTED')),
      ackDraft TEXT, receivedAt TEXT NOT NULL, createdAt TEXT NOT NULL
    )`);
    db.exec('INSERT INTO comms_events SELECT * FROM comms_events_v2');
    db.exec('DROP TABLE comms_events_v2');
  }
  // v3 makes REPORTED orthogonal to the ack lifecycle. 'solomon report' used to set
  // state='REPORTED' on the whole unreported tail — including ACK_QUEUED rows — which erased
  // the release queue, so a report taken before "send the acks" delivered nothing. reportedAt
  // is now a separate marker: the report stamps it, the ack lifecycle (ACK_QUEUED/ACK_SENT)
  // is left intact. Legacy REPORTED rows are backfilled so they stay out of the unreported tail.
  {
    const commsCols = db.prepare('PRAGMA table_info(comms_events)').all() as Array<{ name: string }>;
    if (!commsCols.some((c) => c.name === 'reportedAt')) {
      db.exec('ALTER TABLE comms_events ADD COLUMN reportedAt TEXT');
      db.exec("UPDATE comms_events SET reportedAt = receivedAt WHERE state = 'REPORTED' AND reportedAt IS NULL");
    }
  }
  // v4 widens the channel CHECK to the social channels (instagram/facebook/tiktok/x). Recreate in
  // place with EXPLICIT columns (reportedAt already exists from v3), so a new social inbound row is
  // not rejected by the old CHECK. Idempotent: only runs when 'instagram' is absent from the CHECK.
  {
    const commsChannelSql = String((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='comms_events'").get() as { sql?: string } | undefined)?.sql ?? '');
    if (commsChannelSql && !commsChannelSql.includes("'instagram'")) {
      db.exec('ALTER TABLE comms_events RENAME TO comms_events_v3');
      db.exec(`CREATE TABLE comms_events (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL,
        channel TEXT NOT NULL CHECK(channel IN ('imessage', 'sms', 'gmail', 'whatsapp', 'clover', 'instagram', 'facebook', 'tiktok', 'x')),
        direction TEXT NOT NULL CHECK(direction IN ('IN', 'OUT')),
        contactHandle TEXT NOT NULL, contactLabel TEXT, threadKey TEXT NOT NULL, summary TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('NEW', 'ACK_QUEUED', 'ACK_SENT', 'ACK_FAILED', 'REPORTED')),
        ackDraft TEXT, receivedAt TEXT NOT NULL, createdAt TEXT NOT NULL, reportedAt TEXT
      )`);
      db.exec('INSERT INTO comms_events (id, tenantId, channel, direction, contactHandle, contactLabel, threadKey, summary, state, ackDraft, receivedAt, createdAt, reportedAt) SELECT id, tenantId, channel, direction, contactHandle, contactLabel, threadKey, summary, state, ackDraft, receivedAt, createdAt, reportedAt FROM comms_events_v3');
      db.exec('DROP TABLE comms_events_v3');
    }
  }
  // v5 widens the channel CHECK to the second batch of social/messaging channels (linkedin/discord/
  // telegram/google_business/yelp/nextdoor). Same explicit-column recreate as v4. Idempotent — only
  // runs when 'linkedin' is absent from the CHECK.
  {
    const commsChannelSqlV5 = String((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='comms_events'").get() as { sql?: string } | undefined)?.sql ?? '');
    if (commsChannelSqlV5 && !commsChannelSqlV5.includes("'linkedin'")) {
      db.exec('ALTER TABLE comms_events RENAME TO comms_events_v4');
      db.exec(`CREATE TABLE comms_events (
        id TEXT PRIMARY KEY, tenantId TEXT NOT NULL,
        channel TEXT NOT NULL CHECK(channel IN ('imessage', 'sms', 'gmail', 'whatsapp', 'clover', 'instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'discord', 'telegram', 'google_business', 'yelp', 'nextdoor')),
        direction TEXT NOT NULL CHECK(direction IN ('IN', 'OUT')),
        contactHandle TEXT NOT NULL, contactLabel TEXT, threadKey TEXT NOT NULL, summary TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('NEW', 'ACK_QUEUED', 'ACK_SENT', 'ACK_FAILED', 'REPORTED')),
        ackDraft TEXT, receivedAt TEXT NOT NULL, createdAt TEXT NOT NULL, reportedAt TEXT
      )`);
      db.exec('INSERT INTO comms_events (id, tenantId, channel, direction, contactHandle, contactLabel, threadKey, summary, state, ackDraft, receivedAt, createdAt, reportedAt) SELECT id, tenantId, channel, direction, contactHandle, contactLabel, threadKey, summary, state, ackDraft, receivedAt, createdAt, reportedAt FROM comms_events_v4');
      db.exec('DROP TABLE comms_events_v4');
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_comms_events_tenant_state ON comms_events(tenantId, state, receivedAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_comms_events_tenant_reported ON comms_events(tenantId, reportedAt, receivedAt)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS comms_watch_state (
      tenantId TEXT NOT NULL,
      channel TEXT NOT NULL,
      armed INTEGER NOT NULL DEFAULT 0,
      watermark TEXT,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, channel)
    )
  `);

  // PER-CONTACT STYLE MEMORY — how the operator texts EACH person, learned deterministically from
  // their own outbound history (is_from_me=1). PRIVACY: statistics + short fragments only (each
  // phrase ≤32 chars) — full message bodies are NEVER stored here. Built by style-profile-builder,
  // read by style-aware-draft so interim acks sound like the operator texting THAT contact.
  db.exec(`
    CREATE TABLE IF NOT EXISTS comms_style_profiles (
      tenantId TEXT NOT NULL,
      contactHandle TEXT NOT NULL,
      sampleCount INTEGER NOT NULL,
      avgLength REAL NOT NULL,
      medianLength REAL NOT NULL,
      emojiRate REAL NOT NULL,
      exclamationRate REAL NOT NULL,
      lowercaseStart REAL NOT NULL,
      greeting TEXT,
      signoff TEXT,
      commonPhrases TEXT NOT NULL DEFAULT '[]',
      lastBuiltAt TEXT NOT NULL,
      PRIMARY KEY (tenantId, contactHandle)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_waitlist_entries (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      customerId TEXT NOT NULL,
      locationId TEXT NOT NULL,
      partySize INTEGER NOT NULL,
      status TEXT NOT NULL,
      joinedAt TEXT NOT NULL,
      readyAt TEXT,
      seatedAt TEXT,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_waitlist_location ON crm_waitlist_entries(locationId, status, joinedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_message_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      customerId TEXT NOT NULL,
      locationId TEXT NOT NULL,
      templateType TEXT NOT NULL,
      channel TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_message_customer ON crm_message_events(customerId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_history_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      customerId TEXT NOT NULL,
      locationId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      summary TEXT NOT NULL,
      detailsJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_history_customer ON crm_history_events(customerId, createdAt)');

  // Storefront orders + their append-only transition history. Card data NEVER
  // lands here (PCI boundary): only the product, the provider-confirmed amount,
  // and the hosted checkout session reference are stored. PAID is written solely
  // from a verified Stripe webhook, so an in-memory restart can no longer lose an
  // order or its paid state. Mirrors the CRM tables: a mutable entity row plus an
  // append-only event log, with a governed ledger audit hash per mutation.
  db.exec(`
    CREATE TABLE IF NOT EXISTS storefront_orders (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      productId TEXT NOT NULL,
      productName TEXT NOT NULL,
      amountMinor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      status TEXT NOT NULL,
      checkoutSessionId TEXT,
      isTestPayment INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      paidAt TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_storefront_orders_tenant ON storefront_orders(tenantId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS storefront_order_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      orderId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      summary TEXT NOT NULL,
      detailsJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_storefront_order_events_order ON storefront_order_events(orderId, createdAt)');

  // STOREFRONT → TENANT BINDING. A generated storefront is deployed as static files
  // that an anonymous shopper hits; the order endpoint has no auth session to derive
  // the owning tenant from, and defaulting to the primary tenant misroutes a
  // non-primary merchant's orders. Each generated storefront embeds a server-issued,
  // unguessable id whose owning tenant is resolved from THIS server-owned table — the
  // shopper can present the id but can never select a different tenant with it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS storefront_bindings (
      storefrontId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      projectName TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_storefront_bindings_tenant_project ON storefront_bindings(tenantId, projectName)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_assets (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      contentHash TEXT NOT NULL UNIQUE,
      assetKind TEXT NOT NULL,
      categoryId TEXT NOT NULL,
      categoryLabel TEXT NOT NULL,
      fileName TEXT NOT NULL,
      relativePath TEXT NOT NULL,
      originalFolderLabel TEXT NOT NULL,
      fileType TEXT NOT NULL,
      mimeType TEXT,
      sizeBytes INTEGER NOT NULL,
      storagePath TEXT NOT NULL,
      snippetText TEXT,
      metadataJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'merchant_assets', 'tenantId', `TEXT NOT NULL DEFAULT '__legacy_unscoped__'`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_assets_kind ON merchant_assets(assetKind, createdAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_assets_category ON merchant_assets(categoryId, assetKind)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_assets_tenant ON merchant_assets(tenantId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_setup_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      sessionId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      previousHash TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'merchant_setup_events', 'tenantId', `TEXT NOT NULL DEFAULT '__legacy_unscoped__'`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_setup_events_session ON merchant_setup_events(sessionId, timestamp)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_setup_events_tenant ON merchant_setup_events(tenantId, timestamp)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS license_state (
      id TEXT PRIMARY KEY,
      deploymentId TEXT NOT NULL,
      activationToken TEXT,
      licenseId TEXT,
      licensee TEXT,
      tier TEXT,
      issuedBy TEXT,
      issuedAt TEXT,
      expiresAt TEXT,
      activatedAt TEXT,
      boundFingerprint TEXT,
      lastUpdatedAt TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS license_events (
      id TEXT PRIMARY KEY,
      eventType TEXT NOT NULL,
      deploymentId TEXT NOT NULL,
      licenseId TEXT,
      stateHash TEXT NOT NULL,
      previousHash TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      timestamp TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_license_events_timestamp ON license_events(timestamp)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS review_actions (
      id TEXT PRIMARY KEY,
      reviewItemId TEXT NOT NULL,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      reviewerId TEXT NOT NULL,
      action TEXT NOT NULL,
      rationale TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      resultingStatus TEXT NOT NULL,
      ledgerHash TEXT NOT NULL,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_ractions_tenant ON review_actions(tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS certificates (
      id TEXT PRIMARY KEY,
      decisionId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      jsonPayload TEXT NOT NULL,
      csvPayload TEXT NOT NULL,
      pdfPath TEXT,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_certs_tenant ON certificates(tenantId)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_certs_decision ON certificates(decisionId, tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS personal_data_records (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      subjectUserId TEXT NOT NULL,
      sourceLabel TEXT NOT NULL,
      schemaName TEXT NOT NULL,
      ingestFormat TEXT NOT NULL,
      recordIndex INTEGER NOT NULL,
      recordJson TEXT NOT NULL,
      flattenedJson TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_pds_tenant ON personal_data_records(tenantId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_pds_subject ON personal_data_records(tenantId, subjectUserId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_pds_timestamp ON personal_data_records(timestamp)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS update_events (
      id                TEXT PRIMARY KEY,
      updateId          TEXT NOT NULL,
      bundleVersion     TEXT NOT NULL,
      updateClass       TEXT NOT NULL,
      updatePolicy      TEXT NOT NULL,
      eventType         TEXT NOT NULL,
      operatorId        TEXT,
      rationale         TEXT,
      bundleHash        TEXT NOT NULL,
      previousStateHash TEXT NOT NULL,
      timestamp         TEXT NOT NULL,
      meta              TEXT NOT NULL DEFAULT '{}'
    )
  `);
  ensureColumn(db, 'update_events', 'eventHash', 'TEXT');
  ensureColumn(db, 'update_events', 'previousEventHash', `TEXT NOT NULL DEFAULT '${'0'.repeat(64)}'`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_update_events_updateId ON update_events(updateId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_update_events_eventType ON update_events(eventType)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS installed_nodes (
      nodeId TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      displayName TEXT NOT NULL,
      capabilitiesJson TEXT NOT NULL,
      permissionsJson TEXT NOT NULL,
      compatibilityVersion TEXT NOT NULL,
      runtimeHash TEXT NOT NULL,
      installSource TEXT NOT NULL,
      manifestPath TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      installedAt TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS flagship_audit_events (
      id TEXT PRIMARY KEY,
      flowId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      previousHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_flagship_audit_flow ON flagship_audit_events(flowId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_flagship_audit_tenant ON flagship_audit_events(tenantId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_shadow_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      providerEventId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      paymentToken TEXT NOT NULL,
      amountMinor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      occurredAt TEXT NOT NULL,
      receivedAt TEXT NOT NULL,
      signatureDigest TEXT NOT NULL,
      payloadDigest TEXT NOT NULL,
      eventJson TEXT NOT NULL,
      reconciled INTEGER NOT NULL,
      anomaliesJson TEXT NOT NULL,
      previousHash TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE
    )
  `);
  ensureColumn(db, 'payment_shadow_events', 'reconciled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'payment_shadow_events', 'anomaliesJson', `TEXT NOT NULL DEFAULT '["LEGACY_RECONCILIATION_UNKNOWN"]'`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_shadow_dedupe ON payment_shadow_events(tenantId, provider, providerEventId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_shadow_token ON payment_shadow_events(tenantId, paymentToken, occurredAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_data_boundary_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      surface TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('CARD_DATA_BLOCKED', 'BOUNDARY_SCAN_BLOCKED')),
      violationClassesJson TEXT NOT NULL,
      pathShapesJson TEXT NOT NULL,
      scannedNodes INTEGER NOT NULL,
      scanComplete INTEGER NOT NULL CHECK(scanComplete IN (0, 1)),
      shapeDigest TEXT NOT NULL,
      standardVersion TEXT NOT NULL,
      rawValuesIncluded INTEGER NOT NULL CHECK(rawValuesIncluded = 0),
      rawValueDigestStored INTEGER NOT NULL CHECK(rawValueDigestStored = 0),
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_data_boundary_tenant ON payment_data_boundary_events(tenantId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_twins (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL UNIQUE,
      merchantName TEXT NOT NULL,
      businessType TEXT NOT NULL,
      operationalGoal TEXT NOT NULL,
      decisionOwner TEXT NOT NULL,
      successMetric TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_twins_tenant ON merchant_twins(tenantId)');

  // A tenant may operate any number of merchants. This portfolio is deliberately
  // separate from the personal ten-website publishing topology and from the
  // legacy single-merchant profile used by the local dashboard.
  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_accounts (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      idempotencyKeyDigest TEXT NOT NULL,
      parentMerchantId TEXT,
      accountType TEXT NOT NULL CHECK(accountType IN ('PORTFOLIO', 'CUSTOMER', 'SUB_BUSINESS', 'INDEPENDENT')),
      operatingModel TEXT NOT NULL CHECK(operatingModel IN ('PAYMENT_MERCHANT', 'ECOMMERCE', 'HYBRID', 'GENERAL')),
      dataScopeId TEXT NOT NULL UNIQUE,
      displayName TEXT NOT NULL,
      legalName TEXT NOT NULL,
      locale TEXT NOT NULL,
      currency TEXT NOT NULL,
      timezone TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ONBOARDING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED')),
      externalReferenceDigest TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE(tenantId, idempotencyKeyDigest),
      FOREIGN KEY(parentMerchantId) REFERENCES merchant_accounts(id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_accounts_tenant_page ON merchant_accounts(tenantId, updatedAt DESC, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_accounts_tenant_status ON merchant_accounts(tenantId, status, updatedAt DESC)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_connector_bindings (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      merchantId TEXT NOT NULL,
      connectorId TEXT NOT NULL,
      connectionId TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('SETUP_REQUIRED', 'TOKEN_READY', 'PROVEN', 'DEGRADED', 'SUSPENDED')),
      sharedWithDescendants INTEGER NOT NULL DEFAULT 0 CHECK(sharedWithDescendants IN (0, 1)),
      externalAccountReferenceDigest TEXT,
      lastProofDigest TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE(tenantId, merchantId, connectorId, connectionId, role),
      FOREIGN KEY(merchantId) REFERENCES merchant_accounts(id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_connector_bindings_merchant ON merchant_connector_bindings(tenantId, merchantId, role, connectorId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS processor_sandbox_contracts (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      webhookEndpointId TEXT NOT NULL,
      allowedEventsJson TEXT NOT NULL,
      allowedCurrenciesJson TEXT NOT NULL,
      maxAmountMinor INTEGER NOT NULL,
      secretReference TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE(tenantId, provider)
    )
  `);
  ensureColumn(db, 'processor_sandbox_contracts', 'webhookEndpointId', 'TEXT');
  const contractsMissingWebhookEndpoints = db.prepare(`SELECT id FROM processor_sandbox_contracts
    WHERE webhookEndpointId IS NULL OR webhookEndpointId = ''`).all() as Array<{ id: string }>;
  for (const row of contractsMissingWebhookEndpoints) {
    db.prepare('UPDATE processor_sandbox_contracts SET webhookEndpointId = ? WHERE id = ?')
      .run(`pwh_${randomBytes(24).toString('base64url')}`, row.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_processor_sandbox_webhook_endpoint ON processor_sandbox_contracts(webhookEndpointId)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_entitlement_contracts (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      webhookEndpointId TEXT NOT NULL UNIQUE,
      externalCustomerDigest TEXT NOT NULL,
      allowedPlanIdsJson TEXT NOT NULL,
      secretReference TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'SUSPENDED')),
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE(tenantId, provider)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_entitlement_contract_tenant ON payment_entitlement_contracts(tenantId, status)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_payment_entitlements (
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('ACTIVE', 'PAST_DUE', 'CANCELED', 'REVOKED')),
      planId TEXT NOT NULL,
      subscriptionDigest TEXT NOT NULL,
      lastProviderEventId TEXT NOT NULL,
      lastEventOccurredAt TEXT NOT NULL,
      lastEventHash TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY(tenantId, provider),
      FOREIGN KEY(tenantId, provider) REFERENCES payment_entitlement_contracts(tenantId, provider)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_entitlement_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      providerEventId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      payloadDigest TEXT NOT NULL,
      signatureDigest TEXT NOT NULL,
      previousState TEXT NOT NULL,
      nextState TEXT NOT NULL,
      planId TEXT NOT NULL,
      subscriptionDigest TEXT NOT NULL,
      occurredAt TEXT NOT NULL,
      receivedAt TEXT NOT NULL,
      previousHash TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      resultJson TEXT NOT NULL,
      UNIQUE(tenantId, provider, providerEventId),
      FOREIGN KEY(tenantId, provider) REFERENCES payment_entitlement_contracts(tenantId, provider)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_entitlement_events_tenant ON payment_entitlement_events(tenantId, provider, occurredAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_event_inbox (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      provider TEXT NOT NULL,
      providerEventId TEXT NOT NULL,
      contractId TEXT NOT NULL,
      contractSnapshotDigest TEXT NOT NULL,
      verificationStatus TEXT NOT NULL CHECK(verificationStatus = 'VERIFIED'),
      status TEXT NOT NULL CHECK(status IN ('RECEIVED', 'LEASED', 'PROCESSED', 'RETRY', 'DLQ')),
      payloadDigest TEXT NOT NULL,
      verificationDigest TEXT NOT NULL,
      eventJson TEXT NOT NULL,
      signatureDigest TEXT NOT NULL,
      signatureTimestamp TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      failureCount INTEGER NOT NULL DEFAULT 0,
      reclaimCount INTEGER NOT NULL DEFAULT 0,
      redriveCount INTEGER NOT NULL DEFAULT 0,
      availableAt TEXT NOT NULL,
      leaseOwner TEXT,
      leaseExpiresAt TEXT,
      lastError TEXT,
      receiptJson TEXT,
      verifiedAt TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      processedAt TEXT,
      UNIQUE(tenantId, provider, providerEventId),
      FOREIGN KEY(contractId) REFERENCES processor_sandbox_contracts(id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_inbox_ready ON payment_event_inbox(status, availableAt, leaseExpiresAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_payment_inbox_tenant_ready ON payment_event_inbox(tenantId, status, availableAt)');
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_payment_inbox_contract_binding_insert
    BEFORE INSERT ON payment_event_inbox
    WHEN NOT EXISTS (
      SELECT 1 FROM processor_sandbox_contracts
      WHERE id = NEW.contractId AND tenantId = NEW.tenantId AND provider = NEW.provider
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYMENT_INBOX_CONTRACT_BINDING_INVALID');
    END
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_payment_inbox_identity_immutable
    BEFORE UPDATE OF tenantId, provider, providerEventId, contractId, contractSnapshotDigest,
      verificationStatus, payloadDigest, verificationDigest, eventJson, signatureDigest,
      signatureTimestamp, verifiedAt
    ON payment_event_inbox
    BEGIN
      SELECT RAISE(ABORT, 'PAYMENT_INBOX_VERIFIED_IDENTITY_IMMUTABLE');
    END
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_workflows (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, idempotencyKey TEXT NOT NULL,
      objective TEXT NOT NULL, state TEXT NOT NULL, stepsJson TEXT NOT NULL,
      currentStepIndex INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      UNIQUE(tenantId, idempotencyKey)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_workflow_checkpoints (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, workflowId TEXT NOT NULL, stepId TEXT NOT NULL,
      status TEXT NOT NULL, evidenceRef TEXT, summary TEXT NOT NULL, approvedBy TEXT,
      previousHash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL,
      FOREIGN KEY(workflowId) REFERENCES merchant_workflows(id)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_merchant_workflow_checkpoints ON merchant_workflow_checkpoints(tenantId, workflowId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS capability_skills (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL,
      provider TEXT NOT NULL, manifestJson TEXT NOT NULL, manifestDigest TEXT NOT NULL,
      status TEXT NOT NULL, validationJson TEXT NOT NULL, createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL, registeredAt TEXT,
      UNIQUE(tenantId, name, version)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_capability_skills_tenant ON capability_skills(tenantId, status, updatedAt)');
  db.exec(`CREATE TABLE IF NOT EXISTS capability_skill_credentials (
    id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, skillId TEXT NOT NULL, credentialReference TEXT NOT NULL,
    scopesJson TEXT NOT NULL, status TEXT NOT NULL, verifiedAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    UNIQUE(tenantId, skillId)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS capability_skill_invocations (
    id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, skillId TEXT NOT NULL, operationId TEXT NOT NULL,
    state TEXT NOT NULL, requestDigest TEXT NOT NULL, responseDigest TEXT, httpStatus INTEGER,
    idempotencyKey TEXT, externalActionTaken INTEGER NOT NULL, summary TEXT NOT NULL,
    externalActionStatus TEXT NOT NULL DEFAULT 'NOT_ATTEMPTED',
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_capability_skill_invocations ON capability_skill_invocations(tenantId, skillId, createdAt)');
  ensureColumn(db, 'capability_skill_invocations', 'externalActionStatus', "TEXT NOT NULL DEFAULT 'NOT_ATTEMPTED'");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_capability_skill_idempotency ON capability_skill_invocations(tenantId, skillId, operationId, idempotencyKey) WHERE idempotencyKey IS NOT NULL');
  db.exec(`CREATE TABLE IF NOT EXISTS media_direction_plans (
    id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, title TEXT NOT NULL, revision INTEGER NOT NULL,
    manifestJson TEXT NOT NULL, manifestDigest TEXT NOT NULL, status TEXT NOT NULL,
    validationJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    UNIQUE(tenantId, id, revision)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_media_direction_tenant ON media_direction_plans(tenantId, updatedAt)');
  db.exec(`CREATE TABLE IF NOT EXISTS native_video_effect_jobs (
    id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, inputDigest TEXT NOT NULL, graphJson TEXT NOT NULL,
    graphDigest TEXT NOT NULL, status TEXT NOT NULL, outputPath TEXT, outputDigest TEXT,
    summary TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  )`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS sealed_secrets (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      secretType TEXT NOT NULL,
      keyId TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      cipherText TEXT NOT NULL,
      iv TEXT NOT NULL,
      authTag TEXT NOT NULL,
      metadataJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      revokedAt TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_sealed_secrets_scope ON sealed_secrets(scope, secretType)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS governance_keys (
      id TEXT PRIMARY KEY,
      keyPath TEXT NOT NULL,
      role TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      purpose TEXT NOT NULL,
      publicKey TEXT,
      secretRef TEXT,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      activatedAt TEXT NOT NULL,
      rotatedFrom TEXT,
      revokedAt TEXT,
      metadataJson TEXT NOT NULL DEFAULT '{}'
    )
  `);
  migrateGovernanceKeysForRotation(db);
  db.exec('CREATE INDEX IF NOT EXISTS idx_governance_keys_status ON governance_keys(status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_governance_keys_path ON governance_keys(keyPath, status, activatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS integrity_snapshots (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      scopeKey TEXT NOT NULL,
      currentHash TEXT NOT NULL,
      previousHash TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_integrity_scope ON integrity_snapshots(scope, scopeKey, createdAt)');

  // ── File catalog — uploaded context files ────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS file_catalog (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      filename TEXT NOT NULL,
      storedPath TEXT NOT NULL DEFAULT '',
      extension TEXT NOT NULL DEFAULT '',
      mimeType TEXT NOT NULL,
      sizeBytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      uploadedAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL DEFAULT '',
      ingestionStatus TEXT NOT NULL DEFAULT 'PENDING',
      extractedText TEXT,
      extractedSummary TEXT,
      parseNotes TEXT,
      parserVersion TEXT NOT NULL DEFAULT 'v1',
      tags TEXT NOT NULL DEFAULT '[]'
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_file_catalog_tenant ON file_catalog(tenantId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_file_catalog_uploaded ON file_catalog(uploadedAt)');
  // Safe migration: add columns that may be missing from older schema
  ensureColumn(db, 'file_catalog', 'storedPath',         `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'file_catalog', 'extension',          `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'file_catalog', 'updatedAt',          `TEXT NOT NULL DEFAULT ''`);
  ensureColumn(db, 'file_catalog', 'structuredMetadata', `TEXT`);
  ensureColumn(db, 'file_catalog', 'parserVersion',      `TEXT NOT NULL DEFAULT 'v1'`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_metrics (
      id TEXT PRIMARY KEY,
      metricName TEXT NOT NULL,
      metricScope TEXT NOT NULL,
      metricValue REAL NOT NULL,
      classification TEXT NOT NULL,
      dimensionsJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_runtime_metrics_scope ON runtime_metrics(metricScope, createdAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_runtime_metrics_name ON runtime_metrics(metricName, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS global_learning_records (
      id TEXT PRIMARY KEY,
      classification TEXT NOT NULL,
      signalType TEXT NOT NULL,
      sourceArea TEXT NOT NULL,
      buildId TEXT NOT NULL,
      runtimeMode TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_global_learning_type ON global_learning_records(signalType, createdAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_global_learning_classification ON global_learning_records(classification, createdAt)');

  // ── Setup discovery sessions — survives server restarts ──────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS setup_discovery_sessions (
      sessionId TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'setup_discovery_sessions', 'tenantId', `TEXT NOT NULL DEFAULT '__legacy_unscoped__'`);

  // ── Beta feature overrides — mutable status layer over the static registry ─
  // The registry (beta-features.ts) defines canonical features.
  // This table holds operator-applied status overrides and promotion records.
  // Promotion = INSERT/UPDATE here with status='STABLE' — no rebuild required.
  db.exec(`
    CREATE TABLE IF NOT EXISTS beta_feature_overrides (
      featureId    TEXT PRIMARY KEY,
      status       TEXT NOT NULL,
      overriddenAt TEXT NOT NULL,
      overriddenBy TEXT NOT NULL,
      promotedAt   TEXT,
      releaseNotes TEXT
    )
  `);

  // ── Publish records — immutable audit trail of customer-surface releases ───
  // Created when a STABLE feature is formally published to the customer surface.
  // Never updated — each publish event is a new row.
  db.exec(`
    CREATE TABLE IF NOT EXISTS publish_records (
      id               TEXT PRIMARY KEY,
      featureId        TEXT NOT NULL,
      featureName      TEXT NOT NULL,
      publishedAt      TEXT NOT NULL,
      publishedBy      TEXT NOT NULL,
      fromStatus       TEXT NOT NULL,
      surfaces         TEXT NOT NULL DEFAULT '[]',
      readinessChecks  TEXT NOT NULL DEFAULT '[]',
      releaseNotes     TEXT NOT NULL,
      buildId          TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_publish_records_feature ON publish_records(featureId, publishedAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_publish_records_published ON publish_records(publishedAt)');

  // ── Fabrication workflow sessions — stateful multi-gate planning sessions ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS fabrication_sessions (
      id                   TEXT PRIMARY KEY,
      tenantId             TEXT NOT NULL,
      userId               TEXT NOT NULL,
      concept              TEXT NOT NULL,
      fabricationType      TEXT NOT NULL,
      sessionState         TEXT NOT NULL DEFAULT 'CONCEPT_RECEIVED',
      requiredFiles        TEXT NOT NULL DEFAULT '[]',
      linkedFileIds        TEXT NOT NULL DEFAULT '[]',
      marketSearchApproved INTEGER,
      executionApproved    INTEGER,
      outputs              TEXT,
      assessmentNotes      TEXT NOT NULL DEFAULT '',
      missingFileLabels    TEXT NOT NULL DEFAULT '[]',
      intent               TEXT NOT NULL DEFAULT 'BUILD_READY',
      intentReason         TEXT NOT NULL DEFAULT '',
      safetyCritical       INTEGER NOT NULL DEFAULT 0,
      safetyCategory       TEXT,
      createdAt            TEXT NOT NULL,
      updatedAt            TEXT NOT NULL
    )
  `);
  ensureColumn(db, 'fabrication_sessions', 'intent',         "TEXT NOT NULL DEFAULT 'BUILD_READY'");
  ensureColumn(db, 'fabrication_sessions', 'intentReason',   "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'fabrication_sessions', 'safetyCritical', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'fabrication_sessions', 'safetyCategory', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_fab_sessions_tenant ON fabrication_sessions(tenantId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_state_transitions (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      workflowId TEXT,
      stateMachine TEXT NOT NULL,
      entityType TEXT NOT NULL,
      entityId TEXT NOT NULL,
      previousState TEXT NOT NULL,
      nextState TEXT NOT NULL,
      actorId TEXT NOT NULL,
      authorityMode TEXT NOT NULL,
      reason TEXT NOT NULL,
      eventId TEXT,
      policyDecisionId TEXT,
      permissionDecisionId TEXT,
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_state_entity ON meta_state_transitions(entityType, entityId, createdAt)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_state_workflow ON meta_state_transitions(workflowId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_policy_decisions (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      subjectType TEXT NOT NULL,
      subjectId TEXT NOT NULL,
      policyDomain TEXT NOT NULL,
      outcome TEXT NOT NULL,
      reasonCode TEXT NOT NULL,
      summaryPlain TEXT NOT NULL,
      deterministic INTEGER NOT NULL DEFAULT 1,
      inputJson TEXT NOT NULL,
      blockedReasonCodes TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_policy_subject ON meta_policy_decisions(subjectType, subjectId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_permission_decisions (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      capabilityKey TEXT NOT NULL,
      runtimeEdition TEXT NOT NULL,
      role TEXT NOT NULL,
      authorityMode TEXT NOT NULL,
      internetMode TEXT NOT NULL,
      hardwareState TEXT NOT NULL,
      sandboxContext TEXT NOT NULL,
      nodeEntitlementsJson TEXT NOT NULL DEFAULT '[]',
      allowed INTEGER NOT NULL,
      reasonCode TEXT NOT NULL,
      summaryPlain TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_permission_capability ON meta_permission_decisions(capabilityKey, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_system_events (
      id TEXT PRIMARY KEY,
      schemaVersion TEXT NOT NULL,
      eventType TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      userId TEXT NOT NULL,
      sessionId TEXT,
      workflowId TEXT,
      idempotencyKey TEXT NOT NULL,
      causalEventId TEXT,
      payloadJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('DROP INDEX IF EXISTS idx_meta_event_dedupe');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_event_dedupe_tenant ON meta_system_events(tenantId, idempotencyKey)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_event_type ON meta_system_events(eventType, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_workflow_instances (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      workflowType TEXT NOT NULL,
      subjectType TEXT NOT NULL,
      subjectId TEXT NOT NULL,
      currentStep TEXT NOT NULL,
      status TEXT NOT NULL,
      checkpointJson TEXT NOT NULL DEFAULT '{}',
      recoveryPolicyJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      completedAt TEXT,
      blockedReason TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_workflow_subject ON meta_workflow_instances(subjectType, subjectId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_workflow_steps (
      id TEXT PRIMARY KEY,
      workflowId TEXT NOT NULL,
      stepKey TEXT NOT NULL,
      stepOrder INTEGER NOT NULL,
      status TEXT NOT NULL,
      prerequisiteJson TEXT NOT NULL DEFAULT '[]',
      resultJson TEXT NOT NULL DEFAULT '{}',
      compensationJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_workflow_steps_workflow ON meta_workflow_steps(workflowId, stepOrder)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_boundary_actions (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      boundaryType TEXT NOT NULL,
      boundaryClass TEXT NOT NULL,
      direction TEXT NOT NULL,
      targetLabel TEXT NOT NULL,
      validationState TEXT NOT NULL,
      effectClass TEXT NOT NULL,
      requestJson TEXT NOT NULL,
      responseJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_boundary_type ON meta_boundary_actions(boundaryType, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_scheduled_jobs (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      jobType TEXT NOT NULL,
      workflowId TEXT,
      scheduleKey TEXT NOT NULL,
      timezone TEXT NOT NULL,
      status TEXT NOT NULL,
      runAt TEXT NOT NULL,
      nextRunAt TEXT,
      retryAfter TEXT,
      missedRunPolicy TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      lastResultJson TEXT,
      leaseOwner TEXT,
      leaseExpiresAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  // Schedule keys are tenant-local. The legacy global unique index both leaked
  // dedupe state across tenants and prevented two tenants from using the same
  // ordinary key (for example, "daily-summary").
  db.exec('DROP INDEX IF EXISTS idx_meta_schedule_key');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_schedule_key_tenant ON meta_scheduled_jobs(tenantId, scheduleKey)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_schedule_due ON meta_scheduled_jobs(status, runAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_secret_access_events (
      id TEXT PRIMARY KEY,
      secretPath TEXT NOT NULL,
      accessType TEXT NOT NULL,
      actorId TEXT NOT NULL,
      outcome TEXT NOT NULL,
      summaryPlain TEXT NOT NULL,
      rotationFrom TEXT,
      rotationTo TEXT,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_secret_access_path ON meta_secret_access_events(secretPath, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_runtime_snapshots (
      id TEXT PRIMARY KEY,
      tenantScope TEXT NOT NULL,
      snapshotType TEXT NOT NULL,
      runtimeEdition TEXT NOT NULL,
      buildId TEXT NOT NULL,
      runtimeHash TEXT NOT NULL,
      schemaVersion TEXT NOT NULL,
      snapshotPath TEXT NOT NULL,
      integrityHash TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      restoredAt TEXT,
      restoreValidatedAt TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_snapshots_scope ON meta_runtime_snapshots(tenantScope, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_hardware_safety_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      deviceClass TEXT NOT NULL,
      actionType TEXT NOT NULL,
      readinessState TEXT NOT NULL,
      outcome TEXT NOT NULL,
      confirmationRequired INTEGER NOT NULL DEFAULT 0,
      summaryPlain TEXT NOT NULL,
      requestJson TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      ledgerHash TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_hardware_device ON meta_hardware_safety_events(deviceClass, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_economic_assessments (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      subjectType TEXT NOT NULL,
      subjectId TEXT NOT NULL,
      classification TEXT NOT NULL,
      bomCost REAL,
      toolingCost REAL,
      unitRevenue REAL,
      unitMargin REAL,
      summaryPlain TEXT NOT NULL,
      assumptionsJson TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_economic_subject ON meta_economic_assessments(subjectType, subjectId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_learning_boundary_records (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      sourceType TEXT NOT NULL,
      sourceLabel TEXT NOT NULL,
      recordType TEXT NOT NULL,
      status TEXT NOT NULL,
      confidenceScore REAL,
      affectsJson TEXT NOT NULL DEFAULT '[]',
      reversible INTEGER NOT NULL DEFAULT 1,
      payloadJson TEXT NOT NULL,
      reversalRef TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_meta_learning_status ON meta_learning_boundary_records(status, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_client_configs (
      clientId TEXT PRIMARY KEY,
      displayName TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      runtimeEdition TEXT NOT NULL,
      capabilitySetJson TEXT NOT NULL DEFAULT '[]',
      integrationConfigJson TEXT NOT NULL DEFAULT '{}',
      settingsHash TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_client_tenant ON distribution_client_configs(tenantId, updatedAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_instances (
      instanceId TEXT PRIMARY KEY,
      clientId TEXT NOT NULL,
      deploymentId TEXT NOT NULL,
      runtimeEdition TEXT NOT NULL,
      runtimeVersion TEXT NOT NULL,
      buildId TEXT NOT NULL,
      runtimeHash TEXT NOT NULL,
      healthState TEXT NOT NULL,
      systemMode TEXT NOT NULL,
      metadataJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      lastSeenAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_instances_client ON distribution_instances(clientId, lastSeenAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_diagnostic_exports (
      id TEXT PRIMARY KEY,
      clientId TEXT NOT NULL,
      requestedBy TEXT NOT NULL,
      exportPath TEXT NOT NULL,
      summaryJson TEXT NOT NULL,
      integrityHash TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_diagnostics_client ON distribution_diagnostic_exports(clientId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_backups (
      id TEXT PRIMARY KEY,
      clientId TEXT NOT NULL,
      backupType TEXT NOT NULL,
      backupPath TEXT NOT NULL,
      manifestPath TEXT NOT NULL,
      integrityHash TEXT NOT NULL,
      status TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      restoredAt TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_backups_client ON distribution_backups(clientId, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_usage_events (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      clientId TEXT NOT NULL,
      featureKey TEXT NOT NULL,
      eventType TEXT NOT NULL,
      outcome TEXT NOT NULL,
      payloadJson TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_usage_feature ON distribution_usage_events(featureKey, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS distribution_deployment_validations (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      scopeKey TEXT NOT NULL,
      status TEXT NOT NULL,
      summaryJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_distribution_validation_scope ON distribution_deployment_validations(scope, scopeKey, createdAt)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS recovery_objective_policies (
      id TEXT PRIMARY KEY,
      tenantId TEXT NOT NULL,
      clientId TEXT NOT NULL,
      environment TEXT NOT NULL,
      rpoMs INTEGER NOT NULL,
      rtoMs INTEGER NOT NULL,
      approvedBy TEXT NOT NULL,
      approvalReasonDigest TEXT NOT NULL,
      approvalKeyId TEXT NOT NULL,
      approvalSignature TEXT NOT NULL,
      approvedAt TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      status TEXT NOT NULL,
      revokedAt TEXT,
      auditEventId TEXT NOT NULL
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_recovery_objectives_scope
    ON recovery_objective_policies(tenantId, clientId, environment, status, approvedAt)`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS recovery_qualification_drills (
      id TEXT PRIMARY KEY,
      policyId TEXT NOT NULL,
      tenantId TEXT NOT NULL,
      clientId TEXT NOT NULL,
      environment TEXT NOT NULL,
      backupId TEXT NOT NULL,
      backupCreatedAt TEXT NOT NULL,
      startedAt TEXT NOT NULL,
      completedAt TEXT NOT NULL,
      backupAgeMs INTEGER NOT NULL,
      restoreDurationMs INTEGER NOT NULL,
      integrityVerified INTEGER NOT NULL,
      restoreTargetDigest TEXT,
      status TEXT NOT NULL,
      blockerCodesJson TEXT NOT NULL,
      requestedBy TEXT NOT NULL,
      auditEventId TEXT NOT NULL,
      FOREIGN KEY(policyId) REFERENCES recovery_objective_policies(id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_recovery_drills_scope
    ON recovery_qualification_drills(tenantId, clientId, environment, completedAt)`);

  // ── ENGINE ARTIFACT SUBSTRATE ──────────────────────────────────────────────
  // The addressable, tenant-scoped store that lets ONE engine's output become
  // ANOTHER engine's input. A codegen site, a fabrication part, Titan media and
  // an evidence packet all land here under a stable artifactId, so a downstream
  // engine can retrieve the exact typed payload (or its external ref) by id
  // instead of re-deriving it. Reads are tenant-scoped in the storage API, never
  // by trusting the caller's word — a cross-tenant id returns nothing.
  createEngineArtifactSchema(db);

  logger.debug('db', 'Schema created/verified');
}

export function withFailClosed<T>(operation: string, fn: () => T): T {
  return getGovernanceStorage().write(operation, () => fn());
}

function currentDb(): DatabaseSync {
  return getGovernanceStorage().db();
}

function hashCanonical(payload: unknown): string {
  return sha256(payload);
}

function proofEventId(seed: unknown): string {
  return `sol_gme_${hashCanonical(seed).slice(0, 32)}`;
}

function normalizeTenantId(tenantId?: string): string {
  return tenantId && tenantId.trim().length > 0 ? tenantId : 'primary';
}

function normalizeUserId(userId?: string): string {
  return userId && userId.trim().length > 0 ? userId : 'system';
}

function computePrevHashInDb(db: DatabaseSync, tenantId: string): string {
  const row = db.prepare(`
    SELECT newHash FROM governed_mutation_events
    WHERE tenantId = ?
    ORDER BY sequence DESC
    LIMIT 1
  `).get(tenantId) as { newHash: string } | undefined;
  return row?.newHash ?? GENESIS_HASH;
}

function computeMerkleRootFromLeaves(leaves: string[]): string {
  if (leaves.length === 0) return GENESIS_HASH;
  let level = leaves.slice();
  while (level.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index];
      const right = level[index + 1] ?? left;
      next.push(hashCanonical({ left, right, index: index / 2, levelSize: level.length }));
    }
    level = next;
  }
  return level[0];
}

function currentLeavesInDb(db: DatabaseSync, tenantId: string): string[] {
  const rows = db.prepare(`
    SELECT newHash FROM governed_mutation_events
    WHERE tenantId = ?
    ORDER BY sequence ASC
  `).all(tenantId) as Array<{ newHash: string }>;
  return rows.map((row) => row.newHash);
}

function computeMutationHash(input: {
  eventId: string;
  prevHash: string;
  tenantId: string;
  userId: string;
  timestamp: string;
  mutationType: string;
  entityType: string;
  entityId: string;
  operation: string;
  deterministicPayloadHash: string;
}): string {
  return hashCanonical(input);
}

function appendAuditEventInDb(db: DatabaseSync, params: GovernedMutationInput): GovernedMutationProof {
  const tenantId = normalizeTenantId(params.tenantId);
  const userId = normalizeUserId(params.userId);
  const mutationType = params.mutationType || 'UNKNOWN_MUTATION';
  const entityType = params.entityType || 'storage_operation';
  const entityId = params.entityId || params.operation || mutationType;
  const operation = params.operation || mutationType;
  const timestamp = new Date().toISOString();
  const payloadJson = canonicalJson(params.payload ?? { operation, mutationType, entityType, entityId });
  const deterministicPayloadHash = hashCanonical(JSON.parse(payloadJson));
  const prevHash = computePrevHashInDb(db, tenantId);
  const eventId = proofEventId({
    tenantId,
    userId,
    timestamp,
    mutationType,
    entityType,
    entityId,
    operation,
    deterministicPayloadHash,
    prevHash,
  });
  const newHash = computeMutationHash({
    eventId,
    prevHash,
    tenantId,
    userId,
    timestamp,
    mutationType,
    entityType,
    entityId,
    operation,
    deterministicPayloadHash,
  });
  // V1 rebuilt and re-hashed every historic leaf for EVERY mutation, then queried
  // the same leaves a second time merely to count them. At ~39k local audit events
  // one tiny interaction write consumed 5–8 seconds of the only Node thread; the
  // camera/ambient loop could therefore keep the entire API at 100% indefinitely.
  // V2 is an append-only cryptographic accumulator. It binds the previous root,
  // the new chain hash and the exact sequence count in O(1), preserving tamper
  // evidence without reprocessing history on the voice critical path.
  const priorState = db.prepare(`
    SELECT merkleRoot, eventCount FROM governed_merkle_state WHERE tenantId = ?
  `).get(tenantId) as { merkleRoot: string; eventCount: number } | undefined;
  const priorCount = priorState
    ? Number(priorState.eventCount)
    : Number((db.prepare('SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ?').get(tenantId) as { count: number }).count);
  const previousMerkleRoot = priorState?.merkleRoot ?? computeMerkleRootFromLeaves(currentLeavesInDb(db, tenantId));
  const eventCount = priorCount + 1;
  const merkleRoot = hashCanonical({ algorithm: 'rolling-v2', previousRoot: previousMerkleRoot, newHash, eventCount });

  db.prepare(`
    INSERT INTO governed_mutation_events
      (eventId, tenantId, userId, mutationType, entityType, entityId, operation,
       timestamp, deterministicPayloadHash, payloadJson, prevHash, newHash, merkleRoot, merkleAlgorithm)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventId,
    tenantId,
    userId,
    mutationType,
    entityType,
    entityId,
    operation,
    timestamp,
    deterministicPayloadHash,
    payloadJson,
    prevHash,
    newHash,
    merkleRoot,
    'rolling-v2',
  );
  updateMerkleLayerInDb(db, tenantId, merkleRoot, timestamp, eventCount);

  return {
    eventId,
    prevHash,
    newHash,
    merkleRoot,
    mutationType,
    entityType,
    entityId,
    tenantId,
    timestamp,
    deterministicPayloadHash,
  };
}

function updateMerkleLayerInDb(db: DatabaseSync, tenantId: string, merkleRoot: string, timestamp: string, knownCount?: number): string {
  const count = knownCount ?? Number((db.prepare('SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ?').get(tenantId) as { count: number }).count);
  db.prepare(`
    INSERT INTO governed_merkle_state (tenantId, merkleRoot, eventCount, updatedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(tenantId) DO UPDATE SET
      merkleRoot = excluded.merkleRoot,
      eventCount = excluded.eventCount,
      updatedAt = excluded.updatedAt
  `).run(tenantId, merkleRoot, count, timestamp);
  return merkleRoot;
}

export function withGovernedMutation<T>(
  params: GovernedMutationInput,
  fn: (db: DatabaseSync, proof: GovernedMutationProof) => T,
): GovernedMutationResult<T> {
  const db = currentDb();
  const ownsTransaction = transactionDepth === 0;
  const observersAt = commitObservers.length;
  let committed = false;
  const savepoint = `solomon_mutation_${transactionDepth}`;

  if (ownsTransaction) {
    db.exec('BEGIN IMMEDIATE');
  } else db.exec(`SAVEPOINT ${savepoint}`);

  transactionDepth += 1;
  try {
    const auditProof = appendAuditEventInDb(db, params);
    const result = fn(db, auditProof);
    const change = { tenantId: auditProof.tenantId, operation: params.operation ?? params.mutationType };
    afterGovernedCommit(() => publishStorageCommit(change));
    if (ownsTransaction) {
      db.exec('COMMIT');
    } else db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    committed = true;
    return { result, auditProof };
  } catch (error) {
    commitObservers.splice(observersAt);
    if (ownsTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Best effort rollback only.
      }
    } else {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch { /* the enclosing transaction must still fail closed */ }
    }
    logger.failClosed('db', `Governed mutation failed: ${params.operation ?? params.mutationType}`, error);
    throw new Error(`FAIL_CLOSED: Governed mutation "${params.operation ?? params.mutationType}" failed: ${(error as Error).message}`);
  } finally {
    transactionDepth -= 1;
    if (ownsTransaction && committed) {
      const observers = commitObservers.splice(observersAt);
      for (const observer of observers) {
        try { observer(); } catch { /* a presentation subscriber cannot undo a commit */ }
      }
    }
  }
}

class IsolatedGovernanceStorageImpl implements IsolatedGovernanceStorage {
  readonly path: string;
  private readonly database: DatabaseSync;
  private transactionDepth = 0;
  private committedChanges: Array<{ tenantId: string; operation: string }> = [];

  constructor(path: string) {
    this.path = resolve(path);
    mkdirSync(dirname(this.path), { recursive: true });
    this.database = new DatabaseSync(this.path);
    try {
      configureOperationalSqlite(this.database);
      createGovernanceAuditSchema(this.database);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  read<T>(operation: string, fn: (db: DatabaseSync) => T): T {
    try {
      return fn(this.database);
    } catch (error) {
      logger.failClosed('db', `Isolated storage read failed: ${operation}`, error);
      throw new Error(`FAIL_CLOSED: Isolated storage read "${operation}" failed: ${(error as Error).message}`);
    }
  }

  mutate<T>(
    input: GovernedMutationInput,
    fn: (db: DatabaseSync, proof: GovernedMutationProof) => T,
  ): GovernedMutationResult<T> {
    const ownsTransaction = this.transactionDepth === 0;
    const changesAt = this.committedChanges.length;
    const savepoint = `isolated_mutation_${this.transactionDepth}`;
    let committed = false;
    if (ownsTransaction) this.database.exec('BEGIN IMMEDIATE');
    else this.database.exec(`SAVEPOINT ${savepoint}`);
    this.transactionDepth += 1;
    try {
      const auditProof = appendAuditEventInDb(this.database, input);
      const result = fn(this.database, auditProof);
      this.committedChanges.push({ tenantId: auditProof.tenantId, operation: input.operation ?? input.mutationType });
      if (ownsTransaction) this.database.exec('COMMIT');
      else this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      committed = true;
      return { result, auditProof };
    } catch (error) {
      this.committedChanges.splice(changesAt);
      if (ownsTransaction) {
        try { this.database.exec('ROLLBACK'); } catch { /* best effort rollback */ }
      } else { this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`); this.database.exec(`RELEASE SAVEPOINT ${savepoint}`); }
      logger.failClosed('db', `Isolated governed mutation failed: ${input.operation ?? input.mutationType}`, error);
      throw new Error(`FAIL_CLOSED: Isolated governed mutation "${input.operation ?? input.mutationType}" failed: ${(error as Error).message}`);
    } finally {
      this.transactionDepth -= 1;
      if (ownsTransaction && committed) {
        const changes = this.committedChanges.splice(0);
        for (const change of changes) publishStorageCommit(change);
      }
    }
  }

  close(): void {
    this.database.close();
  }
}

export function openIsolatedGovernanceStorage(path: string): IsolatedGovernanceStorage {
  return new IsolatedGovernanceStorageImpl(path);
}

/** Create and verify a crash-consistent snapshot without exposing SQLite handles to callers. */
export function createVerifiedSqliteSnapshot(sourcePath: string, destinationPath: string): void {
  mkdirSync(dirname(resolve(destinationPath)), { recursive: true });
  const source = new DatabaseSync(resolve(sourcePath), { readOnly: true });
  try {
    source.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    const escapedDestination = resolve(destinationPath).replaceAll("'", "''");
    source.exec(`VACUUM INTO '${escapedDestination}'`);
  } finally {
    source.close();
  }
  const snapshot = new DatabaseSync(resolve(destinationPath), { readOnly: true });
  try {
    const result = snapshot.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
    if (!result || !Object.values(result).some((value) => value === 'ok')) {
      throw new Error(`FAIL_CLOSED: SQLite snapshot integrity check failed: ${destinationPath}`);
    }
  } finally {
    snapshot.close();
  }
}

export function appendAuditEvent(params: GovernedMutationInput): GovernedMutationProof {
  return withGovernedMutation({
    ...params,
    operation: params.operation ?? params.mutationType,
  }, (_db, proof) => proof).auditProof;
}

export function computePrevHash(tenantId = 'primary'): string {
  return computePrevHashInDb(currentDb(), normalizeTenantId(tenantId));
}

export function computeNewHash(input: {
  eventId: string;
  prevHash: string;
  tenantId: string;
  userId: string;
  timestamp: string;
  mutationType: string;
  entityType: string;
  entityId: string;
  operation: string;
  deterministicPayloadHash: string;
}): string {
  return computeMutationHash(input);
}

export function updateMerkleLayer(tenantId = 'primary'): string {
  const db = currentDb();
  const normalizedTenantId = normalizeTenantId(tenantId);
  const merkleRoot = computeMerkleRootFromLeaves(currentLeavesInDb(db, normalizedTenantId));
  return updateMerkleLayerInDb(db, normalizedTenantId, merkleRoot, new Date().toISOString(), currentLeavesInDb(db, normalizedTenantId).length);
}

export function verifyAuditChain(tenantId = 'primary'): AuditChainVerification {
  const db = currentDb();
  const normalizedTenantId = normalizeTenantId(tenantId);
  const rows = db.prepare(`
    SELECT * FROM governed_mutation_events
    WHERE tenantId = ?
    ORDER BY sequence ASC
  `).all(normalizedTenantId) as Array<{
    eventId: string;
    tenantId: string;
    userId: string;
    mutationType: string;
    entityType: string;
    entityId: string;
    operation: string;
    timestamp: string;
    deterministicPayloadHash: string;
    payloadJson: string;
    prevHash: string;
    newHash: string;
    merkleRoot: string;
    merkleAlgorithm?: string;
  }>;

  const brokenAt: string[] = [];
  let previous = GENESIS_HASH;
  let previousMerkleRoot = GENESIS_HASH;
  const leaves: string[] = [];

  for (const row of rows) {
    let payload: unknown = null;
    try {
      payload = JSON.parse(row.payloadJson);
    } catch {
      brokenAt.push(`${row.eventId}:payload_json_unreadable`);
      payload = {};
    }
    const payloadHash = hashCanonical(payload);
    const expectedNewHash = computeMutationHash({
      eventId: row.eventId,
      prevHash: previous,
      tenantId: row.tenantId,
      userId: row.userId,
      timestamp: row.timestamp,
      mutationType: row.mutationType,
      entityType: row.entityType,
      entityId: row.entityId,
      operation: row.operation,
      deterministicPayloadHash: payloadHash,
    });
    const eventCount = leaves.length + 1;
    const algorithm = row.merkleAlgorithm || 'tree-v1';
    const expectedRoot = algorithm === 'rolling-v2'
      ? hashCanonical({ algorithm: 'rolling-v2', previousRoot: previousMerkleRoot, newHash: expectedNewHash, eventCount })
      : computeMerkleRootFromLeaves([...leaves, expectedNewHash]);
    if (row.prevHash !== previous) brokenAt.push(`${row.eventId}:prevHash`);
    if (row.deterministicPayloadHash !== payloadHash) brokenAt.push(`${row.eventId}:payloadHash`);
    if (row.newHash !== expectedNewHash) brokenAt.push(`${row.eventId}:newHash`);
    if (row.merkleRoot !== expectedRoot) brokenAt.push(`${row.eventId}:merkleRoot`);
    leaves.push(expectedNewHash);
    previous = expectedNewHash;
    previousMerkleRoot = expectedRoot;
  }

  const merkleRoot = rows.length > 0 ? previousMerkleRoot : GENESIS_HASH;
  const state = db.prepare(`
    SELECT merkleRoot, eventCount FROM governed_merkle_state WHERE tenantId = ?
  `).get(normalizedTenantId) as { merkleRoot: string; eventCount: number } | undefined;
  if (rows.length > 0) {
    if (!state) brokenAt.push('governed_merkle_state:missing');
    if (state && state.merkleRoot !== merkleRoot) brokenAt.push('governed_merkle_state:merkleRoot');
    if (state && Number(state.eventCount) !== rows.length) brokenAt.push('governed_merkle_state:eventCount');
  }

  return {
    valid: brokenAt.length === 0,
    checkedEvents: rows.length,
    merkleRoot,
    brokenAt,
    blocker: brokenAt.length === 0 ? null : 'AUDIT_CHAIN_TAMPERED_OR_INCOMPLETE',
  };
}

export function exportReplayProof(tenantId = 'primary'): {
  tenantId: string;
  verification: AuditChainVerification;
  events: GovernedMutationProof[];
} {
  const normalizedTenantId = normalizeTenantId(tenantId);
  const db = currentDb();
  const events = db.prepare(`
    SELECT eventId, prevHash, newHash, merkleRoot, mutationType, entityType, entityId,
           tenantId, timestamp, deterministicPayloadHash
    FROM governed_mutation_events
    WHERE tenantId = ?
    ORDER BY sequence ASC
  `).all(normalizedTenantId) as unknown as GovernedMutationProof[];
  return {
    tenantId: normalizedTenantId,
    verification: verifyAuditChain(normalizedTenantId),
    events,
  };
}
