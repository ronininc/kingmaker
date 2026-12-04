import { appendLedger } from '../storage/ledger.js';
import { readEnvFile, readRuntimeConnectorConfig } from '../providers/config-store.js';
import { getProviderCatalog } from '../providers/provider-registry.js';
import { getOllamaLocalProviderStatus } from './ollama-local-provider.js';
import { configureConnector, getConnectorConfiguration } from '../connectors/connector-runtime.js';
import { resolveCloverEnvironment, isCloverEnvironmentError } from '../connectors/clover-environment.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import {
  getGoogleWorkspaceVaultStatus,
  GOOGLE_SERVICE_REQUIRED_SCOPES,
  readGoogleWorkspaceAccessToken,
} from './google-workspace-readonly-auth.js';

export type ServiceConnectionStatus =
  | 'READY_TO_CONNECT'
  | 'CONFIG_REQUIRED'
  | 'CONNECTED'
  | 'TEST_PASSED'
  | 'ACTIVE'
  | 'UNAVAILABLE'
  | 'PREVIEW';

export type ServiceCapability =
  | 'read'
  | 'search'
  | 'summarize'
  | 'draft'
  | 'create'
  | 'update'
  | 'delete'
  | 'bulkModify';

export type ServiceActionOperation = ServiceCapability;
export type ServiceActionRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ServiceActionExecutionPath =
  | 'SOLOMON_NATIVE_PROVIDER_READ'
  | 'SOLOMON_LOCAL_OPERATION'
  | 'SOLOMON_LOCAL_MODEL'
  | 'CONNECTOR_ORCHESTRATION_REQUIRED'
  | 'UNAVAILABLE';

export interface ServiceActionContract {
  serviceId: string;
  actionId: string;
  label: string;
  operation: ServiceActionOperation;
  riskLevel: ServiceActionRiskLevel;
  requiresApproval: boolean;
  requiresHighRiskMode: boolean;
  auditEventType: string;
  inputSchema: Record<string, string>;
  outputSchema: Record<string, string>;
  failureMode: string;
  enabled: boolean;
  executionPath: ServiceActionExecutionPath;
  implementationOwner: 'SOLOMON_CORE';
  providerBoundary: 'EXTERNAL_SERVICE_DATA_PLANE' | 'LOCAL_CUSTOMER_RUNTIME' | 'NONE';
  availabilityReason: string;
}

export interface ServiceRequiredConfig {
  key: string;
  label: string;
  configured: boolean;
  secret: boolean;
}

export interface ServiceConnection {
  serviceId: string;
  displayName: string;
  category: 'Business' | 'Google Workspace' | 'Communication' | 'Local Intelligence' | 'Optional AI';
  status: ServiceConnectionStatus;
  authType: 'oauth2' | 'api_key' | 'bearer_token' | 'basic_auth' | 'local_http' | 'provider_key' | 'none';
  configured: boolean;
  tested: boolean;
  active: boolean;
  capabilities: ServiceCapability[];
  requiredConfig: ServiceRequiredConfig[];
  lastTestResult: {
    ok: boolean;
    status: ServiceConnectionStatus;
    message: string;
    checkedAt: string;
  } | null;
  lastError: string | null;
  auditRequired: boolean;
  writeRequiresApproval: boolean;
  deleteRequiresHighRisk: boolean;
  actionContracts: ServiceActionContract[];
  customerSummary: string;
  safetySummary: string;
  setupPortal: { url: string; label: string; purpose: 'oauth_client' | 'api_credentials' | 'local_setup' } | null;
}

interface ConfigRequirement {
  key: string;
  label: string;
  envKeys: string[];
  secret?: boolean;
}

interface ServiceDefinition {
  serviceId: string;
  displayName: ServiceConnection['displayName'];
  category: ServiceConnection['category'];
  authType: ServiceConnection['authType'];
  requiredConfig: ConfigRequirement[];
  actionContracts: ServiceActionContract[];
  previewWhenMissing?: boolean;
  customerSummary: string;
  safetySummary: string;
  setupPortal?: ServiceConnection['setupPortal'];
}

interface ServiceTestResult {
  ok: boolean;
  status: ServiceConnectionStatus;
  message: string;
  checkedAt: string;
  details?: Record<string, unknown>;
}

const GOOGLE_REQUIREMENTS: ConfigRequirement[] = [
  { key: 'GOOGLE_CLIENT_ID', label: 'Google OAuth client ID', envKeys: ['GOOGLE_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID'] },
  { key: 'GOOGLE_CLIENT_SECRET', label: 'Google OAuth client secret', envKeys: ['GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET'], secret: true },
  { key: 'GOOGLE_REFRESH_TOKEN', label: 'Google OAuth refresh token', envKeys: ['GOOGLE_REFRESH_TOKEN', 'GOOGLE_OAUTH_REFRESH_TOKEN'], secret: true },
];

/**
 * An action is enabled only when a callable Solomon-owned implementation exists.
 * Provider configuration, documentation, or a matching verb is never enough.
 */
