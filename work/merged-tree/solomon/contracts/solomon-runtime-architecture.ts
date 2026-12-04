// Canonical Solomon runtime architecture.
//
// This contract is deliberately domain-neutral. CRM, merchant operations,
// fabrication, media, and projects are capability packages that participate in
// this loop; none of them defines Solomon's top-level execution model.

export const SOLOMON_RUNTIME_ARCHITECTURE_VERSION = 'solomon-runtime-architecture-v1' as const;

export type SolomonRunPhase =
  | 'UNDERSTANDING'
  | 'GROUNDING'
  | 'PROPOSING_PATHS'
  | 'AWAITING_USER_CHOICE'
  | 'GOVERNING'
  | 'GENERATING'
  | 'TITAN_EXECUTING'
  | 'TESTING'
  | 'VERIFYING'
  | 'PRESENTING'
  | 'AWAITING_REVISION'
  | 'COMPLETE'
  | 'BLOCKED'
  | 'FAILED'
  | 'INTERRUPTED';

export type SolomonInputMode = 'VOICE' | 'TEXT' | 'CAMERA' | 'UPLOAD' | 'TELEMETRY' | 'CONNECTOR';
export type SolomonTruthState = 'PROPOSED' | 'GENERATED' | 'EXECUTED' | 'TESTED' | 'VERIFIED' | 'FAILED';
export type SolomonArtifactKind =
  | 'SOURCE_CODE' | 'APPLICATION' | 'SCENE' | 'MODEL_3D' | 'IMAGE' | 'VIDEO' | 'ANIMATION'
  | 'SIMULATION' | 'DIGITAL_TWIN' | 'TEST_REPORT' | 'SECURITY_REPORT' | 'DATASET'
  | 'AUTOMATION' | 'FABRICATION_MODEL' | 'RUNTIME_MANIFEST';

export type TitanStackMember = 'TITAN' | 'BLENDER' | 'OPENALEPH' | 'GODOT';
export type SandboxProfile =
  | 'CODE_EXECUTION' | 'WEB_APPLICATION' | 'GODOT_RUNTIME' | 'BLENDER_SCRIPT'
  | 'OPENALEPH_ANALYSIS' | 'SECURITY_ANALYSIS' | 'DIGITAL_TWIN_SIMULATION' | 'CONNECTOR_DRY_RUN';

export interface ArtifactReference {
  artifactId: string;
  kind: SolomonArtifactKind;
  uri: string;
  contentHash?: string;
}

export interface SolomonRequest {
  runId: string;
  conversationId: string;
  tenantId: string;
  userId: string;
  objective: string;
  inputMode: SolomonInputMode;
  uploads: ArtifactReference[];
  referencedEntityIds: string[];
  requestedChanges: string[];
  createdAt: string;
}

export interface GroundedClaim {
  claimId: string;
  statement: string;
  sourceIds: string[];
  confidence: number;
}

export interface TruthEnvelope {
  envelopeId: string;
  runId: string;
  facts: GroundedClaim[];
  assumptions: Array<{ id: string; statement: string; confirmed: boolean }>;
  unknowns: Array<{ id: string; question: string; blocking: boolean }>;
  conflicts: Array<{ id: string; claimIds: string[]; summary: string }>;
  sourceIds: string[];
  contextReceiptIds: string[];
  confidence: number;
  researchPerformed: boolean;
  requiredVerification: string[];
  revision: number;
}

export interface CapabilitySelection {
  capabilityId: string;
  toolId?: string;
  engineIds: string[];
  reason: string;
  required: boolean;
}

export interface SolomonPathProposal {
  proposalId: string;
  runId: string;
  label: string;
  summary: string;
  recommended: boolean;
  capabilities: CapabilitySelection[];
  tradeoffs: Array<{ dimension: string; benefit: string; cost: string }>;
  requiredInputIds: string[];
  requiredApprovals: string[];
  editableParameters: Array<{ id: string; label: string; value: unknown; choices?: unknown[] }>;
  truthEnvelopeRevision: number;
}

