import type { FlagshipAuthorityGate, FlagshipExecutionResult, FlagshipFabricationExecutionAdapterStatus, FlagshipMode } from '../../../contracts/flagship.js';
import { resolveExecutionGate } from './mode-controller.js';

export function monitorExecutionReadiness(params: {
  mode: FlagshipMode;
  authority: FlagshipAuthorityGate;
  executionAdapter: FlagshipFabricationExecutionAdapterStatus;
  operatorAuthEnforced: boolean;
  externalConnectorLicensed: boolean;
}): FlagshipExecutionResult {
  return resolveExecutionGate(params);
}