const SERVICE_ACTION_EXECUTION_PATHS: Readonly<Record<string, ServiceActionExecutionPath>> = {
  'clover.readMerchantProfile': 'SOLOMON_NATIVE_PROVIDER_READ',
  'clover.readCustomers': 'SOLOMON_NATIVE_PROVIDER_READ',
  'clover.readOrders': 'SOLOMON_NATIVE_PROVIDER_READ',
  'clover.readPayments': 'SOLOMON_NATIVE_PROVIDER_READ',
  'clover.readInventoryItems': 'SOLOMON_NATIVE_PROVIDER_READ',
  'clover.refundPayment': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'clover.bulkModifyInventory': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'gmail.searchMessages': 'SOLOMON_NATIVE_PROVIDER_READ',
  'gmail.readMessage': 'SOLOMON_NATIVE_PROVIDER_READ',
  'gmail.draftReply': 'SOLOMON_LOCAL_OPERATION',
  'gmail.sendMessage': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'gmail.bulkModifyMessages': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_calendar.listEvents': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_calendar.checkAvailability': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_calendar.createEvent': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_calendar.updateEvent': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_calendar.deleteEvent': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_contacts.searchContacts': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_contacts.listContacts': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_contacts.readContact': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_contacts.updateContact': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_contacts.deleteContact': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_drive.searchFiles': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_drive.readFile': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_drive.downloadFile': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_drive.createFile': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_drive.updateFile': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_drive.deleteFile': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_drive.bulkModifyFiles': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_docs.readDocument': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_docs.createDocument': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_docs.updateDocument': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_sheets.readSpreadsheet': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_sheets.readValues': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_sheets.updateValues': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'google_chat.listSpaces': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_chat.listMessages': 'SOLOMON_NATIVE_PROVIDER_READ',
  'google_chat.sendMessage': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'messages_sms.draftOutboundMessage': 'SOLOMON_LOCAL_OPERATION',
  'messages_sms.sendMessage': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'messages_sms.bulkSendMessages': 'CONNECTOR_ORCHESTRATION_REQUIRED',
  'messages_sms.readInboundMessages': 'SOLOMON_NATIVE_PROVIDER_READ',
  'ollama.listModels': 'SOLOMON_LOCAL_MODEL',
  'ollama.localReasoning': 'SOLOMON_LOCAL_MODEL',
  'openai.testProvider': 'SOLOMON_NATIVE_PROVIDER_READ',
  'anthropic.testProvider': 'SOLOMON_NATIVE_PROVIDER_READ',
};

function actionAvailability(path: ServiceActionExecutionPath): string {
  if (path === 'SOLOMON_NATIVE_PROVIDER_READ') return 'Callable through the Solomon-owned service action executor after tenant, credential, permission, and audit gates.';
  if (path === 'SOLOMON_LOCAL_OPERATION') return 'Callable as a Solomon-owned local operation; no provider transport is used.';
  if (path === 'SOLOMON_LOCAL_MODEL') return 'Callable through Solomon local-model runtime ownership and audit.';
  if (path === 'CONNECTOR_ORCHESTRATION_REQUIRED') return 'Callable through Solomon\'s governed connector proposal, capability, authorization, transport, rollback/compensation, and audit path.';
  return 'No Solomon-owned execution handler is registered; this operation is unavailable.';
}

function action(
  serviceId: string,
  actionId: string,
  label: string,
  operation: ServiceActionOperation,
  riskLevel: ServiceActionRiskLevel,
  requiresApproval: boolean,
  requiresHighRiskMode: boolean,
): ServiceActionContract {
  const executionPath = SERVICE_ACTION_EXECUTION_PATHS[`${serviceId}.${actionId}`] ?? 'UNAVAILABLE';
  return {
    serviceId,
    actionId,
    label,
    operation,
    riskLevel,
    requiresApproval,
    requiresHighRiskMode,
    auditEventType: `connector.${serviceId}.${actionId}`,
    inputSchema: { type: 'object', governed: 'true' },
    outputSchema: { type: 'object', auditMetadata: 'required' },
    failureMode: 'FAIL_CLOSED_WITH_AUDIT',
    enabled: executionPath === 'SOLOMON_NATIVE_PROVIDER_READ'
      || executionPath === 'SOLOMON_LOCAL_OPERATION'
      || executionPath === 'SOLOMON_LOCAL_MODEL'
      || executionPath === 'CONNECTOR_ORCHESTRATION_REQUIRED',
    executionPath,
    implementationOwner: 'SOLOMON_CORE',
    providerBoundary: executionPath === 'SOLOMON_LOCAL_OPERATION'
      ? 'NONE'
      : executionPath === 'SOLOMON_LOCAL_MODEL'
        ? 'LOCAL_CUSTOMER_RUNTIME'
        : 'EXTERNAL_SERVICE_DATA_PLANE',
    availabilityReason: actionAvailability(executionPath),
  };
}

