import type { ExecutionGraphNode } from './execution-graph.js';
import {
  getProviderAdapterRegistration,
  isFreshSuccessfulProviderProbe,
  type ProviderProbeReceipt,
} from './provider-adapter-registry.js';
import type { ServiceFamily, ServiceProvider } from './service-capability-registry.js';

export type ConnectorAvailability = 'AVAILABLE' | 'CONFIGURED_UNVERIFIED' | 'STAGING_ONLY' | 'CONFIG_REQUIRED' | 'UNAVAILABLE' | 'MANUAL_ONLY';
export type ConnectorActionStatus = 'STAGED' | 'READY' | 'NEEDS_APPROVAL' | 'BLOCKED' | 'EXECUTED' | 'FAILED';

export interface ConnectorReadinessEvidence {
  tenantId: string;
  probeReceipts?: ProviderProbeReceipt[];
  nowMs?: number;
  probeTtlMs?: number;
}

export interface ConnectorCapability {
  kind: ExecutionGraphNode['connectorKind'];
  displayName: string;
  availability: ConnectorAvailability;
  canRead: boolean;
  canStage: boolean;
  canExecute: boolean;
  requiresApproval: boolean;
  envKeys: string[];
  manualFallback: string;
}

export interface ConnectorActionSpec {
  nodeId: string;
  connectorKind: ExecutionGraphNode['connectorKind'];
  actionLabel: string;
  status: ConnectorActionStatus;
  authorityRequired: ExecutionGraphNode['authorityRequired'];
  approvalRequired: boolean;
  externalAction: boolean;
  capability: ConnectorCapability;
  payloadShape: Record<string, string>;
  truthfulState: string;
}

type EnvLike = Record<string, unknown>;

interface ConnectorProviderTarget {
  family: ServiceFamily;
  provider: ServiceProvider;
}

const CONNECTOR_PROVIDER_TARGETS: Partial<Record<ExecutionGraphNode['connectorKind'], ConnectorProviderTarget>> = {
  contacts: { family: 'CONTACTS', provider: 'GOOGLE' },
  calendar: { family: 'CALENDAR', provider: 'GOOGLE' },
  gmail: { family: 'EMAIL', provider: 'GMAIL' },
  sms: { family: 'SMS', provider: 'TWILIO' },
  shopify: { family: 'ECOMMERCE', provider: 'SHOPIFY' },
  website: { family: 'WEBSITE', provider: 'GENERIC' },
  crm: { family: 'CRM', provider: 'GENERIC' },
  repository: { family: 'DEVOPS', provider: 'GITHUB' },
};

