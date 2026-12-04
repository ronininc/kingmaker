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

export type CapabilityRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type RuntimeSupportMode = 'LOCAL_ONLY' | 'OFFLINE_LOCAL_ONLY' | 'ONLINE_ENABLED' | 'PACKAGED' | 'SOURCE';
export type OperatorDepth =
  | 'SIMPLE_GUIDED'
  | 'PRACTICAL_OPERATOR'
  | 'TECHNICAL_BUILDER'
  | 'EXPERT_SYSTEMS'
  | 'HIGH_RISK_GOVERNED';
export type CanonicalExecutionState =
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
export type ImageReferenceState =
  | 'IMAGE_ANALYZED'
  | 'IMAGE_CATALOGED_ONLY'
  | 'IMAGE_UNSUPPORTED'
  | 'ANALYSIS_PENDING'
  | 'PROCESSING'
  | 'QUEUED'
  | 'CATALOGED_REFERENCE_ONLY';
export type PossibilityState =
  | 'CURRENTLY_IMPOSSIBLE'
  | 'THEORETICALLY_POSSIBLE'
  | 'EXPERIMENTAL'
  | 'EARLY_STAGE_FEASIBLE'
  | 'ENGINEERING_FEASIBLE'
  | 'READY_FOR_EXECUTION'
  | 'BLOCKED_BY_RESOURCES'
  | 'BLOCKED_BY_REALITY_CONSTRAINTS';

export type OutputContractId =
  | 'governed_business_decision'
  | 'engineering_execution_plan'
  | 'regular_idea_to_execution_plan'
  | 'code_generation_request'
  | 'fabrication_planning_request'
  | 'connector_setup_request'
  | 'release_readiness_report'
  | 'ask_solomon_response'
  | 'session_history_record'
  | 'image_reference_response'
  | 'missing_resource_report'
  | 'possibility_analysis'
  | 'validation_certificate'
  | 'packaged_smoke_result';

export interface CapabilityDefinition {
  id: SolomonCapabilityId;
  label: string;
  description: string;
  riskLevel: CapabilityRiskLevel;
  requiresFiles: boolean;
  requiresExternalConnector: boolean;
  allowedInLocalOnly: boolean;
  outputContractId: OutputContractId;
  governanceGate: string;
  supportedRuntimeModes: RuntimeSupportMode[];
  unsupportedReason?: string;
}

export interface OutputContractDefinition {
  id: OutputContractId;
  label: string;
  requiredFields: string[];
  truthRules: string[];
}

export interface CapabilityGateResult {
  allowed: boolean;
  capabilityId: SolomonCapabilityId;
  governanceGate: string;
  riskLevel: CapabilityRiskLevel;
  outputContractId: OutputContractId;
  unsupportedReason?: string;
}

export interface MissingResourceReport {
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

export interface PossibilityAnalysis {
  currentFeasibility: PossibilityState;
  theoreticalFeasibility: PossibilityState;
  probabilityBand: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
  missingConstraints: string[];
  missingBreakthroughs: string[];
  nearestAchievableVersion: string;
  stagedRoadmap: string[];
  requiredEffort: string;
  requiredMachineryResources: string[];
  blockedConstraints: string[];
}

export interface ReferenceSetItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  uploadedAt: string | null;
  extractionStatus: string;
  analysisState: ImageReferenceState;
  analysisDisclosure: string;
}

export interface GovernedExecutionPlanStructure {
  intake: Record<string, unknown>;
  tenantContext: Record<string, unknown>;
  userContext: Record<string, unknown>;
  capabilityClass: SolomonCapabilityId;
  operatorDepth: OperatorDepth;
  governanceGate: CapabilityGateResult;
  evidenceAcquisition: Record<string, unknown>;
  fileContext: Record<string, unknown>;
  imageReferenceSet: ReferenceSetItem[];
  mediaReferenceSet: ReferenceSetItem[];
  executionPlan: Record<string, unknown>;
  verificationPlan: Record<string, unknown>;
  missingResources: MissingResourceReport;
  auditRecord: Record<string, unknown>;
  replayRecord: Record<string, unknown>;
  releaseGate: Record<string, unknown>;
  responseContract: OutputContractDefinition;
}