export interface UserPathSelection {
  selectionId: string;
  runId: string;
  proposalId: string;
  selectedCapabilityIds: string[];
  rejectedCapabilityIds: string[];
  parameterOverrides: Record<string, unknown>;
  customInstructions: string[];
  approvalState: 'NOT_REQUIRED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  revision: number;
}

export interface CodeGenBuildBundle {
  bundleId: string;
  runId: string;
  tenantId?: string;
  userId?: string;
  sourceArtifacts: ArtifactReference[];
  sceneArtifacts: ArtifactReference[];
  engineScriptArtifacts: ArtifactReference[];
  configurationArtifacts: ArtifactReference[];
  testHarnessArtifacts: ArtifactReference[];
  securityHarnessArtifacts: ArtifactReference[];
  targetCapabilityIds: string[];
  executionInstructions: string[];
  truthConstraints: string[];
}

export interface SandboxPolicy {
  profile: SandboxProfile;
  networkMode: 'DENY' | 'ALLOWLIST' | 'GOVERNED';
  allowedTargets: string[];
  maxRuntimeMs: number;
  maxMemoryMb: number;
  writableRoots: string[];
  retainArtifacts: boolean;
}

export interface TitanEngineSelection {
  member: TitanStackMember;
  capabilityIds: string[];
  required: boolean;
  fallbackMember?: TitanStackMember;
}

export interface TitanStackRun {
  titanRunId: string;
  runId: string;
  buildBundleId: string;
  selectedEngines: TitanEngineSelection[];
  sharedArtifactIds: string[];
  sceneManifestId?: string;
  sandboxPolicy: SandboxPolicy;
  testPlanIds: string[];
}

export interface SolomonArtifact extends ArtifactReference {
  runId: string;
  producedBy: string;
  derivedFromArtifactIds: string[];
  truthState: SolomonTruthState;
  manipulatable: boolean;
  evidenceIds: string[];
}

export interface SceneEntity {
  entityId: string;
  label: string;
  voiceAliases: string[];
  parentEntityId?: string;
  transform: { position: number[]; rotation: number[]; scale: number[] };
  editableProperties: Array<{ id: string; value: unknown; engineOwner: TitanStackMember }>;
  supportedActions: string[];
}

export interface SolomonSceneManifest {
  sceneManifestId: string;
  runId: string;
  entities: SceneEntity[];
  artifactIds: string[];
  activeEngineMembers: TitanStackMember[];
  revision: number;
}

export interface DigitalTwinKernel {
  twinId: string;
  twinType: string;
  schemaId: string;
  entityIds: string[];
  relationships: Array<{ from: string; to: string; kind: string }>;
  state: Record<string, unknown>;
  behaviorArtifactIds: string[];
  telemetryBindingIds: string[];
  assumptionIds: string[];
  scenarioIds: string[];
  projectionArtifactIds: string[];
  sceneManifestId?: string;
  codeBundleId?: string;
  evidenceIds: string[];
  revision: number;
}

export interface SolomonRuntimeFailure {
  code: string;
  summary: string;
  retryable: boolean;
  blockedByIds: string[];
}

export interface SolomonRuntimeEvent {
  eventId: string;
  runId: string;
  parentRunId?: string;
  phase: SolomonRunPhase;
  actor: string;
  action: string;
  inputArtifactIds: string[];
  outputArtifactIds: string[];
  evidenceIds: string[];
  progress?: number;
  summary: string;
  userActionRequired?: 'CHOOSE_PATH' | 'SUPPLY_INPUT' | 'APPROVE' | 'REVISE';
  failure?: SolomonRuntimeFailure;
  timestamp: string;
}

export interface SolomonRunSnapshot {
  architectureVersion: typeof SOLOMON_RUNTIME_ARCHITECTURE_VERSION;
  request: SolomonRequest;
  phase: SolomonRunPhase;
  truthEnvelope?: TruthEnvelope;
  proposals: SolomonPathProposal[];
  selection?: UserPathSelection;
  buildBundle?: CodeGenBuildBundle;
  titanRun?: TitanStackRun;
  artifacts: SolomonArtifact[];
  sceneManifest?: SolomonSceneManifest;
  twin?: DigitalTwinKernel;
  events: SolomonRuntimeEvent[];
  revision: number;
  updatedAt: string;
}
