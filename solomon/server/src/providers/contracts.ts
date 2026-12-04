import type { DecisionRequest, EnrichedContext, ProviderReasoningResult } from '../../../contracts/types.js';

export type ConnectorFieldType = 'text' | 'url' | 'number' | 'boolean' | 'password';
export type ConnectorHealthState = 'ACTIVE' | 'DEGRADED' | 'OFFLINE' | 'FAILED';
export type ConnectorHealthIssueKind =
  | 'healthy'
  | 'temporary_unavailable'
  | 'credentials'
  | 'invalid_configuration'
  | 'missing_configuration'
  | 'policy_blocked'
  | 'offline'
  | 'unknown';
export type ConnectorDisplayTone = 'healthy' | 'notice' | 'warning' | 'blocked';
export type ConnectorExecutionStatus = 'invoked' | 'succeeded' | 'failed' | 'skipped' | 'fallback';
export type ConnectorRuntimeType =
  | 'llm'
  | 'rest'
  | 'graphql'
  | 'webhook'
  | 'file_ingest'
  | 'database'
  | 'internal_service'
  | (string & {});
export type ConnectorCapability =
  | 'text_generation'
  | 'structured_json'
  | 'tool_calling'
  | 'image_input'
  | 'streaming'
  | 'embeddings'
  | 'retrieval'
  | 'record_lookup'
  | 'record_write'
  | 'analytics_query'
  | 'payment_action'
  | 'crm_sync'
  | 'file_parse'
  | 'custom_action'
  | (string & {});
export type ConnectorAuthType =
  | 'api_key'
  | 'bearer_token'
  | 'basic_auth'
  | 'custom_header'
  | 'none'
  | 'oauth2'
  | 'signed_request'
  | 'session_cookie'
  | (string & {});
export type NormalizedPayloadKind = 'reasoning' | 'records' | 'ack' | 'health' | 'custom';
export type ConnectorIntent = 'evaluate' | 'health' | 'ingest' | 'lookup' | 'action' | 'custom';

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
}

export interface ConnectorCapabilities {
  declared: readonly ConnectorCapability[];
  textGeneration: boolean;
  structuredJson: boolean;
  toolCalling: boolean;
  imageInput: boolean;
  streaming: boolean;
  contextWindow: number | null;
}

export interface ConnectorAuthFieldDefinition {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  description?: string;
}

export interface ConnectorConfigFieldDefinition {
  key: string;
  label: string;
  type: ConnectorFieldType;
  required?: boolean;
  placeholder?: string;
  description?: string;
}

export interface ConnectorTypeDescriptor {
  type: string;
  connectorType: ConnectorRuntimeType;
  label: string;
  description: string;
  defaultModel: string;
  supportsModel: boolean;
  supportsEndpoint: boolean;
  supportsBaseUrl: boolean;
  defaultAuthType: ConnectorAuthType;
  allowedAuthTypes: readonly ConnectorAuthType[];
  capabilities: ConnectorCapabilities;
  defaultCapabilities: readonly ConnectorCapability[];
  supportedCapabilities: readonly ConnectorCapability[];
  authFields: readonly ConnectorAuthFieldDefinition[];
  authFieldMap: Record<string, readonly ConnectorAuthFieldDefinition[]>;
  configFields: readonly ConnectorConfigFieldDefinition[];
  routeFields: readonly ConnectorConfigFieldDefinition[];
  metadataFields: readonly ConnectorConfigFieldDefinition[];
  healthCheckDescription: string;
}

export interface ConnectorInput {
  id?: string;
  type?: string;
  label?: string;
  enabled?: boolean;
  order?: number;
  connectorType?: ConnectorRuntimeType;
  authType?: ConnectorAuthType;
  model?: string;
  baseUrl?: string;
  endpoint?: string;
  capabilities?: ConnectorCapability[];
  endpointTemplates?: Record<string, unknown>;
  auth?: Record<string, unknown>;
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  timeoutMs?: number;
  retryPolicy?: Partial<RetryPolicy> | null;
}

export interface ConnectorConfig {
  id: string;
  type: string;
  label: string;
  enabled: boolean;
  order: number;
  connectorType: ConnectorRuntimeType;
  authType: ConnectorAuthType;
  model: string;
  baseUrl?: string;
  endpoint?: string;
  capabilities: ConnectorCapability[];
  endpointTemplates: Record<string, string>;
  auth: Record<string, string>;
  config: Record<string, string | number | boolean>;
  metadata: Record<string, string | number | boolean>;
  timeoutMs: number;
  retryPolicy: RetryPolicy;
}