export const OUTPUT_CONTRACTS: Record<OutputContractId, OutputContractDefinition> = {
  governed_business_decision: {
    id: 'governed_business_decision',
    label: 'Governed business decision',
    requiredFields: ['verdict', 'assumptions', 'risks', 'nextSteps', 'confidence', 'auditReference'],
    truthRules: ['Do not claim external facts without evidence.', 'Preserve governance and audit metadata.'],
  },
  engineering_execution_plan: {
    id: 'engineering_execution_plan',
    label: 'Engineering execution plan',
    requiredFields: ['goal', 'constraints', 'plan', 'verificationPlan', 'blockedItems'],
    truthRules: ['Separate implemented behavior from planned behavior.'],
  },
  regular_idea_to_execution_plan: {
    id: 'regular_idea_to_execution_plan',
    label: 'Idea-to-execution plan',
    requiredFields: ['summary', 'stagedPlan', 'missingInputs', 'nextSafeStep'],
    truthRules: ['Report missing resources plainly.'],
  },
  code_generation_request: {
    id: 'code_generation_request',
    label: 'Code generation request',
    requiredFields: ['requirements', 'targetFiles', 'riskControls', 'verificationPlan'],
    truthRules: ['Generated code is not validated unless tests/builds pass.'],
  },
  fabrication_planning_request: {
    id: 'fabrication_planning_request',
    label: 'Fabrication planning request',
    requiredFields: ['concept', 'requiredFiles', 'machinery', 'safetyGate', 'blockedItems'],
    truthRules: ['Never imply physical build readiness without validation evidence.'],
  },
  connector_setup_request: {
    id: 'connector_setup_request',
    label: 'Connector setup request',
    requiredFields: ['connectorType', 'requiredCredentials', 'localOnlyImpact', 'validationSteps'],
    truthRules: ['External providers are worker lanes, not authority.'],
  },
  release_readiness_report: {
    id: 'release_readiness_report',
    label: 'Release readiness report',
    requiredFields: ['buildIdentity', 'checks', 'blockedItems', 'releaseSafety'],
    truthRules: ['Do not claim release readiness without packaged validation proof.'],
  },
  ask_solomon_response: {
    id: 'ask_solomon_response',
    label: 'Ask Solomon response',
    requiredFields: ['answer', 'status', 'confidence', 'capabilityClass', 'auditReplayMetadata'],
    truthRules: ['Ask Solomon must route through /api/evaluate.'],
  },
  session_history_record: {
    id: 'session_history_record',
    label: 'Session history record',
    requiredFields: ['tenantId', 'userId', 'sessionId', 'timestamp', 'prompt', 'responseSummary'],
    truthRules: ['Do not invent sessions.'],
  },
  image_reference_response: {
    id: 'image_reference_response',
    label: 'Image reference response',
    requiredFields: ['references', 'analysisState', 'disclosure'],
    truthRules: ['State whether images were analyzed or cataloged only.'],
  },
  missing_resource_report: {
    id: 'missing_resource_report',
    label: 'Missing resource report',
    requiredFields: ['missingFiles', 'missingSpecs', 'missingApprovals', 'nextSafeStep'],
    truthRules: ['Fail closed when proof or resources are missing.'],
  },
  possibility_analysis: {
    id: 'possibility_analysis',
    label: 'Possibility analysis',
    requiredFields: ['currentFeasibility', 'theoreticalFeasibility', 'probabilityBand', 'roadmap'],
    truthRules: ['Separate current feasibility from theoretical feasibility.'],
  },
  validation_certificate: {
    id: 'validation_certificate',
    label: 'Validation certificate',
    requiredFields: ['scope', 'proofCommands', 'results', 'limitations'],
    truthRules: ['Certificate exists only after proof commands pass.'],
  },
  packaged_smoke_result: {
    id: 'packaged_smoke_result',
    label: 'Packaged smoke result',
    requiredFields: ['packageStatus', 'health', 'merchantScale', 'localOnly', 'manualSteps'],
    truthRules: ['Print manual steps when automation is unsafe or unavailable.'],
  },
};

