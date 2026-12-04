// Solomon — Orb Execution Runtime
// Turns orb intent into governed adapter execution.

import {
  CORE_ORB_TOOL_REGISTRY,
  type OrbMembershipTier,
  type OrbRegisteredTool,
} from '../../../contracts/orb-tool-registry.js';

import {
  createBlockedExecutionResult,
  type OrbExecutionAdapter,
  type OrbExecutionRequest,
  type OrbExecutionResult,
} from '../../../contracts/orb-execution-adapter.js';

import { resolveOrbMembership } from './membership-runtime.js';
import { enforceMerchantApproval } from '../governance/merchant-approval-middleware.js';
import { merchantAuditStore } from '../governance/merchant-audit-store.js';
import { merchantGovernanceEngine } from '../governance/merchant-governance-engine.js';

export interface OrbExecutionRuntimeInput {
  request: OrbExecutionRequest;
  userTier: OrbMembershipTier;
  enabledToolIds?: string[];
  disabledToolIds?: string[];
  registry?: OrbRegisteredTool[];
  adapters?: OrbExecutionAdapter[];
}

export interface OrbExecutionRuntimeResult {
  result: OrbExecutionResult;
  tool: OrbRegisteredTool | null;
  adapter: OrbExecutionAdapter | null;
  summaryPlain: string;
}

function findCapability(tool: OrbRegisteredTool, capabilityId: string) {
  return tool.capabilities.find((capability) => capability.id === capabilityId) ?? null;
}

function adapterSupports(adapter: OrbExecutionAdapter, capabilityId: string): boolean {
  return adapter.supportedCapabilityIds.includes(capabilityId);
}

export async function executeOrbRequest(input: OrbExecutionRuntimeInput): Promise<OrbExecutionRuntimeResult> {
  const registry = input.registry ?? CORE_ORB_TOOL_REGISTRY;
  const adapters = input.adapters ?? [];
  const { request } = input;

  const membership = resolveOrbMembership({
    userId: request.context.userId,
    tier: input.userTier,
    enabledToolIds: input.enabledToolIds,
    disabledToolIds: input.disabledToolIds,
    registry,
  });

  const tool = registry.find((candidate) => candidate.id === request.context.toolId) ?? null;
  if (!tool) {
    const result = createBlockedExecutionResult(
      request,
      'TOOL_NOT_REGISTERED',
      `Tool ${request.context.toolId} is not registered for orb orchestration.`,
      'Register the tool before attempting execution.',
    );
    return { result, tool: null, adapter: null, summaryPlain: result.summaryPlain };
  }

  const availability = membership.availability.find((item) => item.toolId === tool.id);
  if (!availability?.available) {
    const result = createBlockedExecutionResult(
      request,
      availability?.entitled ? 'ADAPTER_NOT_READY' : 'MEMBERSHIP_NOT_ENTITLED',
      availability?.reasonPlain ?? `${tool.displayName} is unavailable.`,
      tool.executiveFunction
        ? 'Upgrade entitlement, connect the adapter, or wait until the executive function is available.'
        : 'Resolve local tool availability before execution.',
    );
    return { result, tool, adapter: null, summaryPlain: result.summaryPlain };
  }

  const capability = findCapability(tool, request.context.capabilityId);
  if (!capability) {
    const result = createBlockedExecutionResult(
      request,
      'VALIDATION_FAILED',
      `Capability ${request.context.capabilityId} is not registered on ${tool.displayName}.`,
      'Select a registered capability before execution.',
    );
    return { result, tool, adapter: null, summaryPlain: result.summaryPlain };
  }

  if (capability.governanceAction) {
    const approval = enforceMerchantApproval({
      workspaceId: request.context.workspaceId,
      workspaceName: request.context.workspaceName,
      actor: {
        id: request.context.userId,
        displayName: request.context.userId,
        accessMode: request.context.accessMode,
      },
      action: capability.governanceAction,
      actionLabel: `Orb execution request: ${tool.displayName} / ${capability.label}`,
      observedFact: request.objectivePlain,
      recommendedActions: [`Proceed with ${tool.displayName} only if governance permits execution.`],
    });

    if (!approval.allowed) {
      const result = createBlockedExecutionResult(
        request,
        approval.escalated ? 'APPROVAL_REQUIRED' : 'GOVERNANCE_BLOCKED',
        approval.decision.reasonPlain,
        approval.nextStepPlain,
      );
      return { result, tool, adapter: null, summaryPlain: result.summaryPlain };
    }
  }

  const adapter = adapters.find((candidate) => candidate.toolId === tool.id && adapterSupports(candidate, capability.id)) ?? null;
  if (!adapter || adapter.status !== 'READY') {
    const result = createBlockedExecutionResult(
      request,
      'ADAPTER_NOT_READY',
      `${tool.displayName} is entitled and governance-approved, but no ready adapter can execute ${capability.label}.`,
      'Queue the request or install the required adapter.',
    );
    return { result, tool, adapter, summaryPlain: result.summaryPlain };
  }

  const validationResult = adapter.validate(request);
  if (validationResult) {
    return { result: validationResult, tool, adapter, summaryPlain: validationResult.summaryPlain };
  }

  const result = await adapter.execute(request);

  merchantAuditStore.addAuditEvent(merchantGovernanceEngine.createAuditEvent({
    workspaceId: request.context.workspaceId,
    workspaceName: request.context.workspaceName,
    action: `Orb execution result: ${tool.displayName}`,
    actor: {
      id: request.context.userId,
      displayName: request.context.userId,
      accessMode: request.context.accessMode,
    },
    status: result.state === 'SUCCEEDED' ? 'COMPLETED' : result.state === 'FAILED' ? 'FAILED' : 'LOGGED',
    failureLevel: 'SYSTEM',
    originatingLevel: 'SYSTEM',
    affectedLevel: 'SYSTEM',
    observedFact: result.summaryPlain,
    downstreamImpact: result.nextActionPlain,
    recommendedActions: [result.nextActionPlain],
    approvalRequired: null,
  }));

  return { result, tool, adapter, summaryPlain: result.summaryPlain };
}
