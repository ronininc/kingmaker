export type FlagshipRuntimeVariant = 'consumer_mode' | 'operator_mode';
export type FlagshipMode = 'PLAN_MODE' | 'EXECUTION_MODE' | 'RESTRICTED_MODE';
export type FlagshipValidationState = 'APPROVED' | 'CONDITIONAL' | 'BLOCKED';
export type FlagshipAuthorityOption = 'YES' | 'NO' | 'REVISE' | 'DETAILS';
export type FlagshipExecutionState = 'BLOCKED' | 'QUEUED' | 'RUNNING' | 'PAUSED' | 'COMPLETED';
export type FlagshipQaState = 'PASS' | 'REWORK' | 'FAIL';
export type FlagshipReadinessState = 'PLAN_ONLY_READY' | 'OPERATOR_EXECUTION_READY' | 'RESTRICTED_BLOCKED';
export type FlagshipReadinessGateState = 'PASS' | 'CONDITIONAL' | 'BLOCKED' | 'UNPROVEN';
export type FlagshipObjectClass =
  | 'enclosures'
  | 'brackets'
  | 'mounts'
  | 'panels'
  | 'structural_interfaces'
  | 'fixtures_assembly_aids';

export interface FlagshipUploadedDesign {
  fileName: string;
  fileType: 'cad' | 'drawing' | 'image' | 'spec';
  versionLabel?: string;
}

export interface FlagshipBuildIntent {
  tenantId: string;
  userId: string;
  runtimeVariant: FlagshipRuntimeVariant;
  objectName: string;
  objectClass: FlagshipObjectClass;
  intent: string;
  quantity: number;
  maxBudget?: number;
  materialPreference?: string;
  processPreference?: string;
  dimensionsMm?: {
    length: number;
    width: number;
    height: number;
  };
  uploadedDesigns?: FlagshipUploadedDesign[];
  donorOptimization?: boolean;
  authorityDecision?: FlagshipAuthorityOption;
}

export interface FlagshipBuildPackage {
  object_name: string;
  object_class: FlagshipObjectClass;
  version: string;
  design_files: FlagshipUploadedDesign[];
  geometry_metadata: {
    source: 'parametric' | 'uploaded';
    dimensions_mm: { length: number; width: number; height: number };
    envelope_volume_mm3: number;
    thickness_band_mm: string;
    interface_points: number;
  };
  material_rules: {
    preferred_material: string;
    allowed_materials: string[];
    restrictions: string[];
  };
  process_rules: {
    preferred_process: string;
    allowed_processes: string[];
    fabrication_requires_execution_adapter: true;
    qa_hold_points: string[];
  };
  sourcing_requirements: {
    component_groups: string[];
    hardware_candidates: string[];
    donor_optimization_enabled: boolean;
  };
  cost_model: {
    quantity: number;
    baseline_hours: number;
    estimated_material_grams: number;
    baseline_currency: 'USD';
  };
  qa_rules: {
    dimensional_checks: string[];
    quality_checks: string[];
    acceptance_threshold: string;
  };
  audit_history: Array<{
    step: string;
    note: string;
    timestamp: string;
  }>;
  approval_state: FlagshipValidationState | 'PENDING_AUTHORITY';
}

export interface FlagshipValidationResult {
  state: FlagshipValidationState;
  manufacturable: boolean;
  compatibilityPassed: boolean;
  structuralNotes: string[];
  warnings: string[];
  blockedReasons: string[];
}

export interface FlagshipSourceOption {
  supplier: string;
  partLabel: string;
  category: string;
  priceUsd: number;
  availability: 'in_stock' | 'limited' | 'backorder';
  confidence: number;
  compatible: boolean;
}

export interface FlagshipSourcingResult {
  extractedComponents: string[];
  supplierOptions: FlagshipSourceOption[];
  donorOptions: FlagshipSourceOption[];
  summaryPlain: string;
}

export interface FlagshipCostResult {
  fabricationUsd: number;
  sourcedComponentsUsd: number;
  toolingAssemblyUsd: number;
  contingencyUsd: number;
  totalUsd: number;
  contingencyRate: number;
  confidenceScore: number;
  varianceTrigger: boolean;
  varianceReason: string | null;
}

export interface FlagshipAuthorityGate {
  adultSummary: string;
  thirdGradeSummary: string;
  risks: string[];
  budgetVsEstimate: string;
  fabricateVsSourceSplit: {
    fabricatePercent: number;
    sourcePercent: number;
  };
  options: FlagshipAuthorityOption[];
  approved: boolean;
  approvalReason: string;
}

export interface FlagshipFabricationExecutionAdapterStatus {
  active: boolean;
  source: 'none' | 'env' | 'connector_metadata';
  label: string;
  detail: string;
}

export interface FlagshipExecutionResult {
  state: FlagshipExecutionState;
  allowed: boolean;
  reason: string;
  machineAssignment: string | null;
}

export interface FlagshipQaResult {
  state: FlagshipQaState;
  checks: string[];
  note: string;
}

export interface FlagshipAuditEvent {
  id: string;
  flowId: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
  timestamp: string;
  hash: string;
  previousHash: string;
}

export interface FlagshipReadinessGate {
  id: string;
  label: string;
  state: FlagshipReadinessGateState;
  blocksExecution: boolean;
  summaryPlain: string;
  evidence: string[];
  blockers: string[];
}

export interface FlagshipReadinessLedger {
  state: FlagshipReadinessState;
  autonomousExecutionAllowed: false;
  truthSummaryPlain: string;
  gates: FlagshipReadinessGate[];
  blockers: string[];
  nextRequiredProof: string[];
  disclosure: string;
}

export interface FlagshipFlowResult {
  flowId: string;
  runtimeVariant: FlagshipRuntimeVariant;
  mode: FlagshipMode;
  modeReason: string;
  buildPackage: FlagshipBuildPackage;
  validation: FlagshipValidationResult;
  sourcing: FlagshipSourcingResult;
  cost: FlagshipCostResult;
  authorityGate: FlagshipAuthorityGate;
  fabricationExecutionAdapter: FlagshipFabricationExecutionAdapterStatus;
  execution: FlagshipExecutionResult;
  qa: FlagshipQaResult;
  readinessLedger: FlagshipReadinessLedger;
  audit: {
    eventCount: number;
    latestHash: string;
    events: FlagshipAuditEvent[];
  };
}

export interface FlagshipDemoScenario {
  id: 'enclosure' | 'bracket_mount' | 'vehicle_component';
  title: string;
  description: string;
  request: FlagshipBuildIntent;
}

export interface FlagshipStatusSummary {
  runtimeVariant: FlagshipRuntimeVariant;
  mode: FlagshipMode;
  executionAdapterStatus: FlagshipFabricationExecutionAdapterStatus;
  executionReady: boolean;
  systemSummaryPlain: string;
  readinessLedger: FlagshipReadinessLedger;
  demos: FlagshipDemoScenario[];
}
