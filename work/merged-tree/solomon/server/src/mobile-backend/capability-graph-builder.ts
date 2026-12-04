import type { CapabilityResolutionPlan } from './capability-resolution-engine.js';
import type { ConnectorKind, ExecutionGraphNode } from './execution-graph.js';
import type { ServiceCapability, ServiceFamily } from './service-capability-registry.js';

export interface CapabilityGraphBuildInput {
  objectiveId: string;
  planId: string;
  capabilityPlan: CapabilityResolutionPlan;
}

export interface CapabilityGraphBuildResult {
  nodes: ExecutionGraphNode[];
  summary: string;
  blockedFamilies: ServiceFamily[];
  approvalRequiredNodeIds: string[];
}

function nodeId(capability: ServiceCapability, index: number): string {
  return `capability:${capability.family}:${capability.provider}:${capability.method}:${index}`;
}

function manualNode(input: CapabilityGraphBuildInput, family: ServiceFamily, index: number): ExecutionGraphNode {
  return {
    id: `manual:${family}:${index}`,
    planId: input.planId,
    label: `Manual fallback for ${family}`,
    description: `Prepare manual operating instructions because ${family} is not currently executable through a configured provider.`,
    connectorKind: 'manual',
    authorityRequired: 'DRAFT',
    status: 'NEEDS_APPROVAL',
    dependsOn: [],
    externalAction: false,
    approvalRequired: true,
    proofRequired: true,
  };
}

function connectorKindFor(capability: ServiceCapability): ConnectorKind {
  if (capability.family === 'EMAIL') return 'gmail';
  if (capability.family === 'CALENDAR') return 'calendar';
  if (capability.family === 'CONTACTS') return 'contacts';
  if (capability.family === 'SMS') return 'sms';
  if (capability.family === 'ECOMMERCE') return 'shopify';
  if (capability.family === 'WEBSITE') return 'website';
  if (capability.family === 'DEVOPS') return 'repository';
  if (capability.family === 'CRM') return 'crm';
  if (capability.family === 'PAYMENTS') return 'database';
  if (capability.family === 'FILES' || capability.family === 'DOCUMENTS') return 'database';
  if (capability.family === 'ANALYTICS') return 'database';
  if (capability.family === 'WEBHOOK') return 'manual';
  if (capability.family === 'CUSTOM_API') return 'manual';
  return 'manual';
}

function buildNode(input: CapabilityGraphBuildInput, capability: ServiceCapability, index: number, dependsOn: string[]): ExecutionGraphNode {
  return {
    id: nodeId(capability, index),
    planId: input.planId,
    label: capability.label,
    description: capability.description,
    connectorKind: connectorKindFor(capability),
    authorityRequired: capability.authorityRequired,
    status: capability.approvalRequired ? 'NEEDS_APPROVAL' : 'READY',
    dependsOn,
    externalAction: capability.externalAction,
    approvalRequired: capability.approvalRequired,
    proofRequired: true,
  };
}

function selectedCapabilities(plan: CapabilityResolutionPlan): ServiceCapability[] {
  const selected = new Set(plan.selectedCapabilityIds);
  return plan.families.flatMap((family) => family.defaultCapabilities)
    .filter((item) => selected.has(item.capability.id))
    .map((item) => item.capability);
}

export function buildCapabilityGraph(input: CapabilityGraphBuildInput): CapabilityGraphBuildResult {
  const capabilities = selectedCapabilities(input.capabilityPlan);
  const nodes: ExecutionGraphNode[] = [];
  const blockedFamilies: ServiceFamily[] = [];
  let previous: string[] = [];

  capabilities.forEach((capability, index) => {
    const node = buildNode(input, capability, index, previous);
    nodes.push(node);
    previous = [node.id];
  });

  input.capabilityPlan.families
    .filter((family) => family.status === 'CONFIG_REQUIRED' || family.status === 'UNSUPPORTED')
    .forEach((family, index) => {
      blockedFamilies.push(family.family);
      nodes.push(manualNode(input, family.family, index));
    });

  return {
    nodes,
    summary: `Built ${nodes.length} capability-derived execution node(s) from ${input.capabilityPlan.families.length} service family requirement(s).`,
    blockedFamilies,
    approvalRequiredNodeIds: nodes.filter((node) => node.approvalRequired).map((node) => node.id),
  };
}