const SERVICE_DEFINITIONS: ServiceDefinition[] = [
  {
    serviceId: 'clover',
    displayName: 'Clover',
    category: 'Business',
    authType: 'bearer_token',
    setupPortal: { url: 'https://www.clover.com/developers', label: 'Open Clover Developer Dashboard', purpose: 'oauth_client' },
    requiredConfig: [
      { key: 'CLOVER_MERCHANT_ID', label: 'Clover merchant ID', envKeys: ['CLOVER_MERCHANT_ID'] },
      { key: 'CLOVER_API_TOKEN', label: 'Clover API token', envKeys: ['CLOVER_API_TOKEN', 'CLOVER_ACCESS_TOKEN'], secret: true },
      { key: 'CLOVER_ENVIRONMENT', label: 'Clover environment', envKeys: ['CLOVER_ENVIRONMENT'] },
    ],
    actionContracts: [
      action('clover', 'readMerchantProfile', 'Read merchant profile', 'read', 'LOW', false, false),
      action('clover', 'readCustomers', 'Read customers', 'read', 'LOW', false, false),
      action('clover', 'readOrders', 'Read orders', 'read', 'LOW', false, false),
      action('clover', 'readPayments', 'Read payments', 'read', 'MEDIUM', false, false),
      action('clover', 'readInventoryItems', 'Read inventory/items', 'read', 'LOW', false, false),
      action('clover', 'refundPayment', 'Refund payment', 'update', 'HIGH', true, true),
      action('clover', 'bulkModifyInventory', 'Bulk modify inventory', 'bulkModify', 'CRITICAL', true, true),
    ],
    customerSummary: 'Payments, orders, customers, and merchant operating context.',
    safetySummary: 'Reads are audited. Refunds and mutations require operator approval and high-risk mode where applicable.',
  },
  {
    serviceId: 'gmail',
    displayName: 'Gmail',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('gmail', 'searchMessages', 'Search/list messages', 'search', 'LOW', false, false),
      action('gmail', 'readMessage', 'Read message', 'read', 'LOW', false, false),
      action('gmail', 'draftReply', 'Draft reply', 'draft', 'MEDIUM', false, false),
      action('gmail', 'sendMessage', 'Send message', 'create', 'HIGH', true, false),
      action('gmail', 'bulkModifyMessages', 'Bulk modify messages', 'bulkModify', 'CRITICAL', true, true),
    ],
    customerSummary: 'Customer email context and governed draft/reply workflows.',
    safetySummary: 'Read/search are audited. Sending and bulk modification require approval.',
  },
  {
    serviceId: 'google_calendar',
    displayName: 'Google Calendar',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_calendar', 'listEvents', 'List events', 'read', 'LOW', false, false),
      action('google_calendar', 'checkAvailability', 'Check availability', 'read', 'LOW', false, false),
      action('google_calendar', 'createEvent', 'Create event', 'create', 'HIGH', true, false),
      action('google_calendar', 'updateEvent', 'Update event', 'update', 'HIGH', true, false),
      action('google_calendar', 'deleteEvent', 'Delete event', 'delete', 'CRITICAL', true, true),
    ],
    customerSummary: 'Calendar review and approval-gated scheduling workflows.',
    safetySummary: 'Reads are audited. Create/update/delete require approval; delete is high-risk.',
  },
  {
    serviceId: 'google_contacts',
    displayName: 'Google Contacts',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_contacts', 'searchContacts', 'Search contacts', 'search', 'LOW', false, false),
      action('google_contacts', 'listContacts', 'List contacts', 'read', 'LOW', false, false),
      action('google_contacts', 'readContact', 'Read contact', 'read', 'LOW', false, false),
      action('google_contacts', 'updateContact', 'Update contact', 'update', 'HIGH', true, false),
      action('google_contacts', 'deleteContact', 'Delete contact', 'delete', 'CRITICAL', true, true),
    ],
    customerSummary: 'Saved contact lookup and customer identity enrichment.',
    safetySummary: 'Read/search are audited. Updates require approval; deletes are high-risk.',
  },
  {
    serviceId: 'google_drive',
    displayName: 'Google Drive',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_drive', 'searchFiles', 'Search/list files', 'search', 'LOW', false, false),
      action('google_drive', 'readFile', 'Read file', 'read', 'LOW', false, false),
      action('google_drive', 'downloadFile', 'Download file content', 'read', 'MEDIUM', false, false),
      action('google_drive', 'createFile', 'Create file', 'create', 'HIGH', true, false),
      action('google_drive', 'updateFile', 'Update file', 'update', 'HIGH', true, false),
      action('google_drive', 'deleteFile', 'Delete file', 'delete', 'CRITICAL', true, true),
      action('google_drive', 'bulkModifyFiles', 'Bulk modify files', 'bulkModify', 'CRITICAL', true, true),
    ],
    customerSummary: 'Documents, sheets, slides, and governed file reference workflows.',
    safetySummary: 'Read/search are audited. Writes require approval; delete/bulk modification require high-risk approval.',
  },
  {
    serviceId: 'google_docs',
    displayName: 'Google Docs',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_docs', 'readDocument', 'Read document structure and text', 'read', 'LOW', false, false),
      action('google_docs', 'createDocument', 'Create document', 'create', 'HIGH', true, false),
      action('google_docs', 'updateDocument', 'Update document', 'update', 'HIGH', true, false),
    ],
    customerSummary: 'Read Google Docs content as governed CRM and operational evidence.',
    safetySummary: 'Reads are audited. Document mutations enter the governed connector proposal loop and require matching OAuth scope and explicit authorization.',
  },
  {
    serviceId: 'google_sheets',
    displayName: 'Google Sheets',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/auth/clients', label: 'Open Google OAuth Clients', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_sheets', 'readSpreadsheet', 'Read spreadsheet structure', 'read', 'LOW', false, false),
      action('google_sheets', 'readValues', 'Read bounded sheet values', 'read', 'MEDIUM', false, false),
      action('google_sheets', 'updateValues', 'Update sheet values', 'update', 'HIGH', true, false),
    ],
    customerSummary: 'Read Sheets structure and bounded cell ranges for CRM analysis.',
    safetySummary: 'Reads are audited. Spreadsheet mutations enter the governed connector proposal loop and require matching OAuth scope, an exact proposed change, and explicit authorization.',
  },
  {
    serviceId: 'google_chat',
    displayName: 'Google Chat',
    category: 'Google Workspace',
    authType: 'oauth2',
    setupPortal: { url: 'https://console.cloud.google.com/apis/library/chat.googleapis.com', label: 'Open Google Chat API Setup', purpose: 'oauth_client' },
    requiredConfig: GOOGLE_REQUIREMENTS,
    actionContracts: [
      action('google_chat', 'listSpaces', 'List Chat spaces', 'read', 'LOW', false, false),
      action('google_chat', 'listMessages', 'List messages in a Chat space', 'read', 'MEDIUM', false, false),
      action('google_chat', 'sendMessage', 'Send Chat message', 'create', 'HIGH', true, false),
    ],
    customerSummary: 'Read spaces and messages that the authorized Google account can access.',
    safetySummary: 'Reads are audited. Sending enters the governed connector proposal loop and requires a write-capable credential plus explicit authorization.',
  },
  {
    serviceId: 'messages_sms',
    displayName: 'Messages / SMS',
    category: 'Communication',
    authType: 'basic_auth',
    setupPortal: { url: 'https://console.twilio.com/', label: 'Open Twilio Console', purpose: 'api_credentials' },
    requiredConfig: [
      { key: 'SMS_PROVIDER', label: 'SMS provider', envKeys: ['SMS_PROVIDER', 'TWILIO_PROVIDER'] },
      { key: 'TWILIO_ACCOUNT_SID', label: 'Twilio account SID', envKeys: ['TWILIO_ACCOUNT_SID'] },
      { key: 'TWILIO_AUTH_TOKEN', label: 'Twilio auth token', envKeys: ['TWILIO_AUTH_TOKEN'], secret: true },
      { key: 'TWILIO_FROM_NUMBER', label: 'Twilio sender number', envKeys: ['TWILIO_FROM_NUMBER'] },
    ],
    previewWhenMissing: true,
    actionContracts: [
      action('messages_sms', 'draftOutboundMessage', 'Draft outbound message', 'draft', 'MEDIUM', false, false),
      action('messages_sms', 'sendMessage', 'Send SMS', 'create', 'HIGH', true, false),
      action('messages_sms', 'readInboundMessages', 'Read inbound messages', 'read', 'LOW', false, false),
      action('messages_sms', 'bulkSendMessages', 'Bulk send messages', 'bulkModify', 'CRITICAL', true, true),
    ],
    customerSummary: 'Text-message review and approval-gated outbound messaging.',
    safetySummary: 'No native phone access is claimed. Sending requires approval; bulk sends are high-risk.',
  },
  {
    serviceId: 'ollama',
    displayName: 'Ollama',
    category: 'Local Intelligence',
    authType: 'local_http',
    setupPortal: { url: 'https://ollama.com/download', label: 'Open Ollama Setup', purpose: 'local_setup' },
    requiredConfig: [
      { key: 'SOLOMON_OLLAMA_ENDPOINT', label: 'Ollama endpoint', envKeys: ['SOLOMON_OLLAMA_ENDPOINT'] },
      { key: 'SOLOMON_OLLAMA_MODEL', label: 'Selected local model', envKeys: ['SOLOMON_OLLAMA_MODEL'] },
    ],
    actionContracts: [
      action('ollama', 'listModels', 'List local models', 'read', 'LOW', false, false),
      action('ollama', 'localReasoning', 'Run local model reasoning', 'summarize', 'LOW', false, false),
    ],
    customerSummary: 'Local model reasoning enhancement; Solomon governance remains the authority.',
    safetySummary: 'Ollama does not control governance, evidence, audit, or Project Twins.',
  },
  {
    serviceId: 'openai',
    displayName: 'External Provider Config Hold (OpenAI adapter)',
    category: 'Optional AI',
    authType: 'provider_key',
    setupPortal: { url: 'https://platform.openai.com/api-keys', label: 'Open OpenAI API Keys', purpose: 'api_credentials' },
    requiredConfig: [{ key: 'OPENAI_API_KEY', label: 'Optional external provider key (not required for core runtime or internet)', envKeys: ['OPENAI_API_KEY'], secret: true }],
    actionContracts: [
      action('openai', 'testProvider', 'Test provider key', 'read', 'LOW', false, false),
      action('openai', 'optionalReasoning', 'Optional external reasoning', 'summarize', 'MEDIUM', false, false),
    ],
    customerSummary: 'CONFIG HOLD: optional external provider reasoning; not required for core runtime, voice, Project Twin, Back Burner, evidence, or native internet.',
    safetySummary: 'Provider output never controls governance, evidence validation, audit, or Project Twins.',
  },
  {
    serviceId: 'anthropic',
    displayName: 'External Provider Config Hold (Anthropic adapter)',
    category: 'Optional AI',
    authType: 'provider_key',
    setupPortal: { url: 'https://console.anthropic.com/settings/keys', label: 'Open Anthropic API Keys', purpose: 'api_credentials' },
    requiredConfig: [{ key: 'ANTHROPIC_API_KEY', label: 'Optional external provider key (not required for core runtime or internet)', envKeys: ['ANTHROPIC_API_KEY'], secret: true }],
    actionContracts: [
      action('anthropic', 'testProvider', 'Test provider key', 'read', 'LOW', false, false),
      action('anthropic', 'optionalReasoning', 'Optional external reasoning', 'summarize', 'MEDIUM', false, false),
    ],
    customerSummary: 'CONFIG HOLD: optional external provider reasoning; not required for core runtime, voice, Project Twin, Back Burner, evidence, or native internet.',
    safetySummary: 'Provider output never controls governance, evidence validation, audit, or Project Twins.',
  },
];

