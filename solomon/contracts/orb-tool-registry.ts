// Solomon — Orb Tool Registry Contracts
// Defines membership-aware, governance-bound tools the orb may orchestrate.

import { type MerchantGovernanceAction } from './merchant-governance';

export type OrbToolCategory =
  | 'CRM'
  | 'MENU'
  | 'WEBSITE'
  | 'SMS_CAMPAIGN'
  | 'CODEGEN'
  | 'FABRICATION'
  | 'ANALYTICS'
  | 'DOCUMENT'
  | 'CONNECTOR'
  | 'GOVERNANCE'
  | 'LOCAL_RUNTIME';

export type OrbMembershipTier = 'DEFAULT' | 'PILOT' | 'STANDARD' | 'PROFESSIONAL' | 'ENTERPRISE' | 'LOCAL_DEPLOYMENT';

export type OrbToolConnectionStatus = 'READY' | 'NOT_CONNECTED' | 'LOCAL_ONLY' | 'EXTERNAL_REQUIRED' | 'DISABLED' | 'UNKNOWN';

export type OrbToolAdapterStatus = 'INSTALLED' | 'PLANNED' | 'MISSING' | 'DEGRADED' | 'UNKNOWN';

export type OrbToolExecutionType = 'LOCAL_DETERMINISTIC' | 'LOCAL_MODEL_OPTIONAL' | 'EXTERNAL_CONNECTOR' | 'HYBRID' | 'MANUAL_ONLY';

export type OrbToolActionRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface OrbToolCapability {
  id: string;
  label: string;
  descriptionPlain: string;
  governanceAction: MerchantGovernanceAction | null;
  risk: OrbToolActionRisk;
  approvalRequired: boolean;
  auditRequired: boolean;
}

export interface OrbRegisteredTool {
  id: string;
  displayName: string;
  category: OrbToolCategory;
  requiredTier: OrbMembershipTier;
  connectionStatus: OrbToolConnectionStatus;
  adapterStatus: OrbToolAdapterStatus;
  executionType: OrbToolExecutionType;
  localAvailable: boolean;
  externalDependency: boolean;
  defaultMembershipTool: boolean;
  executiveFunction: boolean;
  capabilities: OrbToolCapability[];
  unavailableReasonPlain?: string | null;
}

export interface OrbMembershipProfile {
  userId: string;
  tier: OrbMembershipTier;
  enabledToolIds: string[];
  disabledToolIds?: string[];
}

export interface OrbToolAvailabilityResult {
  toolId: string;
  available: boolean;
  entitled: boolean;
  connected: boolean;
  adapterReady: boolean;
  localAvailable: boolean;
  reasonPlain: string;
}

export const ORB_MEMBERSHIP_TIER_WEIGHT: Record<OrbMembershipTier, number> = {
  DEFAULT: 0,
  PILOT: 10,
  STANDARD: 20,
  PROFESSIONAL: 30,
  ENTERPRISE: 40,
  LOCAL_DEPLOYMENT: 50,
};

export function isTierEntitled(userTier: OrbMembershipTier, requiredTier: OrbMembershipTier): boolean {
  return ORB_MEMBERSHIP_TIER_WEIGHT[userTier] >= ORB_MEMBERSHIP_TIER_WEIGHT[requiredTier];
}

export function getOrbToolAvailability(
  membership: OrbMembershipProfile,
  tool: OrbRegisteredTool,
): OrbToolAvailabilityResult {
  const disabled = membership.disabledToolIds?.includes(tool.id) ?? false;
  const explicitlyEnabled = membership.enabledToolIds.includes(tool.id);
  const defaultEntitled = tool.defaultMembershipTool && !disabled;
  const tierEntitled = !disabled && explicitlyEnabled && isTierEntitled(membership.tier, tool.requiredTier);
  const entitled = defaultEntitled || tierEntitled;
  const connected = tool.connectionStatus === 'READY' || tool.connectionStatus === 'LOCAL_ONLY';
  const adapterReady = tool.adapterStatus === 'INSTALLED' || tool.adapterStatus === 'DEGRADED';
  const available = entitled && connected && adapterReady;

  return {
    toolId: tool.id,
    available,
    entitled,
    connected,
    adapterReady,
    localAvailable: tool.localAvailable,
    reasonPlain: available
      ? `${tool.displayName} is available for orb orchestration.`
      : tool.unavailableReasonPlain ?? `${tool.displayName} is not currently available for execution.`,
  };
}

