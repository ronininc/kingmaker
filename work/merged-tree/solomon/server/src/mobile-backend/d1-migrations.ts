import { withD1GovernedMutation, type D1DatabaseLike } from './d1-store.js';
import type { ShardResolver } from './d1-shard-router.js';
import { sha256 } from '../utils/hashing.js';

const MIGRATION_ID = 'mobile_backend_v3_commerce_targets';

const governanceBootstrapStatements = [
  `CREATE TABLE IF NOT EXISTS d1_governed_mutation_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    mutation_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    new_hash TEXT NOT NULL UNIQUE,
    UNIQUE(tenant_id, prev_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_d1_governed_mutation_tenant_sequence
    ON d1_governed_mutation_events(tenant_id, sequence)`,
  `CREATE TABLE IF NOT EXISTS d1_governance_heads (
    tenant_id TEXT PRIMARY KEY,
    new_hash TEXT NOT NULL,
    event_count INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

const statements = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, owner_user_id TEXT NOT NULL, plan_id TEXT NOT NULL, subscription_status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, email TEXT NOT NULL, display_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_users_tenant_email ON users(tenant_id, email)`,
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash)`,
  `CREATE TABLE IF NOT EXISTS merchant_profiles (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, merchant_name TEXT NOT NULL, business_type TEXT NOT NULL, monthly_revenue REAL, primary_workflow_need TEXT NOT NULL, decision_owner TEXT NOT NULL, success_metric TEXT NOT NULL, onboarding_status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_profiles_tenant ON merchant_profiles(tenant_id)`,
  `CREATE TABLE IF NOT EXISTS crm_customers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, merchant_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT, phone TEXT, status TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_crm_customers_tenant_merchant ON crm_customers(tenant_id, merchant_id)`,
  `CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, merchant_id TEXT, label TEXT NOT NULL, status TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_workflows_tenant ON workflows(tenant_id)`,
  `CREATE TABLE IF NOT EXISTS objectives (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, merchant_id TEXT, objective_text TEXT NOT NULL, confirmed_goal TEXT NOT NULL, scope_boundary TEXT NOT NULL, budget_boundary TEXT NOT NULL, time_horizon TEXT NOT NULL, success_metric TEXT NOT NULL, authority_scope TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_objectives_tenant_created ON objectives(tenant_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS plan_packages (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, objective_id TEXT NOT NULL, recommended_path TEXT NOT NULL, build_level TEXT NOT NULL, readiness_state TEXT NOT NULL, approval_status TEXT NOT NULL, no_action_path TEXT NOT NULL, zero_cost_path TEXT NOT NULL, low_cost_path TEXT NOT NULL, requested_action_path TEXT NOT NULL, selected_path_rationale TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_plan_packages_tenant_objective ON plan_packages(tenant_id, objective_id)`,
  `CREATE TABLE IF NOT EXISTS plan_tasks (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, plan_id TEXT NOT NULL, label TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, requires_approval INTEGER NOT NULL, connector_required TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_plan_tasks_tenant_plan ON plan_tasks(tenant_id, plan_id)`,
  `CREATE TABLE IF NOT EXISTS generated_artifacts (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, plan_id TEXT NOT NULL, artifact_type TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, readiness_state TEXT NOT NULL, requires_review INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_generated_artifacts_tenant_plan ON generated_artifacts(tenant_id, plan_id)`,
  `CREATE TABLE IF NOT EXISTS approval_requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, plan_id TEXT NOT NULL, requested_action TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_approval_requests_tenant_plan ON approval_requests(tenant_id, plan_id)`,
  `CREATE TABLE IF NOT EXISTS evidence_records (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, objective_id TEXT, decision_id TEXT, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, claim TEXT NOT NULL, evidence_status TEXT NOT NULL, freshness TEXT NOT NULL, proof_id TEXT, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_evidence_records_tenant_objective ON evidence_records(tenant_id, objective_id)`,
  `CREATE TABLE IF NOT EXISTS package_runs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, plan_id TEXT NOT NULL, triggered_by TEXT NOT NULL, status TEXT NOT NULL, connector_used TEXT, external_action_taken INTEGER NOT NULL, audit_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_package_runs_tenant_plan ON package_runs(tenant_id, plan_id)`,
  `CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, merchant_id TEXT, objective_id TEXT, plan_id TEXT, prompt TEXT NOT NULL, verdict TEXT NOT NULL, confidence TEXT NOT NULL, evidence_status TEXT NOT NULL, required_action TEXT NOT NULL, key_risk TEXT NOT NULL, change_mind_condition TEXT NOT NULL, next_executable_step TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_decisions_tenant_created ON decisions(tenant_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS context_files (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, merchant_id TEXT, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, storage_key TEXT NOT NULL, extraction_status TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_context_files_tenant ON context_files(tenant_id)`,
  `CREATE TABLE IF NOT EXISTS provider_states (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, family TEXT NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL, preferred INTEGER NOT NULL, scopes TEXT NOT NULL, default_target TEXT, environment TEXT, quota_status TEXT, last_verified_at TEXT, health_message TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_provider_states_tenant_family ON provider_states(tenant_id, family, provider)`,
  `CREATE TABLE IF NOT EXISTS website_targets (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, label TEXT NOT NULL, url TEXT NOT NULL, update_method TEXT NOT NULL, auth_mode TEXT NOT NULL, credential_env_key TEXT, auth_header_name TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_website_targets_tenant_url ON website_targets(tenant_id, url)`,
];

const tenantIdentityTables = [
  'users', 'sessions', 'merchant_profiles', 'crm_customers', 'workflows', 'objectives',
  'plan_packages', 'plan_tasks', 'generated_artifacts', 'approval_requests', 'evidence_records',
  'package_runs', 'decisions', 'context_files', 'provider_states', 'website_targets',
];

for (const table of tenantIdentityTables) {
  statements.push(`CREATE TRIGGER IF NOT EXISTS trg_${table}_tenant_identity_insert
    BEFORE INSERT ON ${table}
    WHEN EXISTS (SELECT 1 FROM ${table} WHERE id = NEW.id AND tenant_id <> NEW.tenant_id)
    BEGIN SELECT RAISE(ABORT, 'TENANT_ENTITY_ID_COLLISION'); END`);
}

const requiredTables = [
  'tenants',
  'users',
  'sessions',
  'merchant_profiles',
  'crm_customers',
  'workflows',
  'objectives',
  'plan_packages',
  'plan_tasks',
  'generated_artifacts',
  'approval_requests',
  'evidence_records',
  'package_runs',
  'decisions',
  'context_files',
  'provider_states',
  'website_targets',
  'd1_governed_mutation_events',
  'd1_governance_heads',
];

export interface MigrationReport {
  migrationId: string;
  applied: boolean;
  verified: boolean;
  missingTables: string[];
  appliedAt: string;
}

export async function ensureD1MobileBackendSchema(db: D1DatabaseLike): Promise<MigrationReport> {
  const appliedAt = new Date().toISOString();
  await db.batch(governanceBootstrapStatements.map((statement) => db.prepare(statement)));
  const existing = await db.prepare(`SELECT id FROM schema_migrations WHERE id = ?`).bind(MIGRATION_ID).first().catch(() => null);

  let applied = false;
  if (!existing) {
    try {
      await withD1GovernedMutation(db, {
        tenantId: 'system',
        userId: 'mobile-backend-migrator',
        operation: 'mobileBackend.applySchemaMigration',
        mutationType: 'MOBILE_BACKEND_SCHEMA_MIGRATION_APPLIED',
        entityType: 'schema_migration',
        entityId: MIGRATION_ID,
        payload: { migrationId: MIGRATION_ID, schemaDigest: sha256(statements), statementCount: statements.length, rawStatementsIncluded: false },
      }, () => [
        ...statements.map((statement) => db.prepare(statement)),
        db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').bind(MIGRATION_ID, appliedAt),
      ]);
      applied = true;
    } catch (error) {
      const raced = await db.prepare('SELECT id FROM schema_migrations WHERE id = ?').bind(MIGRATION_ID).first().catch(() => null);
      if (!raced) throw error;
    }
  }

  const missingTables: string[] = [];
  for (const table of requiredTables) {
    const row = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).bind(table).first();
    if (!row) missingTables.push(table);
  }

  return {
    migrationId: MIGRATION_ID,
    applied,
    verified: missingTables.length === 0,
    missingTables,
    appliedAt,
  };
}

/**
 * Apply the mobile-backend schema to EVERY shard. Each shard is an independent
 * D1 database carrying the full entity + governance tables, so each records its
 * own migration event on its own per-tenant hash-chain. Call once at bring-up
 * for a sharded deployment (idempotent — safe to re-run).
 */
export async function ensureD1MobileBackendSchemaAllShards(
  shards: ShardResolver,
): Promise<MigrationReport[]> {
  const reports: MigrationReport[] = [];
  for (const db of shards.all()) {
    reports.push(await ensureD1MobileBackendSchema(db));
  }
  return reports;
}
