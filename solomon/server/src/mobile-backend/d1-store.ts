import type {
  ApprovalRequestRecord,
  BackendStore,
  ContextFileRecord,
  CrmCustomerRecord,
  DecisionRecord,
  EvidenceRecord,
  GeneratedArtifactRecord,
  MerchantProfileRecord,
  ObjectiveRecord,
  PackageRunRecord,
  PlanPackageRecord,
  PlanTaskRecord,
  ProviderStateRecord,
  SessionRecord,
  TenantRecord,
  UserRecord,
  WebsiteTargetRecord,
  WorkflowRecord,
} from './schema.js';
import { normalizeMobileListLimit } from './list-limit.js';
import { randomUUID } from 'node:crypto';
import { canonicalJson } from '../utils/canonical-json.js';
import { GENESIS_HASH, sha256 } from '../utils/hashing.js';
import { singleShardResolver, type ShardResolver } from './d1-shard-router.js';

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

export interface D1GovernedMutationInput {
  tenantId: string;
  userId: string;
  operation: string;
  mutationType: string;
  entityType: string;
  entityId: string;
  payload: unknown;
}

export async function withD1GovernedMutation(
  db: D1DatabaseLike,
  input: D1GovernedMutationInput,
  statements: () => D1PreparedStatement[],
): Promise<{ eventId: string; prevHash: string; newHash: string; payloadHash: string }> {
  const tenantId = String(input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: D1 governed mutation requires tenant authority.');
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const head = await db.prepare('SELECT new_hash FROM d1_governance_heads WHERE tenant_id = ?').bind(tenantId).first<{ new_hash: string }>();
    const prevHash = head?.new_hash ?? GENESIS_HASH;
    const timestamp = new Date().toISOString();
    const eventId = randomUUID();
    const payloadJson = canonicalJson(input.payload);
    const payloadHash = sha256(JSON.parse(payloadJson));
    const newHash = sha256({
      eventId, tenantId, userId: input.userId, operation: input.operation,
      mutationType: input.mutationType, entityType: input.entityType,
      entityId: input.entityId, timestamp, payloadHash, prevHash,
    });
    const audit = db.prepare(`INSERT INTO d1_governed_mutation_events
      (event_id,tenant_id,user_id,operation,mutation_type,entity_type,entity_id,timestamp,payload_hash,payload_json,prev_hash,new_hash)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        eventId, tenantId, input.userId, input.operation, input.mutationType,
        input.entityType, input.entityId, timestamp, payloadHash, payloadJson, prevHash, newHash,
      );
    const nextHead = db.prepare(`INSERT INTO d1_governance_heads (tenant_id,new_hash,event_count,updated_at)
      VALUES (?,?,1,?) ON CONFLICT(tenant_id) DO UPDATE SET
      new_hash=excluded.new_hash,event_count=d1_governance_heads.event_count+1,updated_at=excluded.updated_at
      WHERE d1_governance_heads.new_hash=?`).bind(tenantId, newHash, timestamp, prevHash);
    try {
      await db.batch([...statements(), audit, nextHead]);
      return { eventId, prevHash, newHash, payloadHash };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`FAIL_CLOSED: D1 governed mutation "${input.operation}" failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function now(): string {
  return new Date().toISOString();
}

function boolToInt(value: boolean): number {
  return value ? 1 : 0;
}

function intToBool(value: unknown): boolean {
  return Number(value ?? 0) === 1;
}

function s(row: Record<string, unknown>, key: string): string {
  return String(row[key] ?? '');
}

function n(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' ? value : value === null || value === undefined ? null : Number(value);
}

function opt(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key];
  return value === null || value === undefined ? undefined : String(value);
}

function encodeScopes(scopes: ProviderStateRecord['scopes']): string {
  return JSON.stringify(scopes);
}

function decodeScopes(value: unknown): ProviderStateRecord['scopes'] {
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) as ProviderStateRecord['scopes'] : [];
  } catch {
    return [];
  }
}

