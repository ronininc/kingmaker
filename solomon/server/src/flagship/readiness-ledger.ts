import type {
  FlagshipAuthorityGate,
  FlagshipExecutionResult,
  FlagshipFabricationExecutionAdapterStatus,
  FlagshipMode,
  FlagshipReadinessGate,
  FlagshipReadinessGateState,
  FlagshipReadinessLedger,
  FlagshipRuntimeVariant,
  FlagshipValidationResult,
} from '../../../contracts/flagship.js';
import type { OperatorAuthState, ProductLicenseStatus } from '../../../contracts/types.js';

function gate(params: {
  id: string;
  label: string;
  state: FlagshipReadinessGateState;
  blocksExecution: boolean;
  summaryPlain: string;
  evidence?: string[];
  blockers?: string[];
}): FlagshipReadinessGate {
  return {
    id: params.id,
    label: params.label,
    state: params.state,
    blocksExecution: params.blocksExecution,
    summaryPlain: params.summaryPlain,
    evidence: params.evidence ?? [],
    blockers: params.blockers ?? [],
  };
}

function validationGate(validation?: FlagshipValidationResult): FlagshipReadinessGate {
  if (!validation) {
    return gate({
      id: 'build_validation',
      label: 'Build validation',
      state: 'UNPROVEN',
      blocksExecution: true,
      summaryPlain: 'No specific build has been validated yet.',
      blockers: ['Run a governed flagship flow for a concrete build package.'],
    });
  }

  if (validation.state === 'BLOCKED') {
    return gate({
      id: 'build_validation',
      label: 'Build validation',
      state: 'BLOCKED',
      blocksExecution: true,
      summaryPlain: 'Validation blocked the build package.',
      evidence: validation.structuralNotes,
      blockers: validation.blockedReasons,
    });
  }

  if (validation.state === 'CONDITIONAL') {
    return gate({
      id: 'build_validation',
      label: 'Build validation',
      state: 'CONDITIONAL',
      blocksExecution: false,
      summaryPlain: 'Validation passed with warnings that must remain visible.',
      evidence: validation.structuralNotes,
      blockers: validation.warnings,
    });
  }

  return gate({
    id: 'build_validation',
    label: 'Build validation',
    state: 'PASS',
    blocksExecution: false,
    summaryPlain: 'The build package passed the current validation envelope.',
    evidence: validation.structuralNotes,
  });
}

function authorityGate(authority?: FlagshipAuthorityGate, validation?: FlagshipValidationResult): FlagshipReadinessGate {
  if (!authority) {
    return gate({
      id: 'authority_gate',
      label: 'Authority gate',
      state: 'UNPROVEN',
      blocksExecution: true,
      summaryPlain: 'No authority decision is attached to a specific build.',
      blockers: ['Record a governed authority decision after validation and cost review.'],
    });
  }

  if (authority.approved) {
    return gate({
      id: 'authority_gate',
      label: 'Authority gate',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: authority.approvalReason,
      evidence: [authority.budgetVsEstimate, authority.adultSummary],
    });
  }

  return gate({
    id: 'authority_gate',
    label: 'Authority gate',
    state: validation?.state === 'BLOCKED' ? 'BLOCKED' : 'UNPROVEN',
    blocksExecution: true,
    summaryPlain: authority.approvalReason,
    blockers: authority.risks.length > 0 ? authority.risks : [authority.approvalReason],
  });
}

function runtimeGate(runtimeVariant: FlagshipRuntimeVariant): FlagshipReadinessGate {
  if (runtimeVariant === 'operator_mode') {
    return gate({
      id: 'runtime_variant',
      label: 'Runtime variant',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: 'Operator mode was requested for this flow.',
      evidence: ['runtimeVariant=operator_mode'],
    });
  }

  return gate({
    id: 'runtime_variant',
    label: 'Runtime variant',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: 'Consumer mode is intentionally plan-only.',
    blockers: ['Switch to operator_mode only after protected operator controls are in place.'],
  });
}

function operatorAuthGate(operatorAuth: OperatorAuthState): FlagshipReadinessGate {
  if (operatorAuth.enforced) {
    return gate({
      id: 'operator_identity',
      label: 'Operator identity',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: operatorAuth.message,
      evidence: operatorAuth.warningFlags,
    });
  }

  return gate({
    id: 'operator_identity',
    label: 'Operator identity',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: operatorAuth.message,
    blockers: operatorAuth.warningFlags.length > 0 ? operatorAuth.warningFlags : ['ADMIN_BOOTSTRAP_REQUIRED'],
  });
}

function licenseGate(license: ProductLicenseStatus): FlagshipReadinessGate {
  if (license.features.externalConnectorActivationAllowed) {
    return gate({
      id: 'license_scope',
      label: 'License scope',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: license.summaryPlain,
      evidence: [`activationState=${license.activationState}`, `tier=${license.tier}`],
    });
  }

  return gate({
    id: 'license_scope',
    label: 'License scope',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: license.summaryPlain,
    blockers: license.warningFlags.length > 0 ? license.warningFlags : ['EXTERNAL_CONNECTORS_LOCKED'],
  });
}

