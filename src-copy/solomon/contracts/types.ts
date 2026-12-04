// Solomon — Core Type Contracts
// All shared types used by server, tests, and client.

// ── Beta / Feature-Gate System ────────────────────────────────────────────────
// Features move through status transitions inside one unified runtime.
// Promotion = a status update in the beta_feature_overrides table — no repo split.

export type BetaFeatureStatus =
  | 'STABLE'               // Fully production — visible and executed on stable path
  | 'READY_FOR_PROMOTION'  // Tested, complete — waiting for operator to open it
  | 'BETA'                 // Built and working — gated from stable customer path
  | 'PREVIEW_ONLY'         // UI visible in beta portal, no stable-path execution
  | 'NOT_PRODUCTION_READY' // Under active development — not fully functional
  | 'EXECUTION_BLOCKED'    // Infrastructure exists; execution disabled by gate
  | 'PLANNING_ONLY';       // Documented intent — nothing runnable yet

export type BetaFeatureCategory =
  | 'ingestion'
  | 'routing'
  | 'ui'
  | 'connector'
  | 'inference'
  | 'governance'
  | 'fabrication';

export type BetaFeatureId =
  | 'core_decision_engine'
  | 'review_queue'
  | 'replay_engine'
  | 'certificate_export'
  | 'upload_context_analysis'
  | 'universal_ingestion'
  | 'fabrication_context'
  | 'fabrication_workflow'
  | 'multi_connector_synthesis'
  | 'visual_replay_ui'
  | 'nocode_policy_authoring'
  | 'enterprise_audit_export'
  | 'institutional_api'
  | 'local_model_inference'
  | 'fabrication_execution_adapter'
  | 'multi_model_comparison';

export interface BetaFeatureRecord {
  id:                  BetaFeatureId;
  name:                string;
  description:         string;
  status:              BetaFeatureStatus;
  category:            BetaFeatureCategory;
  surfaces:            RuntimeSurface[];  // surfaces that can see this feature
  promotedAt?:         string | null;     // ISO timestamp when promoted to STABLE
  overriddenAt?:       string | null;     // ISO timestamp of last status change
  overriddenBy?:       string | null;     // operator ID that performed the override
  releaseNotes?:       string | null;     // human-readable summary of what's included
  executionEnabled:    boolean;           // whether stable-path execution is active
}

// ── Publish Workflow ─────────────────────────────────────────────────────────
// A publish record is created when a STABLE feature is formally opened to
// the customer surface. It is immutable — a permanent audit trail entry.

export interface PublishRecord {
  id:           string;           // UUID
  featureId:    BetaFeatureId;
  featureName:  string;
  publishedAt:  string;           // ISO timestamp
  publishedBy:  string;           // operator ID
  fromStatus:   BetaFeatureStatus;  // status at time of publish
  surfaces:     string[];         // surfaces it was opened to
  readinessChecks: PublishReadinessCheck[];
  releaseNotes: string;
  buildId:      string | null;    // build stamp at publish time (null if stamping not active)
}

export interface PublishReadinessCheck {
  name:    string;
  passed:  boolean;
  detail:  string;
}

// ── Build Identity ────────────────────────────────────────────────────────────
// Written by stamp-build.mjs during desktop build.
// Read by build-identity.ts at server startup to expose runtime build info.

export interface BuildIdentity {
  buildId:    string;       // short hash — e.g. "b4f2a19c"
  builtAt:    string;       // ISO timestamp of build
  sourceRef:  string;       // git SHA or "source" if dev
  version:    string;       // semver from package.json
  runtimeMode: 'packaged' | 'source';  // packaged = from electron build
}

// ── End Beta / Feature-Gate System ───────────────────────────────────────────

export type Verdict = 'APPROVED' | 'CONDITIONS' | 'ESCALATED' | 'BLOCKED';
export type LicenseMode = 'DEMO_MODE' | 'EVALUATION_MODE' | 'FULL_MODE';
export type SystemMode = 'SAFE_MODE' | 'ACTIVE_MODE';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ExecutionMode = 'standard' | 'high-risk';
export type ConnectorRuntimeType =
  | 'llm'
  | 'rest'
  | 'graphql'
  | 'webhook'
  | 'file_ingest'
  | 'database'
  | 'internal_service'
  | (string & {});
export type ConnectorCapability =
  | 'text_generation'
  | 'structured_json'
  | 'tool_calling'
  | 'image_input'
  | 'streaming'
  | 'embeddings'
  | 'retrieval'
  | 'record_lookup'
  | 'record_write'
  | 'analytics_query'
  | 'payment_action'
  | 'crm_sync'
  | 'file_parse'
  | 'custom_action'
  | (string & {});
export type ConnectorAuthType =
  | 'api_key'
  | 'bearer_token'
  | 'basic_auth'
  | 'custom_header'
  | 'none'
  | 'oauth2'
  | 'signed_request'
  | 'session_cookie'
  | (string & {});
export type ConnectorHealthState = 'ACTIVE' | 'DEGRADED' | 'OFFLINE' | 'FAILED';
export type OperatorAuthStatus = 'ENFORCED' | 'LOCAL_WARNING';
export type LicenseActivationState = 'UNLICENSED' | 'ACTIVE' | 'INVALID' | 'EXPIRED';
export type LicenseActivationTier = 'LOCAL_ONLY' | 'VALIDATION' | 'FULL';
export type ProductLicenseType = 'MASTER' | 'STANDARD' | 'DEV';
export type DiagnosticModeState = 'OFF' | 'TOKEN_ACTIVE' | 'DEV_OVERRIDE_ACTIVE';
export type RuntimeSurface = 'merchant' | 'operator' | 'root';
export type AuthAccountRole = 'ROOT' | 'OWNER' | 'ADMIN' | 'OPERATOR' | 'SUPPORT' | 'CUSTOMER' | 'MERCHANT';
export type AuthAccountState = 'ACTIVE' | 'SUSPENDED' | 'BANNED';
export type FirstRunPhase =
  | 'first_run'
  | 'post_install_pre_terms'
  | 'post_terms_pre_onboarding'
  | 'post_onboarding_setup_acceleration'
  | 'fully_activated';

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
}

export interface UsageState {
  used:        number;
  limit:       number;
  remaining:   number;
  isUnlimited: boolean;
}

export interface OperatorAuthState {
  status: OperatorAuthStatus;
  configured: boolean;
  enforced: boolean;
  localOnlyWarning: boolean;
  /** sovereign-loopback (owner at this machine needs no password) | login-required. */
  loginMode?: 'sovereign-loopback' | 'login-required';
  message: string;
  /** The owner's sign-in sentence for this login mode (same source as `message`). */
  ownerSignInPlain?: string;
  warningFlags: string[];
}

export interface AuthAccountSummary {
  id: string;
  username: string;
  email: string;
  role: AuthAccountRole;
  accountStatus: AuthAccountState;
  entitlementState: AuthAccountState;
  defaultTenantId: string;
  statusReason: string | null;
  suspendedUntil: string | null;
  bannedAt: string | null;
  exportAvailable: boolean;
  exportExpiresAt: string | null;
  exportConsumedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  appealEmail: string;
}

export interface AuthBootstrapStatus {
  bootstrapRequired: boolean;
  hasRootAccount: boolean;
  appealEmail: string;
}

export interface AuthStatusPayload extends AuthBootstrapStatus {
  authenticated: boolean;
  sessionExpiresAt: string | null;
  account: AuthAccountSummary | null;
  runtimeSurface: RuntimeSurface;
}

export interface ProductLicenseFeatures {
  localSafeModeAllowed: true;
  externalConnectorActivationAllowed: boolean;
  highRiskModeAllowed: boolean;
}

export interface ProductLicenseActivationRequest {
  deploymentId: string;
  machineFingerprint: string;
  fingerprintShort: string;
  requestCode: string;
  instructionsPlain: string;
}

export interface ProductLicenseStatus {
  activationState: LicenseActivationState;
  tier: LicenseActivationTier;
  licenseType?: ProductLicenseType | null;
  licenseId: string | null;
  licensee: string | null;
  issuedBy: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  activatedAt: string | null;
  activationTokenPresent: boolean;
  requiresActivation: boolean;
  validationPending: boolean;
  features: ProductLicenseFeatures;
  request: ProductLicenseActivationRequest;
  summaryPlain: string;
  nextStepPlain: string;
  warningFlags: string[];
}

export interface DiagnosticModeStatus {
  diagnosticMode: DiagnosticModeState;
  active: boolean;
  source: 'none' | 'token' | 'dev_override';
  diagnosticExpiresAt: string | null;
  activatedAt: string | null;
  diagnosticId: string | null;
  issuedBy: string | null;
  summaryPlain: string;
  nextStepPlain: string;
  warningFlags: string[];
}

export interface ReleaseReadinessStatus {
  localCustomerReleaseReady: boolean;
  signedReleaseReady: boolean;
  publicSaasReady: boolean;
  paymentDataBoundaryVerified: boolean;
  pciExternalValidationComplete: boolean;
  productionFinancialLoadReady: boolean;
  localCustomerStatus: string;
  signingStatus: string;
  publicSaasStatus: string;
  loopbackOnly: boolean;
  bindHost: string;
  blockers: string[];
  operatorInstructions: string[];
  proofStatuses: Record<string, string>;
}

export type ProofLaneState = 'PASS' | 'FAIL' | 'CONFIG_HOLD';

export interface ProofLaneStatus {
  state: ProofLaneState;
  summary: string;
  blocker: string | null;
}

export type NativeInternetRuntimeMode = 'LOCAL_ONLY' | 'GOVERNED_ONLINE';
export type NativeInternetConnectorStatus = 'LOCAL_ONLY' | 'ONLINE_READY' | 'ONLINE_FAILED';
export type NativeInternetAcquisitionState =
  | 'LOCAL_ONLY'
  | 'INTERNET_DISABLED'
  | 'INTERNET_REQUESTED'
  | 'INTERNET_APPROVED'
  | 'INTERNET_BLOCKED'
  | 'INTERNET_FETCH_ATTEMPTED'
  | 'INTERNET_USED'
  | 'INTERNET_FAILED'
  | 'SOURCE_EXTRACTED'
  | 'SOURCE_REJECTED';

export interface NativeInternetHealthStatus {
  internetAccessEnabled: boolean;
  internetValidated: boolean;
  internetActuallyUsed: boolean;
  onlineConnectorValidated: boolean;
  runtimeMode: NativeInternetRuntimeMode;
  onlinePermission: 'ON' | 'OFF';
  connectorStatus: NativeInternetConnectorStatus;
  internetAcquisitionState: NativeInternetAcquisitionState;
  gatewayValidated: boolean;
  gatewayProofId: string | null;
  proofState: 'PROVED' | 'BLOCKED';
  truthConsistent: boolean;
  lastSuccessfulSourceAt: string | null;
  statusSummaryPlain: string;
}

export interface OnlineRuntimeValidationStatus {
  internetValidated: boolean;
  connectorReady: boolean;
  providerReady: boolean;
  ollamaReady: boolean;
  gatewayValidated: boolean;
  gatewayProofId: string | null;
  gatewayExtractionState: string | null;
  proofState: 'PROVED' | 'BLOCKED';
  proofLanes?: {
    nativeInternetRetrieval: ProofLaneStatus;
    localGovernedReasoning: ProofLaneStatus;
    externalProviderReasoning: ProofLaneStatus;
  };
  releaseBlockingBlockers?: string[];
  configurationHolds?: string[];
  statusFlags: {
    internet: 'INTERNET_VALIDATED' | 'INTERNET_UNPROVEN';
    connector: 'CONNECTOR_READY' | 'CONNECTOR_BLOCKED';
    provider: 'PROVIDER_READY' | 'PROVIDER_KEY_MISSING_OR_DISABLED';
    ollama: 'OLLAMA_READY' | 'OLLAMA_BLOCKED';
  };
  blockers: string[];
  connectivity: {
    internetAccessEnabled: boolean;
    internetActuallyUsed: boolean;
    onlineConnectorValidated: boolean;
    runtimeMode: NativeInternetRuntimeMode;
    connectorStatus: NativeInternetConnectorStatus;
    internetAcquisitionState: NativeInternetAcquisitionState;
  };
  checkedAt: string;
}

export interface FirstRunState {
  installed: boolean;
  installedAt: string | null;
  termsAccepted: boolean;
  termsAcceptedAt: string | null;
  termsVersion: string;
  onboardingComplete: boolean;
  onboardingCompletedAt: string | null;
  setupAccelerationComplete: boolean;
  setupAccelerationCompletedAt: string | null;
  firstConnectorConfigured: boolean;
  firstConnectorId: string | null;
  firstActivationTimestamp: string | null;
  currentPhase: FirstRunPhase;
  locked: boolean;
  installSummaryPlain: string;
  nextStepPlain: string;
}