function userFromRow(row: Record<string, unknown>): UserRecord {
  return {
    id: s(row, 'id'), tenantId: s(row, 'tenant_id'), email: s(row, 'email'), displayName: s(row, 'display_name'),
    role: s(row, 'role') as UserRecord['role'], passwordHash: opt(row, 'password_hash'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at'),
  };
}

export class D1BackendStore implements BackendStore {
  // `shards` resolves the physical D1 a tenant's data lives in. In single-DB
  // deployments this is a no-op wrapper over one database, so behavior is
  // byte-for-byte identical to the pre-sharding store; in sharded deployments a
  // tenant's whole footprint (its rows AND its governance hash-chain) co-locates
  // on one shard, which is what keeps every governed batch on a single database.
  constructor(private readonly shards: ShardResolver) {}

  private dbFor(tenantId: string): Promise<D1DatabaseLike> {
    return this.shards.forTenant(tenantId);
  }

  // Tenant-less lookups (by email / token / opaque entity id) can't route, so
  // they fan out across shards and return the first hit. These are infrequent
  // (login, by-id fetch) and the shard count is small.
  private async findAcrossShards<T>(run: (db: D1DatabaseLike) => Promise<T | null>): Promise<T | null> {
    for (const db of this.shards.all()) {
      const hit = await run(db);
      if (hit) return hit;
    }
    return null;
  }

  private async persistRecord<T extends object>(
    tenantId: string,
    operation: string,
    entityType: string,
    entityId: string,
    record: T,
    sql: string,
    values: unknown[],
  ): Promise<T> {
    const db = await this.dbFor(tenantId);
    await withD1GovernedMutation(db, {
      tenantId,
      userId: 'mobile-backend-runtime',
      operation,
      mutationType: operation.toUpperCase().replaceAll('.', '_'),
      entityType,
      entityId,
      payload: { recordDigest: sha256(record), rawRecordIncluded: false },
    }, () => [db.prepare(sql).bind(...values)]);
    return record;
  }

  async createTenant(input: Omit<TenantRecord, 'createdAt' | 'updatedAt'>): Promise<TenantRecord> {
    const existing = await this.getTenant(input.id);
    const record: TenantRecord = { ...input, createdAt: existing?.createdAt ?? now(), updatedAt: now() };
    return this.persistRecord(record.id, 'mobileBackend.createTenant', 'tenant', record.id, record,
      'INSERT OR REPLACE INTO tenants (id,name,slug,owner_user_id,plan_id,subscription_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [record.id, record.name, record.slug, record.ownerUserId, record.planId, record.subscriptionStatus, record.createdAt, record.updatedAt]);
  }

  async getTenant(id: string): Promise<TenantRecord | null> {
    const db = await this.dbFor(id);
    const row = await db.prepare(`SELECT * FROM tenants WHERE id = ?`).bind(id).first();
    return row ? {
      id: s(row, 'id'), name: s(row, 'name'), slug: s(row, 'slug'), ownerUserId: s(row, 'owner_user_id'),
      planId: s(row, 'plan_id') as TenantRecord['planId'], subscriptionStatus: s(row, 'subscription_status') as TenantRecord['subscriptionStatus'],
      createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at'),
    } : null;
  }

  async createUser(input: Omit<UserRecord, 'createdAt' | 'updatedAt'>): Promise<UserRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM users WHERE id = ?`).bind(input.id).first();
    const record: UserRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createUser', 'user', record.id, record,
      'INSERT OR REPLACE INTO users (id,tenant_id,email,display_name,role,password_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.email, record.displayName, record.role, record.passwordHash ?? null, record.createdAt, record.updatedAt]);
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    return this.findAcrossShards(async (db) => {
      const row = await db.prepare(`SELECT * FROM users WHERE lower(email) = lower(?) LIMIT 1`).bind(email).first();
      return row ? userFromRow(row) : null;
    });
  }

  async createSession(input: Omit<SessionRecord, 'createdAt'>): Promise<SessionRecord> {
    const record: SessionRecord = { ...input, createdAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createSession', 'session', record.id, record,
      'INSERT OR REPLACE INTO sessions (id,tenant_id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)',
      [record.id, record.tenantId, record.userId, record.tokenHash, record.expiresAt, record.createdAt]);
  }

  async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    return this.findAcrossShards(async (db) => {
      const row = await db.prepare(`SELECT * FROM sessions WHERE token_hash = ? LIMIT 1`).bind(tokenHash).first();
      return row ? { id: s(row, 'id'), tenantId: s(row, 'tenant_id'), userId: s(row, 'user_id'), tokenHash: s(row, 'token_hash'), expiresAt: s(row, 'expires_at'), createdAt: s(row, 'created_at') } : null;
    });
  }

  async upsertMerchantProfile(input: Omit<MerchantProfileRecord, 'createdAt' | 'updatedAt'>): Promise<MerchantProfileRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM merchant_profiles WHERE id = ?`).bind(input.id).first();
    const record: MerchantProfileRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.upsertMerchantProfile', 'merchant_profile', record.id, record,
      'INSERT OR REPLACE INTO merchant_profiles (id,tenant_id,merchant_name,business_type,monthly_revenue,primary_workflow_need,decision_owner,success_metric,onboarding_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.merchantName, record.businessType, record.monthlyRevenue, record.primaryWorkflowNeed, record.decisionOwner, record.successMetric, record.onboardingStatus, record.createdAt, record.updatedAt]);
  }

  async getMerchantProfile(tenantId: string): Promise<MerchantProfileRecord | null> {
    const db = await this.dbFor(tenantId);
    const row = await db.prepare(`SELECT * FROM merchant_profiles WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1`).bind(tenantId).first();
    return row ? this.merchantFromRow(row) : null;
  }

  private merchantFromRow(row: Record<string, unknown>): MerchantProfileRecord {
    return { id: s(row, 'id'), tenantId: s(row, 'tenant_id'), merchantName: s(row, 'merchant_name'), businessType: s(row, 'business_type'), monthlyRevenue: n(row, 'monthly_revenue'), primaryWorkflowNeed: s(row, 'primary_workflow_need'), decisionOwner: s(row, 'decision_owner'), successMetric: s(row, 'success_metric'), onboardingStatus: s(row, 'onboarding_status') as MerchantProfileRecord['onboardingStatus'], createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') };
  }

  async createCrmCustomer(input: Omit<CrmCustomerRecord, 'createdAt' | 'updatedAt'>): Promise<CrmCustomerRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM crm_customers WHERE id = ?`).bind(input.id).first();
    const record: CrmCustomerRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createCrmCustomer', 'crm_customer', record.id, record,
      'INSERT OR REPLACE INTO crm_customers (id,tenant_id,merchant_id,name,email,phone,status,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.merchantId, record.name, record.email ?? null, record.phone ?? null, record.status, record.notes ?? null, record.createdAt, record.updatedAt]);
  }

  async listCrmCustomers(tenantId: string, merchantId?: string): Promise<CrmCustomerRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = merchantId
      ? await db.prepare(`SELECT * FROM crm_customers WHERE tenant_id = ? AND merchant_id = ? ORDER BY created_at DESC`).bind(tenantId, merchantId).all()
      : await db.prepare(`SELECT * FROM crm_customers WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), merchantId: s(row, 'merchant_id'), name: s(row, 'name'), email: opt(row, 'email'), phone: opt(row, 'phone'), status: s(row, 'status') as CrmCustomerRecord['status'], notes: opt(row, 'notes'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async upsertWorkflow(input: Omit<WorkflowRecord, 'createdAt' | 'updatedAt'>): Promise<WorkflowRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM workflows WHERE id = ?`).bind(input.id).first();
    const record: WorkflowRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.upsertWorkflow', 'workflow', record.id, record,
      'INSERT OR REPLACE INTO workflows (id,tenant_id,merchant_id,label,status,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.merchantId ?? null, record.label, record.status, record.description, record.createdAt, record.updatedAt]);
  }

  async listWorkflows(tenantId: string): Promise<WorkflowRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM workflows WHERE tenant_id = ? ORDER BY label ASC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), merchantId: opt(row, 'merchant_id'), label: s(row, 'label'), status: s(row, 'status') as WorkflowRecord['status'], description: s(row, 'description'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async createObjective(input: Omit<ObjectiveRecord, 'createdAt' | 'updatedAt'>): Promise<ObjectiveRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM objectives WHERE id = ?`).bind(input.id).first();
    const record: ObjectiveRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createObjective', 'objective', record.id, record,
      'INSERT OR REPLACE INTO objectives (id,tenant_id,user_id,merchant_id,objective_text,confirmed_goal,scope_boundary,budget_boundary,time_horizon,success_metric,authority_scope,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.userId, record.merchantId ?? null, record.objectiveText, record.confirmedGoal, record.scopeBoundary, record.budgetBoundary, record.timeHorizon, record.successMetric, record.authorityScope, record.status, record.createdAt, record.updatedAt]);
  }

  async getObjective(id: string): Promise<ObjectiveRecord | null> {
    return this.findAcrossShards(async (db) => {
      const row = await db.prepare(`SELECT * FROM objectives WHERE id = ?`).bind(id).first();
      return row ? this.objectiveFromRow(row) : null;
    });
  }

  async listObjectives(tenantId: string, limit = 25): Promise<ObjectiveRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM objectives WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).bind(tenantId, normalizeMobileListLimit(limit)).all();
    return (result.results ?? []).map((row) => this.objectiveFromRow(row));
  }

  private objectiveFromRow(row: Record<string, unknown>): ObjectiveRecord {
    return { id: s(row, 'id'), tenantId: s(row, 'tenant_id'), userId: s(row, 'user_id'), merchantId: opt(row, 'merchant_id'), objectiveText: s(row, 'objective_text'), confirmedGoal: s(row, 'confirmed_goal'), scopeBoundary: s(row, 'scope_boundary'), budgetBoundary: s(row, 'budget_boundary'), timeHorizon: s(row, 'time_horizon'), successMetric: s(row, 'success_metric'), authorityScope: s(row, 'authority_scope'), status: s(row, 'status') as ObjectiveRecord['status'], createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') };
  }

  async createPlanPackage(input: Omit<PlanPackageRecord, 'createdAt' | 'updatedAt'>): Promise<PlanPackageRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM plan_packages WHERE id = ?`).bind(input.id).first();
    const record: PlanPackageRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createPlanPackage', 'plan_package', record.id, record,
      'INSERT OR REPLACE INTO plan_packages (id,tenant_id,objective_id,recommended_path,build_level,readiness_state,approval_status,no_action_path,zero_cost_path,low_cost_path,requested_action_path,selected_path_rationale,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.objectiveId, record.recommendedPath, record.buildLevel, record.readinessState, record.approvalStatus, record.noActionPath, record.zeroCostPath, record.lowCostPath, record.requestedActionPath, record.selectedPathRationale, record.createdAt, record.updatedAt]);
  }

  async getPlanPackage(id: string): Promise<PlanPackageRecord | null> {
    return this.findAcrossShards(async (db) => {
      const row = await db.prepare(`SELECT * FROM plan_packages WHERE id = ?`).bind(id).first();
      return row ? this.planFromRow(row) : null;
    });
  }

  async listPlanPackages(tenantId: string, objectiveId?: string): Promise<PlanPackageRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = objectiveId
      ? await db.prepare(`SELECT * FROM plan_packages WHERE tenant_id = ? AND objective_id = ? ORDER BY created_at DESC`).bind(tenantId, objectiveId).all()
      : await db.prepare(`SELECT * FROM plan_packages WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => this.planFromRow(row));
  }

  private planFromRow(row: Record<string, unknown>): PlanPackageRecord {
    return { id: s(row, 'id'), tenantId: s(row, 'tenant_id'), objectiveId: s(row, 'objective_id'), recommendedPath: s(row, 'recommended_path'), buildLevel: s(row, 'build_level') as PlanPackageRecord['buildLevel'], readinessState: s(row, 'readiness_state') as PlanPackageRecord['readinessState'], approvalStatus: s(row, 'approval_status') as PlanPackageRecord['approvalStatus'], noActionPath: s(row, 'no_action_path'), zeroCostPath: s(row, 'zero_cost_path'), lowCostPath: s(row, 'low_cost_path'), requestedActionPath: s(row, 'requested_action_path'), selectedPathRationale: s(row, 'selected_path_rationale'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') };
  }

  async createPlanTask(input: Omit<PlanTaskRecord, 'createdAt' | 'updatedAt'>): Promise<PlanTaskRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM plan_tasks WHERE id = ?`).bind(input.id).first();
    const record: PlanTaskRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createPlanTask', 'plan_task', record.id, record,
      'INSERT OR REPLACE INTO plan_tasks (id,tenant_id,plan_id,label,description,status,requires_approval,connector_required,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.planId, record.label, record.description, record.status, boolToInt(record.requiresApproval), record.connectorRequired, record.createdAt, record.updatedAt]);
  }

  async listPlanTasks(tenantId: string, planId: string): Promise<PlanTaskRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM plan_tasks WHERE tenant_id = ? AND plan_id = ? ORDER BY created_at ASC`).bind(tenantId, planId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), planId: s(row, 'plan_id'), label: s(row, 'label'), description: s(row, 'description'), status: s(row, 'status') as PlanTaskRecord['status'], requiresApproval: intToBool(row.requires_approval), connectorRequired: opt(row, 'connector_required') ?? null, createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async createGeneratedArtifact(input: Omit<GeneratedArtifactRecord, 'createdAt' | 'updatedAt'>): Promise<GeneratedArtifactRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM generated_artifacts WHERE id = ?`).bind(input.id).first();
    const record: GeneratedArtifactRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createGeneratedArtifact', 'generated_artifact', record.id, record,
      'INSERT OR REPLACE INTO generated_artifacts (id,tenant_id,plan_id,artifact_type,title,content,readiness_state,requires_review,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.planId, record.artifactType, record.title, record.content, record.readinessState, boolToInt(record.requiresReview), record.createdAt, record.updatedAt]);
  }

  async listGeneratedArtifacts(tenantId: string, planId: string): Promise<GeneratedArtifactRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM generated_artifacts WHERE tenant_id = ? AND plan_id = ? ORDER BY created_at ASC`).bind(tenantId, planId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), planId: s(row, 'plan_id'), artifactType: s(row, 'artifact_type') as GeneratedArtifactRecord['artifactType'], title: s(row, 'title'), content: s(row, 'content'), readinessState: s(row, 'readiness_state') as GeneratedArtifactRecord['readinessState'], requiresReview: intToBool(row.requires_review), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async createApprovalRequest(input: Omit<ApprovalRequestRecord, 'createdAt' | 'updatedAt'>): Promise<ApprovalRequestRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM approval_requests WHERE id = ?`).bind(input.id).first();
    const record: ApprovalRequestRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createApprovalRequest', 'approval_request', record.id, record,
      'INSERT OR REPLACE INTO approval_requests (id,tenant_id,plan_id,requested_action,reason,status,decided_by,decided_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.planId, record.requestedAction, record.reason, record.status, record.decidedBy ?? null, record.decidedAt ?? null, record.createdAt, record.updatedAt]);
  }

  async listApprovalRequests(tenantId: string, planId?: string): Promise<ApprovalRequestRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = planId
      ? await db.prepare(`SELECT * FROM approval_requests WHERE tenant_id = ? AND plan_id = ? ORDER BY created_at DESC`).bind(tenantId, planId).all()
      : await db.prepare(`SELECT * FROM approval_requests WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), planId: s(row, 'plan_id'), requestedAction: s(row, 'requested_action'), reason: s(row, 'reason'), status: s(row, 'status') as ApprovalRequestRecord['status'], decidedBy: opt(row, 'decided_by'), decidedAt: opt(row, 'decided_at'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async createEvidence(input: Omit<EvidenceRecord, 'createdAt'>): Promise<EvidenceRecord> {
    const record: EvidenceRecord = { ...input, createdAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createEvidence', 'evidence_record', record.id, record,
      'INSERT OR REPLACE INTO evidence_records (id,tenant_id,objective_id,decision_id,source_kind,source_ref,claim,evidence_status,freshness,proof_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.objectiveId ?? null, record.decisionId ?? null, record.sourceKind, record.sourceRef, record.claim, record.evidenceStatus, record.freshness, record.proofId ?? null, record.createdAt]);
  }

  async listEvidence(tenantId: string, objectiveId?: string): Promise<EvidenceRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = objectiveId
      ? await db.prepare(`SELECT * FROM evidence_records WHERE tenant_id = ? AND objective_id = ? ORDER BY created_at DESC`).bind(tenantId, objectiveId).all()
      : await db.prepare(`SELECT * FROM evidence_records WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), objectiveId: opt(row, 'objective_id'), decisionId: opt(row, 'decision_id'), sourceKind: s(row, 'source_kind') as EvidenceRecord['sourceKind'], sourceRef: s(row, 'source_ref'), claim: s(row, 'claim'), evidenceStatus: s(row, 'evidence_status') as EvidenceRecord['evidenceStatus'], freshness: s(row, 'freshness') as EvidenceRecord['freshness'], proofId: opt(row, 'proof_id'), createdAt: s(row, 'created_at') }));
  }

  async createPackageRun(input: Omit<PackageRunRecord, 'createdAt' | 'updatedAt'>): Promise<PackageRunRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM package_runs WHERE id = ?`).bind(input.id).first();
    const record: PackageRunRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createPackageRun', 'package_run', record.id, record,
      'INSERT OR REPLACE INTO package_runs (id,tenant_id,plan_id,triggered_by,status,connector_used,external_action_taken,audit_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.planId, record.triggeredBy, record.status, record.connectorUsed, boolToInt(record.externalActionTaken), record.auditId, record.createdAt, record.updatedAt]);
  }

  async listPackageRuns(tenantId: string, planId?: string): Promise<PackageRunRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = planId
      ? await db.prepare(`SELECT * FROM package_runs WHERE tenant_id = ? AND plan_id = ? ORDER BY created_at DESC`).bind(tenantId, planId).all()
      : await db.prepare(`SELECT * FROM package_runs WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), planId: s(row, 'plan_id'), triggeredBy: s(row, 'triggered_by'), status: s(row, 'status') as PackageRunRecord['status'], connectorUsed: opt(row, 'connector_used') ?? null, externalActionTaken: intToBool(row.external_action_taken), auditId: s(row, 'audit_id'), createdAt: s(row, 'created_at'), updatedAt: s(row, 'updated_at') }));
  }

  async createDecision(input: Omit<DecisionRecord, 'createdAt'>): Promise<DecisionRecord> {
    const record: DecisionRecord = { ...input, createdAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createDecision', 'decision', record.id, record,
      'INSERT OR REPLACE INTO decisions (id,tenant_id,user_id,merchant_id,objective_id,plan_id,prompt,verdict,confidence,evidence_status,required_action,key_risk,change_mind_condition,next_executable_step,source,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.userId, record.merchantId ?? null, record.objectiveId ?? null, record.planId ?? null, record.prompt, record.verdict, record.confidence, record.evidenceStatus, record.requiredAction, record.keyRisk, record.changeMindCondition, record.nextExecutableStep, record.source, record.createdAt]);
  }

  async listDecisions(tenantId: string, limit = 25): Promise<DecisionRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM decisions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).bind(tenantId, normalizeMobileListLimit(limit)).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), userId: s(row, 'user_id'), merchantId: opt(row, 'merchant_id'), objectiveId: opt(row, 'objective_id'), planId: opt(row, 'plan_id'), prompt: s(row, 'prompt'), verdict: s(row, 'verdict'), confidence: s(row, 'confidence') as DecisionRecord['confidence'], evidenceStatus: s(row, 'evidence_status') as DecisionRecord['evidenceStatus'], requiredAction: s(row, 'required_action'), keyRisk: s(row, 'key_risk'), changeMindCondition: s(row, 'change_mind_condition'), nextExecutableStep: s(row, 'next_executable_step'), source: s(row, 'source') as DecisionRecord['source'], createdAt: s(row, 'created_at') }));
  }

  async createContextFile(input: Omit<ContextFileRecord, 'createdAt'>): Promise<ContextFileRecord> {
    const record: ContextFileRecord = { ...input, createdAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.createContextFile', 'context_file', record.id, record,
      'INSERT OR REPLACE INTO context_files (id,tenant_id,merchant_id,filename,mime_type,size_bytes,storage_key,extraction_status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.merchantId ?? null, record.filename, record.mimeType, record.sizeBytes, record.storageKey, record.extractionStatus, record.createdAt]);
  }

  async listContextFiles(tenantId: string): Promise<ContextFileRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM context_files WHERE tenant_id = ? ORDER BY created_at DESC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({ id: s(row, 'id'), tenantId: s(row, 'tenant_id'), merchantId: opt(row, 'merchant_id'), filename: s(row, 'filename'), mimeType: s(row, 'mime_type'), sizeBytes: Number(row.size_bytes ?? 0), storageKey: s(row, 'storage_key'), extractionStatus: s(row, 'extraction_status') as ContextFileRecord['extractionStatus'], createdAt: s(row, 'created_at') }));
  }

  async upsertProviderState(input: Omit<ProviderStateRecord, 'createdAt' | 'updatedAt'>): Promise<ProviderStateRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT created_at FROM provider_states WHERE id = ?`).bind(input.id).first();
    const record: ProviderStateRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.upsertProviderState', 'provider_state', record.id, record,
      'INSERT OR REPLACE INTO provider_states (id,tenant_id,family,provider,status,preferred,scopes,default_target,environment,quota_status,last_verified_at,health_message,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.family, record.provider, record.status, boolToInt(record.preferred), encodeScopes(record.scopes), record.defaultTarget ?? null, record.environment ?? null, record.quotaStatus ?? null, record.lastVerifiedAt ?? null, record.healthMessage, record.createdAt, record.updatedAt]);
  }

  async listProviderStates(tenantId: string, family?: string): Promise<ProviderStateRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = family
      ? await db.prepare(`SELECT * FROM provider_states WHERE tenant_id = ? AND family = ? ORDER BY family ASC, provider ASC`).bind(tenantId, family).all()
      : await db.prepare(`SELECT * FROM provider_states WHERE tenant_id = ? ORDER BY family ASC, provider ASC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({
      id: s(row, 'id'),
      tenantId: s(row, 'tenant_id'),
      family: s(row, 'family'),
      provider: s(row, 'provider'),
      status: s(row, 'status') as ProviderStateRecord['status'],
      preferred: intToBool(row.preferred),
      scopes: decodeScopes(row.scopes),
      defaultTarget: opt(row, 'default_target'),
      environment: opt(row, 'environment') as ProviderStateRecord['environment'],
      quotaStatus: opt(row, 'quota_status') as ProviderStateRecord['quotaStatus'],
      lastVerifiedAt: opt(row, 'last_verified_at'),
      healthMessage: s(row, 'health_message'),
      createdAt: s(row, 'created_at'),
      updatedAt: s(row, 'updated_at'),
    }));
  }

  async upsertWebsiteTarget(input: Omit<WebsiteTargetRecord, 'createdAt' | 'updatedAt'>): Promise<WebsiteTargetRecord> {
    const db = await this.dbFor(input.tenantId);
    const existing = await db.prepare(`SELECT tenant_id, created_at FROM website_targets WHERE id = ?`).bind(input.id).first();
    if (existing && s(existing, 'tenant_id') !== input.tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION');
    const record: WebsiteTargetRecord = { ...input, createdAt: existing ? s(existing, 'created_at') : now(), updatedAt: now() };
    return this.persistRecord(record.tenantId, 'mobileBackend.upsertWebsiteTarget', 'website_target', record.id, record,
      'INSERT OR REPLACE INTO website_targets (id,tenant_id,label,url,update_method,auth_mode,credential_env_key,auth_header_name,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [record.id, record.tenantId, record.label, record.url, record.updateMethod, record.authMode, record.credentialEnvKey ?? null, record.authHeaderName ?? null, record.status, record.createdAt, record.updatedAt]);
  }

  async listWebsiteTargets(tenantId: string): Promise<WebsiteTargetRecord[]> {
    const db = await this.dbFor(tenantId);
    const result = await db.prepare(`SELECT * FROM website_targets WHERE tenant_id = ? ORDER BY created_at ASC`).bind(tenantId).all();
    return (result.results ?? []).map((row) => ({
      id: s(row, 'id'),
      tenantId: s(row, 'tenant_id'),
      label: s(row, 'label'),
      url: s(row, 'url'),
      updateMethod: s(row, 'update_method') as WebsiteTargetRecord['updateMethod'],
      authMode: s(row, 'auth_mode') as WebsiteTargetRecord['authMode'],
      credentialEnvKey: opt(row, 'credential_env_key'),
      authHeaderName: opt(row, 'auth_header_name'),
      status: s(row, 'status') as WebsiteTargetRecord['status'],
      createdAt: s(row, 'created_at'),
      updatedAt: s(row, 'updated_at'),
    }));
  }

  async deleteWebsiteTarget(tenantId: string, id: string): Promise<boolean> {
    const db = await this.dbFor(tenantId);
    const existing = await db.prepare(`SELECT id FROM website_targets WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).first();
    if (!existing) return false;
    await withD1GovernedMutation(db, {
      tenantId,
      userId: 'mobile-backend-runtime',
      operation: 'mobileBackend.deleteWebsiteTarget',
      mutationType: 'DELETE_WEBSITE_TARGET',
      entityType: 'website_target',
      entityId: id,
      payload: { targetId: id, rawRecordIncluded: false },
    }, () => [db.prepare('DELETE FROM website_targets WHERE tenant_id = ? AND id = ?').bind(tenantId, id)]);
    return true;
  }
}

/**
 * Single-database store — unchanged behavior. Accepts a raw D1 handle (as before)
 * and wraps it in a no-op shard resolver, so every existing caller is byte-for-byte
 * identical to the pre-sharding store.
 */
export function createD1BackendStore(db: D1DatabaseLike): BackendStore {
  return new D1BackendStore(singleShardResolver(db));
}

/**
 * Sharded store — spreads tenants across multiple D1 databases to grow past the
 * 10 GB per-database limit. Pass a resolver built from all shard bindings via
 * `createTenantShardResolver({ shards: [{ ix:0, binding:'DB', db: env.DB }, …] })`.
 * A tenant's whole footprint, including its governance hash-chain, co-locates on
 * one shard. See d1-shard-router.ts.
 */
export function createShardedD1BackendStore(shards: ShardResolver): BackendStore {
  return new D1BackendStore(shards);
}
