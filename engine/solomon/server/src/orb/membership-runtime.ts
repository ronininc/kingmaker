// Solomon — Orb Membership Runtime
// Resolves baseline tools, executive functions, and tool availability for orb orchestration.

import {
  CORE_ORB_TOOL_REGISTRY,
  getOrbToolAvailability,
  type OrbMembershipProfile,
  type OrbMembershipTier,
  type OrbRegisteredTool,
  type OrbToolAvailabilityResult,
} from '../../../contracts/orb-tool-registry.js';

export interface ResolveOrbMembershipInput {
  userId: string;
  tier: OrbMembershipTier;
  enabledToolIds?: string[];
  disabledToolIds?: string[];
  registry?: OrbRegisteredTool[];
}

export interface OrbMembershipRuntimeResult {
  profile: OrbMembershipProfile;
  availableTools: OrbRegisteredTool[];
  blockedTools: OrbRegisteredTool[];
  executiveTools: OrbRegisteredTool[];
  baselineTools: OrbRegisteredTool[];
  availability: OrbToolAvailabilityResult[];
  summaryPlain: string;
}

function defaultEnabledToolIds(registry: OrbRegisteredTool[]): string[] {
  return registry.filter((tool) => tool.defaultMembershipTool).map((tool) => tool.id);
}

export function resolveOrbMembership(input: ResolveOrbMembershipInput): OrbMembershipRuntimeResult {
  const registry = input.registry ?? CORE_ORB_TOOL_REGISTRY;
  const enabledToolIds = Array.from(new Set([
    ...defaultEnabledToolIds(registry),
    ...(input.enabledToolIds ?? []),
  ]));

  const profile: OrbMembershipProfile = {
    userId: input.userId,
    tier: input.tier,
    enabledToolIds,
    disabledToolIds: input.disabledToolIds ?? [],
  };

  const availability = registry.map((tool) => getOrbToolAvailability(profile, tool));
  const availableTools = registry.filter((tool) => availability.find((item) => item.toolId === tool.id)?.available);
  const blockedTools = registry.filter((tool) => !availability.find((item) => item.toolId === tool.id)?.available);
  const executiveTools = registry.filter((tool) => tool.executiveFunction);
  const baselineTools = registry.filter((tool) => tool.defaultMembershipTool);

  return {
    profile,
    availableTools,
    blockedTools,
    executiveTools,
    baselineTools,
    availability,
    summaryPlain: `${availableTools.length} tool(s) available. ${baselineTools.length} baseline tool(s) included by default. ${executiveTools.length} executive function(s) require tier, adapter, and governance readiness.`,
  };
}

export function canUseOrbTool(input: ResolveOrbMembershipInput & { toolId: string }): OrbToolAvailabilityResult {
  const result = resolveOrbMembership(input);
  const match = result.availability.find((item) => item.toolId === input.toolId);
  if (match) return match;

  return {
    toolId: input.toolId,
    available: false,
    entitled: false,
    connected: false,
    adapterReady: false,
    localAvailable: false,
    reasonPlain: `Tool ${input.toolId} is not registered for orb orchestration.`,
  };
}