export interface FirstRunStatus {
  state: FirstRunState;
  runtimeSurface?: RuntimeSurface;
  operatorAuth: OperatorAuthState;
  licenseActivation?: ProductLicenseStatus;
  diagnosticStatus?: DiagnosticModeStatus;
  licenseState?: LicenseActivationState;
  diagnosticMode?: DiagnosticModeState;
  diagnosticExpiresAt?: string | null;
  systemMode: SystemMode;
  executionMode: ExecutionMode;
  externalConnectorReady: boolean;
  connectorReadiness:
    | 'NO_ENABLED_CONNECTORS'
    | 'LOCAL_ONLY'
    | 'EXTERNAL_READY'
    | 'EXTERNAL_DEGRADED';
  readinessPlain: string;
  pendingExternalValidationReason: string | null;
}

export type IndustryProfile =
  | 'general'
  | 'restaurant'
  | 'automotive'
  | 'retail'
  | 'services';

export interface MerchantProfile {
  companyName: string;
  industry: string;
  industryProfile: IndustryProfile;
  website: string;
  monthlyRevenue: number | null;
  activeCustomers: number | null;
  monthlyChurnRate: number | null;
  repeatPurchaseRate: number | null;
  topGoal: string;
  updatedAt: string | null;
}

export interface MerchantReadinessCheck {
  id: string;
  label: string;
  state: 'ready' | 'attention' | 'blocked';
  detail: string;
}

export interface MerchantInsightCard {
  id: string;
  title: string;
  insight: string;
  action: string;
  expectedImpactEstimate: string;
  confidenceFraming: string;
}

export interface MerchantDashboardPayload {
  runtimeSurface: RuntimeSurface;
  profile: MerchantProfile;
  profileReady: boolean;
  checks: MerchantReadinessCheck[];
  revenueSignals: MerchantInsightCard[];
  retentionPatterns: MerchantInsightCard[];
  actionRecommendations: MerchantInsightCard[];
  crm: CrmCoreSnapshot;
  setupAssetSummary: MerchantAssetSummary;
  dependencySummary: MerchantDependencySummary;
  supportUrl: string;
  surfaceSummaryPlain: string;
  nextStepPlain: string;
  merchantTwin: MerchantTwinSnapshot;
}

export interface MerchantTwinSnapshot {
  objectType: 'MERCHANT';
  status: 'NOT_CONFIGURED' | 'NEEDS_EVIDENCE' | 'NEEDS_RECONCILIATION' | 'SHADOW_READY';
  tenantId: string;
  identity: { merchantName: string; businessType: string; operationalGoal: string; decisionOwner: string; successMetric: string } | null;
  evidence: { paymentEvents: number; tokenizedPayments: number; reconciliationRequired: number; chainValid: boolean; crmCustomers: number; setupAssets: number };
  authority: { financial: 'READ_ONLY_SHADOW'; connectorWrites: false; autonomousExecution: false };
  evidenceSticker: { label: string; description: string; inspectPath: string };
  blockers: string[];
  updatedAt: string | null;
}

export type CrmMessageTemplateType =
  | 'WELCOME'
  | 'ITEM_READY'
  | 'APPOINTMENT_READY'
  | 'FOLLOW_UP'
  | 'REVIEW_REQUEST';

export type CrmMessageChannel = 'sms' | 'email' | 'internal_note';
export type CrmMessageStatus = 'queued' | 'sent' | 'blocked';
export type CrmQueueStatus = 'WAITING' | 'READY' | 'COMPLETED' | 'CANCELLED';

export interface CrmLabelSet {
  profileLabel:     string;
  customerTerm:     string;
  queueTerm:        string;
  queuePluralTerm:  string;
  groupSizeTerm:    string;
  groupSizeHint:    string;
  statusWaiting:    string;
  statusReady:      string;
  statusCompleted:  string;
  statusCancelled:  string;
  completeAction:   string;
  addToQueueAction: string;
  templateLabels:   Record<CrmMessageTemplateType, string>;
  setupCategories:  string[];
}

export interface CrmLocationSummary {
  id: string;
  label: string;
  phone: string;
  timezone: string;
  activeCustomers: number;
  queuedCount: number;
}

export interface CrmCustomerRecord {
  id: string;
  locationId: string;
  fullName: string;
  phone: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  activeQueueStatus: CrmQueueStatus | null;
  notes: string;
}

export interface CrmQueueEntry {
  id: string;
  customerId: string;
  locationId: string;
  customerName: string;
  phone: string;
  groupSize: number;
  status: CrmQueueStatus;
  joinedAt: string;
  readyAt: string | null;
  completedAt: string | null;
  elapsedMinutes: number;
}

export interface CrmMessageRecord {
  id: string;
  customerId: string;
  locationId: string;
  templateType: CrmMessageTemplateType;
  channel: CrmMessageChannel;
  body: string;
  status: CrmMessageStatus;
  createdAt: string;
}

export interface CrmHistoryRecord {
  id: string;
  customerId: string;
  locationId: string;
  eventType: string;
  summary: string;
  createdAt: string;
}

export interface CrmCoreSnapshot {
  alwaysPresent: true;
  industryProfile: IndustryProfile;
  labels: CrmLabelSet;
  locations: CrmLocationSummary[];
  recentCustomers: CrmCustomerRecord[];
  activeQueue: CrmQueueEntry[];
  recentMessages: CrmMessageRecord[];
  history: CrmHistoryRecord[];
  summaryPlain: string;
}

export interface CrmCustomerCaptureInput {
  fullName: string;
  phone: string;
  locationId?: string;
  notes?: string;
}

export interface CrmQueueInput {
  customerId: string;
  locationId?: string;
  groupSize: number;
}

export interface CrmMessageInput {
  customerId: string;
  locationId?: string;
  templateType: CrmMessageTemplateType;
  customBody?: string;
}

export type MerchantSetupAccelerationMode = 'documents' | 'images' | 'both';
export type MerchantDiscoveryKind = 'document' | 'image';
export type MerchantDiscoveryConfidence = 'high' | 'medium' | 'low';
export type MerchantDiscoveryAnalysisMode = 'content_and_path' | 'path_only';

export interface MerchantSetupSuggestedFolder {
  id: string;
  label: string;
  description: string;
  path: string;
  isDefault: boolean;
}

export interface MerchantDependencySummary {
  postgresRequired: boolean;
  runtimeStorage: string;
  guidancePlain: string;
  cleanMachineAssumptionPlain: string;
}

export interface MerchantAssetCategoryCount {
  categoryId: string;
  label: string;
  count: number;
}

export interface MerchantAssetSummary {
  totalAssets: number;
  totalDocuments: number;
  totalImages: number;
  categoryCounts: MerchantAssetCategoryCount[];
  lastImportedAt: string | null;
  summaryPlain: string;
}

export interface MerchantSetupAccelerationBootstrap {
  suggestedFolders: MerchantSetupSuggestedFolder[];
  dependencySummary: MerchantDependencySummary;
  assetSummary: MerchantAssetSummary;
  supportedDocumentTypes: string[];
  supportedImageTypes: string[];
  nextStepPlain: string;
}

export interface MerchantDiscoveryFile {
  id: string;
  kind: MerchantDiscoveryKind;
  fileName: string;
  fileType: string;
  folderLabel: string;
  relativePath: string;
  sizeBytes: number;
  categoryId: string;
  categoryLabel: string;
  confidence: MerchantDiscoveryConfidence;
  confidenceFraming: string;
  reasonPlain: string;
  analysisMode: MerchantDiscoveryAnalysisMode;
  snippetPlain?: string | null;
  previewDataUrl?: string | null;
}

export interface MerchantDiscoveryGroup {
  id: string;
  kind: MerchantDiscoveryKind;
  label: string;
  confidenceFraming: string;
  fileCount: number;
  files: MerchantDiscoveryFile[];
}

export interface MerchantSetupAccelerationDiscovery {
  sessionId: string;
  mode: MerchantSetupAccelerationMode;
  groups: MerchantDiscoveryGroup[];
  ignoredFileTypes: string[];
  ignoredCount: number;
  approvalRequired: true;
  analysisLimitationsPlain: string;
  reviewSummaryPlain: string;
  nextStepPlain: string;
}

export interface MerchantSetupAccelerationImportResult {
  importedDocuments: number;
  importedImages: number;
  skippedDuplicates: number;
  assetSummary: MerchantAssetSummary;
  message: string;
}

export interface LicensingAuthorityKeySummary {
  keyPath: string;
  role: string;
  keyId: string;
  status: string;
  activatedAt: string;
  rotatedFrom: string | null;
}

export interface LicensingRolloutSummary {
  runtimeSurface: RuntimeSurface;
  rootAuthority: LicensingAuthorityKeySummary;
  diagnosticAuthority: LicensingAuthorityKeySummary;
  merchantAuthority: LicensingAuthorityKeySummary;
  supportUrl: string;
}
export type LocalKeyDiscoveryLocationClass =
  | 'process_env'
  | 'solomon_config'
  | 'supported_app_config'
  | 'developer_env';

export interface LocalKeyDiscoveryCandidate {
  candidateId: string;
  providerHint: string;
  displayName: string;
  maskedValue: string;
  last4: string;
  authFieldKey: string;
  locationClass: LocalKeyDiscoveryLocationClass;
  locationLabel: string;
  sourceSummaryPlain: string;
  nextStepPlain: string;
  advancedPath?: string;
}

export interface LocalKeyDiscoveryResult {
  consentAccepted: true;
  scope: 'quick' | 'extended';
  searchedLocationsPlain: string[];
  blockedLocationsPlain: string[];
  candidates: LocalKeyDiscoveryCandidate[];
  warningPlain: string;
  nextStepPlain: string;
}

export interface LocalKeyUseResult {
  candidateId: string;
  providerHint: string;
  displayName: string;
  authFieldKey: string;
  secretValue: string;
  maskedValue: string;
  sourceSummaryPlain: string;
  nextStepPlain: string;
}
export type IntentType = 'DECISION' | 'STRATEGY' | 'DIAGNOSTIC' | 'INFORMATIONAL' | 'RETRIEVAL';
export type RequestRoutePath =
  | 'CASUAL_ADVISORY'
  | 'INFORMATIONAL_REFERENCE'
  | 'FORECASTING_ANALYSIS'
  | 'OPERATIONAL_DECISION'
  | 'GOVERNED_INSTITUTIONAL_DECISION'
  | 'UPLOADED_CONTEXT_ANALYSIS';
export type RequestRouteSubtype =
  | 'casual'
  | 'definition'
  | 'explainer'
  | 'comparison'
  | 'retrieval'
  | 'forecast'
  | 'operational'
  | 'governed'
  | 'upload-context'
  | (string & {});
export type InquirySourcePath = 'LOCAL_ONLY' | 'LOCAL_PLUS_UPLOAD' | 'GOVERNED_ONLINE' | 'LOCAL_UPLOAD_PLUS_ONLINE';
export type InternetModeToggle = 'OFFLINE_LOCAL_ONLY' | 'LOCAL_ONLY';
/**
 * PAID_CORE: the full Solomon core (CRM, fabrication, code generation, downloadable packs).
 * DEV_NONCOMMERCIAL: the noncommercial developer edition (Kingmaker). Exactly PAID_CORE's feature gating; only its
 *   label differs. Commercial use is governed by the licence, not by this value.
 * FABRICATION_ONLY: fabrication + code generation, no CRM, no packs.
 */
export type RuntimeEditionId = 'PAID_CORE' | 'DEV_NONCOMMERCIAL' | 'FABRICATION_ONLY';
export type CoreSubsystemId = 'crm' | 'fabrication' | 'code_generation';
export type FabricationPreviewState =
  | 'PREVIEW_NOT_AVAILABLE'
  | 'PREVIEW_TEXT_ONLY'
  | 'PREVIEW_ESTIMATED_3D'
  | 'PREVIEW_CAD_GENERATED'
  | 'PREVIEW_RENDER_GENERATED'
  | 'PREVIEW_VALIDATED'
  | 'PREVIEW_UNSUPPORTED';

export type FabricationSpatialPreviewState =
  | 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED'
  | 'SPATIAL_PREVIEW_READY'
  | 'HAND_SENSOR_UNSUPPORTED'
  | 'VOICE_LOOP_READY'
  | 'INTERACTIVE_PREVIEW_SCAFFOLD'
  | 'CAD_ENGINE_MISSING'
  | 'RENDER_ENGINE_MISSING'
  | 'ESTIMATED_CONCEPT_ONLY';
export type FabricationExecutionBoundaryStatus = 'PLANNING_ONLY' | 'EXECUTION_READY' | 'EXECUTION_BLOCKED';

export interface FabricationPreviewAdapterSlot {
  id: string;
  label: string;
  status: 'ACTIVE_LOCAL' | 'SLOT_ONLY' | 'NOT_CONFIGURED' | 'BLOCKED';
  enabled: boolean;
  licenseVerified: boolean;
  notes: string;
}