function mergedEnv(): Record<string, string> {
  const fromFile = readEnvFile();
  const result: Record<string, string> = { ...fromFile };
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

function environmentForTenant(tenantId?: string): Record<string, string> {
  // Legacy .env credentials are deployment-scoped rather than tenant-scoped.
  // They may serve the local primary tenant only; another tenant must use the
  // sealed, tenant-bound capability-skill/connector credential paths.
  return !tenantId || tenantId === LOCAL_PRIMARY_TENANT ? mergedEnv() : {};
}

function envValue(env: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function materializeRequirements(definition: ServiceDefinition, env: Record<string, string>): ServiceRequiredConfig[] {
  return definition.requiredConfig.map((requirement) => ({
    key: requirement.key,
    label: requirement.label,
    configured: envValue(env, requirement.envKeys).length > 0,
    secret: requirement.secret === true,
  }));
}

function isGoogleService(serviceId: string): boolean {
  return serviceId === 'gmail' || serviceId.startsWith('google_');
}

function connectionFromDefinition(definition: ServiceDefinition, env: Record<string, string>, tenantId?: string): ServiceConnection {
  let requiredConfig = materializeRequirements(definition, env);
  const vaultStatus = tenantId && isGoogleService(definition.serviceId)
    ? getGoogleWorkspaceVaultStatus(tenantId, GOOGLE_SERVICE_REQUIRED_SCOPES[definition.serviceId] ?? [])
    : null;
  if (vaultStatus?.configured) {
    requiredConfig = requiredConfig.map((requirement) => ({ ...requirement, configured: true }));
  }
  const configured = definition.serviceId === 'ollama'
    ? true
    : requiredConfig.length > 0 && requiredConfig.every((requirement) => requirement.configured);
  const status: ServiceConnectionStatus = configured
    ? 'READY_TO_CONNECT'
    : definition.previewWhenMissing
      ? 'PREVIEW'
      : 'CONFIG_REQUIRED';
  const capabilities = [...new Set(definition.actionContracts.filter((contract) => contract.enabled).map((contract) => contract.operation))];
  const writeRequiresApproval = definition.actionContracts.some((contract) =>
    ['create', 'update', 'bulkModify'].includes(contract.operation) && contract.requiresApproval,
  );
  const deleteRequiresHighRisk = definition.actionContracts.some((contract) =>
    (contract.operation === 'delete' || contract.operation === 'bulkModify') && contract.requiresHighRiskMode,
  );
  return {
    serviceId: definition.serviceId,
    displayName: definition.displayName,
    category: definition.category,
    status,
    authType: definition.authType,
    configured,
    tested: false,
    active: false,
    capabilities,
    requiredConfig,
    lastTestResult: null,
    lastError: configured ? null : 'Required configuration is missing.',
    auditRequired: true,
    writeRequiresApproval,
    deleteRequiresHighRisk,
    actionContracts: definition.actionContracts,
    customerSummary: definition.customerSummary,
    safetySummary: definition.safetySummary,
    setupPortal: definition.setupPortal ?? null,
  };
}

/** Lightweight connector acknowledgement inventory. It reads configuration presence only;
 * it performs no network probe, token refresh, or external action. */
export function listServiceConnectionParticipationInventory(): Array<{ id: string; available: boolean; terms: string }> {
  const env = mergedEnv();
  return SERVICE_DEFINITIONS.map((definition) => {
    const requirements = materializeRequirements(definition, env);
    return {
      id: definition.serviceId,
      available: definition.actionContracts.some((contract) => contract.enabled)
        && (definition.serviceId === 'ollama' || (requirements.length > 0 && requirements.every((item) => item.configured))),
      terms: `${definition.serviceId.replace(/_/g, '|')}|${definition.displayName}`,
    };
  });
}

function findDefinition(serviceId: string): ServiceDefinition {
  const normalized = serviceId.trim().toLowerCase();
  const definition = SERVICE_DEFINITIONS.find((entry) => entry.serviceId === normalized);
  if (!definition) throw new Error(`UNKNOWN_SERVICE_CONNECTION:${serviceId}`);
  return definition;
}

function withTestResult(connection: ServiceConnection, result: ServiceTestResult): ServiceConnection {
  return {
    ...connection,
    status: result.status,
    configured: result.status !== 'CONFIG_REQUIRED' && result.status !== 'PREVIEW',
    tested: result.ok,
    active: result.status === 'ACTIVE',
    lastTestResult: {
      ok: result.ok,
      status: result.status,
      message: result.message,
      checkedAt: result.checkedAt,
    },
    lastError: result.ok ? null : result.message,
  };
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 12000): Promise<{ ok: boolean; status: number; body: unknown; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body, text };
  } finally {
    clearTimeout(timer);
  }
}

