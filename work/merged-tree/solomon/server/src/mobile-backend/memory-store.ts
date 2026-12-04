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

function now(): string {
  return new Date().toISOString();
}

function upsertById<T extends { id: string }>(records: Map<string, T>, value: T): T {
  records.set(value.id, value);
  return value;
}

function newestFirst<T extends { createdAt: string }>(records: T[]): T[] {
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export class MemoryBackendStore implements BackendStore {
  private tenants = new Map<string, TenantRecord>();
  private users = new Map<string, UserRecord>();
  private sessions = new Map<string, SessionRecord>();
  private merchants = new Map<string, MerchantProfileRecord>();
  private customers = new Map<string, CrmCustomerRecord>();
  private workflows = new Map<string, WorkflowRecord>();
  private objectives = new Map<string, ObjectiveRecord>();
  private planPackages = new Map<string, PlanPackageRecord>();
  private planTasks = new Map<string, PlanTaskRecord>();
  private generatedArtifacts = new Map<string, GeneratedArtifactRecord>();
  private approvalRequests = new Map<string, ApprovalRequestRecord>();
  private evidenceRecords = new Map<string, EvidenceRecord>();
  private packageRuns = new Map<string, PackageRunRecord>();
  private decisions = new Map<string, DecisionRecord>();
  private contextFiles = new Map<string, ContextFileRecord>();
  private providerStates = new Map<string, ProviderStateRecord>();
  private websiteTargets = new Map<string, WebsiteTargetRecord>();

  async createTenant(input: Omit<TenantRecord, 'createdAt' | 'updatedAt'>): Promise<TenantRecord> {
    const existing = this.tenants.get(input.id);
    const record: TenantRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.tenants, record);
  }

  async getTenant(id: string): Promise<TenantRecord | null> {
    return this.tenants.get(id) ?? null;
  }

  async createUser(input: Omit<UserRecord, 'createdAt' | 'updatedAt'>): Promise<UserRecord> {
    const existing = this.users.get(input.id);
    const record: UserRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.users, record);
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    return [...this.users.values()].find((user) => user.email.trim().toLowerCase() === normalized) ?? null;
  }

  async createSession(input: Omit<SessionRecord, 'createdAt'>): Promise<SessionRecord> {
    const record: SessionRecord = { ...input, createdAt: now() };
    return upsertById(this.sessions, record);
  }

  async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    return [...this.sessions.values()].find((session) => session.tokenHash === tokenHash) ?? null;
  }

  async upsertMerchantProfile(input: Omit<MerchantProfileRecord, 'createdAt' | 'updatedAt'>): Promise<MerchantProfileRecord> {
    const existing = this.merchants.get(input.id) ?? [...this.merchants.values()].find((merchant) => merchant.tenantId === input.tenantId);
    const record: MerchantProfileRecord = {
      ...input,
      id: existing?.id ?? input.id,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.merchants, record);
  }

  async getMerchantProfile(tenantId: string): Promise<MerchantProfileRecord | null> {
    return [...this.merchants.values()].find((merchant) => merchant.tenantId === tenantId) ?? null;
  }

  async createCrmCustomer(input: Omit<CrmCustomerRecord, 'createdAt' | 'updatedAt'>): Promise<CrmCustomerRecord> {
    const existing = this.customers.get(input.id);
    const record: CrmCustomerRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.customers, record);
  }

  async listCrmCustomers(tenantId: string, merchantId?: string): Promise<CrmCustomerRecord[]> {
    return newestFirst([...this.customers.values()]
      .filter((customer) => customer.tenantId === tenantId && (!merchantId || customer.merchantId === merchantId)));
  }

  async upsertWorkflow(input: Omit<WorkflowRecord, 'createdAt' | 'updatedAt'>): Promise<WorkflowRecord> {
    const existing = this.workflows.get(input.id);
    const record: WorkflowRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.workflows, record);
  }

  async listWorkflows(tenantId: string): Promise<WorkflowRecord[]> {
    return [...this.workflows.values()]
      .filter((workflow) => workflow.tenantId === tenantId)
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  async createObjective(input: Omit<ObjectiveRecord, 'createdAt' | 'updatedAt'>): Promise<ObjectiveRecord> {
    const existing = this.objectives.get(input.id);
    const record: ObjectiveRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.objectives, record);
  }

  async getObjective(id: string): Promise<ObjectiveRecord | null> {
    return this.objectives.get(id) ?? null;
  }

  async listObjectives(tenantId: string, limit = 25): Promise<ObjectiveRecord[]> {
    return newestFirst([...this.objectives.values()].filter((objective) => objective.tenantId === tenantId)).slice(0, normalizeMobileListLimit(limit));
  }

  async createPlanPackage(input: Omit<PlanPackageRecord, 'createdAt' | 'updatedAt'>): Promise<PlanPackageRecord> {
    const existing = this.planPackages.get(input.id);
    const record: PlanPackageRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.planPackages, record);
  }

  async getPlanPackage(id: string): Promise<PlanPackageRecord | null> {
    return this.planPackages.get(id) ?? null;
  }

  async listPlanPackages(tenantId: string, objectiveId?: string): Promise<PlanPackageRecord[]> {
    return newestFirst([...this.planPackages.values()]
      .filter((plan) => plan.tenantId === tenantId && (!objectiveId || plan.objectiveId === objectiveId)));
  }

  async createPlanTask(input: Omit<PlanTaskRecord, 'createdAt' | 'updatedAt'>): Promise<PlanTaskRecord> {
    const existing = this.planTasks.get(input.id);
    const record: PlanTaskRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.planTasks, record);
  }

  async listPlanTasks(tenantId: string, planId: string): Promise<PlanTaskRecord[]> {
    return [...this.planTasks.values()]
      .filter((task) => task.tenantId === tenantId && task.planId === planId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createGeneratedArtifact(input: Omit<GeneratedArtifactRecord, 'createdAt' | 'updatedAt'>): Promise<GeneratedArtifactRecord> {
    const existing = this.generatedArtifacts.get(input.id);
    const record: GeneratedArtifactRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.generatedArtifacts, record);
  }

  async listGeneratedArtifacts(tenantId: string, planId: string): Promise<GeneratedArtifactRecord[]> {
    return [...this.generatedArtifacts.values()]
      .filter((artifact) => artifact.tenantId === tenantId && artifact.planId === planId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createApprovalRequest(input: Omit<ApprovalRequestRecord, 'createdAt' | 'updatedAt'>): Promise<ApprovalRequestRecord> {
    const existing = this.approvalRequests.get(input.id);
    const record: ApprovalRequestRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.approvalRequests, record);
  }

  async listApprovalRequests(tenantId: string, planId?: string): Promise<ApprovalRequestRecord[]> {
    return newestFirst([...this.approvalRequests.values()]
      .filter((approval) => approval.tenantId === tenantId && (!planId || approval.planId === planId)));
  }

  async createEvidence(input: Omit<EvidenceRecord, 'createdAt'>): Promise<EvidenceRecord> {
    const record: EvidenceRecord = { ...input, createdAt: now() };
    return upsertById(this.evidenceRecords, record);
  }

  async listEvidence(tenantId: string, objectiveId?: string): Promise<EvidenceRecord[]> {
    return newestFirst([...this.evidenceRecords.values()]
      .filter((evidence) => evidence.tenantId === tenantId && (!objectiveId || evidence.objectiveId === objectiveId)));
  }

  async createPackageRun(input: Omit<PackageRunRecord, 'createdAt' | 'updatedAt'>): Promise<PackageRunRecord> {
    const existing = this.packageRuns.get(input.id);
    const record: PackageRunRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.packageRuns, record);
  }

  async listPackageRuns(tenantId: string, planId?: string): Promise<PackageRunRecord[]> {
    return newestFirst([...this.packageRuns.values()]
      .filter((run) => run.tenantId === tenantId && (!planId || run.planId === planId)));
  }

  async createDecision(input: Omit<DecisionRecord, 'createdAt'>): Promise<DecisionRecord> {
    const record: DecisionRecord = { ...input, createdAt: now() };
    return upsertById(this.decisions, record);
  }

  async listDecisions(tenantId: string, limit = 25): Promise<DecisionRecord[]> {
    return newestFirst([...this.decisions.values()]
      .filter((decision) => decision.tenantId === tenantId))
      .slice(0, normalizeMobileListLimit(limit));
  }

  async createContextFile(input: Omit<ContextFileRecord, 'createdAt'>): Promise<ContextFileRecord> {
    const record: ContextFileRecord = { ...input, createdAt: now() };
    return upsertById(this.contextFiles, record);
  }

  async listContextFiles(tenantId: string): Promise<ContextFileRecord[]> {
    return newestFirst([...this.contextFiles.values()]
      .filter((file) => file.tenantId === tenantId));
  }

  async upsertProviderState(input: Omit<ProviderStateRecord, 'createdAt' | 'updatedAt'>): Promise<ProviderStateRecord> {
    const existing = this.providerStates.get(input.id);
    const record: ProviderStateRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.providerStates, record);
  }

  async listProviderStates(tenantId: string, family?: string): Promise<ProviderStateRecord[]> {
    return [...this.providerStates.values()]
      .filter((state) => state.tenantId === tenantId && (!family || state.family === family))
      .sort((a, b) => a.family.localeCompare(b.family) || a.provider.localeCompare(b.provider));
  }

  async upsertWebsiteTarget(input: Omit<WebsiteTargetRecord, 'createdAt' | 'updatedAt'>): Promise<WebsiteTargetRecord> {
    const existing = this.websiteTargets.get(input.id);
    if (existing && existing.tenantId !== input.tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION');
    const record: WebsiteTargetRecord = {
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    return upsertById(this.websiteTargets, record);
  }

  async listWebsiteTargets(tenantId: string): Promise<WebsiteTargetRecord[]> {
    return [...this.websiteTargets.values()]
      .filter((target) => target.tenantId === tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async deleteWebsiteTarget(tenantId: string, id: string): Promise<boolean> {
    const existing = this.websiteTargets.get(id);
    if (!existing || existing.tenantId !== tenantId) return false;
    return this.websiteTargets.delete(id);
  }
}

export function createMemoryBackendStore(): BackendStore {
  return new MemoryBackendStore();
}