const registry: ConnectorCapability[] = [
  {
    kind: 'approval_gate',
    displayName: 'Approval Gate',
    availability: 'AVAILABLE',
    canRead: true,
    canStage: true,
    canExecute: false,
    requiresApproval: true,
    envKeys: [],
    manualFallback: 'Ask the authorized user to approve, reject, or override with audit logging.',
  },
  {
    kind: 'contacts',
    displayName: 'Contacts',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: false,
    requiresApproval: false,
    envKeys: ['GOOGLE_CONTACTS_ACCESS'],
    manualFallback: 'Use local CRM records or manual contact entry.',
  },
  {
    kind: 'calendar',
    displayName: 'Calendar',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['GOOGLE_CALENDAR_ACCESS'],
    manualFallback: 'Generate event details for manual calendar creation.',
  },
  {
    kind: 'gmail',
    displayName: 'Gmail',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['GMAIL_ACCESS'],
    manualFallback: 'Create draft email text and recipient list for manual send.',
  },
  {
    kind: 'sms',
    displayName: 'SMS',
    availability: 'CONFIG_REQUIRED',
    canRead: false,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['SMS_PROVIDER', 'SMS_API_KEY'],
    manualFallback: 'Prepare SMS copy and phone list for manual sending.',
  },
  {
    kind: 'instagram',
    displayName: 'Instagram',
    availability: 'MANUAL_ONLY',
    canRead: false,
    canStage: true,
    canExecute: false,
    requiresApproval: true,
    envKeys: [],
    manualFallback: 'Prepare Instagram call instruction for manual action; no fake call execution.',
  },
  {
    kind: 'shopify',
    displayName: 'Shopify',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'],
    manualFallback: 'Generate store structure and product catalog package for manual Shopify setup.',
  },
  {
    kind: 'supplier_sourcing',
    displayName: 'Supplier Sourcing',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: false,
    requiresApproval: false,
    envKeys: ['INTERNET_ACQUISITION_ACCESS'],
    manualFallback: 'List sourcing questions and required supplier proof fields for manual research.',
  },
  {
    kind: 'catalog_builder',
    displayName: 'Catalog Builder',
    availability: 'AVAILABLE',
    canRead: true,
    canStage: true,
    canExecute: false,
    requiresApproval: false,
    envKeys: [],
    manualFallback: 'Build catalog records locally without publishing.',
  },
  {
    kind: 'website',
    displayName: 'Website Publisher',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['WEBSITE_DEPLOY_ACCESS'],
    manualFallback: 'Generate deploy package and instructions for manual site attachment.',
  },
  {
    kind: 'crm',
    displayName: 'CRM',
    availability: 'AVAILABLE',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: false,
    envKeys: [],
    manualFallback: 'Use Solomon internal CRM records.',
  },
  {
    kind: 'repository',
    displayName: 'Repository',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['GITHUB_ACCESS'],
    manualFallback: 'Generate code patch instructions for manual repository update.',
  },
  {
    kind: 'database',
    displayName: 'Database',
    availability: 'CONFIG_REQUIRED',
    canRead: true,
    canStage: true,
    canExecute: true,
    requiresApproval: true,
    envKeys: ['DB'],
    manualFallback: 'Generate migration SQL and verification checklist for manual database application.',
  },
  {
    kind: 'manual',
    displayName: 'Manual Action',
    availability: 'MANUAL_ONLY',
    canRead: false,
    canStage: true,
    canExecute: false,
    requiresApproval: false,
    envKeys: [],
    manualFallback: 'Provide exact manual next step.',
  },
];

function envHas(env: EnvLike, key: string): boolean {
  return Boolean(env[key]);
}

export function listConnectorCapabilities(env: EnvLike = {}, evidence?: ConnectorReadinessEvidence): ConnectorCapability[] {
  return registry.map((capability) => {
    if (capability.availability === 'AVAILABLE' || capability.availability === 'MANUAL_ONLY') return capability;
    const configured = capability.envKeys.length > 0 && capability.envKeys.every((key) => envHas(env, key));
    if (!configured) return { ...capability, availability: 'CONFIG_REQUIRED' };

    const target = CONNECTOR_PROVIDER_TARGETS[capability.kind];
    if (!target) return { ...capability, availability: 'CONFIGURED_UNVERIFIED' };

    const registration = getProviderAdapterRegistration(target.family, target.provider);
    if (registration.executionClass === 'STAGING_ONLY') {
      return { ...capability, availability: 'STAGING_ONLY' };
    }
    if (!registration.callable || !evidence?.tenantId) {
      return { ...capability, availability: 'CONFIGURED_UNVERIFIED' };
    }

    const receipt = evidence.probeReceipts?.find((candidate) =>
      candidate.tenantId === evidence.tenantId
        && candidate.family === target.family
        && candidate.provider === target.provider,
    );
    const probeFresh = isFreshSuccessfulProviderProbe({
      receipt,
      tenantId: evidence.tenantId,
      family: target.family,
      provider: target.provider,
      nowMs: evidence.nowMs,
      ttlMs: evidence.probeTtlMs,
    });
    return { ...capability, availability: probeFresh ? 'AVAILABLE' : 'CONFIGURED_UNVERIFIED' };
  });
}