export const CORE_ORB_TOOL_REGISTRY: OrbRegisteredTool[] = [
  {
    id: 'governance',
    displayName: 'Governance Runtime',
    category: 'GOVERNANCE',
    requiredTier: 'DEFAULT',
    connectionStatus: 'LOCAL_ONLY',
    adapterStatus: 'INSTALLED',
    executionType: 'LOCAL_DETERMINISTIC',
    localAvailable: true,
    externalDependency: false,
    defaultMembershipTool: true,
    executiveFunction: false,
    capabilities: [
      {
        id: 'evaluate_action',
        label: 'Evaluate Action',
        descriptionPlain: 'Check access mode, permission, approval, and audit requirements.',
        governanceAction: 'VIEW_AUDIT_LOG',
        risk: 'LOW',
        approvalRequired: false,
        auditRequired: true,
      },
    ],
  },
  {
    id: 'crm',
    displayName: 'CRM Data Runtime',
    category: 'CRM',
    requiredTier: 'DEFAULT',
    connectionStatus: 'LOCAL_ONLY',
    adapterStatus: 'INSTALLED',
    executionType: 'LOCAL_DETERMINISTIC',
    localAvailable: true,
    externalDependency: false,
    defaultMembershipTool: true,
    executiveFunction: false,
    capabilities: [
      {
        id: 'read_crm_context',
        label: 'Read CRM Context',
        descriptionPlain: 'Use customer and merchant records as default business context.',
        governanceAction: 'VIEW_CRM_ANALYTICS',
        risk: 'LOW',
        approvalRequired: false,
        auditRequired: true,
      },
      {
        id: 'enter_crm_record',
        label: 'Enter CRM Record',
        descriptionPlain: 'Create or update customer records according to access mode.',
        governanceAction: 'ENTER_CRM_CUSTOMER',
        risk: 'MEDIUM',
        approvalRequired: false,
        auditRequired: true,
      },
    ],
  },
  {
    id: 'codegen',
    displayName: 'CodeGen',
    category: 'CODEGEN',
    requiredTier: 'PROFESSIONAL',
    connectionStatus: 'UNKNOWN',
    adapterStatus: 'PLANNED',
    executionType: 'HYBRID',
    localAvailable: false,
    externalDependency: false,
    defaultMembershipTool: false,
    executiveFunction: true,
    unavailableReasonPlain: 'CodeGen is an executive function. Orchestration is defined, but the execution adapter is not proven in this runtime.',
    capabilities: [
      {
        id: 'execute_codegen_build',
        label: 'Execute CodeGen Build',
        descriptionPlain: 'Route approved build objectives into the CodeGen system.',
        governanceAction: 'APPROVE_CODEGEN_EXECUTION',
        risk: 'HIGH',
        approvalRequired: true,
        auditRequired: true,
      },
    ],
  },
  {
    id: 'fabrication',
    displayName: 'Fabrication',
    category: 'FABRICATION',
    requiredTier: 'ENTERPRISE',
    connectionStatus: 'UNKNOWN',
    adapterStatus: 'PLANNED',
    executionType: 'HYBRID',
    localAvailable: false,
    externalDependency: false,
    defaultMembershipTool: false,
    executiveFunction: true,
    unavailableReasonPlain: 'Fabrication is an executive function. Machine/material adapter proof is still required.',
    capabilities: [
      {
        id: 'execute_fabrication_job',
        label: 'Execute Fabrication Job',
        descriptionPlain: 'Route approved fabrication work into a governed fabrication adapter.',
        governanceAction: 'APPROVE_FABRICATION_EXECUTION',
        risk: 'CRITICAL',
        approvalRequired: true,
        auditRequired: true,
      },
    ],
  },
];