function adapterGate(executionAdapter: FlagshipFabricationExecutionAdapterStatus): FlagshipReadinessGate {
  if (executionAdapter.active) {
    return gate({
      id: 'execution_adapter',
      label: 'Execution adapter',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: executionAdapter.detail,
      evidence: [`source=${executionAdapter.source}`, `label=${executionAdapter.label}`],
    });
  }

  return gate({
    id: 'execution_adapter',
    label: 'Execution adapter',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: executionAdapter.detail,
    blockers: ['Register an approved fabrication execution adapter before queuing physical work.'],
  });
}

function auditGate(auditVerified?: boolean): FlagshipReadinessGate {
  if (auditVerified === undefined) {
    return gate({
      id: 'audit_chain',
      label: 'Audit chain',
      state: 'UNPROVEN',
      blocksExecution: true,
      summaryPlain: 'No flow audit chain exists for status-only readiness.',
      blockers: ['Run a flagship flow and verify the resulting audit hash chain.'],
    });
  }

  if (auditVerified) {
    return gate({
      id: 'audit_chain',
      label: 'Audit chain',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: 'The flagship audit hash chain verified for this flow.',
      evidence: ['verifyFlagshipAuditFlow=true'],
    });
  }

  return gate({
    id: 'audit_chain',
    label: 'Audit chain',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: 'The flagship audit hash chain did not verify.',
    blockers: ['Repair the audit trail before any execution claim.'],
  });
}

function executionGate(params: {
  mode?: FlagshipMode;
  execution?: FlagshipExecutionResult;
}): FlagshipReadinessGate {
  if (!params.mode || !params.execution) {
    return gate({
      id: 'execution_monitor',
      label: 'Execution monitor',
      state: 'UNPROVEN',
      blocksExecution: true,
      summaryPlain: 'No specific execution decision has been evaluated yet.',
      blockers: ['Run a governed flagship flow before claiming execution readiness.'],
    });
  }

  if (params.mode === 'EXECUTION_MODE' && params.execution.allowed) {
    return gate({
      id: 'execution_monitor',
      label: 'Execution monitor',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: params.execution.reason,
      evidence: params.execution.machineAssignment ? [`machineAssignment=${params.execution.machineAssignment}`] : [],
    });
  }

  return gate({
    id: 'execution_monitor',
    label: 'Execution monitor',
    state: 'BLOCKED',
    blocksExecution: true,
    summaryPlain: params.execution.reason,
    blockers: [params.execution.reason],
  });
}

export function buildFlagshipReadinessLedger(params: {
  runtimeVariant: FlagshipRuntimeVariant;
  validation?: FlagshipValidationResult;
  authority?: FlagshipAuthorityGate;
  executionAdapter: FlagshipFabricationExecutionAdapterStatus;
  license: ProductLicenseStatus;
  operatorAuth: OperatorAuthState;
  mode?: FlagshipMode;
  execution?: FlagshipExecutionResult;
  auditVerified?: boolean;
}): FlagshipReadinessLedger {
  const gates = [
    gate({
      id: 'planning_pipeline',
      label: 'Planning pipeline',
      state: 'PASS',
      blocksExecution: false,
      summaryPlain: 'Request normalization, design packaging, sourcing, cost, QA, and audit modules are available.',
      evidence: ['flagship_pipeline_loaded'],
    }),
    validationGate(params.validation),
    runtimeGate(params.runtimeVariant),
    operatorAuthGate(params.operatorAuth),
    licenseGate(params.license),
    adapterGate(params.executionAdapter),
    authorityGate(params.authority, params.validation),
    executionGate({ mode: params.mode, execution: params.execution }),
    auditGate(params.auditVerified),
  ];

  const blockers = gates
    .filter((item) => item.blocksExecution && item.state !== 'PASS')
    .flatMap((item) => item.blockers.length > 0 ? item.blockers : [item.summaryPlain]);

  const hardBlocked = params.validation?.state === 'BLOCKED' || params.auditVerified === false;
  const operatorExecutionReady = params.mode === 'EXECUTION_MODE'
    && params.execution?.allowed === true
    && params.operatorAuth.enforced
    && params.license.features.externalConnectorActivationAllowed;

  const state: FlagshipReadinessLedger['state'] = hardBlocked
    ? 'RESTRICTED_BLOCKED'
    : operatorExecutionReady
      ? 'OPERATOR_EXECUTION_READY'
      : 'PLAN_ONLY_READY';

  const nextRequiredProof = state === 'OPERATOR_EXECUTION_READY'
    ? ['Capture machine telemetry, QA hold-point evidence, and completion audit before claiming physical completion.']
    : blockers.length > 0
      ? blockers
      : ['Attach concrete flow proof before escalating beyond plan-only readiness.'];

  return {
    state,
    autonomousExecutionAllowed: false,
    truthSummaryPlain: state === 'OPERATOR_EXECUTION_READY'
      ? 'The flow is ready to queue governed operator-controlled execution. It is not autonomous execution.'
      : state === 'RESTRICTED_BLOCKED'
        ? 'The flow is restricted by hard blockers. It cannot queue execution.'
        : 'The flagship system is plan-only ready. Execution remains blocked until all operator, license, adapter, authority, validation, and audit gates pass.',
    gates,
    blockers,
    nextRequiredProof,
    disclosure: 'This ledger reports evidence-backed readiness only. It does not claim full autonomy, physical completion, production release, or civilization-scale readiness without proof.',
  };
}