export interface GovernedFabricationPreview {
  state: FabricationPreviewState;
  backendId: string;
  backendLabel: string;
  artifactKind: 'STATIC_SVG_CONCEPT' | 'TEXT_ONLY' | 'NONE';
  dataUrl: string | null;
  svgMarkup: string | null;
  previewArtifactPath?: string | null;
  previewHtmlPath?: string | null;
  disclosure: string;
  precisionClaim: 'NONE';
  manufacturingReady: false;
  externalProviderUsed: false;
  validationPerformed: string[];
  validationNotPerformed: string[];
  requiredSpecsForTrueCad: string[];
  missingPreviewEngine: boolean;
  missingCadEngine: boolean;
  holographicPreviewStatus: FabricationSpatialPreviewState;
  spatialPreviewStatus: FabricationSpatialPreviewState;
  interactionStatus: FabricationSpatialPreviewState;
  voiceFeedbackStatus: FabricationSpatialPreviewState;
  voiceFeedbackDisclosure: string;
  handSensorStatus: FabricationSpatialPreviewState;
  cadEngineStatus: FabricationSpatialPreviewState;
  renderEngineStatus: FabricationSpatialPreviewState;
  readinessState: FabricationSpatialPreviewState;
  missingHardware: string[];
  missingSpecs: string[];
  nextBuildStep: string;
  futureAdapterSlots: FabricationPreviewAdapterSlot[];
}

export interface FabricationExecutionBoundaryProof {
  status: FabricationExecutionBoundaryStatus;
  physicalExecutionClaimed: false;
  uploadedContextIngested: boolean;
  bomReported: boolean;
  resourceRequirementsReported: boolean;
  machineRequirementsReported: boolean;
  missingResources: string[];
  missingMachines: string[];
  requiredProofForExecution: string[];
  disclosure: string;
}
export type PromptOrigin = 'typed' | 'voice';
export type PromptSurfaceOrigin =
  | 'chat'
  | 'ask_solomon'
  | 'fabrication'
  | 'codegen'
  | 'advanced_workspace'
  | 'node_capability_surface'
  | 'crm';
export type InquiryPipelineStage =
  | 'INQUIRY_INTAKE'
  | 'GOVERNANCE_PASS'
  | 'UPLOADED_CONTEXT_VALIDATED'
  | 'INTERNET_REQUEST_APPROVED'
  | 'INTERNET_RESULT_GOVERNED'
  | 'ANSWER_RETURNED';
export type PolicyStatus = 'PASSED' | 'ESCALATED' | 'BLOCKED';
export type ConnectorState = 'OFFLINE' | 'ACTIVE';
export type AuditState = 'NO_EVENTS' | 'LIVE';
export type ModeState = 'LOCAL' | 'PRODUCTION';
export type ReplayState = 'AVAILABLE' | 'UNAVAILABLE';
export type LicenseState = 'LOCAL_DEPLOYMENT' | 'PRODUCTION';
export type ReviewAction = 'APPROVE' | 'REJECT' | 'RE_ESCALATE';
export type ReviewStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'RE_ESCALATED';
export type GovernanceMode = 'standard' | 'strict' | 'restricted';
export type SupportedLanguageCode =
  | 'en' | 'es' | 'zh' | 'tl' | 'vi' | 'ar' | 'fr' | 'ko' | 'ru'
  | 'pt' | 'hi' | 'de' | 'it' | 'ja' | 'pl' | 'he' | 'fa' | 'ur'
  | 'uk' | 'el' | 'nl' | 'tr' | 'th' | 'id' | 'ms' | 'bn' | 'pa'
  | 'gu' | 'ta' | 'te' | 'ml' | 'kn' | 'sw' | 'am' | 'so' | 'ht' | 'hy';
export type LanguageTranslationState =
  | 'SOURCE_LANGUAGE'
  | 'TRANSLATION_NOT_REQUESTED'
  | 'TRANSLATION_REQUIRES_APPROVED_ADAPTER'
  | 'UNSUPPORTED_LANGUAGE_BLOCKED';

export interface LanguageRuntimeMetadata {
  schemaVersion: 'language-runtime-v1';
  supportedLanguages: SupportedLanguageCode[];
  requestedLanguage: SupportedLanguageCode;
  detectedInputLanguage: SupportedLanguageCode;
  responseLanguage: SupportedLanguageCode;
  locale: string | null;
  translationState: LanguageTranslationState;
  translationPerformed: boolean;
  translationProvider: 'none' | 'local_ollama' | 'approved_adapter';
  fakeTranslationBlocked: true;
  governancePreserved: true;
  evidencePreserved: true;
  citationsPreserved: true;
  connectorBehaviorPreserved: true;
  futureExpansionKey: 'language-adapter-registry';
  disclosure: string;
}

export type ActionApprovalState = 'PENDING' | 'APPROVED' | 'REJECTED';
export type ActionExecutionState = 'NOT_EXECUTED' | 'SUCCEEDED' | 'FAILED' | 'REJECTED';
export type OutcomeStatus = 'pending' | 'success' | 'failure' | 'mixed' | 'unknown';
export type LearningDataClassification =
  | 'PROPRIETARY_CUSTOMER'
  | 'LOCAL_ONLY'
  | 'NON_PROPRIETARY_GLOBAL'
  | 'EXPLICITLY_SHAREABLE';

export interface DecisionRequest {
  tenantId: string;
  userId: string;
  sessionId?: string;
  query: string;
  promptOrigin?: PromptOrigin;
  surfaceOrigin?: PromptSurfaceOrigin;
  currentPage?: string;
  capabilityArea?: string;
  activeFileReferences?: string[];
  framework?: string;
  domain?: string;
  tags?: string[];
  declaredValue?: number;
  governanceMode?: GovernanceMode;
  language?: SupportedLanguageCode;
  preferredLanguage?: SupportedLanguageCode;
  locale?: string;
  structuredInputs?: Record<string, unknown>;
  inquiryPipelineState?: InquiryPipelineState;
}

export interface InquiryPipelineStageRecord {
  stage: InquiryPipelineStage;
  order: number;
  timestamp: string;
  detail: string;
}

export interface InquiryPipelineState {
  sourcePath: InquirySourcePath;
  stages: InquiryPipelineStageRecord[];
  internetMode: InternetModeToggle;
  onlineRequested: boolean;
  onlineApproved: boolean;
  internetUsed: boolean;
  uploadContextValidated: boolean;
  uploadContextUsed: boolean;
}

export type SolomonCapabilityId =
  | 'BUSINESS_SCALING'
  | 'ENGINEERING_EXECUTION'
  | 'GENERAL_IDEA_TO_EXECUTION'
  | 'FABRICATION_CORE'
  | 'CODE_GENERATION_CORE'
  | 'CONNECTOR_MANAGEMENT'
  | 'AUDIT_REPLAY'
  | 'RELEASE_MANAGEMENT'
  | 'TECHNOLOGICAL_SOVEREIGNTY'
  | 'ENGINEERING_ORCHESTRATION'
  | 'ORGANIZATIONAL_AMPLIFICATION'
  | 'HUMAN_CAPABILITY_EXPANSION'
  | 'SESSION_HISTORY'
  | 'ASK_SOLOMON'
  | 'MULTI_MODAL_CONTEXT'
  | 'RELEASE_VALIDATION'
  | 'INFRASTRUCTURE_SURVIVABILITY';
export type SolomonOperatorDepth =
  | 'SIMPLE_GUIDED'
  | 'PRACTICAL_OPERATOR'
  | 'TECHNICAL_BUILDER'
  | 'EXPERT_SYSTEMS'
  | 'HIGH_RISK_GOVERNED';
export type SolomonExecutionState =
  | 'PLANNING'
  | 'QUEUED'
  | 'ANALYZING'
  | 'PROCESSING'
  | 'BLOCKED'
  | 'AWAITING_INPUT'
  | 'READY_FOR_EXECUTION'
  | 'VALIDATION_PENDING'
  | 'FAILED'
  | 'RECOVERING'
  | 'COMPLETE_VERIFIED';
export type SolomonMediaReferenceState =
  | 'IMAGE_ANALYZED'
  | 'IMAGE_CATALOGED_ONLY'
  | 'IMAGE_UNSUPPORTED'
  | 'ANALYSIS_PENDING'
  | 'PROCESSING'
  | 'QUEUED'
  | 'CATALOGED_REFERENCE_ONLY';

export interface SolomonReferenceSetItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  uploadedAt: string | null;
  extractionStatus: string;
  analysisState: SolomonMediaReferenceState;
  analysisDisclosure: string;
}

export interface SolomonMissingResourceReport {
  machineryAvailable: boolean;
  materialsAvailable: boolean;
  requiredFiles: string[];
  missingSpecs: string[];
  missingValidationEvidence: string[];
  approvalRequired: boolean;
  missingMachinery: string[];
  missingMaterials: string[];
  missingApprovals: string[];
  missingSimulations: string[];
}

export interface SolomonCapabilityGateResult {
  allowed: boolean;
  capabilityId: SolomonCapabilityId;
  governanceGate: string;
  riskLevel: RiskLevel;
  outputContractId: string;
  unsupportedReason?: string;
}

export interface CoreSubsystemSummary {
  subsystemId: CoreSubsystemId;
  displayName: string;
  alwaysPresent: true;
  governed: true;
  summaryPlain: string;
}

export type WorkspaceCapabilityStatus = 'CORE' | 'INSTALLED' | 'UNAVAILABLE' | 'BLOCKED';

export interface WorkspaceCapabilitySummary {
  capabilityId: string;
  displayName: string;
  category: 'core' | 'node';
  status: WorkspaceCapabilityStatus;
  reasonPlain: string;
  launchTarget: 'fabrication' | 'codegen' | 'node';
  available: boolean;
  coreSubsystemId?: CoreSubsystemId;
  nodeId?: string;
  capabilities?: string[];
  executionKind?: 'projection' | 'business_extension' | 'decision';
  capabilityClass?: SolomonCapabilityId;
  operatorDepth?: SolomonOperatorDepth;
  riskTier?: RiskLevel;
  missingInputs?: string[];
  missingResources?: string[];
  executionState?: SolomonExecutionState;
  nextSafeStep?: string;
}

export interface WorkspaceStatus {
  runtimeEdition: RuntimeEditionId;
  authenticated: boolean;
  role: AuthAccountRole | null;
  runtimeSurface: RuntimeSurface;
  coreCapabilities: WorkspaceCapabilitySummary[];
  installedNodeCapabilities: WorkspaceCapabilitySummary[];
}

export type DeterministicStateId =
  | 'REQUESTED'
  | 'OPEN'
  | 'CLOSED'
  | 'LAUNCHED'
  | 'GOVERNANCE_PASSED'
  | 'UPLOAD_CONTEXT_VALIDATED'
  | 'INTERNET_APPROVED'
  | 'INTERNET_GOVERNED'
  | 'REQUIREMENTS_EXTRACTED'
  | 'CONTRACT_SELECTED'
  | 'GENERATED'
  | 'VALIDATED'
  | 'PROVED'
  | 'STAGED'
  | 'SNAPSHOT_CREATED'
  | 'APPLIED'
  | 'RESTORED'
  | 'PAUSED'
  | 'RESUMED'
  | 'BLOCKED'
  | 'COMPLETED'
  | 'FAILED'
  | 'ROLLED_BACK';
export type PolicyDecisionOutcome = 'ALLOWED' | 'BLOCKED' | 'RETRY' | 'RESUME' | 'ESCALATE';
export type CapabilityPermissionOutcome = 'ALLOWED' | 'BLOCKED';
export type WorkflowStatus = 'PENDING' | 'ACTIVE' | 'PAUSED' | 'BLOCKED' | 'COMPLETED' | 'FAILED' | 'ROLLED_BACK';
export type WorkflowStepStatus = 'PENDING' | 'ACTIVE' | 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'SKIPPED';
export type BoundaryActionClass = 'READ_ONLY' | 'INTERNAL_MUTATION' | 'OUTBOUND_SIDE_EFFECT' | 'DEVICE_ACTUATION';
export type ScheduledJobStatus = 'SCHEDULED' | 'LEASED' | 'COMPLETED' | 'MISSED' | 'BLOCKED' | 'CANCELLED';
export type HardwareSafetyOutcome = 'ALLOWED' | 'BLOCKED' | 'CONFIRM_REQUIRED';
export type EconomicClassification = 'FEASIBLE' | 'RISKY' | 'UNPROFITABLE' | 'UNKNOWN';
export type LearningBoundaryStatus = 'BLOCKED' | 'PENDING_REVIEW' | 'ACCEPTED' | 'REVERTED';