export interface ConnectorSecretStatus {
  configured: boolean;
  masked: string;
}

export interface ConnectorHealthResult {
  connectorId: string;
  adapterType: string;
  connectorType: ConnectorRuntimeType;
  connectorLabel: string;
  providerId: string;
  providerType: string;
  providerLabel: string;
  state: ConnectorHealthState | string;
  checkedAt: string;
  message: string;
  latencyMs?: number;
  issueKind?: ConnectorHealthIssueKind;
  displayLabel?: string;
  temporary?: boolean;
  nextActionPlain?: string;
}

export interface ConnectorView {
  id: string;
  type: string;
  label: string;
  enabled: boolean;
  order: number;
  connectorType: ConnectorRuntimeType;
  authType: ConnectorAuthType;
  model: string;
  baseUrl?: string;
  endpoint?: string;
  providerLabel: string;
  capabilities: ConnectorCapabilities;
  selectedCapabilities: ConnectorCapability[];
  supportedCapabilities: ConnectorCapability[];
  allowedAuthTypes: ConnectorAuthType[];
  authFields: ConnectorAuthFieldDefinition[];
  routeFields: ConnectorConfigFieldDefinition[];
  metadataFields: ConnectorConfigFieldDefinition[];
  authStatus: Record<string, ConnectorSecretStatus>;
  endpointTemplates: Record<string, string>;
  config: Record<string, string | number | boolean>;
  metadata: Record<string, string | number | boolean>;
  timeoutMs: number;
  retryPolicy: RetryPolicy;
  health?: ConnectorHealthResult;
  statusSummary: ConnectorStatusSummary;
  recognition?: ServiceRecognitionResult;
  activationGuide: ConnectorActivationGuide;
}

export interface ConnectorUsageMetadata {
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  httpStatus?: number;
  retryCount?: number;
}

export interface ConnectorFailureShape {
  code: string;
  message: string;
  failClosed: true;
  deterministic: true;
  retryable: boolean;
}

export interface ConnectorRequestContext {
  intent: ConnectorIntent;
  capability: ConnectorCapability;
  request?: DecisionRequest;
  enrichedContext?: EnrichedContext;
  payload?: unknown;
  routeKey?: string;
  requireStructuredJson: boolean;
  requireToolCalling: boolean;
  allowImageInput: boolean;
  allowStreaming: boolean;
}

export interface NormalizedConnectorResult<T = unknown> {
  sourceConnectorId: string;
  sourceConnectorType: string;
  sourceConnectorRuntimeType: ConnectorRuntimeType;
  sourceConnectorLabel: string;
  capabilityUsed: ConnectorCapability;
  payloadKind: NormalizedPayloadKind | string;
  normalizedPayload: T;
  confidence?: number;
  integrityFlags: string[];
  executionMetadata: ConnectorUsageMetadata;
  failure?: ConnectorFailureShape;
}

export interface ConnectorRunResult {
  connectorId: string;
  connectorType: string;
  connectorRuntimeType: ConnectorRuntimeType;
  connectorLabel: string;
  providerLabel: string;
  capabilities: ConnectorCapabilities;
  capabilityUsed: ConnectorCapability;
  usage: ConnectorUsageMetadata;
  normalized: NormalizedConnectorResult;
  result?: ProviderReasoningResult;
}

export interface ConnectorAdapter {
  connector: ConnectorConfig;
  descriptor: ConnectorTypeDescriptor;
  isAvailable(): Promise<ConnectorHealthResult>;
  supportsCapability(capability: ConnectorCapability): boolean;
  execute(context: ConnectorRequestContext): Promise<ConnectorRunResult>;
}

export interface ConnectorModule {
  descriptor: ConnectorTypeDescriptor;
  createAdapter(connector: ConnectorConfig): ConnectorAdapter;
}

export interface ConnectorExecutionEntry {
  connectorId: string;
  connectorType: string;
  connectorRuntimeType: ConnectorRuntimeType;
  connectorLabel: string;
  providerId: string;
  providerType: string;
  providerLabel: string;
  model?: string;
  capabilityUsed?: ConnectorCapability;
  routeKey?: string;
  status: ConnectorExecutionStatus;
  healthState?: ConnectorHealthState;
  reason?: string;
  usage?: ConnectorUsageMetadata;
}