async function getGoogleAccessToken(env: Record<string, string>): Promise<string> {
  const clientId = envValue(env, ['GOOGLE_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID']);
  const clientSecret = envValue(env, ['GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET']);
  const refreshToken = envValue(env, ['GOOGLE_REFRESH_TOKEN', 'GOOGLE_OAUTH_REFRESH_TOKEN']);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetchJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const token = typeof (response.body as Record<string, unknown> | null)?.access_token === 'string'
    ? String((response.body as Record<string, unknown>).access_token)
    : '';
  if (!response.ok || !token) {
    throw new Error(`Google OAuth token refresh failed with HTTP ${response.status}.`);
  }
  return token;
}

async function testGoogleService(serviceId: string, env: Record<string, string>, tenantId: string): Promise<ServiceTestResult> {
  const hasEnvironmentOAuth = Boolean(
    envValue(env, ['GOOGLE_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID'])
    && envValue(env, ['GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH_CLIENT_SECRET'])
    && envValue(env, ['GOOGLE_REFRESH_TOKEN', 'GOOGLE_OAUTH_REFRESH_TOKEN']),
  );
  const token = hasEnvironmentOAuth
    ? await getGoogleAccessToken(env)
    : await readGoogleWorkspaceAccessToken({ tenantId, serviceId, actorId: `service-connection-test:${tenantId}:${serviceId}` });
  const probes: Record<string, string> = {
    gmail: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
    google_calendar: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1',
    google_contacts: 'https://people.googleapis.com/v1/people/me?personFields=names,emailAddresses',
    google_drive: 'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id,name)',
    google_docs: 'https://www.googleapis.com/drive/v3/files?pageSize=1&q=mimeType%3D%27application%2Fvnd.google-apps.document%27&fields=files(id,name)',
    google_sheets: 'https://www.googleapis.com/drive/v3/files?pageSize=1&q=mimeType%3D%27application%2Fvnd.google-apps.spreadsheet%27&fields=files(id,name)',
    google_chat: 'https://chat.googleapis.com/v1/spaces?pageSize=1',
  };
  const response = await fetchJson(probes[serviceId], {
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    ok: response.ok,
    status: response.ok ? 'TEST_PASSED' : 'UNAVAILABLE',
    message: response.ok
      ? 'Google Workspace credential test passed with a governed read probe.'
      : `Google Workspace read probe failed with HTTP ${response.status}.`,
    checkedAt: new Date().toISOString(),
  };
}

async function testClover(env: Record<string, string>): Promise<ServiceTestResult> {
  const merchantId = envValue(env, ['CLOVER_MERCHANT_ID']);
  const token = envValue(env, ['CLOVER_API_TOKEN', 'CLOVER_ACCESS_TOKEN']);
  const environment = envValue(env, ['CLOVER_ENVIRONMENT']).toLowerCase();
  // FAIL-CLOSED base resolution (shared resolver): no silent production default; sandbox can never reach prod.
  const cloverEnv = resolveCloverEnvironment({ environment });
  if (isCloverEnvironmentError(cloverEnv)) return { ok: false, status: 'UNAVAILABLE', message: `Clover ${cloverEnv.code}: ${cloverEnv.error}`, checkedAt: new Date().toISOString() };
  const response = await fetchJson(`${cloverEnv.base}/merchants/${encodeURIComponent(merchantId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    ok: response.ok,
    status: response.ok ? 'TEST_PASSED' : 'UNAVAILABLE',
    message: response.ok
      ? 'Clover credential test passed with a merchant profile read probe.'
      : `Clover merchant profile probe failed with HTTP ${response.status}.`,
    checkedAt: new Date().toISOString(),
  };
}

async function testSms(env: Record<string, string>): Promise<ServiceTestResult> {
  const provider = envValue(env, ['SMS_PROVIDER', 'TWILIO_PROVIDER']).toLowerCase();
  if (!provider.includes('twilio')) {
    return {
      ok: false,
      status: 'PREVIEW',
      message: 'Messages/SMS is preview-only until a supported provider such as Twilio is configured.',
      checkedAt: new Date().toISOString(),
    };
  }
  const sid = envValue(env, ['TWILIO_ACCOUNT_SID']);
  const token = envValue(env, ['TWILIO_AUTH_TOKEN']);
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const response = await fetchJson(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  return {
    ok: response.ok,
    status: response.ok ? 'TEST_PASSED' : 'UNAVAILABLE',
    message: response.ok
      ? 'Twilio account test passed with a governed account read probe.'
      : `Twilio account probe failed with HTTP ${response.status}.`,
    checkedAt: new Date().toISOString(),
  };
}

async function testOpenAi(env: Record<string, string>): Promise<ServiceTestResult> {
  const key = envValue(env, ['OPENAI_API_KEY']);
  const response = await fetchJson('https://api.openai.com/v1/models', {
    headers: { Authorization: `Bearer ${key}` },
  });
  return {
    ok: response.ok,
    status: response.ok ? 'TEST_PASSED' : 'UNAVAILABLE',
    message: response.ok
      ? 'OpenAI provider key test passed. Provider reasoning remains optional.'
      : `OpenAI provider probe failed with HTTP ${response.status}.`,
    checkedAt: new Date().toISOString(),
  };
}

async function testAnthropic(env: Record<string, string>): Promise<ServiceTestResult> {
  const key = envValue(env, ['ANTHROPIC_API_KEY']);
  const response = await fetchJson('https://api.anthropic.com/v1/models', {
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
  });
  return {
    ok: response.ok,
    status: response.ok ? 'TEST_PASSED' : 'UNAVAILABLE',
    message: response.ok
      ? 'Anthropic provider key test passed. Provider reasoning remains optional.'
      : `Anthropic provider probe failed with HTTP ${response.status}.`,
    checkedAt: new Date().toISOString(),
  };
}

async function testOllama(): Promise<ServiceTestResult> {
  const status = await getOllamaLocalProviderStatus({ timeoutMs: 3000 });
  return {
    ok: status.ok,
    status: status.ok ? 'ACTIVE' : 'UNAVAILABLE',
    message: status.ok
      ? `Ollama is reachable with ${status.modelCount} model(s). Selected model: ${status.selectedModel ?? 'auto'}.`
      : `Ollama is unavailable: ${status.error ?? 'no local models detected'}.`,
    checkedAt: new Date().toISOString(),
    details: {
      endpoint: status.endpoint,
      modelCount: status.modelCount,
      selectedModel: status.selectedModel,
    },
  };
}

async function runServiceTest(definition: ServiceDefinition, env: Record<string, string>, tenantId: string): Promise<ServiceTestResult> {
  const baseConnection = connectionFromDefinition(definition, env, tenantId);
  if (baseConnection.status === 'CONFIG_REQUIRED' || baseConnection.status === 'PREVIEW') {
    return {
      ok: false,
      status: baseConnection.status,
      message: baseConnection.status === 'PREVIEW'
        ? 'This service is a release preview until provider configuration exists.'
        : `Configuration required: ${baseConnection.requiredConfig.filter((item) => !item.configured).map((item) => item.key).join(', ')}`,
      checkedAt: new Date().toISOString(),
    };
  }

  if (isGoogleService(definition.serviceId)) {
    return testGoogleService(definition.serviceId, env, tenantId);
  }
  if (definition.serviceId === 'clover') return testClover(env);
  if (definition.serviceId === 'messages_sms') return testSms(env);
  if (definition.serviceId === 'ollama') return testOllama();
  if (definition.serviceId === 'openai') return testOpenAi(env);
  if (definition.serviceId === 'anthropic') return testAnthropic(env);
  return {
    ok: false,
    status: 'UNAVAILABLE',
    message: 'No service test exists for this service.',
    checkedAt: new Date().toISOString(),
  };
}

function recordConnectorAudit(params: {
  tenantId: string;
  userId: string;
  action: 'test' | 'activate';
  serviceId: string;
  response: ServiceConnection;
}): { auditEventId: string; auditHash: string } {
  const ledger = appendLedger({
    tenantId: params.tenantId,
    userId: params.userId,
    requestPayload: {
      action: `service_connection.${params.action}`,
      serviceId: params.serviceId,
      authority: 'SOLOMON_GOVERNED_RUNTIME_REQUIRED',
    },
    responsePayload: {
      serviceId: params.response.serviceId,
      status: params.response.status,
      configured: params.response.configured,
      tested: params.response.tested,
      active: params.response.active,
      auditRequired: params.response.auditRequired,
      writeRequiresApproval: params.response.writeRequiresApproval,
      deleteRequiresHighRisk: params.response.deleteRequiresHighRisk,
      lastTestResult: params.response.lastTestResult,
    },
    recordType: 'ACTION',
  });
  return { auditEventId: ledger.id, auditHash: ledger.hash };
}

export async function listServiceConnections(tenantId?: string): Promise<ServiceConnection[]> {
  const env = environmentForTenant(tenantId);
  const catalog = await getProviderCatalog();
  const connectorConfig = readRuntimeConnectorConfig(catalog);
  const configuredConnectorTypes = new Set(connectorConfig.connectors.filter((connector) => connector.enabled).map((connector) => connector.type));

  const services = SERVICE_DEFINITIONS.map((definition) => connectionFromDefinition(definition, env, tenantId));
  return Promise.all(services.map(async (service) => {
    let persistedActivation: { active: boolean; testedAt?: string } | null = null;
    if (tenantId) {
      try {
        const configuration = getConnectorConfiguration(tenantId, service.serviceId);
        persistedActivation = configuration.enabled && configuration.settings?.serviceConnectionActive === true
          ? { active: true, testedAt: typeof configuration.settings.testedAt === 'string' ? configuration.settings.testedAt : undefined }
          : null;
      } catch {
        // Startup and static contract proofs may enumerate the catalog before DB
        // bootstrap. They receive configuration-derived readiness, never a fake
        // persisted activation.
      }
    }
    if (service.serviceId !== 'ollama' && persistedActivation?.active && service.configured) {
      return {
        ...service,
        status: 'ACTIVE' as const,
        tested: true,
        active: true,
        lastTestResult: {
          ok: true,
          status: 'ACTIVE' as const,
          message: 'Tenant-scoped activation was recorded after a passing governed service test.',
          checkedAt: persistedActivation.testedAt ?? service.lastTestResult?.checkedAt ?? new Date().toISOString(),
        },
        lastError: null,
      };
    }
    if (service.serviceId === 'ollama') {
      const result = await testOllama();
      return withTestResult(service, result);
    }
    if (service.serviceId === 'openai' && configuredConnectorTypes.has('openai') && service.configured) {
      return { ...service, status: 'CONNECTED' as const };
    }
    if (service.serviceId === 'anthropic' && configuredConnectorTypes.has('anthropic') && service.configured) {
      return { ...service, status: 'CONNECTED' as const };
    }
    return service;
  }));
}

export async function testServiceConnection(params: {
  serviceId: string;
  tenantId: string;
  userId: string;
}): Promise<ServiceConnection & { auditEventId: string; auditHash: string }> {
  const definition = findDefinition(params.serviceId);
  const env = environmentForTenant(params.tenantId);
  const baseConnection = connectionFromDefinition(definition, env, params.tenantId);
  const result = await runServiceTest(definition, env, params.tenantId);
  const connection = withTestResult(baseConnection, result);
  const audit = recordConnectorAudit({ ...params, action: 'test', response: connection });
  return { ...connection, ...audit };
}

export async function activateServiceConnection(params: {
  serviceId: string;
  tenantId: string;
  userId: string;
}): Promise<ServiceConnection & { auditEventId: string; auditHash: string }> {
  const definition = findDefinition(params.serviceId);
  const env = environmentForTenant(params.tenantId);
  const baseConnection = connectionFromDefinition(definition, env, params.tenantId);
  const result = await runServiceTest(definition, env, params.tenantId);
  const testedConnection = withTestResult(baseConnection, result);
  const connection: ServiceConnection = result.ok
    ? { ...testedConnection, status: 'ACTIVE', active: true, tested: true }
    : testedConnection;
  configureConnector({
    tenantId: params.tenantId,
    connectorId: params.serviceId,
    enabled: result.ok,
    settings: {
      serviceConnectionActive: result.ok,
      testedAt: result.checkedAt,
      lifecycleStatus: connection.status,
      implementationOwner: 'SOLOMON_CORE',
    },
  });
  const audit = recordConnectorAudit({ ...params, action: 'activate', response: connection });
  return { ...connection, ...audit };
}

export function listServiceActionContracts(): ServiceActionContract[] {
  return SERVICE_DEFINITIONS.flatMap((definition) => definition.actionContracts);
}

export function getServiceActionContract(serviceId: string, actionId: string): ServiceActionContract | null {
  const definition = SERVICE_DEFINITIONS.find((entry) => entry.serviceId === serviceId.trim().toLowerCase());
  return definition?.actionContracts.find((contract) => contract.actionId === actionId) ?? null;
}