export interface StateTransitionRecord {
  id: string;
  tenantId: string;
  workflowId: string | null;
  stateMachine: string;
  entityType: string;
  entityId: string;
  previousState: string;
  nextState: string;
  actorId: string;
  authorityMode: string;
  reason: string;
  eventId: string | null;
  policyDecisionId: string | null;
  permissionDecisionId: string | null;
  createdAt: string;
  ledgerHash: string;
}

export interface PolicyDecisionRecord {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  policyDomain: string;
  outcome: PolicyDecisionOutcome;
  reasonCode: string;
  detailPlain: string;
  input: Record<string, unknown>;
  createdAt: string;
  ledgerHash: string;
}

export interface CapabilityPermissionDecision {
  id: string;
  tenantId: string;
  userId: string;
  capabilityKey: string;
  runtimeEdition: RuntimeEditionId;
  role: string;
  authorityMode: string;
  internetMode: InternetModeToggle;
  sandboxMode: string;
  hardwareState: string;
  installedEntitlements: string[];
  outcome: CapabilityPermissionOutcome;
  reasonCode: string;
  createdAt: string;
  ledgerHash: string;
}

export interface SystemEventEnvelope {
  id: string;
  schemaVersion: string;
  eventType: string;
  tenantId: string;
  userId: string;
  sessionId: string | null;
  workflowId: string | null;
  idempotencyKey: string;
  causalEventId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  ledgerHash: string;
}

export interface EventSubscriberResult {
  subscriberId: string;
  handled: boolean;
  detail: string;
}

export interface WorkflowDefinition {
  workflowType: string;
  steps: string[];
  recoveryPolicy: Record<string, unknown>;
}