export function getConnectorCapability(
  kind: ExecutionGraphNode['connectorKind'],
  env: EnvLike = {},
  evidence?: ConnectorReadinessEvidence,
): ConnectorCapability {
  return listConnectorCapabilities(env, evidence).find((capability) => capability.kind === kind) ?? registry[registry.length - 1];
}

export function actionSpecForNode(
  node: ExecutionGraphNode,
  env: EnvLike = {},
  evidence?: ConnectorReadinessEvidence,
): ConnectorActionSpec {
  const capability = getConnectorCapability(node.connectorKind, env, evidence);
  const executionReady = capability.availability === 'AVAILABLE';
  const configurationMissing = capability.availability === 'CONFIG_REQUIRED' || capability.availability === 'UNAVAILABLE';
  const approvalRequired = node.approvalRequired || capability.requiresApproval;
  const status: ConnectorActionStatus = capability.availability === 'MANUAL_ONLY'
    ? 'STAGED'
    : configurationMissing
      ? 'BLOCKED'
      : !executionReady
        ? 'STAGED'
        : approvalRequired
          ? 'NEEDS_APPROVAL'
          : capability.canExecute
            ? 'READY'
            : 'STAGED';

  return {
    nodeId: node.id,
    connectorKind: node.connectorKind,
    actionLabel: node.label,
    status,
    authorityRequired: node.authorityRequired,
    approvalRequired,
    externalAction: node.externalAction,
    capability,
    payloadShape: payloadShapeFor(node.connectorKind),
    truthfulState: truthfulStateFor(node.connectorKind, capability, status),
  };
}

export function actionSpecsForGraph(
  nodes: ExecutionGraphNode[],
  env: EnvLike = {},
  evidence?: ConnectorReadinessEvidence,
): ConnectorActionSpec[] {
  return nodes.map((node) => actionSpecForNode(node, env, evidence));
}

function payloadShapeFor(kind: ExecutionGraphNode['connectorKind']): Record<string, string> {
  switch (kind) {
    case 'calendar':
      return { title: 'string', startTime: 'ISODateString', endTime: 'ISODateString', attendees: 'email[]', meetingLink: 'generated|string' };
    case 'gmail':
      return { to: 'email[]', subject: 'string', body: 'string', mode: 'draft|send_after_approval' };
    case 'sms':
      return { to: 'phone[]', body: 'string', consentProof: 'required' };
    case 'instagram':
      return { handle: 'string', action: 'manual_call_instruction' };
    case 'shopify':
      return { storeDomain: 'string', products: 'catalog_item[]', publishMode: 'draft|live_after_approval' };
    case 'supplier_sourcing':
      return { productTypes: 'string[]', qualityThreshold: 'string', priceProof: 'required' };
    case 'catalog_builder':
      return { items: 'catalog_item[]', markupPercent: 'number', unknowns: 'string[]' };
    case 'website':
      return { route: 'string', embedTarget: 'string', deployMode: 'staged|live_after_approval' };
    case 'crm':
      return { segment: 'string', records: 'crm_customer[]', updateMode: 'stage|apply' };
    default:
      return { instruction: 'string', proof: 'optional|required' };
  }
}

function truthfulStateFor(kind: ExecutionGraphNode['connectorKind'], capability: ConnectorCapability, status: ConnectorActionStatus): string {
  if (status === 'BLOCKED') return `${capability.displayName} is not configured. I can stage instructions but cannot execute this connector.`;
  if (capability.availability === 'STAGING_ONLY') return `${capability.displayName} is configured, but its registered adapter is staging-only. No external action was executed.`;
  if (capability.availability === 'CONFIGURED_UNVERIFIED') return `${capability.displayName} is configured but unverified. A callable adapter and fresh successful probe are required before execution.`;
  if (status === 'NEEDS_APPROVAL') return `${capability.displayName} action is staged and requires approval before external execution.`;
  if (capability.availability === 'MANUAL_ONLY') return `${capability.displayName} is manual-only. I will not pretend to perform this action.`;
  return `${capability.displayName} action is ${status.toLowerCase()}.`;
}
