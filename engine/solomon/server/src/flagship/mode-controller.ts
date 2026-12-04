import type { FlagshipAuthorityGate, FlagshipExecutionResult, FlagshipFabricationExecutionAdapterStatus, FlagshipMode, FlagshipRuntimeVariant, FlagshipValidationResult } from '../../../contracts/flagship.js';

export function resolveFlagshipMode(params: {
  runtimeVariant: FlagshipRuntimeVariant;
  executionAdapter: FlagshipFabricationExecutionAdapterStatus;
  validation: FlagshipValidationResult;
  authority: FlagshipAuthorityGate;
  operatorAuthEnforced: boolean;
  externalConnectorLicensed: boolean;
}): { mode: FlagshipMode; modeReason: string } {
  if (params.validation.state === 'BLOCKED') {
    return {
      mode: 'RESTRICTED_MODE',
      modeReason: 'Validation is blocked, so the flow is locked in restricted mode.',
    };
  }

  if (!params.executionAdapter.active) {
    return {
      mode: 'PLAN_MODE',
      modeReason: 'Fabrication is built into Solomon core, but no governed execution adapter is active, so the flow stays in plan mode.',
    };
  }

  if (params.runtimeVariant !== 'operator_mode') {
    return {
      mode: 'PLAN_MODE',
      modeReason: 'Consumer mode stays in plan-only posture even when a governed execution adapter is available.',
    };
  }

  if (!params.authority.approved) {
    return {
      mode: 'PLAN_MODE',
      modeReason: 'Authority approval has not passed yet, so execution remains blocked.',
    };
  }

  if (!params.operatorAuthEnforced) {
    return {
      mode: 'PLAN_MODE',
      modeReason: 'Operator account authentication is not enforced, so execution remains blocked even with adapter and authority inputs.',
    };
  }

  if (!params.externalConnectorLicensed) {
    return {
      mode: 'PLAN_MODE',
      modeReason: 'The current license does not allow external connector or fabrication adapter activation, so execution remains blocked.',
    };
  }

  return {
    mode: 'EXECUTION_MODE',
    modeReason: 'Fabrication core, governed execution adapter, operator authority, and governed approval are all present.',
  };
}

export function resolveExecutionGate(params: {
  mode: FlagshipMode;
  authority: FlagshipAuthorityGate;
  executionAdapter: FlagshipFabricationExecutionAdapterStatus;
  operatorAuthEnforced: boolean;
  externalConnectorLicensed: boolean;
}): FlagshipExecutionResult {
  if (params.mode !== 'EXECUTION_MODE') {
    return {
      state: 'BLOCKED',
      allowed: false,
      reason: params.mode === 'RESTRICTED_MODE'
        ? 'Execution is blocked because the build is in restricted mode.'
        : !params.executionAdapter.active
          ? 'Execution is blocked because fabrication core has no active governed execution adapter.'
          : !params.authority.approved
            ? 'Execution is blocked until authority approval passes.'
            : !params.operatorAuthEnforced
              ? 'Execution is blocked because protected operator account authentication is not enforced.'
              : !params.externalConnectorLicensed
                ? 'Execution is blocked because this license has not unlocked external connector or fabrication adapter activation.'
                : 'Execution is blocked until every readiness gate passes.',
      machineAssignment: null,
    };
  }

  if (!params.authority.approved) {
    return {
      state: 'BLOCKED',
      allowed: false,
      reason: 'Execution is blocked because the authority gate did not approve the build.',
      machineAssignment: null,
    };
  }

  return {
    state: 'QUEUED',
    allowed: true,
    reason: 'Execution is queued under operator authority with a live governed fabrication execution adapter.',
    machineAssignment: 'primary-fabrication-core',
  };
}

