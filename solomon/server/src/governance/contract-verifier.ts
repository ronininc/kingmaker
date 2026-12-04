// Solomon — Contract Verifier Runtime
// Deterministically verifies that registry, membership, and adapter contracts stay aligned.

import {
  createContractVerificationReport,
  type ContractVerificationIssue,
  type ContractVerificationReport,
} from '../../../contracts/contract-verification.js';

import {
  canAccessMerchantGovernanceAction,
  type MerchantGovernanceAction,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';

import {
  CORE_ORB_TOOL_REGISTRY,
  type OrbMembershipTier,
  type OrbRegisteredTool,
} from '../../../contracts/orb-tool-registry.js';

import { type OrbExecutionAdapter } from '../../../contracts/orb-execution-adapter.js';
import { resolveOrbMembership } from '../orb/membership-runtime.js';

export interface VerifySolomonContractsInput {
  registry?: OrbRegisteredTool[];
  adapters?: OrbExecutionAdapter[];
  sampleUserId?: string;
  sampleTier?: OrbMembershipTier;
}

const GOVERNANCE_MODES: SolomonAccessMode[] = ['CORPORATE', 'MANAGEMENT', 'CREW_TEAM'];

function issue(input: Omit<ContractVerificationIssue, 'id'>): ContractVerificationIssue {
  return {
    id: `contract_issue_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    ...input,
  };
}

function governanceActionExists(action: MerchantGovernanceAction): boolean {
  return GOVERNANCE_MODES.some((mode) => canAccessMerchantGovernanceAction(mode, action).decision !== 'BLOCK')
    || action === 'VIEW_PROPRIETARY_INTERNALS';
}

export function verifySolomonContracts(input: VerifySolomonContractsInput = {}): ContractVerificationReport {
  const registry = input.registry ?? CORE_ORB_TOOL_REGISTRY;
  const adapters = input.adapters ?? [];
  const issues: ContractVerificationIssue[] = [];
  const toolIds = new Set<string>();

  for (const tool of registry) {
    if (toolIds.has(tool.id)) {
      issues.push(issue({
        category: 'TOOL_REGISTRY',
        severity: 'ERROR',
        location: `tool:${tool.id}`,
        summaryPlain: `Duplicate tool id ${tool.id}.`,
        requiredActionPlain: 'Ensure every orb tool id is unique.',
      }));
    }
    toolIds.add(tool.id);

    if (tool.defaultMembershipTool && tool.executiveFunction) {
      issues.push(issue({
        category: 'MEMBERSHIP',
        severity: 'ERROR',
        location: `tool:${tool.id}`,
        summaryPlain: `${tool.displayName} cannot be both baseline default and executive function.`,
        requiredActionPlain: 'Mark the tool as baseline or executive, not both.',
      }));
    }

    if (tool.defaultMembershipTool && tool.requiredTier !== 'DEFAULT') {
      issues.push(issue({
        category: 'MEMBERSHIP',
        severity: 'WARNING',
        location: `tool:${tool.id}`,
        summaryPlain: `${tool.displayName} is baseline but requires ${tool.requiredTier}.`,
        requiredActionPlain: 'Baseline tools should normally use DEFAULT membership tier.',
      }));
    }

    const capabilityIds = new Set<string>();
    for (const capability of tool.capabilities) {
      if (capabilityIds.has(capability.id)) {
        issues.push(issue({
          category: 'TOOL_REGISTRY',
          severity: 'ERROR',
          location: `tool:${tool.id}/capability:${capability.id}`,
          summaryPlain: `Duplicate capability id ${capability.id} on ${tool.displayName}.`,
          requiredActionPlain: 'Ensure every capability id is unique within its tool.',
        }));
      }
      capabilityIds.add(capability.id);

      if (capability.governanceAction && !governanceActionExists(capability.governanceAction)) {
        issues.push(issue({
          category: 'GOVERNANCE_ACTION',
          severity: 'CRITICAL',
          location: `tool:${tool.id}/capability:${capability.id}`,
          summaryPlain: `${capability.governanceAction} is not recognized by merchant governance.`,
          requiredActionPlain: 'Use a canonical MerchantGovernanceAction or extend the governance contract deliberately.',
        }));
      }

      if (capability.risk === 'HIGH' || capability.risk === 'CRITICAL') {
        if (!capability.approvalRequired) {
          issues.push(issue({
            category: 'GOVERNANCE_ACTION',
            severity: 'ERROR',
            location: `tool:${tool.id}/capability:${capability.id}`,
            summaryPlain: `${capability.label} is ${capability.risk} risk but does not require approval.`,
            requiredActionPlain: 'Require approval for high or critical risk capabilities.',
          }));
        }
      }
    }
  }

  for (const adapter of adapters) {
    const tool = registry.find((candidate) => candidate.id === adapter.toolId);
    if (!tool) {
      issues.push(issue({
        category: 'ADAPTER',
        severity: 'ERROR',
        location: `adapter:${adapter.id}`,
        summaryPlain: `${adapter.id} targets unregistered tool ${adapter.toolId}.`,
        requiredActionPlain: 'Register the tool before registering an adapter for it.',
      }));
      continue;
    }

    for (const capabilityId of adapter.supportedCapabilityIds) {
      if (!tool.capabilities.some((capability) => capability.id === capabilityId)) {
        issues.push(issue({
          category: 'ADAPTER',
          severity: 'ERROR',
          location: `adapter:${adapter.id}/capability:${capabilityId}`,
          summaryPlain: `${adapter.id} supports capability ${capabilityId}, but ${tool.displayName} does not define it.`,
          requiredActionPlain: 'Align adapter supportedCapabilityIds with the registered tool capabilities.',
        }));
      }
    }
  }

  const membership = resolveOrbMembership({
    userId: input.sampleUserId ?? 'contract-verifier',
    tier: input.sampleTier ?? 'DEFAULT',
    registry,
  });

  if (!membership.baselineTools.some((tool) => tool.id === 'crm')) {
    issues.push(issue({
      category: 'MEMBERSHIP',
      severity: 'ERROR',
      location: 'membership:baseline',
      summaryPlain: 'CRM is not present as a baseline membership tool.',
      requiredActionPlain: 'Register CRM as a defaultMembershipTool.',
    }));
  }

  if (!membership.baselineTools.some((tool) => tool.id === 'governance')) {
    issues.push(issue({
      category: 'MEMBERSHIP',
      severity: 'ERROR',
      location: 'membership:baseline',
      summaryPlain: 'Governance is not present as a baseline membership tool.',
      requiredActionPlain: 'Register governance as a defaultMembershipTool.',
    }));
  }

  return createContractVerificationReport(issues);
}

export function assertSolomonContractsValid(input: VerifySolomonContractsInput = {}): ContractVerificationReport {
  const report = verifySolomonContracts(input);
  if (report.status === 'FAIL') {
    throw new Error(report.summaryPlain);
  }
  return report;
}