export const CAPABILITY_TAXONOMY: Record<SolomonCapabilityId, CapabilityDefinition> = {
  BUSINESS_SCALING: {
    id: 'BUSINESS_SCALING',
    label: 'Business Scaling',
    description: 'Governed revenue, growth, operational scale, and institutional business decisions.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'governed_business_decision',
    governanceGate: 'GOVERNED_DECISION_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  ENGINEERING_EXECUTION: {
    id: 'ENGINEERING_EXECUTION',
    label: 'Engineering Execution',
    description: 'Software, infrastructure, systems, and implementation planning requests.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'engineering_execution_plan',
    governanceGate: 'ENGINEERING_EXECUTION_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  GENERAL_IDEA_TO_EXECUTION: {
    id: 'GENERAL_IDEA_TO_EXECUTION',
    label: 'General Idea To Execution',
    description: 'General planning from idea to staged execution.',
    riskLevel: 'LOW',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'regular_idea_to_execution_plan',
    governanceGate: 'GENERAL_PLANNING_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  FABRICATION_CORE: {
    id: 'FABRICATION_CORE',
    label: 'Fabrication Core',
    description: 'Physical build planning, fabrication workflows, machine readiness, and safety gates.',
    riskLevel: 'CRITICAL',
    requiresFiles: true,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'fabrication_planning_request',
    governanceGate: 'FABRICATION_SAFETY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  CODE_GENERATION_CORE: {
    id: 'CODE_GENERATION_CORE',
    label: 'Code Generation Core',
    description: 'Governed code generation, modification, verification, and packaging plans.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'code_generation_request',
    governanceGate: 'CODEGEN_GOVERNANCE_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  CONNECTOR_MANAGEMENT: {
    id: 'CONNECTOR_MANAGEMENT',
    label: 'Connector Management',
    description: 'Connector setup, validation, health, permissioning, and fallback posture.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'connector_setup_request',
    governanceGate: 'CONNECTOR_POLICY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  AUDIT_REPLAY: {
    id: 'AUDIT_REPLAY',
    label: 'Audit Replay',
    description: 'Audit chain, decision record, replay, certificate, and retrieval requests.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'session_history_record',
    governanceGate: 'AUDIT_REPLAY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  RELEASE_MANAGEMENT: {
    id: 'RELEASE_MANAGEMENT',
    label: 'Release Management',
    description: 'Release checks, build identity, promotion governance, and rollout discipline.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'release_readiness_report',
    governanceGate: 'RELEASE_PROMOTION_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  TECHNOLOGICAL_SOVEREIGNTY: {
    id: 'TECHNOLOGICAL_SOVEREIGNTY',
    label: 'Technological Sovereignty',
    description: 'Local-first, offline survivability, provider independence, and authority boundaries.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'engineering_execution_plan',
    governanceGate: 'SOVEREIGNTY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'PACKAGED', 'SOURCE'],
  },
  ENGINEERING_ORCHESTRATION: {
    id: 'ENGINEERING_ORCHESTRATION',
    label: 'Engineering Orchestration',
    description: 'Coordination of engineering tasks, dependencies, verification, and recovery.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'engineering_execution_plan',
    governanceGate: 'ORCHESTRATION_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  ORGANIZATIONAL_AMPLIFICATION: {
    id: 'ORGANIZATIONAL_AMPLIFICATION',
    label: 'Organizational Amplification',
    description: 'Organizational memory, team execution, learning, and operational leverage.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'regular_idea_to_execution_plan',
    governanceGate: 'ORGANIZATIONAL_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  HUMAN_CAPABILITY_EXPANSION: {
    id: 'HUMAN_CAPABILITY_EXPANSION',
    label: 'Human Capability Expansion',
    description: 'Adaptive guidance, explanation depth, skill growth, and operator support.',
    riskLevel: 'LOW',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'regular_idea_to_execution_plan',
    governanceGate: 'HUMAN_CAPABILITY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  SESSION_HISTORY: {
    id: 'SESSION_HISTORY',
    label: 'Session History',
    description: 'Tenant-scoped session history, detail, filtering, and replay linkage.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'session_history_record',
    governanceGate: 'TENANT_SESSION_HISTORY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  ASK_SOLOMON: {
    id: 'ASK_SOLOMON',
    label: 'Ask Solomon',
    description: 'Universal governed question entry point routed through canonical evaluation.',
    riskLevel: 'MEDIUM',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'ask_solomon_response',
    governanceGate: 'ASK_SOLOMON_CANONICAL_EVALUATE_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  MULTI_MODAL_CONTEXT: {
    id: 'MULTI_MODAL_CONTEXT',
    label: 'Multi Modal Context',
    description: 'Files, images, audio, video, CAD, and media references used as governed context.',
    riskLevel: 'MEDIUM',
    requiresFiles: true,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'image_reference_response',
    governanceGate: 'MULTI_MODAL_REFERENCE_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
  RELEASE_VALIDATION: {
    id: 'RELEASE_VALIDATION',
    label: 'Release Validation',
    description: 'Packaged validation, smoke results, clean-install proof, and validation certificates.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'packaged_smoke_result',
    governanceGate: 'FLAGSHIP_VALIDATION_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'PACKAGED', 'SOURCE'],
  },
  INFRASTRUCTURE_SURVIVABILITY: {
    id: 'INFRASTRUCTURE_SURVIVABILITY',
    label: 'Infrastructure Survivability',
    description: 'Recovery, redundancy, local continuity, backup, and degraded operation planning.',
    riskLevel: 'HIGH',
    requiresFiles: false,
    requiresExternalConnector: false,
    allowedInLocalOnly: true,
    outputContractId: 'engineering_execution_plan',
    governanceGate: 'SURVIVABILITY_GATE',
    supportedRuntimeModes: ['LOCAL_ONLY', 'OFFLINE_LOCAL_ONLY', 'ONLINE_ENABLED', 'PACKAGED', 'SOURCE'],
  },
};

export function getCapabilityOutputContract(capabilityId: SolomonCapabilityId): OutputContractDefinition {
  return OUTPUT_CONTRACTS[CAPABILITY_TAXONOMY[capabilityId].outputContractId];
}

export function classifySolomonCapability(input: unknown): SolomonCapabilityId {
  const surface = readString(input, 'surfaceOrigin');
  const explicitCapability = (
    readString(input, 'capabilityArea')
    || readString(input, 'capabilityClass')
  ).toUpperCase();
  const tags = readArray(input, 'tags').join(' ').toLowerCase();
  const text = `${readString(input, 'query')} ${readString(input, 'prompt')} ${surface} ${tags}`.toLowerCase();

  if (surface === 'ask_solomon' || tags.includes('ask_solomon')) return 'ASK_SOLOMON';
  if (explicitCapability in CAPABILITY_TAXONOMY) return explicitCapability as SolomonCapabilityId;
  if (/\b(session|history|recent|previous conversation|past answer)\b/.test(text)) return 'SESSION_HISTORY';
  if (/\b(release|package|packaged|smoke|promotion|installer|build identity|validation)\b/.test(text)) {
    return /\b(validate|smoke|certificate|clean install)\b/.test(text) ? 'RELEASE_VALIDATION' : 'RELEASE_MANAGEMENT';
  }
  if (/\b(connector|provider|api key|model|endpoint|online|offline)\b/.test(text)) return 'CONNECTOR_MANAGEMENT';
  if (/\b(audit|replay|ledger|record|certificate)\b/.test(text)) return 'AUDIT_REPLAY';
  if (/\b(image|photo|picture|audio|video|media|upload|file|cad|drawing)\b/.test(text)) return 'MULTI_MODAL_CONTEXT';
  if (/\b(fabricat|machine|cnc|robot|aerospace|hardware|material|manufactur|build physical)\b/.test(text)) return 'FABRICATION_CORE';
  if (/\b(code|repo|typescript|javascript|bug|test|compile|implement|refactor)\b/.test(text)) return 'CODE_GENERATION_CORE';
  if (/\b(revenue|merchant|restaurant|scale|growth|sales|customers|margin|location|business|ad spend|advertising|marketing|paid media|campaign)\b/.test(text)) return 'BUSINESS_SCALING';
  if (/\b(infrastructure|cluster|surviv|backup|recovery|distributed|failover)\b/.test(text)) return 'INFRASTRUCTURE_SURVIVABILITY';
  if (/\b(orchestrat|workflow|dependency|queue|multi-agent|agent)\b/.test(text)) return 'ENGINEERING_ORCHESTRATION';
  if (/\b(local-only|sovereign|offline|independent|authority)\b/.test(text)) return 'TECHNOLOGICAL_SOVEREIGNTY';
  if (/\b(team|organization|institution|operator|process)\b/.test(text)) return 'ORGANIZATIONAL_AMPLIFICATION';
  if (/\b(learn|teach|explain|guide|training|capability)\b/.test(text)) return 'HUMAN_CAPABILITY_EXPANSION';
  if (/\b(engineer|system|architecture|deploy|secure|privacy)\b/.test(text)) return 'ENGINEERING_EXECUTION';
  return 'GENERAL_IDEA_TO_EXECUTION';
}

export function validateCapabilityGate(
  capabilityId: SolomonCapabilityId,
  runtimeState: Record<string, unknown> | null | undefined,
): CapabilityGateResult {
  const capability = CAPABILITY_TAXONOMY[capabilityId];
  const connectorSummary = runtimeState?.connectorSummary && typeof runtimeState.connectorSummary === 'object'
    ? runtimeState.connectorSummary as Record<string, unknown>
    : {};
  const internetMode = String(runtimeState?.internetMode ?? 'LOCAL_ONLY');
  const connectorReadiness = String(runtimeState?.connectorReadiness ?? connectorSummary.readiness ?? 'LOCAL_ONLY');
  const externalReady = runtimeState?.externalConnectorReady === true
    || connectorSummary.externalConnectorReady === true;
  const localOnly = internetMode === 'LOCAL_ONLY'
    || internetMode === 'OFFLINE_LOCAL_ONLY'
    || connectorReadiness === 'LOCAL_ONLY'
    || connectorReadiness === 'NO_ENABLED_CONNECTORS'
    || externalReady !== true;

  if (localOnly && !capability.allowedInLocalOnly) {
    return {
      allowed: false,
      capabilityId,
      governanceGate: capability.governanceGate,
      riskLevel: capability.riskLevel,
      outputContractId: capability.outputContractId,
      unsupportedReason: capability.unsupportedReason ?? `${capability.label} is not enabled in LOCAL_ONLY mode.`,
    };
  }

  return {
    allowed: true,
    capabilityId,
    governanceGate: capability.governanceGate,
    riskLevel: capability.riskLevel,
    outputContractId: capability.outputContractId,
  };
}

export function classifyOperatorDepth(input: unknown, context: Record<string, unknown> = {}): OperatorDepth {
  const capability = classifySolomonCapability(input);
  const text = `${readString(input, 'query')} ${readString(input, 'prompt')}`.toLowerCase();
  if (capability === 'FABRICATION_CORE' || /\b(high risk|hazard|weapon|industrial|robot|aerospace)\b/.test(text)) {
    return 'HIGH_RISK_GOVERNED';
  }
  if (/\b(expert|formal|architecture|distributed|zero trust|proof|attestation)\b/.test(text)) return 'EXPERT_SYSTEMS';
  if (/\b(code|build|implement|technical|api|schema|test)\b/.test(text)) return 'TECHNICAL_BUILDER';
  if (context.operatorDepth === 'SIMPLE_GUIDED' || /\b(simple|guide me|step by step|beginner)\b/.test(text)) return 'SIMPLE_GUIDED';
  return 'PRACTICAL_OPERATOR';
}

export function classifyExecutionState(input: unknown, context: Record<string, unknown> = {}): CanonicalExecutionState {
  const text = `${readString(input, 'query')} ${readString(input, 'prompt')}`.toLowerCase();
  if (context.blocked === true || /\b(blocked|cannot proceed|missing approval|missing file)\b/.test(text)) return 'BLOCKED';
  if (/\b(validate|verify|smoke|test)\b/.test(text)) return 'VALIDATION_PENDING';
  if (/\b(run|execute|build|package|deploy)\b/.test(text)) return 'READY_FOR_EXECUTION';
  if (/\b(upload|analyze|inspect|review)\b/.test(text)) return 'ANALYZING';
  return 'PLANNING';
}

export function detectMissingResources(input: unknown, context: Record<string, unknown> = {}): MissingResourceReport {
  const capability = classifySolomonCapability(input);
  const text = `${readString(input, 'query')} ${readString(input, 'prompt')}`.toLowerCase();
  const files = readArray(context, 'files');
  const hasFiles = files.length > 0 || context.hasFiles === true;
  const needsMachine = capability === 'FABRICATION_CORE' || /\b(machine|cnc|robot|printer|tooling|fixture)\b/.test(text);
  const needsMaterials = capability === 'FABRICATION_CORE' || /\b(material|aluminum|steel|plastic|resin|composite)\b/.test(text);
  const needsApproval = capability === 'FABRICATION_CORE'
    || capability === 'RELEASE_MANAGEMENT'
    || capability === 'RELEASE_VALIDATION'
    || CAPABILITY_TAXONOMY[capability].riskLevel === 'CRITICAL';

  return {
    machineryAvailable: !needsMachine || context.machineryAvailable === true,
    materialsAvailable: !needsMaterials || context.materialsAvailable === true,
    requiredFiles: CAPABILITY_TAXONOMY[capability].requiresFiles && !hasFiles ? ['governed reference files'] : [],
    missingSpecs: /\b(spec|drawing|cad|dimensions|requirements)\b/.test(text) && !hasFiles ? ['validated specifications'] : [],
    missingValidationEvidence: /\b(prove|validated|certify|safe|ready)\b/.test(text) ? ['validation evidence'] : [],
    approvalRequired: needsApproval,
    missingMachinery: needsMachine && context.machineryAvailable !== true ? ['verified machinery profile'] : [],
    missingMaterials: needsMaterials && context.materialsAvailable !== true ? ['verified material list'] : [],
    missingApprovals: needsApproval && context.approvalGranted !== true ? ['governance approval'] : [],
    missingSimulations: /\b(simulat|digital twin|stress|load|thermal)\b/.test(text) ? ['simulation evidence'] : [],
  };
}

export function evaluatePossibility(goal: string, constraints: Record<string, unknown> = {}): PossibilityAnalysis {
  const text = goal.toLowerCase();
  const missing = detectMissingResources({ query: goal }, constraints);
  const blockedByReality = /\b(perpetual motion|faster than light|violate physics|free energy)\b/.test(text);
  const experimental = /\b(novel|breakthrough|prototype|research|unproven)\b/.test(text);
  const blockedByResources = missing.requiredFiles.length > 0
    || missing.missingMachinery.length > 0
    || missing.missingMaterials.length > 0
    || missing.missingApprovals.length > 0;

  const currentFeasibility: PossibilityState = blockedByReality
    ? 'BLOCKED_BY_REALITY_CONSTRAINTS'
    : blockedByResources
      ? 'BLOCKED_BY_RESOURCES'
      : experimental
        ? 'EXPERIMENTAL'
        : 'ENGINEERING_FEASIBLE';

  return {
    currentFeasibility,
    theoreticalFeasibility: blockedByReality ? 'CURRENTLY_IMPOSSIBLE' : experimental ? 'THEORETICALLY_POSSIBLE' : 'ENGINEERING_FEASIBLE',
    probabilityBand: blockedByReality ? 'LOW' : blockedByResources ? 'UNKNOWN' : experimental ? 'MEDIUM' : 'HIGH',
    missingConstraints: [
      ...missing.requiredFiles,
      ...missing.missingSpecs,
      ...missing.missingApprovals,
    ],
    missingBreakthroughs: experimental ? ['validated prototype evidence'] : [],
    nearestAchievableVersion: blockedByReality
      ? 'A reality-bound approximation that preserves known physical constraints.'
      : 'A staged, validated version with missing resources resolved first.',
    stagedRoadmap: ['Define constraints', 'Acquire evidence', 'Plan governed execution', 'Verify outcome'],
    requiredEffort: experimental ? 'research and prototype effort' : 'standard governed execution effort',
    requiredMachineryResources: [...missing.missingMachinery, ...missing.missingMaterials],
    blockedConstraints: blockedByReality ? ['known physics constraints'] : [],
  };
}

export function buildReferenceSetsFromUploadedContext(uploadedContext: unknown): {
  imageReferenceSet: ReferenceSetItem[];
  mediaReferenceSet: ReferenceSetItem[];
  disclosure: string;
} {
  const files = Array.isArray((uploadedContext as any)?.files) ? (uploadedContext as any).files as any[] : [];
  const imageReferenceSet: ReferenceSetItem[] = [];
  const mediaReferenceSet: ReferenceSetItem[] = [];

  for (const file of files) {
    const filename = String(file?.filename ?? file?.fileName ?? 'uploaded-reference');
    const mimeType = String(file?.mimeType ?? inferMimeFromFilename(filename));
    const status = String(file?.status ?? file?.extractionStatus ?? 'CATALOGED_ONLY');
    const item: ReferenceSetItem = {
      id: String(file?.id ?? filename),
      filename,
      mimeType,
      sizeBytes: typeof file?.sizeBytes === 'number' ? file.sizeBytes : null,
      uploadedAt: typeof file?.uploadedAt === 'string' ? file.uploadedAt : null,
      extractionStatus: status,
      analysisState: referenceStateFor(mimeType, status),
      analysisDisclosure: disclosureForReference(mimeType, status),
    };
    if (mimeType.startsWith('image/')) imageReferenceSet.push(item);
    if (mimeType.startsWith('audio/') || mimeType.startsWith('video/')) mediaReferenceSet.push(item);
  }

  const disclosure = imageReferenceSet.length > 0 || mediaReferenceSet.length > 0
    ? 'Media references were cataloged as governed context. No vision, audio, or video understanding is claimed unless a reference state explicitly says IMAGE_ANALYZED.'
    : '';
  return { imageReferenceSet, mediaReferenceSet, disclosure };
}

function referenceStateFor(mimeType: string, status: string): ImageReferenceState {
  if (status === 'IMAGE_ANALYZED') return 'IMAGE_ANALYZED';
  if (mimeType.startsWith('image/')) return status === 'EXTRACTED' || status === 'PARTIALLY_EXTRACTED'
    ? 'IMAGE_CATALOGED_ONLY'
    : 'CATALOGED_REFERENCE_ONLY';
  if (mimeType.startsWith('audio/') || mimeType.startsWith('video/')) return 'CATALOGED_REFERENCE_ONLY';
  return 'IMAGE_UNSUPPORTED';
}

function disclosureForReference(mimeType: string, status: string): string {
  if (status === 'IMAGE_ANALYZED') return 'Vision observations were extracted by an available analyzer.';
  if (mimeType.startsWith('image/')) return 'Image was cataloged as a reference only; metadata may exist, but no vision analysis is claimed.';
  if (mimeType.startsWith('audio/')) return 'Audio was cataloged as a reference only; no transcription is claimed.';
  if (mimeType.startsWith('video/')) return 'Video was cataloged as a reference only; no frame or timeline analysis is claimed.';
  return 'Reference type is unsupported for media analysis.';
}

function inferMimeFromFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (/\.(png|jpg|jpeg|gif|webp|bmp|tiff)$/.test(lower)) return 'image/unknown';
  if (/\.(mp3|wav|m4a|aac|flac|ogg)$/.test(lower)) return 'audio/unknown';
  if (/\.(mp4|mov|avi|mkv|webm)$/.test(lower)) return 'video/unknown';
  return 'application/octet-stream';
}

function readString(input: unknown, key: string): string {
  if (!input || typeof input !== 'object') return '';
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

function readArray(input: unknown, key: string): unknown[] {
  if (!input || typeof input !== 'object') return [];
  const value = (input as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : [];
}