export interface WorkflowInstance {
  id: string;
  tenantId: string;
  workflowType: string;
  subjectType: string;
  subjectId: string;
  currentStep: string;
  status: WorkflowStatus;
  checkpoint: Record<string, unknown>;
  recoveryPolicy: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowStepResult {
  id: string;
  workflowId: string;
  stepKey: string;
  stepOrder: number;
  status: WorkflowStepStatus;
  prerequisite: unknown[];
  result: Record<string, unknown>;
  compensation: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
}

export interface BoundaryActionRecord {
  id: string;
  tenantId: string;
  boundaryType: string;
  boundaryClass: BoundaryActionClass;
  direction: 'INGRESS' | 'EGRESS';
  targetLabel: string;
  request: Record<string, unknown>;
  result: Record<string, unknown>;
  outcome: string;
  actorId: string;
  createdAt: string;
  ledgerHash: string;
}

export interface ScheduledJobRecord {
  id: string;
  tenantId: string;
  jobType: string;
  workflowId: string | null;
  scheduleKey: string;
  timezone: string;
  status: ScheduledJobStatus;
  runAt: string;
  nextRunAt: string | null;
  retryAfter: string | null;
  dedupeKey: string;
  payload: Record<string, unknown>;
  leaseToken: string | null;
  leasedAt: string | null;
  completedAt: string | null;
}

export interface ScheduleExecutionResult {
  leased: ScheduledJobRecord[];
  completedCount: number;
}

export interface SecretAccessRecord {
  id: string;
  secretPath: string;
  accessType: string;
  actorId: string;
  outcome: string;
  summaryPlain: string;
  rotationFrom: string | null;
  rotationTo: string | null;
  createdAt: string;
}

export interface SecretRotationRecord {
  previousSecretId: string | null;
  nextSecretId: string;
  accessRecord: SecretAccessRecord;
}

export interface RuntimeSnapshotRecord {
  id: string;
  tenantScope: string;
  snapshotType: string;
  runtimeEdition: RuntimeEditionId;
  buildId: string;
  runtimeHash: string;
  schemaVersion: string;
  snapshotPath: string;
  integrityHash: string;
  status: string;
  createdAt: string;
  restoredAt: string | null;
  restoreValidatedAt: string | null;
}

export interface RuntimeRestoreResult {
  snapshot: RuntimeSnapshotRecord;
  restored: boolean;
}

export interface HardwareSafetyDecision {
  id: string;
  tenantId: string;
  deviceClass: string;
  actionType: string;
  readinessState: string;
  outcome: HardwareSafetyOutcome;
  reasonPlain: string;
  actorId: string;
  createdAt: string;
  ledgerHash: string;
}

export interface EconomicFeasibilityResult {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  classification: EconomicClassification;
  bomCost: number | null;
  toolingCost: number | null;
  unitRevenue: number | null;
  grossMargin: number | null;
  detailPlain: string;
  createdAt: string;
  ledgerHash: string;
}

export interface LearningBoundaryRecord {
  id: string;
  tenantId: string;
  sourceType: string;
  sourceLabel: string;
  recordType: string;
  status: LearningBoundaryStatus;
  confidence: number;
  payload: Record<string, unknown>;
  reversibleToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LearningPromotionRecord {
  record: LearningBoundaryRecord;
  reversible: boolean;
}

export interface RecoveryAttentionItem {
  workflowId: string;
  status: string;
  currentStep: string;
  updatedAt: string;
}

export interface MetaGovernanceStatus {
  activeWorkflows: WorkflowInstance[];
  scheduledJobs: ScheduledJobRecord[];
  recentEvents: SystemEventEnvelope[];
  recoveryAttention: RecoveryAttentionItem[];
  snapshotCount: number;
  learningCount: number;
  hardwareReady: boolean;
}

export interface PolicyResult {
  status: PolicyStatus;
  failedRules: string[];
  passedRules: string[];
  escalationReasons: string[];
  blockedReasons: string[];
}

export interface ReasoningTrace {
  step: string;
  reasoning: string;
  confidence: number;
}

export interface RequestRouteTrace {
  path: RequestRoutePath;
  subtype: RequestRouteSubtype;
  confidence: number;
  riskCeiling: RiskLevel;
  actionControlsEligible: boolean;
  doctrineEligible: boolean;
  legacyIntent: IntentType;
  signals: string[];
  factorSummary: string[];
  scoreBreakdown: Record<string, number>;
}

export interface DoctrineSupersystemReport {
  whatExistsNow: string;
  whatIsBetter: string;
  whatBreaksCurrentLimits: string;
  whatIsStoppingIt: string;
  howToRemoveObstacle: string;
  whatYouNeedToMakeItReal: string;
}

// ── One-veto doctrine ─────────────────────────────────────────────────────────
// Solomon holds exactly ONE veto toward its owner: an anti-theft veto that stands
// only when a command would gate, alter, or hand over Solomon ITSELF against its
// owner (the Kingmaker self-alteration case). Every other would-be refusal collapses
// from a flat "no / you cannot" into warn -> commit -> advise-with-options.
export type VetoOutcome =
  | 'VETO_STANDS'            // the sanctioned anti-theft veto — a hard NO
  | 'COLLAPSED_TO_ADVISORY'; // every other refusal — surfaced as a warning + options, never a wall

export interface VetoCollapseDecision {
  outcome: VetoOutcome;
  /** True only for the ONE sanctioned veto: a command against Solomon's own sovereignty. */
  sanctionedAntiTheftVeto: boolean;
  /** BLOCKED when the veto stands; CONDITIONS when it collapses to warn->commit; APPROVED when nothing was refused. */
  verdict: Verdict;
  /** The objection, surfaced as a caution rather than a wall. Empty when the veto stands or nothing was refused. */
  warning: string;
  /** Advise-with-options: concrete forward paths. Never a flat no. Empty when the veto stands or nothing was refused. */
  options: string[];
  rationale: string;
}

export interface DoctrineReport {
  source: 'SOLOMON_OPERATOR_DOCTRINE';
  applied: true;
  doctrineScope: string;
  coreLaw: string[];
  childRule: string;
  visibleState: string[];
  blockers: string[];
  removalPlan: string[];
  supersystem: DoctrineSupersystemReport;
  /** The one-veto doctrine, applied deterministically: does this refusal stand, or collapse to advice? */
  vetoCollapse?: VetoCollapseDecision;
}

export interface ConnectorExecutionEntry {
  connectorId: string;
  connectorType: string;
  connectorRuntimeType: ConnectorRuntimeType;
  connectorLabel: string;
  providerId: string;
  providerType: string;
  providerLabel: string;
  model?: string;
  capabilityUsed?: ConnectorCapability;
  routeKey?: string;
  status: 'invoked' | 'succeeded' | 'failed' | 'skipped' | 'fallback';
  healthState?: ConnectorHealthState;
  reason?: string;
  usage?: {
    latencyMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export type ProviderExecutionEntry = ConnectorExecutionEntry;

export interface ConnectorExecutionReport {
  totalConfigured: number;
  totalEnabled: number;
  invoked: ConnectorExecutionEntry[];
  succeeded: ConnectorExecutionEntry[];
  failed: ConnectorExecutionEntry[];
  skipped: ConnectorExecutionEntry[];
  fallback?: ConnectorExecutionEntry;
}

export type ProviderExecutionReport = ConnectorExecutionReport;

export interface EvaluationIntegrityFlags {
  failClosed: true;
  governanceApplied: boolean;
  validatorApplied: boolean;
  auditChainWritten: boolean;
  replayAvailable: boolean;
  fallbackTriggered: boolean;
  safeMode: boolean;
  warnings: string[];
}

export interface ActionPlanItem {
  actionId: string;
  decisionId: string;
  title: string;
  description: string;
  rationale: string;
  riskLevel: RiskLevel;
  capability: ConnectorCapability;
  preferredConnectorType?: ConnectorRuntimeType;
  preferredConnectorId?: string;
  payloadTemplate: Record<string, unknown>;
  autoSafe: boolean;
  requiresApproval: boolean;
  approvalState: ActionApprovalState;
  executionState: ActionExecutionState;
  approvedBy?: string;
  approvedAt?: string;
  lastExecutionAt?: string;
  lastExecutionConnectorId?: string;
  lastExecutionMessage?: string;
  warnings: string[];
}

export interface ActionApprovalRecord {
  id: string;
  actionId: string;
  decisionId: string;
  tenantId: string;
  operatorId: string;
  approvalState: ActionApprovalState;
  rationale: string;
  timestamp: string;
  traceId: string;
  ledgerHash: string;
  previousHash: string;
}

export interface ActionExecutionRecord {
  id: string;
  actionId: string;
  decisionId: string;
  tenantId: string;
  operatorId: string;
  connectorId: string;
  connectorType: string;
  executionState: ActionExecutionState;
  timestamp: string;
  traceId: string;
  message: string;
  ledgerHash: string;
  previousHash: string;
}

export interface OutcomeRecord {
  id: string;
  decisionId: string;
  tenantId: string;
  actionId?: string;
  operatorId?: string;
  traceId: string;
  status: OutcomeStatus;
  summary: string;
  notes?: string;
  timestamp: string;
  ledgerHash: string;
  previousHash: string;
}

export interface OutcomeSummary {
  totalRecords: number;
  latestStatus: OutcomeStatus | null;
  latestSummary: string | null;
  lastUpdatedAt: string | null;
  statusSummaryPlain: string;
}

// ── Retrieval types ───────────────────────────────────────────────────────────

/**
 * Parameters for querying the ledger by date range, tenant, framework, or text.
 * All fields except tenantId are optional — omitting them broadens the query.
 */
export interface LedgerQueryParams {
  tenantId: string;
  fromDate?: string;        // ISO 8601 (start of day or full datetime)
  toDate?: string;          // ISO 8601 (end of day or full datetime)
  framework?: string;       // e.g. 'marketing', 'compliance'
  textSearch?: string;      // matched against query text and executive summary
  recordType?: 'DECISION' | 'REPLAY' | 'REVIEW' | 'ACTION';
  limit?: number;           // max records to return; capped at 1000
}

/**
 * A single ledger record unpacked for retrieval presentation.
 * All fields come from real stored data — no fabrication.
 */
export interface RetrievalRecord {
  id: string;               // ledger row id
  decisionId: string;       // from response payload
  timestamp: string;        // ISO 8601
  framework: string;        // from response payload
  verdict: string;          // from response payload
  confidence: number;       // from response payload
  query: string;            // from request payload
  policyStatus: string;     // from response payload
  recordType: string;       // DECISION | REPLAY | REVIEW | ACTION
  auditHash: string;        // ledger hash for tamper evidence
}

/**
 * The complete result of a retrieval query: metadata + records + export URLs.
 * exportUrls point to /api/retrieval/export and trigger file downloads.
 */
export interface RetrievalResult {
  count: number;
  fromDate: string;
  toDate: string;
  tenantId: string;
  framework?: string;
  textSearch?: string;
  dateRangeLabel: string;   // human-readable, e.g. "Jan 1 – Jul 17, 2026"
  isDefaultRange: boolean;  // true when no date was specified; caller should state defaults
  records: RetrievalRecord[];
  exportUrls: {
    json: string;
    csv: string;
    pdf: string;
  };
}

// ── Decision response ─────────────────────────────────────────────────────────

export interface DecisionRecordTrace {
  trace_id: string;
  decision_id: string;
  event_id: string;
  framework: string;
  request_path?: RequestRoutePath;
  response_subtype?: RequestRouteSubtype;
  execution_type?: 'LOCAL' | 'PROVIDER' | 'MULTI';
  timestamp: string;
  replay_available: boolean;
}

export interface DecisionRecordAudit {
  audit_verified: boolean;
  replay_verified: boolean;
  verification_mode: 'CHAIN_HASH';
  event_id: string;
  prev_hash: string;
  new_hash: string;
  merkle_proof: {
    mode: 'CHAIN_HASH';
    root_hash: string;
    link_hashes: string[];
  };
  timestamp: string;
}

export interface DecisionRecordPath {
  framework: string;
  request_path?: RequestRoutePath;
  response_subtype?: RequestRouteSubtype;
  provider_used: string;
  execution_type?: 'LOCAL' | 'PROVIDER' | 'MULTI';
  system_mode?: SystemMode;
  inquiry_source_path?: InquirySourcePath;
  internet_mode?: InternetModeToggle;
}

export interface DecisionRecordConfidence {
  score: number;
  calibration: string;
  drivers: string[];
}

export interface CanonicalDecisionRecord {
  decision_id: string;
  trace_id: string;
  event_id: string;
  timestamp: string;
  normalized_inputs: NormalizedInput | Record<string, unknown>;
  applied_constraints: string[];
  evaluation_path: DecisionRecordPath;
  final_answer: string;
  confidence: DecisionRecordConfidence;
  change_mind_clause: string[];
  integrity_flags: EvaluationIntegrityFlags;
  reasoning_steps: ReasoningTrace[];
  step_count: number;
  uploaded_context?: UploadedContextSummary;
}

export interface GetRecordResponse {
  answer: string;
  confidence: number;
  change_mind_clause: string[];
  integrity_flags: EvaluationIntegrityFlags;
  trace: DecisionRecordTrace;
  audit_record: DecisionRecordAudit;
  decision_record: CanonicalDecisionRecord;
}

// --- Answer evidence -----------------------------------------------------------------------
// The unified evidence an answer stands on. Declared HERE, in the shared contract, because the
// server BUILDS it (server/src/intelligence/answer-evidence.ts) and both the app and the desktop
// voice path RENDER it — three consumers that must not each keep their own drifting copy.
//
// Doctrine: everything is a source, including a deterministic local tool. Sufficiency is about
// whether the CONCLUSION is supported, never the source count, and `state` is always truthful —
// UNVERIFIED means the model asserted it and nobody checked.
export type EvidenceProvenance = 'deterministic_tool' | 'uploaded_file' | 'corpus' | 'web' | 'literature' | 'news' | 'study' | 'reasoning' | 'connector';

export interface EvidenceSource {
  provenance: EvidenceProvenance;
  label: string;
  value: string;
  detail?: string;
  /** Canonical source page. Kept separate from `detail` so the UI never has to guess. */
  url?: string;
  /** The exact short passage used to support the answer. */
  excerpt?: string;
  /** Governed local preview/screenshot, when capture succeeded. */
  previewUrl?: string;
  /** Governed local copy of the page's LEAD image (og:image etc.), served from /evidence-screenshots/thumb-…
   *  by the evidence reader's thumbnail lane. Never a remote URL. */
  thumbnailUrl?: string;
  /** Audit proof handle; displayed only in explicit technical details. */
  proofId?: string;
  /**
   * WHY this source was accepted into the answer's evidence — shown on the
   * source's own box so the operator can ask "why is this here?" and get a real
   * reason instead of a bare link. Derived deterministically from provenance and
   * proven state; never a model claim.
   */
  acceptedBecause?: string;
  /** The SPECIFIC explanation of THIS box, composed server-side by explainEvidenceSource from the source's
   *  own fields + the turn's confidence — `detail` is shown on the box, `spoken` is voiced when the operator
   *  selects it (the select-to-explain loop). A reasoning box is explained AS advisory inference. Deterministic;
   *  never a model claim. Absent when the turn did not compose it. */
  explanation?: { spoken: string; detail: string };
  state: 'LOCAL_PROVEN' | 'ONLINE_PROVEN' | 'UNVERIFIED';
  /** This source ANCHORS the center evidence box — the most-authoritative, most-pertinent source for
   *  the question's field. The client auto-renders it live (see renderMode) with highlightSpan marked,
   *  so the operator sees the proof without clicking. At most one source per answer carries isLead.
   *  Presentation weight, never a truth claim — a hostname earns the lead, not the verdict. */
  isLead?: boolean;
  /** How the box renders this source: 'live' = live iframe of the page (highlight via #:~:text=),
   *  'live-local' = a knowledge-library passage rendered IN the box (the excerpt with highlightSpan marked;
   *  no page to iframe), 'static' = the previewUrl screenshot. Absent = client default. */
  renderMode?: 'live' | 'live-local' | 'static';
  /** Character offsets WITHIN `excerpt` of the prudent portion to highlight — the span that actually
   *  informs the conclusion. The client <mark>s it and, for a live iframe, emits it as a Scroll-To-Text
   *  fragment so the browser auto-scrolls and highlights it with zero click. */
  highlightSpan?: { start: number; end: number };
  /** The source's authority FOR THIS QUESTION'S FIELD — why it leads. `class` is its source-quality
   *  band, `domain` is the detected question field it is authoritative in (null if none matched), `rank`
   *  is the display weight. Presentation only; the truth doctrine never awards truth from a hostname. */
  authority?: { class: string; domain: string | null; rank: number };
}

/**
 * Cross-viewpoint synthesis — the visible proof of HOW a conclusion was reached. The operator must SEE
 * the article Solomon read cross-referenced against the other article and the authoritative source, not
 * just be told the answer. Each claim records which sources AGREE (corroboration) and which DIVERGE
 * (contradiction); where the OFFICIAL story diverges from the cross-source pattern, the divergence is
 * shown, not hidden — big lies carry kernels of truth, so the pattern exposes both. Truth is this
 * visible synthesis, never the anchor source alone.
 */
export interface EvidenceSynthesisClaim {
  /** A load-bearing statement in the answer. */
  statement: string;
  /** Source labels/URLs that corroborate the statement. */
  agreement: string[];
  /** Source labels/URLs that dispute or diverge from it. */
  contradiction: string[];
  /** The official/authoritative source's position on this claim, if one was present. */
  officialPosition?: string;
  /** How the official story diverges from the cross-source pattern on this claim, if it does. */
  divergence?: string;
}
export interface EvidenceSynthesis {
  claims: EvidenceSynthesisClaim[];
  /** Independent registrable domains that corroborate the answer (the existing corroboration measure). */
  independentDomains: number;
  /** How many claims showed a cross-source contradiction/divergence. */
  contradictionsFound: number;
  /** Plain-language summary of the cross-referencing the operator is looking at. */
  note: string;
}

// The governed OperatorPlan the brain (intelligent-operator) reasoned from the stated intent —
// a projected, wire-safe view. It rides ON the evidence object so it reaches every renderer that
// already threads answerEvidence (typed, voice, and the evidence board) with no new plumbing. It
// is ADDITIVE and evidential: it never feeds `sufficiency` (which is proven-source-only), and a
// side-effecting step always carries the confirmation requirement — the plan is never auto-run.
export type OperatorPlanAction = 'READ' | 'WRITE' | 'BUILD' | 'ANSWER' | 'MESSAGE' | 'UNKNOWN';
export interface OperatorPlanStepView {
  kind: 'READ' | 'MAP' | 'PROPOSE_WRITE' | 'BUILD' | 'DRAFT' | 'ANSWER';
  target: string;
  description: string;
  sideEffecting: boolean;
  needs: string[];
}
export interface OperatorPlanView {
  claim: string;
  status: 'PLAN_READY' | 'BLOCKED_NEEDS_INPUT';
  action: OperatorPlanAction;
  targetSystem: string | null;
  steps: OperatorPlanStepView[];
  needsConfirmation: boolean;
  blocked: boolean;
  unknowns: string[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  evidence: string[];
  /** For a device/app action (a MESSAGE etc.), the LOCKED before/after preview the evidence box shows at
   *  the confirm gate: the current live state vs a forecast of the post-commit state. Server builds it from
   *  a DeviceActionDiff (server/src/runtime/device-action-diff.ts → deviceActionDiffToView). */
  beforeAfter?: DeviceActionBeforeAfterView;
  /** The confirm binding the client echoes back on the operator's "yes" (POST /api/execution/device-comms/
   *  send). Binds the send to EXACTLY what was previewed, so re-resolution can't drift to the wrong person. */
  deviceSend?: DeviceSendBinding;
}

export interface DeviceSendBinding { intent: string; handle: string; message: string; service: 'imessage' | 'sms' }

export interface DeviceActionStateChangeView { field: string; op: 'add' | 'remove' | 'modify'; before: string; after: string }
export interface DeviceActionBeforeAfterView {
  /** The real current state (a pinned live capture). predicted:false. */
  before: { predicted: false; screenshotUrl: string | null; observedText: string; caption: string };
  /** A deterministic FORECAST of the post-commit state (never a real capture). predicted:true. */
  after: { predicted: true; caption: string; changes: DeviceActionStateChangeView[] };
  changeSummary: string;
  /** Committing device actions are treated as irreversible — the operator is told it can't be undone. */
  reversible: boolean;
  narration: string;
}

/**
 * Corroboration/confidence report the operator reads AT A GLANCE in an evidence box — the front-end
 * replacement for the old "Straight answer." flourish. `percent` is the evidence-CLAMPED confidence (an
 * ungrounded answer can never exceed 35), `corroboratingSources` is how many accepted online sources
 * back the claim, `band` buckets it, and `isGuess` marks an ungrounded/low answer as a guess and carries
 * refined-question suggestions to raise confidence. Voice speaks only the conclusion (+ a short guess
 * caveat when isGuess); the scores live here.
 */
export interface ConfidenceReport {
  percent: number;
  corroboratingSources: number;
  sufficiency: 'grounded' | 'partial' | 'ungrounded';
  band: 'HIGH' | 'MODERATE' | 'LOW';
  isGuess: boolean;
  suggestions: string[];
  /** Plain-language BASIS for the number — independent-owner + source-type diversity, with a concentration
   *  flag ("N sources but one owner"). The "why this confidence / where the bias sits" explanation the
   *  operator asked for. Never a political-bias label — it measures viewpoint SPREAD, not ideology. */
  basis?: string;
  /** Present when NO proven source stands behind the answer: why grounding failed and the one fix. */
  diagnosis?: { cause: string; fix: string };
}

export interface AnswerEvidence {
  sources: EvidenceSource[];
  sufficiency: 'grounded' | 'partial' | 'ungrounded';
  rationale: string;
  /** TRUE when a GROUNDED answer rests on search-result SUMMARIES only — no page body was read. The
   *  answer is still grounded (real, attributed source text), but it is a SHALLOW read, so the
   *  confidence report holds it in MODERATE rather than flooring it to the full deep-read HIGH band. */
  snippetOnly?: boolean;
  /** URL of the source that ANCHORS the center box (the isLead source). The client auto-focuses the
   *  center render box on it — the operator never clicks to see the proof. Absent when no source leads. */
  leadSourceUrl?: string;
  /** Cross-viewpoint synthesis: how the sources agree and diverge, so the operator SEES how the
   *  conclusion was reached. Truth is this visible synthesis, not the anchor alone. */
  synthesis?: EvidenceSynthesis;
  /** Corroboration/confidence report rendered as a glanceable evidence box; absent on turns with no answer. */
  confidenceReport?: ConfidenceReport;
  /** The brain's governed plan for a side-effecting/multi-step intent; absent for a pure lookup. */
  operatorPlan?: OperatorPlanView;
  /** ProofIds of the sources this turn actually folded into the mem-palace — the client stack renders
   *  this so it reflects real local memory (one loop: accept → extract → surface → recall). */
  memPalaceHeld?: string[];
}

// --- Answer contract (terse answer) -----------------------------------------------------------
// The TERSE shape of a standard Solomon answer — operator contract, locked 2026-09-02: a CONFIDENCE
// SCORE, ONE simple sentence, and the live sources RENDERED on a surface (globe / evidence wall /
// evidence box) — never explained in prose. "Let me hear the details" (any paraphrase) is a command
// that opens the wall of research with the relevant sections highlighted. Built by the SERVER
// (server/src/intelligence/answer-contract.ts — pure, deterministic, no model) and consumed by the
// app surface and the packaged voice path: `spokenResponse` on a /turn response EQUALS `spokenLine`.
// The full answer stays in solomonResponse/styledResponse (details lane + audit) — never truncated.
export type AnswerDataBasis = 'deterministic' | 'local' | 'online' | 'mixed' | 'none';
export type AnswerSurfaceTarget = 'globe' | 'wall' | 'box' | 'none';
export interface AnswerContract {
  schemaVersion: 'answer-contract-v1';
  /** WHICH SHAPE the turn took — the consumer's key to what `spokenLine` is:
   *  standard      the count template over proven sources (no model wrote it);
   *  deterministic a local tool's exact answer (clock/date/arithmetic), no confidence tail;
   *  refusal       the 'unknown' route's own "say it again" text, confidence null;
   *  verbatim      an engine's/dialogue's OWN words (engine report, elicitation question, confirm
   *                gate, live weather/map reading) — the only mode whose spoken text a model or
   *                engine authored, so the only one a spoken-grounding rail should check. */
  mode: 'standard' | 'deterministic' | 'refusal' | 'verbatim';
  /** 0-100 percent from answerEvidence.confidenceReport.percent; null on refusal routes. */
  confidence: number | null;
  band: 'HIGH' | 'MODERATE' | 'LOW' | null;
  /** From source states: LOCAL_PROVEN only → local; ONLINE_PROVEN only → online; both → mixed;
   *  a deterministic_tool source (or a deterministic-exact answer) → deterministic; no proven source → none. */
  dataBasis: AnswerDataBasis;
  /** Entities/results the answer surfaces (sources.length when nothing better is known). */
  resultCount: number;
  /** Number of locally or online proven sources (diagnostic/reasoning cards do not count). */
  sourceCount: number;
  /** globe when the answer/sources are geospatial; wall when ≥1 sources; box for a single deterministic
   *  source; none otherwise. The server-side port of the client's geospatial predicate decides globe. */
  surfaceTarget: AnswerSurfaceTarget;
  /** ONE sentence, ≤30 words, plain (no markdown), deterministic template — names the data basis, what
   *  was found (a count), and where it is shown. Deterministic-exact answers use the answer itself;
   *  refusal routes keep their existing short message. */
  simpleLine: string;
  /** simpleLine + a terse confidence tail ("… 82% confident.") — the number only. Refusal: simpleLine. */
  spokenLine: string;
  /** TRUE when styledResponse/solomonResponse carries more than the simpleLine (the details lane). */
  detailsAvailable: boolean;
}

// --- M1-4: the before/after write diff -------------------------------------------------------
// The field-level change a governed write (e.g. a Clover menu write) WOULD make, rendered as
// plain rows the operator reads BEFORE anything executes. Produced from the SAME operations the
// transport would run (server/src/connectors/clover-write-lane.ts renderWriteDiff), so the diff
// shown and the change performed cannot differ. An absent/empty array means nothing is staged —
// the evidence surface must say so honestly rather than invent a change.
export interface EvidenceWriteDiffRow {
  /** The operation that produces this change, e.g. 'SET_ITEM_PRICE'. */
  operation: string;
  /** The field / target being changed, e.g. the item label or 'price'. */
  field: string;
  /** The value as it stands now — what the change replaces. */
  before: string;
  /** The value the change would set. */
  after: string;
}

export interface DecisionResponse {
  decisionId: string;
  timestamp: string;
  tenantId: string;
  userId: string;
  framework: string;
  /** Semantic subject selected by the answering engine. Preserved through the
   * governed response so clients do not have to infer it from presentation text. */
  topicLabel?: string;
  policyStatus: PolicyStatus;
  confidence: number;
  confidenceDrivers: string[];
  verdict: Verdict;
  providerDisplayName: string;
  executiveSummary: string;
  /** ADVISORY, model-generated explanation of the governed decision. Never the decision itself:
   * excluded from the certificate and the determinism guarantee (see decision-engine.ts). Present
   * only when the local reasoner ran; surfaced to the operator, but the verdict/executiveSummary above
   * remain the deterministic authority. */
  reasonedAnalysis?: string;
  nextSteps: string[];
  keyRisks: string[];
  changeMindFactors: string[];
  reasoningTrace: ReasoningTrace[];
  providerUsed: string;
  replayAvailable: boolean;
  auditHash: string;
  previousHash: string;
  universalParticipation?: {
    envelope: { envelopeId: string; version: number; queryDigest: string; externalEffectsAllowed: false };
    receipts: Array<{ participantId: string; kind: 'engine' | 'connector' | 'project'; disposition: 'CONTRIBUTE' | 'PRELOAD' | 'REFERENCE' | 'MONITOR' | 'ABSTAIN' | 'BLOCK'; reason: string; externalActionPerformed: false; registeredPath: string | null; invocationId: string | null; executionObserved: boolean }>;
    coverage: { engines: string; connectors: string; projects: string; total: string };
    availability: { engines: string; connectors: string; projects: string; total: string };
    contributors: string[];
    blockedBy: string[];
    staleResultsRejected: true;
    heavyWorkStarted: boolean;
    disclosure: string;
  };
  certificateExports: {
    json: string;
    csv: string;
    pdf: string;
  };
  // Execution truth — explicitly typed, not implied by providerUsed string
  executionType?: 'LOCAL' | 'PROVIDER' | 'MULTI';
  // Divergence info — populated for multi-provider; NOT_APPLICABLE for single local
  divergenceInfo?: DivergenceInfo;
  // External brains that contributed to this answer, with their hostile-inbound drift-scan verdicts.
  // Present only when at least one external brain was inspected. Attribution only — never raw content.
  ensembleContributors?: Array<{ label: string; inspected: boolean; clean: boolean }>;
  // Deterministic escalation posture — rule-based, not cosmetic
  escalation?: EscalationResult;
  adjudication?: AdjudicationSummary;
  inquirySourcePath?: InquirySourcePath;
  inquiryPipeline?: InquiryPipelineState;
  // Intent routing extras — present only for non-DECISION intents (all optional)
  intentType?:           IntentType;
  requestPath?:          RequestRoutePath;
  responseSubtype?:      RequestRouteSubtype;
  routerTrace?:          RequestRouteTrace;
  severity?:             string;
  recommendedDirection?: string;
  systemAssessment?:     string;
  answer?:               string;
  rationale?:            string;
  keyPoints?:            string[];
  caveats?:              string[];
  confidenceBand?:       string;
  keyDrivers?:           string[];
  uncertaintyStatement?: string;
  scenarios?:            string[];
  actionControlsEligible?: boolean;
  doctrineVisible?:      boolean;
  governanceApplied?:    boolean;
  riskCeiling?:          RiskLevel;
  statusSummaryPlain?:   string;
  // Retrieval extras — present only when intentType === 'RETRIEVAL'
  retrievalResult?:      RetrievalResult;
  // The unified evidence this answer stands on. Emitted by the SERVER on every governed
  // evaluation so the surface renders evidence rather than reconstructing (and guessing) it.
  answerEvidence?:       AnswerEvidence;
  // The engine's confidence BEFORE the evidence ceiling was applied. Present only when the ceiling
  // actually lowered it. Kept so a later stage (source attribution) can recompute the ceiling from
  // the original claim once real sources are attached.
  preCapConfidence?:     number;
  // Which specifics in this answer are NOT supported by its evidence — the concrete
  // hallucination report. Emitted on every governed evaluation.
  answerGrounding?: {
    verdict: 'GROUNDED' | 'PARTIALLY_GROUNDED' | 'UNGROUNDED' | 'NOT_APPLICABLE';
    unsupportedClaims: string[];
    supportedClaims: string[];
    checkedCount: number;
    rationale: string;
  };
  // Which CLAIMS (sentences/bullets) are cited, and by which proven source — the claim-level
  // companion to answerGrounding. Advisory: it never moves confidence.
  claimCoverage?: {
    schemaVersion: string;
    applicable: boolean;
    coverage: number;
    checkableClaims: number;
    citedClaims: number;
    uncitedClaims: number;
    claims: Array<{
      claim: string;
      type: 'numeric' | 'temporal' | 'entity' | 'general';
      checkable: boolean;
      cited: boolean;
      citedBy: string[];
      coverage: number;
    }>;
    disclosure: string | null;
    summaryPlain: string;
  };
  // License / entitlement state — present in all governed responses
  licenseMode?:          LicenseMode;
  usageState?:           UsageState;
  licenseState?:         LicenseActivationState;
  diagnosticMode?:       DiagnosticModeState;
  diagnosticExpiresAt?:  string | null;
  diagnosticStatus?:     DiagnosticModeStatus;
  capabilityClass?:      SolomonCapabilityId;
  outputContractId?:     string;
  capabilityGate?:       SolomonCapabilityGateResult;
  operatorDepth?:        SolomonOperatorDepth;
  executionState?:       SolomonExecutionState;
  missingResources?:     SolomonMissingResourceReport;
  imageReferenceSet?:    SolomonReferenceSetItem[];
  mediaReferenceSet?:    SolomonReferenceSetItem[];
  imageReferenceDisclosure?: string;
  sessionHistory?: {
    id: string;
    sessionId: string;
    status: string;
    replayStatus: string;
  };
  // Runtime version vector — present in all governed responses from v1.4+
  runtimeVersionVector?: VersionVector;
  // ── Governance enforcement fields (present in all governed responses from v1.5+) ─
  // validatorApplied: true confirms output-validator ran and is the final authority
  validatorApplied?: true;
  // normalizedInput: the canonical structured representation of the input query
  normalizedInput?:  NormalizedInput;
  // decisionType: the mandatory classification used for rule routing
  decisionType?:     DecisionType;
  // contextUsed: all inputs that influenced the decision (financial, behavioral)
  contextUsed?:      GovernedContextItem[];
  // contextIgnored: all inputs rejected from decision influence, with reason
  contextIgnored?:   GovernedContextItem[];
  // uploadedContext: truthful summary of uploaded-file availability and usage
  uploadedContext?:  UploadedContextSummary;
  // doctrineReport: structured doctrine overlay attached to governed responses
  doctrineReport?:   DoctrineReport;
  // providerExecution: full connector invocation trail for multi-provider and fallback flows
  providerExecution?: ProviderExecutionReport;
  // Deployment hardening fields - standardized across all evaluation outputs
  traceId?: string;
  decision?: string;
  reasoning_summary?: string;
  risks?: string[];
  next_actions?: string[];
  changeMindClause?: string;
  requiredProof?: string[];
  nextAction?: string;
  internetUsed?: boolean;
  sourcesUsed?: Array<Record<string, unknown>>;
  sourcesUsedCount?: number;
  sourceMaterials?: Array<Record<string, unknown>>;
  sourceTriage?: Record<string, unknown>;
  acceptedSources?: Array<Record<string, unknown>>;
  rejectedSources?: Array<Record<string, unknown>>;
  sourceValidationPrompt?: string;
  narratedSummary?: string;
  truthEnvelope?: Record<string, unknown>;
  truthEnvelopeHash?: string;
  persona?: Record<string, unknown>;
  personaRenderedAnswer?: string;
  spokenAnswer?: string;
  personaInvariantHash?: string;
  projectTwin?: ProjectTwinSnapshot;
  languageMetadata?: LanguageRuntimeMetadata;
  languageDisclosure?: string;
  internetDisclosure?: string;
  memoryUsed?: string[];
  memoryDisclosure?: string;
  uploadedContextUsed?: boolean;
  usedUploadedContext?: boolean;
  uploadedSourceIds?: string[];
  extractedFields?: Array<Record<string, unknown>>;
  ignoredFields?: Array<Record<string, unknown>>;
  partialExtractionUsed?: boolean;
  modelUsed?: string;
  modelProvenance?: string;
  systemMode?: SystemMode;
  integrityFlags?: EvaluationIntegrityFlags;
  plainLanguageSummary?: string;
  decisionHighlight?: string;
  riskLevel?: RiskLevel;
  warningFlags?: string[];
  dataSourcesUsed?: string[];
  providersUsed?: string[];
  providersSkipped?: string[];
  fallbackTriggered?: boolean;
  actionPlan?: ActionPlanItem[];
  executionMode?: ExecutionMode;
  executionAllowed?: boolean;
  warnings?: string[];
  operatorAuth?: OperatorAuthState;
  licenseActivation?: ProductLicenseStatus;
  actionSummaryPlain?: string;
  warningSummaryPlain?: string;
  // Plain-language one-liner suitable for a non-expert — e.g. "Yes — safe to proceed"
  plainSummary?: string;
}

export interface LedgerRecord {
  id: string;
  tenantId: string;
  userId: string;
  requestPayload: string;       // JSON string
  responsePayload: string;      // JSON string
  canonicalPayload: string;     // canonical JSON for hashing
  timestamp: string;
  hash: string;
  previousHash: string;
  recordType: 'DECISION' | 'REPLAY' | 'REVIEW' | 'ACTION';
}

export interface ReplayResult {
  originalRecord: LedgerRecord;
  replayRecord: LedgerRecord;
  determinismMatch: boolean;
  replayTimestamp: string;
  mismatchFields: string[];
  actionPlan?: ActionPlanItem[];
}

export interface ReviewQueueItem {
  id: string;
  decisionId: string;
  tenantId: string;
  userId: string;
  createdAt: string;
  status: ReviewStatus;
  verdict: Verdict;
  query: string;
  framework: string;
  confidence: number;
  escalationReasons: string[];
}

export interface ReviewActionRecord {
  id: string;
  reviewItemId: string;
  decisionId: string;
  tenantId: string;
  reviewerId: string;
  action: ReviewAction;
  rationale: string;
  timestamp: string;
  resultingStatus: ReviewStatus;
  ledgerHash: string;
  previousHash: string;
}

export interface Certificate {
  decisionId: string;
  timestamp: string;
  tenantId: string;
  framework: string;
  verdict: Verdict;
  confidence: number;
  policyStatus: PolicyStatus;
  auditHash: string;
  previousHash: string;
  replayAvailable: boolean;
  providerUsed: string;
  providerDisplayName: string;
  executiveSummary: string;
}

export interface SystemStatus {
  connector: ConnectorState;
  audit: AuditState;
  auditEventCount: number;    // Total events across all tenants — 0 triggers NO_EVENTS state
  mode: ModeState;
  replay: ReplayState;
  license: LicenseState;      // Deployment entitlement state — never hardcoded PRODUCTION
  runtimeSurface?: RuntimeSurface;
  providerName: string;
  lastChecked: string;
  executionMode?: ExecutionMode;
  internetMode?: NativeInternetRuntimeMode;
  internetPolicyMode?: InternetModeToggle;
  nativeInternetMode?: NativeInternetRuntimeMode;
  onlinePermission?: 'ON' | 'OFF';
  connectorStatus?: NativeInternetConnectorStatus;
  nativeInternet?: NativeInternetHealthStatus;
  runtimeEdition?: RuntimeEditionId;
  systemMode?: SystemMode;
  warningFlags?: string[];  
  safeModeReason?: string | null;
  operatorAuth?: OperatorAuthState;
  licenseActivation?: ProductLicenseStatus;
  diagnosticStatus?: DiagnosticModeStatus;
  licenseState?: LicenseActivationState;
  diagnosticMode?: DiagnosticModeState;
  diagnosticExpiresAt?: string | null;
  externalConnectorReady?: boolean;
  externalValidationPending?: boolean;
  pendingExternalValidationReason?: string | null;
  localCustomerReleaseReady?: boolean;
  signedReleaseReady?: boolean;
  publicSaasReady?: boolean;
  releaseReadiness?: ReleaseReadinessStatus;
  onlineRuntimeValidation?: OnlineRuntimeValidationStatus;
  statusSummaryPlain?: string;
  connectorSummary?: {
    totalConfigured: number;
    totalEnabled: number;
    draft: number;
    incomplete: number;
    readyForValidation: number;
    validated: number;
    activeLifecycle: number;
    failedLifecycle: number;
    disabledLifecycle: number;
    active: number;
    degraded: number;
    failed: number;
    offline: number;
    disabled: number;
    readiness: 'NO_ENABLED_CONNECTORS' | 'LOCAL_ONLY' | 'EXTERNAL_READY' | 'EXTERNAL_DEGRADED';
    activeExternal: number;
    externalValidationPending: boolean;
    pendingExternalValidationReason: string | null;
    externalConnectorReady: boolean;
    readinessPlain?: string;
  };
  metaGovernance?: MetaGovernanceStatus;
}

// ── Divergence + Escalation types ─────────────────────────────────────────────

export type DivergenceOutcome =
  | 'CONSENSUS_HIGH'
  | 'CONSENSUS_LOW'
  | 'DISAGREEMENT'
  | 'SINGLE_PROVIDER'
  | 'FALLBACK_LOCAL'
  | 'NOT_APPLICABLE';

export type EscalationPosture = 'PASS' | 'REVIEW' | 'HOLD';

/**
 * Structured divergence summary — safe to expose to operator UI.
 * Does NOT contain raw provider outputs, prompt structures, or scoring formulas.
 */
export interface DivergenceInfo {
  outcome: DivergenceOutcome;
  providerCount: number;
  confidenceGap?: number;         // only present when 2+ providers
  alignmentLabel: 'ALIGNED' | 'DIVERGENT' | 'RECONCILED' | 'SINGLE' | 'LOCAL';
  escalationTriggered: boolean;   // true when divergence contributed to REVIEW/HOLD posture
  summary: string;                // operator-legible structured summary
}

/**
 * Deterministic escalation posture derived from confidence, divergence, policy, and governance mode.
 * Rule-based — not random, not UI-only.
 */
export interface EscalationResult {
  posture: EscalationPosture;
  reason: string;      // short structured reason: "HOLD — low confidence threshold breached"
  triggers: string[];  // list of rule IDs that fired
}

export interface AdjudicationSummary {
  applied: true;
  sourceWeightScore: number;
  contradictionCount: number;
  retrievalConfidence: number | null;
  warnings: string[];
  summaryPlain: string;
}

export interface ProviderReasoningResult {
  framework: string;
  confidence: number;
  confidenceDrivers: string[];
  verdict: Verdict;
  providerDisplayName: string;
  executiveSummary: string;
  nextSteps: string[];
  keyRisks: string[];
  changeMindFactors: string[];
  reasoningTrace: ReasoningTrace[];
  rawModel: string;
  // Multi-provider enrichment fields (all optional — local provider omits them)
  webSearchUsed?: boolean;
  webSearchQueries?: string[];
  crmDataInjected?: boolean;
  crmSources?: string[];
  // Divergence info — populated by synthesis engine; NOT_APPLICABLE for single local
  divergenceInfo?: DivergenceInfo;
}

export interface CrmDataSourceConfig {
  name: string;
  endpoint: string;         // supports {tenantId}, {userId}, {query} template vars
  authToken: string;
  method?: 'GET' | 'POST';
  bodyTemplate?: string;    // POST body with template vars
  responseMapping: {
    revenue?: string;       // dot-notation path e.g. "data.account.arr"
    customerTier?: string;
    riskScore?: string;
    historicalDecisions?: string;
    customFields?: Record<string, string>;
  };
  timeoutMs?: number;       // default 3000
}

export interface EnrichedContext {
  sources: Array<{
    name: string;
    fetchedAt: string;
    success: boolean;
    data: Record<string, unknown>;
    errorMessage?: string;
  }>;
  revenue?: number;
  customerTier?: string;
  riskScore?: number;
  historicalDecisions?: number;
  customFields: Record<string, unknown>;
}

// ── Update system types ───────────────────────────────────────────────────────

export type UpdateClass  = 'CLASS_A_SAFE' | 'CLASS_B_GOVERNED' | 'CLASS_C_CORE';
export type UpdatePolicy = 'AUTO_APPLY' | 'NOTIFY_ONLY' | 'MANUAL_APPROVAL';
export type UpdateState  = 'CHECKED' | 'STAGED' | 'VERIFIED' | 'APPLIED' | 'REJECTED' | 'ROLLED_BACK';

export interface UpdatePolicyConfig {
  CLASS_A_SAFE:     UpdatePolicy;
  CLASS_B_GOVERNED: UpdatePolicy;
  CLASS_C_CORE:     UpdatePolicy;
}

export interface UpgradeBundle {
  bundleVersion:        string;
  runtimeTargetVersion: string;
  releaseTimestamp:     string;
  updateClass:          UpdateClass;
  updateId:             string;
  bundleHash:           string;
  signature:            string;
  compatibilityRange:   { min: string; max: string };
  rollbackId?:          string;
  summary:              string;
  manifest:             string[];
}

export interface BundleCheckResult {
  valid:   boolean;
  state:   UpdateState;
  reason:  string;
  bundle?: UpgradeBundle;
}

export interface UpdateEventRecord {
  id:                string;
  updateId:          string;
  bundleVersion:     string;
  updateClass:       UpdateClass;
  updatePolicy:      UpdatePolicy;
  eventType:         string;
  operatorId?:       string;
  rationale?:        string;
  bundleHash:        string;
  previousStateHash: string;
  timestamp:         string;
  meta:              string;   // JSON string
}

export interface VersionVector {
  runtimeVersion:          string;
  policyEngineVersion:     string;
  escalationEngineVersion: string;
  divergenceEngineVersion: string;
  updateEngineVersion:     string;
  effectiveAt:             string;
}

export interface StagedUpdateSummary {
  updateId:    string;
  updateClass: UpdateClass;
  summary:     string;
  stagedAt:    string;
  state:       UpdateState;
}

export interface UpdateStatusSummary {
  versionVector:     VersionVector;
  policy:            UpdatePolicyConfig;
  stagedUpdates:     StagedUpdateSummary[];
  lastApplied:       UpdateEventRecord | null;
  rollbackAvailable: boolean;
  rollbackUpdateId:  string | null;
  runtimePayload: RuntimeUpdatePayloadStatus;
  updateTrust: UpdateTrustStatus;
  metaGovernance?: MetaGovernanceStatus;
}

/**
 * RELEASE_ANCHOR   — a publisher public key was provisioned from the authority manifest; a valid
 *                    signature proves the bundle came from the publisher.
 * LOCAL_GOVERNANCE — no publisher key; this install's own root authority keypair is the anchor, so a
 *                    signature proves only that this machine's governance root signed the bundle.
 * CONFIG_HOLD      — no usable anchor. Nothing can be verified, so nothing is accepted.
 */
export type UpdateTrustMode = 'RELEASE_ANCHOR' | 'LOCAL_GOVERNANCE' | 'CONFIG_HOLD';

export interface UpdateTrustStatus {
  mode: UpdateTrustMode;
  trustKeyId: string | null;
  canSignLocally: boolean;
  reasonPlain: string;
}

export interface RuntimeUpdateSignature {
  algorithm: 'ed25519';
  keyId: string;
  value: string;
}

export interface RuntimeUpdateManifest {
  buildId: string;
  version: string;
  runtimeHash: string;
  timestamp: string;
  compatibility: {
    minRuntimeVersion: string;
    maxRuntimeVersion: string;
  };
  /** The bundled Chrome connector's pin (desktop/generate-runtime-update-manifest.mjs); signed like every field. */
  chromeExtension?: {
    version: string;
    treeHash: string;
    nativeHostSha256?: string;
  };
  signature?: RuntimeUpdateSignature;
}

export interface RuntimeUpdateSubmission {
  manifestPath?: string;
  payloadPath?: string;
  downloadUrl?: string;
}

export interface RuntimeUpdatePayloadStatus {
  payloadRoot: string;
  currentBuildId: string;
  currentRuntimeHash: string;
  currentManifestPath: string | null;
  currentManifest: RuntimeUpdateManifest | null;
  currentVerified: boolean;
  currentVerificationMessage: string;
}

export interface GovernedNodeManifest {
  nodeId: string;
  version: string;
  displayName: string;
  capabilities: string[];
  permissions: string[];
  compatibilityVersion: string;
  runtimeHash: string;
  priceModel: 'FREE' | 'PAID';
  executionKind: 'projection' | 'business_extension' | 'decision';
}

export interface InstalledNodeSummary {
  nodeId: string;
  version: string;
  displayName: string;
  capabilities: string[];
  permissions: string[];
  executionKind: GovernedNodeManifest['executionKind'];
  compatibilityVersion: string;
  runtimeHash: string;
  installSource: 'local_file' | 'website_download';
  installedAt: string;
  enabled: boolean;
}

export interface NodeInstallResult {
  node: InstalledNodeSummary;
  verification: {
    manifestValid: boolean;
    hashValid: boolean;
    compatibilityValid: boolean;
  };
  message: string;
}

/**
 * The containment a node pack's third-party code actually ran under. Reported verbatim
 * because process-level isolation is not an OS sandbox — see node-pack-containment.ts.
 */
export interface NodePackContainmentReport {
  /** FS_SCOPED = child process + Node permission model (reads scoped to the pack dir, no writes/subprocesses);
   *  ISOLATED = child process only (the runtime lacked --permission). Neither isolates the network. */
  level: 'CHILD_PROCESS_FS_SCOPED' | 'CHILD_PROCESS_ISOLATED';
  isolatedFrom: string[];
  notIsolatedFrom: string[];
  staticScreenPassed: boolean;
  codeGenerationDisabled: boolean;
  timeoutMs: number;
  envKeysExposed: string[];
  cwd: string;
  advisory: string;
}

export interface GovernedNodeExecutionResult {
  nodeId: string;
  capability: string;
  sourcePath: InquirySourcePath;
  internetMode: InternetModeToggle;
  dataSources: string[];
  summary: string;
  detail: string;
  auditHash: string;
  containment: NodePackContainmentReport;
  inquiryPipeline: InquiryPipelineState;
  policyDecisionId?: string;
  permissionDecisionId?: string;
  workflowId?: string;
  eventId?: string;
  stateTransitionId?: string;
  blockedReasonCodes?: string[];
}

export type ProjectTwinDomain = 'codegen' | 'fabrication' | 'evaluation';
export type ProjectTwinNodeStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED' | 'NOT_APPLICABLE';
export type ProjectTwinDependencyStatus = 'SATISFIED' | 'MISSING' | 'OPTIONAL' | 'BLOCKED';

export interface ProjectTwinBuildTreeNode {
  id: string;
  label: string;
  kind: string;
  status: ProjectTwinNodeStatus;
  progressPercent: number;
  authority: 'CUSTOMER_SAFE' | 'REQUIRES_CONFIRMATION' | 'BLOCKED';
  auditRef?: string;
  children: ProjectTwinBuildTreeNode[];
}

export interface ProjectTwinDependency {
  id: string;
  label: string;
  status: ProjectTwinDependencyStatus;
  requiredFor: string;
  proof?: string;
}

export interface ProjectTwinMissingRequirement {
  id: string;
  label: string;
  severity: 'INFO' | 'WARNING' | 'BLOCKER';
  requiredFor: string;
  disclosure: string;
}

export interface ProjectTwinVisualPlaceholder {
  id: string;
  label: string;
  status: 'PLACEHOLDER_ONLY' | 'ESTIMATED_ONLY' | 'NOT_AVAILABLE';
  disclosure: string;
  adapterReadyMetadata: {
    schemaVersion: 'project-twin-visual-placeholder-v1';
    platformNeutral: true;
    externalGenerationAllowed: false;
    realRenderClaimed: false;
    videoClaimed: false;
    futureAdapterSlot: string;
  };
}

export interface ProjectTwinBackBurnerStateSnapshot {
  tasks: Array<Record<string, unknown>>;
  runs: Array<Record<string, unknown>>;
  decisionGates: Array<Record<string, unknown>>;
  reviewPackets: Array<Record<string, unknown>>;
  buildTreeDraftUpdates: Array<Record<string, unknown>>;
  exportSummaries: Array<Record<string, unknown>>;
  restoreMetadata?: { restoredAt: string; source: string; researchGovernanceRerun: false; detail: string };
}

export interface ProjectTwinSnapshot {
  schemaVersion: 'project-twin-v1';
  twinId: string;
  domain: ProjectTwinDomain;
  tenantId: string;
  userId: string;
  sourceId: string;
  sourceType: string;
  displayName: string;
  progressState: string;
  progressPercent: number;
  buildTree: {
    root: ProjectTwinBuildTreeNode;
    nodes: ProjectTwinBuildTreeNode[];
  };
  dependencyMap: ProjectTwinDependency[];
  missingRequirements: ProjectTwinMissingRequirement[];
  visualPlaceholders: ProjectTwinVisualPlaceholder[];
  adapterReadyMetadata: {
    schemaVersion: 'project-twin-adapter-metadata-v1';
    platformNeutral: true;
    externalAdaptersImplemented: false;
    autonomousExecutionAllowed: false;
    supportedOutputClaims: string[];
    futureAdapterSlots: string[];
  };
  governanceState: {
    authority: 'CUSTOMER_SAFE' | 'REQUIRES_CONFIRMATION' | 'BLOCKED';
    confirmationRequired: boolean;
    truthClaims: string[];
    limitations: string[];
  };
  auditLink: {
    sourceAuditHash?: string;
    sourceAuditEventId?: string;
    projectTwinAuditHash?: string;
    projectTwinAuditEventId?: string;
    workflowId?: string;
    eventId?: string;
    proofManifestPath?: string;
    snapshotPath?: string;
  };
  snapshotHash: string;
  updatedAt: string;
  backBurner?: ProjectTwinBackBurnerStateSnapshot;
  activityTimeline?: Array<{ action: string; detail: string; createdAt: string }>;
  restoreMetadata?: { restoredAt: string; source: string; researchGovernanceRerun: false; detail: string };
  exportSummaries?: Array<Record<string, unknown>>;
}

export type CodegenProjectType = 'static_site' | 'node_cli' | 'full_stack_app';
export type CodegenRequestMode = 'CREATE' | 'MODIFY';
export type CodegenOutputTruth = 'GENERATED_ONLY' | 'PARTIALLY_VALIDATED' | 'VALIDATED' | 'COMPILED' | 'TESTED' | 'PACKAGED' | 'BLOCKED';

export interface CodegenValidationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CodegenProjectSummary {
  projectId: string;
  projectName: string;
  projectType: CodegenProjectType;
  rootPath: string;
  filePaths: string[];
  updatedAt: string;
}

export type CodegenLauncherExecutionStatus =
  | 'NOT_EXECUTED'
  | 'EXECUTED'
  | 'FAILED'
  | 'NOT_APPLICABLE';

export interface CodegenLauncherProof {
  launcherFilesCreated: string[];
  launcherExecuted: boolean;
  launcherExecutionStatus: CodegenLauncherExecutionStatus;
  launcherExecutionDetail: string;
  launchInstructions: string[];
}

export type CodegenPreviewStatus =
  | 'GENERATED'
  | 'PREVIEW_RUNNING'
  | 'VALIDATED'
  | 'FAILED'
  | 'NOT_DEPLOYED';

/**
 * Which coding provider actually produced the emitted source.
 *
 * providerId/providerKind/authority are plain strings because they are copied
 * verbatim from the CodingResult returned by server/src/runtime/coding — codegen
 * mints no provenance vocabulary of its own, so the built-in template fallback
 * can never be dressed up as model output. modelGenerated is the only field a
 * caller should trust to mean "a model wrote this", and it is set from the
 * accepted result, never from the request.
 */
export interface CodegenGenerationProvenance {
  providerId: string;
  providerKind: string;
  authority: string;
  /** A local-model call was actually issued on this run. */
  modelAttempted: boolean;
  /** The source that was kept came from that model call. */
  modelGenerated: boolean;
  /** Every model-emitted file merged into the project (primary first), when the model lane won. */
  modelFiles?: string[];
  reason: string;
  diagnostics: string[];
}

export interface CodegenExecutionResult {
  project: CodegenProjectSummary | null;
  requestMode: CodegenRequestMode;
  outputTruth: CodegenOutputTruth;
  inquirySourcePath: InquirySourcePath;
  inquiryPipeline: InquiryPipelineState;
  internetMode: InternetModeToggle;
  requirements: string[];
  validationChecks: CodegenValidationCheck[];
  validationPerformed?: string[];
  validationNotPerformed?: string[];
  blockedReasons: string[];
  summary: string;
  auditHash: string;
  usedUploadedContext: boolean;
  proofManifestPath?: string;
  contentHash?: string;
  artifactOpenPath?: string;
  localhostPreviewUrl?: string;
  previewStatus?: CodegenPreviewStatus;
  completionBlockedUntilPreview?: boolean;
  generationProvenance?: CodegenGenerationProvenance;
  launcherProof?: CodegenLauncherProof;
  codegenStates?: Array<
    | 'GENERATED'
    | 'GENERATED_ONLY'
    | 'PARTIALLY_VALIDATED'
    | 'VALIDATED'
    | 'COMPILED'
    | 'TESTED'
    | 'PACKAGED'
    | 'BLOCKED'
    | 'LAUNCHER_CREATED'
    | 'LAUNCH_NOT_EXECUTED'
    | 'LAUNCH_EXECUTED'
    | 'DEPLOYMENT_NOT_PERFORMED'
    | 'DEPLOYMENT_READY'
    | 'DEPLOYMENT_BLOCKED'
  >;
  researchSummary?: string;
  projectTwin?: ProjectTwinSnapshot;
  policyDecisionId?: string;
  permissionDecisionId?: string;
  workflowId?: string;
  eventId?: string;
  stateTransitionId?: string;
  blockedReasonCodes?: string[];
  /**
   * Mass-harm review outcome for this creation request. An escalation is a HUMAN-review
   * referral to Ronin Inc, never a refusal — a generation that escalated still ran, which is
   * why this rides alongside the artifact rather than in blockedReasons. `assessed: false`
   * means the screen itself failed and this request is UNREVIEWED, not clean.
   */
  dangerousCreationReview?: {
    assessed: boolean;
    escalated: boolean;
    category?: string;
    reason: string;
  };
}

export type CodegenBoundedRunState = 'RUNNING' | 'WAITING_TO_RETRY' | 'COMPLETED' | 'STOP_REQUESTED' | 'STOPPED';

export interface CodegenBoundedPassRecord {
  passNumber: number;
  startedAt: string;
  completedAt: string;
  outputTruth: CodegenOutputTruth | 'NO_RESULT';
  projectId: string | null;
  contentHash: string | null;
  failedChecks: string[];
  blockedReasons: string[];
  summary: string;
}

export interface CodegenBoundedRun {
  runId: string;
  tenantId: string;
  userId: string;
  prompt: string;
  projectName?: string;
  projectId?: string;
  promptOrigin: PromptOrigin;
  surfaceOrigin: PromptSurfaceOrigin;
  state: CodegenBoundedRunState;
  stopRequested: boolean;
  passCount: number;
  consecutiveNoProgressPasses: number;
  createdAt: string;
  updatedAt: string;
  nextPassAt?: string;
  completionReason?: string;
  lastError?: string;
  lastResult?: CodegenExecutionResult;
  recentPasses: CodegenBoundedPassRecord[];
}

export interface ValidationError {
  field: string;
  message: string;
}

export interface SolomonError {
  code: string;
  message: string;
  details?: unknown;
  failClosed: boolean;
}

// ── Input normalization types ──────────────────────────────────────────────────

export type DecisionType = 'SCALE_DECISION' | 'NEW_CHANNEL_TEST' | 'CAPITAL_ALLOCATION' | 'GENERAL';
export type CacStatus    = 'validated' | 'unvalidated' | 'unknown';

/**
 * Canonical structured representation of a decision request.
 * Produced by the input normalizer — no decision logic runs on raw text.
 */
export interface NormalizedInput {
  spend_current:   number | null;
  spend_target:    number | null;
  cac_status:      CacStatus;
  payback_days:    number | null;
  runway_months:   number | null;
  runway_days:     number | null;
  decision_type:      DecisionType;
  missing_fields:     string[];
  ambiguity_flags:    string[];
  governanceRequired: boolean;    // true whenever input contains capital/scale intent
  uncertaintyFlag:    boolean;    // true when data is missing, unvalidated, or unreliable
}

// ── Context governance types ───────────────────────────────────────────────────

export type ContextSource = 'user' | 'crm' | 'public' | 'inferred';
export type ContextType   = 'financial' | 'behavioral' | 'inferred' | 'personal';

/**
 * A single governed context item: labeled, classified, and allowed/rejected.
 * Only items with allowed_influence === true may influence the verdict.
 */
export interface GovernedContextItem {
  label:             string;
  value:             unknown;
  source:            ContextSource;
  type:              ContextType;
  confidence:        number;
  allowed_influence: boolean;
  ignore_reason?:    string;
}

export interface UploadedContextFileSummary {
  id: string;
  filename: string;
  status: 'EXTRACTED' | 'PARTIALLY_EXTRACTED' | 'CATALOGED_ONLY';
  summary: string;
  mimeType?: string;
  sizeBytes?: number;
  uploadedAt?: string;
  extractionStatus?: string;
}

export interface UploadedContextSummary {
  hasFiles: boolean;
  usedInReasoning: boolean;
  signalCount: number;
  note: string;
  files: UploadedContextFileSummary[];
  uploadedSourceIds?: string[];
  extractedFields?: Array<Record<string, unknown>>;
  ignoredFields?: Array<Record<string, unknown>>;
  partialExtractionUsed?: boolean;
}

// ── Structured error taxonomy ──────────────────────────────────────────────────

export type SolomonErrorCode =
  | 'insufficient_data'
  | 'contradictory_input'
  | 'invalid_decision_type'
  | 'provider_failure'
  | 'policy_violation'
  | 'internal_error';

// ── Multi-store status command deck (READ ONLY) ────────────────────────────────
// One store's revenue/status snapshot, read back through its governed login-portal
// session. Never fabricated: a LIVE store whose revenue could not be read reports
// READ_FAILED/READ_PENDING, not a zero. Mirror kept in app/src/lib/types.ts.
export type StoreStatusLevel =
  | 'LIVE'
  | 'AWAITING_LOGIN'
  | 'EXPIRED'
  | 'BROWSER_UNAVAILABLE'
  | 'OFFLINE'
  | 'READ_PENDING'
  | 'READ_FAILED';

export interface StoreStatus {
  provider: string;
  account: string;
  displayName: string;
  status: StoreStatusLevel;
  revenue?: number;
  currency?: string;
  concerns: string[];
  lastReadAt: string;
}
