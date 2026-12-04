// Solomon — Orb Execution Adapter Contracts
// Universal execution interface between the orb and every governed tool.

import { type MerchantGovernanceAction, type SolomonAccessMode } from './merchant-governance';
import { type OrbToolActionRisk } from './orb-tool-registry';

export type OrbExecutionAdapterStatus = 'READY' | 'DEGRADED' | 'PLANNED' | 'MISSING' | 'DISABLED' | 'UNKNOWN';

export type OrbExecutionState =
  | 'QUEUED'
  | 'AWAITING_APPROVAL'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'BLOCKED'
  | 'CANCELLED'
  | 'DEGRADED';

export type OrbExecutionFailureCode =
  | 'NONE'
  | 'TOOL_NOT_REGISTERED'
  | 'MEMBERSHIP_NOT_ENTITLED'
  | 'ADAPTER_NOT_READY'
  | 'GOVERNANCE_BLOCKED'
  | 'APPROVAL_REQUIRED'
  | 'VALIDATION_FAILED'
  | 'TOOL_RUNTIME_FAILED'
  | 'EXTERNAL_SERVICE_UNAVAILABLE'
  | 'LOCAL_RESOURCE_UNAVAILABLE'
  | 'UNKNOWN_FAILURE';

export interface OrbExecutionContext {
  userId: string;
  workspaceId: string;
  workspaceName: string;
  accessMode: SolomonAccessMode;
  toolId: string;
  capabilityId: string;
}

export interface OrbExecutionRequest {
  id: string;
  context: OrbExecutionContext;
  naturalLanguageRequest: string;
  objectivePlain: string;
  governanceAction: MerchantGovernanceAction | null;
  risk: OrbToolActionRisk;
  approvalRequired: boolean;
  input: Record<string, unknown>;
  createdAt: string;
}

export interface OrbExecutionReplayMetadata {
  replayId: string;
  requestHash: string;
  adapterId: string;
  toolId: string;
  createdAt: string;
}

export interface OrbExecutionResult {
  requestId: string;
  state: OrbExecutionState;
  failureCode: OrbExecutionFailureCode;
  output: Record<string, unknown> | null;
  auditEventId?: string | null;
  replay?: OrbExecutionReplayMetadata | null;
  summaryPlain: string;
  nextActionPlain: string;
  completedAt: string;
}

export interface OrbExecutionAdapter {
  id: string;
  toolId: string;
  status: OrbExecutionAdapterStatus;
  supportedCapabilityIds: string[];
  localCapable: boolean;
  externalDependency: boolean;
  describe(): string;
  validate(request: OrbExecutionRequest): OrbExecutionResult | null;
  execute(request: OrbExecutionRequest): Promise<OrbExecutionResult> | OrbExecutionResult;
}

export function createBlockedExecutionResult(
  request: OrbExecutionRequest,
  failureCode: OrbExecutionFailureCode,
  summaryPlain: string,
  nextActionPlain: string,
): OrbExecutionResult {
  return {
    requestId: request.id,
    state: failureCode === 'APPROVAL_REQUIRED' ? 'AWAITING_APPROVAL' : 'BLOCKED',
    failureCode,
    output: null,
    auditEventId: null,
    replay: null,
    summaryPlain,
    nextActionPlain,
    completedAt: new Date().toISOString(),
  };
}

export function createSucceededExecutionResult(
  request: OrbExecutionRequest,
  output: Record<string, unknown>,
  summaryPlain: string,
  nextActionPlain: string,
): OrbExecutionResult {
  return {
    requestId: request.id,
    state: 'SUCCEEDED',
    failureCode: 'NONE',
    output,
    auditEventId: null,
    replay: null,
    summaryPlain,
    nextActionPlain,
    completedAt: new Date().toISOString(),
  };
}
