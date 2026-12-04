export type ISODateString = string;

export type SolomonRole = 'owner' | 'admin' | 'operator' | 'merchant_user';
export type PlanId = 'core_20' | 'code_40' | 'founder_free' | 'merchant_validation_90';
export type SubscriptionStatus = 'trial' | 'active' | 'past_due' | 'canceled' | 'comped';
export type WorkflowStatus = 'LIVE' | 'READY' | 'STAGED' | 'GATED' | 'BLOCKED';
export type DecisionConfidence = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export type ObjectiveStatus = 'DRAFT' | 'CONFIRMED' | 'GOVERNED' | 'PACKAGE_READY' | 'QUEUED' | 'COMPLETED' | 'OVERRIDDEN' | 'ABANDONED';
export type BuildLevel = 'PLAN_PACKAGE' | 'ASSET_PACKAGE' | 'WORKFLOW_PACKAGE' | 'DEPLOYMENT_PACKAGE';
export type ReadinessState = 'SUGGESTED' | 'BUILT' | 'PACKAGED' | 'QUEUED' | 'DEPLOYED' | 'VERIFIED' | 'BLOCKED';
export type ApprovalStatus = 'NOT_REQUIRED' | 'REQUIRED' | 'APPROVED' | 'REJECTED' | 'OVERRIDDEN';
export type EvidenceSourceKind = 'CRM' | 'FILE' | 'INTERNET' | 'MEMORY' | 'MANUAL' | 'MODEL_INTERPRETATION';
export type EvidenceStatus = 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'INSUFFICIENT_EVIDENCE' | 'CONTRADICTED' | 'UNKNOWN';
export type TaskStatus = 'NOT_STARTED' | 'READY' | 'WAITING_FOR_APPROVAL' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'BLOCKED' | 'OVERRIDDEN';
export type ProviderConnectionStatus = 'CONNECTED' | 'DISCONNECTED' | 'CONFIG_REQUIRED' | 'EXPIRED' | 'ERROR' | 'MANUAL_ONLY';
export type ProviderPermissionScope = 'READ' | 'WRITE' | 'DEPLOY' | 'SPEND' | 'ADMIN';

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  ownerUserId: string;
  planId: PlanId;
  subscriptionStatus: SubscriptionStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface UserRecord {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  role: SolomonRole;
  passwordHash?: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface SessionRecord {
  id: string;
  tenantId: string;
  userId: string;
  tokenHash: string;
  expiresAt: ISODateString;
  createdAt: ISODateString;
}

export interface MerchantProfileRecord {
  id: string;
  tenantId: string;
  merchantName: string;
  businessType: string;
  monthlyRevenue: number | null;
  primaryWorkflowNeed: string;
  decisionOwner: string;
  successMetric: string;
  onboardingStatus: 'new' | 'ready' | 'active' | 'blocked';
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface CrmCustomerRecord {
  id: string;
  tenantId: string;
  merchantId: string;
  name: string;
  email?: string;
  phone?: string;
  status: 'lead' | 'active' | 'follow_up' | 'lost';
  notes?: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface WorkflowRecord {
  id: string;
  tenantId: string;
  merchantId?: string;
  label: string;
  status: WorkflowStatus;
  description: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ObjectiveRecord {
  id: string;
  tenantId: string;
  userId: string;
  merchantId?: string;
  objectiveText: string;
  confirmedGoal: string;
  scopeBoundary: string;
  budgetBoundary: string;
  timeHorizon: string;
  successMetric: string;
  authorityScope: string;
  status: ObjectiveStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface PlanPackageRecord {
  id: string;
  tenantId: string;
  objectiveId: string;
  recommendedPath: string;
  buildLevel: BuildLevel;
  readinessState: ReadinessState;
  approvalStatus: ApprovalStatus;
  noActionPath: string;
  zeroCostPath: string;
  lowCostPath: string;
  requestedActionPath: string;
  selectedPathRationale: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface PlanTaskRecord {
  id: string;
  tenantId: string;
  planId: string;
  label: string;
  description: string;
  status: TaskStatus;
  requiresApproval: boolean;
  connectorRequired: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface GeneratedArtifactRecord {
  id: string;
  tenantId: string;
  planId: string;
  artifactType: 'STRATEGY' | 'AUDIENCE' | 'MESSAGE' | 'EMAIL' | 'SMS' | 'CRM_WORKFLOW' | 'LANDING_PAGE' | 'TRACKING_PLAN' | 'REPORTING_PLAN' | 'RISK_REVIEW' | 'DEPLOYMENT_CHECKLIST';
  title: string;
  content: string;
  readinessState: ReadinessState;
  requiresReview: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ApprovalRequestRecord {
  id: string;
  tenantId: string;
  planId: string;
  requestedAction: string;
  reason: string;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedAt?: ISODateString;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface EvidenceRecord {
  id: string;
  tenantId: string;
  objectiveId?: string;
  decisionId?: string;
  sourceKind: EvidenceSourceKind;
  sourceRef: string;
  claim: string;
  evidenceStatus: EvidenceStatus;
  freshness: 'FRESH' | 'AGING' | 'STALE' | 'UNKNOWN';
  proofId?: string;
  createdAt: ISODateString;
}

export interface PackageRunRecord {
  id: string;
  tenantId: string;
  planId: string;
  triggeredBy: string;
  status: TaskStatus;
  connectorUsed: string | null;
  externalActionTaken: boolean;
  auditId: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface DecisionRecord {
  id: string;
  tenantId: string;
  userId: string;
  merchantId?: string;
  objectiveId?: string;
  planId?: string;
  prompt: string;
  verdict: string;
  confidence: DecisionConfidence;
  evidenceStatus: EvidenceStatus;
  requiredAction: string;
  keyRisk: string;
  changeMindCondition: string;
  nextExecutableStep: string;
  source: 'edge' | 'llm' | 'manual' | 'governance';
  createdAt: ISODateString;
}

export interface ContextFileRecord {
  id: string;
  tenantId: string;
  merchantId?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  extractionStatus: 'INDEXED' | 'PROCESSING' | 'CATALOGED_ONLY' | 'FAILED';
  createdAt: ISODateString;
}

export interface ProviderStateRecord {
  id: string;
  tenantId: string;
  family: string;
  provider: string;
  status: ProviderConnectionStatus;
  preferred: boolean;
  scopes: ProviderPermissionScope[];
  defaultTarget?: string;
  environment?: 'production' | 'staging' | 'development' | 'manual';
  quotaStatus?: 'UNKNOWN' | 'OK' | 'LIMITED' | 'EXHAUSTED';
  lastVerifiedAt?: ISODateString;
  healthMessage: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface WebsiteTargetRecord {
  id: string;
  tenantId: string;
  label: string;
  url: string;
  updateMethod: 'POST' | 'PUT' | 'PATCH';
  authMode: 'NONE' | 'BEARER_ENV' | 'HEADER_ENV';
  credentialEnvKey?: string;
  authHeaderName?: string;
  status: 'ENABLED' | 'DISABLED';
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface BackendStore {
  createTenant(input: Omit<TenantRecord, 'createdAt' | 'updatedAt'>): Promise<TenantRecord>;
  getTenant(id: string): Promise<TenantRecord | null>;
  createUser(input: Omit<UserRecord, 'createdAt' | 'updatedAt'>): Promise<UserRecord>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  createSession(input: Omit<SessionRecord, 'createdAt'>): Promise<SessionRecord>;
  getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  upsertMerchantProfile(input: Omit<MerchantProfileRecord, 'createdAt' | 'updatedAt'>): Promise<MerchantProfileRecord>;
  getMerchantProfile(tenantId: string): Promise<MerchantProfileRecord | null>;
  createCrmCustomer(input: Omit<CrmCustomerRecord, 'createdAt' | 'updatedAt'>): Promise<CrmCustomerRecord>;
  listCrmCustomers(tenantId: string, merchantId?: string): Promise<CrmCustomerRecord[]>;
  upsertWorkflow(input: Omit<WorkflowRecord, 'createdAt' | 'updatedAt'>): Promise<WorkflowRecord>;
  listWorkflows(tenantId: string): Promise<WorkflowRecord[]>;
  createObjective(input: Omit<ObjectiveRecord, 'createdAt' | 'updatedAt'>): Promise<ObjectiveRecord>;
  getObjective(id: string): Promise<ObjectiveRecord | null>;
  listObjectives(tenantId: string, limit?: number): Promise<ObjectiveRecord[]>;
  createPlanPackage(input: Omit<PlanPackageRecord, 'createdAt' | 'updatedAt'>): Promise<PlanPackageRecord>;
  getPlanPackage(id: string): Promise<PlanPackageRecord | null>;
  listPlanPackages(tenantId: string, objectiveId?: string): Promise<PlanPackageRecord[]>;
  createPlanTask(input: Omit<PlanTaskRecord, 'createdAt' | 'updatedAt'>): Promise<PlanTaskRecord>;
  listPlanTasks(tenantId: string, planId: string): Promise<PlanTaskRecord[]>;
  createGeneratedArtifact(input: Omit<GeneratedArtifactRecord, 'createdAt' | 'updatedAt'>): Promise<GeneratedArtifactRecord>;
  listGeneratedArtifacts(tenantId: string, planId: string): Promise<GeneratedArtifactRecord[]>;
  createApprovalRequest(input: Omit<ApprovalRequestRecord, 'createdAt' | 'updatedAt'>): Promise<ApprovalRequestRecord>;
  listApprovalRequests(tenantId: string, planId?: string): Promise<ApprovalRequestRecord[]>;
  createEvidence(input: Omit<EvidenceRecord, 'createdAt'>): Promise<EvidenceRecord>;
  listEvidence(tenantId: string, objectiveId?: string): Promise<EvidenceRecord[]>;
  createPackageRun(input: Omit<PackageRunRecord, 'createdAt' | 'updatedAt'>): Promise<PackageRunRecord>;
  listPackageRuns(tenantId: string, planId?: string): Promise<PackageRunRecord[]>;
  createDecision(input: Omit<DecisionRecord, 'createdAt'>): Promise<DecisionRecord>;
  listDecisions(tenantId: string, limit?: number): Promise<DecisionRecord[]>;
  createContextFile(input: Omit<ContextFileRecord, 'createdAt'>): Promise<ContextFileRecord>;
  listContextFiles(tenantId: string): Promise<ContextFileRecord[]>;
  upsertProviderState(input: Omit<ProviderStateRecord, 'createdAt' | 'updatedAt'>): Promise<ProviderStateRecord>;
  listProviderStates(tenantId: string, family?: string): Promise<ProviderStateRecord[]>;
  upsertWebsiteTarget(input: Omit<WebsiteTargetRecord, 'createdAt' | 'updatedAt'>): Promise<WebsiteTargetRecord>;
  listWebsiteTargets(tenantId: string): Promise<WebsiteTargetRecord[]>;
  deleteWebsiteTarget(tenantId: string, id: string): Promise<boolean>;
}