export interface ConnectorExecutionReport {
  totalConfigured: number;
  totalEnabled: number;
  invoked: ConnectorExecutionEntry[];
  succeeded: ConnectorExecutionEntry[];
  failed: ConnectorExecutionEntry[];
  skipped: ConnectorExecutionEntry[];
  fallback?: ConnectorExecutionEntry;
}

export interface RuntimeConnectorConfig {
  connectors: ConnectorConfig[];
  source: 'SOLOMON_CONNECTORS' | 'legacy-env' | 'default-local';
  migratedFromLegacy: boolean;
  executionMode: 'standard' | 'high-risk';
}

export interface ConnectorValidationIssue {
  field: string;
  message: string;
}

export interface ConnectorCatalogEntry extends ConnectorTypeDescriptor {}

export type KnownServiceSupportLevel = 'supported' | 'draft_only' | 'unsupported' | 'unrecognized';
export type KnownServiceCategory = 'llm' | 'storage' | 'generic' | 'internal';
export type KnownServiceStorageSubtype =
  | 'relational'
  | 'object'
  | 'vector'
  | 'personal_memory'
  | 'file'
  | 'unknown';
export type ConnectorDraftState =
  | 'READY_FOR_VALIDATION'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'BLOCKED';
export type ConnectorLifecycleState =
  | 'draft'
  | 'incomplete'
  | 'ready_for_validation'
  | 'validated'
  | 'active'
  | 'disabled'
  | 'failed';
export type ConnectorValidationStatus =
  | 'draft'
  | 'incomplete'
  | 'ready_for_validation'
  | 'validated'
  | 'failed';
export type ConnectorObservedHealthState = ConnectorHealthState | 'DISABLED' | 'NOT_TESTED';

export interface ConnectorCompletionRequirement {
  field: string;
  label: string;
  section: 'core' | 'auth' | 'config' | 'route' | 'metadata';
  required: boolean;
  configured: boolean;
  description?: string;
}

export interface ConnectorActivationGuide {
  connectorState: ConnectorLifecycleState;
  validationStatus: ConnectorValidationStatus;
  missingFields: string[];
  requirements: ConnectorCompletionRequirement[];
  activationAllowed: boolean;
  activationReason: string;
  validationSummary: string;
  nextSteps: string[];
  warnings: string[];
  missingFieldsPlain?: string;
  nextStepPlain?: string;
  warningPlain?: string;
}

export interface ConnectorStatusSummary {
  lifecycleState: ConnectorLifecycleState;
  validationStatus: ConnectorValidationStatus;
  healthState: ConnectorObservedHealthState;
  enabled: boolean;
  activationAllowed: boolean;
  activationReason: string;
  validationSummary: string;
  healthSummary: string;
  statusSummaryPlain?: string;
  issueKind?: ConnectorHealthIssueKind;
  displayTone?: ConnectorDisplayTone;
  displayLabel?: string;
  nextActionPlain?: string;
}

export interface KnownServiceCatalogEntry {
  serviceId: string;
  displayName: string;
  aliases: string[];
  category: KnownServiceCategory;
  storageSubtype?: KnownServiceStorageSubtype;
  supportLevel: KnownServiceSupportLevel;
  connectorType: ConnectorRuntimeType;
  preferredAdapterType?: string;
  likelyAuthTypes: ConnectorAuthType[];
  defaultBaseUrl?: string;
  urlPatterns: string[];
  capabilitySet: ConnectorCapability[];
  requiredFields: string[];
  optionalFields: string[];
  knownModelPatterns: string[];
  validationHints: string[];
  activationRules: string[];
  safeDefaults: {
    enabled: boolean;
    timeoutMs: number;
    retryPolicy: RetryPolicy;
    endpointTemplates: Record<string, string>;
    config: Record<string, string | number | boolean>;
    metadata: Record<string, string | number | boolean>;
  };
  classificationKeywords: string[];
}

export interface ServiceRecognitionInput {
  serviceName?: string;
  endpoint?: string;
  label?: string;
  model?: string;
  serviceDescription?: string;
  storageDescription?: string;
  authHints?: string[];
}

export interface ConnectorDraftSuggestion {
  draftState: ConnectorDraftState;
  connectorInput?: ConnectorInput;
  displayLabel: string;
  connectorType: ConnectorRuntimeType;
  adapterType?: string;
  authType: ConnectorAuthType;
  baseUrl?: string;
  endpointTemplates: Record<string, string>;
  capabilities: ConnectorCapability[];
  timeoutMs: number;
  retryPolicy: RetryPolicy;
  metadata: Record<string, string | number | boolean>;
  config: Record<string, string | number | boolean>;
  enabled: boolean;
  activationGuide?: ConnectorActivationGuide;
}

export interface ServiceRecognitionResult {
  recognizedService: string | null;
  recognizedServiceId: string | null;
  recognitionConfidence: number;
  supportLevel: KnownServiceSupportLevel;
  recognizedCategory: KnownServiceCategory | null;
  storageSubtype?: KnownServiceStorageSubtype;
  proposedConnectorType?: ConnectorRuntimeType;
  proposedAdapterType?: string;
  proposedAuthType?: ConnectorAuthType;
  proposedCapabilities: ConnectorCapability[];
  activationAllowed: boolean;
  connectorState: ConnectorLifecycleState;
  missingFields: string[];
  validationStatus: ConnectorValidationStatus;
  nextSteps: string[];
  warnings: string[];
  validationWarnings: string[];
  requiresManualReview: boolean;
  matchSignals: string[];
  activationGuide: ConnectorActivationGuide;
  recognitionSummaryPlain?: string;
  draft?: ConnectorDraftSuggestion;
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 4) return '****';
  return `********${value.slice(-4)}`;
}

export function normalizeConnectorError(
  error: unknown,
  code: string,
  retryable = false,
): ConnectorFailureShape {
  const message = error instanceof Error ? error.message : String(error);
  return {
    code,
    message,
    failClosed: true,
    deterministic: true,
    retryable,
  };
}

export function buildConnectorFailure(code: string, message: string, retryable = false): ConnectorFailureShape {
  return {
    code,
    message,
    failClosed: true,
    deterministic: true,
    retryable,
  };
}

export function hasConnectorCapability(
  connector: Pick<ConnectorConfig, 'capabilities'> | Pick<ConnectorTypeDescriptor, 'supportedCapabilities'>,
  capability: ConnectorCapability,
): boolean {
  if ('supportedCapabilities' in connector) {
    return connector.supportedCapabilities.includes(capability);
  }
  return connector.capabilities.includes(capability);
}

export type ProviderFieldType = ConnectorFieldType;
export type ProviderHealthState = ConnectorHealthState;
export type ProviderExecutionStatus = ConnectorExecutionStatus;
export type ProviderCapabilities = ConnectorCapabilities;
export type ProviderAuthFieldDefinition = ConnectorAuthFieldDefinition;
export type ProviderConfigFieldDefinition = ConnectorConfigFieldDefinition;
export type ProviderTypeDescriptor = ConnectorTypeDescriptor;
export type ProviderConnectorInput = ConnectorInput;
export type ProviderConnectorConfig = ConnectorConfig;
export type ProviderSecretStatus = ConnectorSecretStatus;
export type ProviderHealthResult = ConnectorHealthResult;
export type ProviderConnectorView = ConnectorView;
export type ProviderActivationGuide = ConnectorActivationGuide;
export type ProviderCompletionRequirement = ConnectorCompletionRequirement;
export type ProviderStatusSummary = ConnectorStatusSummary;
export type ProviderUsageMetadata = ConnectorUsageMetadata;
export type ProviderFailureShape = ConnectorFailureShape;
export type ProviderRunContext = ConnectorRequestContext;
export type ProviderRunResult = ConnectorRunResult;
export type ProviderAdapter = ConnectorAdapter;
export type ProviderModule = ConnectorModule;
export type ProviderExecutionEntry = ConnectorExecutionEntry;
export type ProviderValidationIssue = ConnectorValidationIssue;
export type ProviderCatalogEntry = ConnectorCatalogEntry;
export type ProviderKnownServiceCatalogEntry = KnownServiceCatalogEntry;
export type ProviderServiceRecognitionInput = ServiceRecognitionInput;
export type ProviderConnectorDraftSuggestion = ConnectorDraftSuggestion;
export type ProviderServiceRecognitionResult = ServiceRecognitionResult;
export const normalizeProviderError = normalizeConnectorError;
export const buildProviderFailure = buildConnectorFailure;

