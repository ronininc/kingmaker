import type {
  ConnectorActivationGuide,
  ConnectorAuthType,
  ConnectorCapability,
  ConnectorDraftSuggestion,
  ConnectorRuntimeType,
  ConnectorTypeDescriptor,
  KnownServiceCatalogEntry,
  KnownServiceCategory,
  KnownServiceStorageSubtype,
  KnownServiceSupportLevel,
  ProviderCatalogEntry,
  ProviderConnectorConfig,
  ProviderConnectorInput,
  ProviderServiceRecognitionInput,
  ProviderServiceRecognitionResult,
  RetryPolicy,
} from './contracts.js';
import { buildActivationGuide } from './activation-guide.js';

const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 1, backoffMs: 0 };
const DEFAULT_TIMEOUT_MS = 20_000;
const RECOGNITION_THRESHOLD = 0.55;
const AMBIGUITY_GAP = 0.12;

interface KnownServiceTemplate {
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
  safeDefaults?: Partial<ConnectorDraftSuggestion>;
  classificationKeywords: string[];
}

interface ScoredMatch {
  service: KnownServiceCatalogEntry;
  score: number;
  signals: string[];
}

const KNOWN_SERVICE_TEMPLATES: readonly KnownServiceTemplate[] = [
  {
    serviceId: 'anthropic',
    displayName: 'Anthropic',
    aliases: ['anthropic', 'claude'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'anthropic',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.anthropic.com',
    urlPatterns: ['api.anthropic.com'],
    capabilitySet: ['text_generation', 'structured_json', 'tool_calling', 'image_input', 'streaming'],
    requiredFields: ['label', 'apiKey', 'model'],
    optionalFields: ['baseUrl'],
    knownModelPatterns: ['claude-'],
    validationHints: ['Anthropic keys must start with sk-ant-.'],
    activationRules: ['Drafts stay disabled until validated and explicitly saved.'],
    classificationKeywords: ['anthropic', 'claude', 'messages api'],
  },
  {
    serviceId: 'openai',
    displayName: 'OpenAI',
    aliases: ['openai', 'chatgpt'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'openai',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.openai.com/v1',
    urlPatterns: ['api.openai.com'],
    capabilitySet: ['text_generation', 'structured_json', 'tool_calling', 'image_input', 'streaming'],
    requiredFields: ['label', 'apiKey', 'model'],
    optionalFields: ['baseUrl'],
    knownModelPatterns: ['gpt-', 'o1', 'o3', 'o4'],
    validationHints: ['OpenAI keys must start with sk-.'],
    activationRules: ['Drafts stay disabled until validated and explicitly saved.'],
    classificationKeywords: ['openai', 'chat completions', 'responses api', 'gpt'],
  },
  {
    serviceId: 'perplexity',
    displayName: 'Perplexity',
    aliases: ['perplexity', 'pplx', 'sonar'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'perplexity',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.perplexity.ai',
    urlPatterns: ['api.perplexity.ai', 'perplexity.ai'],
    capabilitySet: ['retrieval'],
    requiredFields: ['label', 'apiKey'],
    optionalFields: ['baseUrl', 'model'],
    knownModelPatterns: ['sonar', 'pplx'],
    validationHints: ['Perplexity is used only for retrieval. Solomon still adjudicates the final output.'],
    activationRules: ['Perplexity connectors stay subordinate and never replace governed decision logic.'],
    classificationKeywords: ['perplexity', 'sonar', 'retrieval', 'web research', 'search'],
  },
  {
    serviceId: 'poe',
    displayName: 'Poe (external AI)',
    aliases: ['poe', 'poe.com', 'quora poe'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'poe',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.poe.com/v1',
    urlPatterns: ['api.poe.com', 'poe.com'],
    capabilitySet: ['text_generation', 'structured_json'],
    requiredFields: ['label', 'apiKey', 'model'],
    optionalFields: [],
    knownModelPatterns: [],
    validationHints: ['Poe uses its own connector (not the OpenAI lane). The model is a Poe bot name. Usage spends Poe points.'],
    activationRules: ['Poe stays off until the operator turns it on; prompts then leave the machine only when network policy and external-AI consent allow it.'],
    classificationKeywords: ['poe', 'poe.com', 'poe bot', 'poe points'],
  },
  {
    serviceId: 'groq-openai-compatible',
    displayName: 'Groq (OpenAI-compatible)',
    aliases: ['groq'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'openai',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    urlPatterns: ['api.groq.com'],
    capabilitySet: ['text_generation', 'structured_json'],
    requiredFields: ['label', 'apiKey', 'model', 'baseUrl'],
    optionalFields: [],
    knownModelPatterns: ['llama', 'mixtral', 'qwen'],
    validationHints: ['Uses the OpenAI-compatible adapter with a custom base URL.'],
    activationRules: ['Review the selected model and validate the custom base URL before enabling.'],
    classificationKeywords: ['groq', 'openai-compatible', 'chat completions'],
  },
  {
    serviceId: 'together-openai-compatible',
    displayName: 'Together AI (OpenAI-compatible)',
    aliases: ['together', 'together ai', 'togetherai'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'openai',
    likelyAuthTypes: ['api_key'],
    defaultBaseUrl: 'https://api.together.xyz/v1',
    urlPatterns: ['api.together.xyz'],
    capabilitySet: ['text_generation', 'structured_json'],
    requiredFields: ['label', 'apiKey', 'model', 'baseUrl'],
    optionalFields: [],
    knownModelPatterns: ['meta-llama', 'mistralai', 'qwen', 'deepseek'],
    validationHints: ['Uses the OpenAI-compatible adapter with a custom base URL.'],
    activationRules: ['Review the selected model and validate the custom base URL before enabling.'],
    classificationKeywords: ['together', 'together ai', 'openai-compatible'],
  },
  {
    serviceId: 'generic-openai-compatible',
    displayName: 'Generic OpenAI-compatible LLM API',
    aliases: ['openai compatible', 'openai-compatible', 'chat completions'],
    category: 'llm',
    supportLevel: 'supported',
    connectorType: 'llm',
    preferredAdapterType: 'openai',
    likelyAuthTypes: ['api_key', 'bearer_token'],
    urlPatterns: ['/v1/chat/completions', '/openai/v1'],
    capabilitySet: ['text_generation', 'structured_json'],
    requiredFields: ['label', 'apiKey', 'model', 'baseUrl'],
    optionalFields: [],
    knownModelPatterns: ['gpt-', 'llama', 'mixtral', 'qwen'],
    validationHints: ['Only use this when the endpoint is explicitly OpenAI-compatible.'],
    activationRules: ['Validation is required before enabling any generic compatible endpoint.'],
    classificationKeywords: ['openai-compatible', 'chat completions', 'compatible api'],
  },
  {
    serviceId: 'solomon-personal-data-server',
    displayName: 'Solomon Personal Data Server',
    aliases: ['personal data server', 'personal data', 'solomon memory', 'solomon personal data server'],
    category: 'internal',
    storageSubtype: 'personal_memory',
    supportLevel: 'supported',
    connectorType: 'internal_service',
    preferredAdapterType: 'personal-data-server',
    likelyAuthTypes: ['none'],
    urlPatterns: [],
    capabilitySet: ['record_lookup', 'record_write', 'analytics_query', 'retrieval'],
    requiredFields: ['label'],
    optionalFields: [],
    knownModelPatterns: [],
    validationHints: ['No external credentials are required.'],
    activationRules: ['Internal connectors remain governed and deterministic.'],
    classificationKeywords: ['personal data', 'historical records', 'memory', 'internal memory'],
  },
  {
    serviceId: 'structured-file-ingest',
    displayName: 'Structured File Ingest',
    aliases: ['csv', 'json', 'file ingest', 'structured ingest', 'file import'],
    category: 'storage',
    storageSubtype: 'file',
    supportLevel: 'supported',
    connectorType: 'file_ingest',
    preferredAdapterType: 'file-ingest',
    likelyAuthTypes: ['none'],
    urlPatterns: [],
    capabilitySet: ['file_parse', 'retrieval'],
    requiredFields: ['label'],
    optionalFields: [],
    knownModelPatterns: [],
    validationHints: ['Use for deterministic CSV or JSON ingestion without LLM dependency.'],
    activationRules: ['File-ingest connectors are local and deterministic.'],
    classificationKeywords: ['csv', 'json', 'upload', 'import', 'structured file'],
  },
  {
    serviceId: 'generic-rest-api',
    displayName: 'Generic REST API',
    aliases: ['rest api', 'json api', 'http api', 'records api'],
    category: 'generic',
    supportLevel: 'supported',
    connectorType: 'rest',
    preferredAdapterType: 'generic-rest',
    likelyAuthTypes: ['none', 'api_key', 'bearer_token', 'basic_auth', 'custom_header'],
    urlPatterns: [],
    capabilitySet: ['record_lookup', 'record_write', 'analytics_query', 'retrieval', 'custom_action'],
    requiredFields: ['label', 'baseUrl'],
    optionalFields: ['requestPath', 'healthPath'],
    knownModelPatterns: [],
    validationHints: ['REST drafts default disabled until the health test passes.'],
    activationRules: ['Review request and health paths before enabling.'],
    classificationKeywords: ['rest', 'json api', 'http endpoint', 'records api', 'record lookup', 'analytics query'],
  },
  {
    serviceId: 'generic-webhook',
    displayName: 'Generic Webhook',
    aliases: ['webhook', 'callback', 'hook endpoint', 'notification endpoint'],
    category: 'generic',
    supportLevel: 'supported',
    connectorType: 'webhook',
    preferredAdapterType: 'generic-webhook',
    likelyAuthTypes: ['none', 'bearer_token', 'custom_header'],
    urlPatterns: [],
    capabilitySet: ['custom_action', 'record_write'],
    requiredFields: ['label', 'baseUrl'],
    optionalFields: ['deliveryPath', 'healthPath'],
    knownModelPatterns: [],
    validationHints: ['Webhook drafts default disabled until the health route or structural validation passes.'],
    activationRules: ['Review the delivery path before enabling.'],
    classificationKeywords: ['webhook', 'callback', 'event sink', 'notify'],
  },
  {
    serviceId: 'postgresql',
    displayName: 'PostgreSQL / relational database',
    aliases: ['postgres', 'postgresql'],
    category: 'storage',
    storageSubtype: 'relational',
    supportLevel: 'supported',
    connectorType: 'database',
    preferredAdapterType: 'postgres',
    likelyAuthTypes: ['basic_auth'],
    urlPatterns: ['postgres://', 'postgresql://'],
    capabilitySet: ['record_lookup', 'record_write', 'analytics_query'],
    requiredFields: ['host', 'database', 'username', 'password', 'analyticsQuery'],
    optionalFields: ['port', 'lookupQuery', 'writeQuery', 'healthQuery'],
    knownModelPatterns: [],
    validationHints: ['Parameterized SQL is required for governed PostgreSQL access.'],
    activationRules: ['PostgreSQL drafts stay disabled until validation succeeds.'],
    safeDefaults: {
      config: {
        port: 5432,
        ssl: false,
        contextEnabled: true,
        maxRows: 25,
      },
      metadata: {
        contextNamespace: 'postgresql',
      },
    },
    classificationKeywords: ['relational', 'sql', 'warehouse', 'database'],
  },
  {
    serviceId: 's3-object-storage',
    displayName: 'S3-style object storage',
    aliases: ['s3', 'amazon s3', 'bucket', 'object storage', 'blob storage'],
    category: 'storage',
    storageSubtype: 'object',
    supportLevel: 'draft_only',
    connectorType: 'rest',
    likelyAuthTypes: ['api_key', 'bearer_token', 'signed_request'],
    urlPatterns: ['s3.amazonaws.com', 'amazonaws.com'],
    capabilitySet: ['retrieval', 'file_parse'],
    requiredFields: ['bucket', 'region', 'credentials'],
    optionalFields: ['pathPrefix'],
    knownModelPatterns: [],
    validationHints: ['Recognized as object storage, but I do not yet ship a native object-store adapter.'],
    activationRules: ['Manual review is required and activation remains blocked until a storage adapter exists.'],
    classificationKeywords: ['object storage', 'bucket', 'blob', 'files'],
  },
  {
    serviceId: 'pinecone-vector',
    displayName: 'Pinecone / vector store',
    aliases: ['pinecone', 'vector db', 'vector database', 'embedding store'],
    category: 'storage',
    storageSubtype: 'vector',
    supportLevel: 'draft_only',
    connectorType: 'database',
    likelyAuthTypes: ['api_key'],
    urlPatterns: ['pinecone.io'],
    capabilitySet: ['retrieval', 'embeddings'],
    requiredFields: ['apiKey', 'index'],
    optionalFields: ['environment', 'namespace'],
    knownModelPatterns: [],
    validationHints: ['Recognized as a vector retrieval service, but I do not yet ship a vector adapter.'],
    activationRules: ['Manual review is required and activation remains blocked until a vector adapter exists.'],
    classificationKeywords: ['vector', 'semantic search', 'embeddings', 'retrieval'],
  },
];

function normalizeText(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function endpointHost(endpoint: string | undefined): string {
  const raw = endpoint?.trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function endpointPath(endpoint: string | undefined): string {
  const raw = endpoint?.trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const search = url.search ?? '';
    return `${url.pathname}${search}`.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function splitEndpoint(endpoint: string | undefined): { baseUrl?: string; path?: string } {
  const raw = endpoint?.trim();
  if (!raw) return {};
  try {
    const url = new URL(raw);
    const path = `${url.pathname}${url.search}`.replace(/\/+$/, '') || '';
    return {
      baseUrl: `${url.protocol}//${url.host}`,
      path: path && path !== '/' ? path : '',
    };
  } catch {
    return { baseUrl: raw };
  }
}

function parsePostgresEndpoint(endpoint: string | undefined): {
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  ssl?: boolean;
} {
  const raw = endpoint?.trim();
  if (!raw) return {};

  try {
    const url = new URL(raw);
    const database = url.pathname.replace(/^\/+/, '').trim();
    return {
      ...(url.hostname ? { host: url.hostname } : {}),
      ...(url.port ? { port: Number(url.port) } : {}),
      ...(database ? { database } : {}),
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(url.searchParams.get('sslmode') && url.searchParams.get('sslmode') !== 'disable' ? { ssl: true } : {}),
    };
  } catch {
    return {};
  }
}

function tokenize(input: ProviderServiceRecognitionInput): string {
  return [
    input.serviceName,
    input.label,
    input.model,
    input.serviceDescription,
    input.storageDescription,
    ...(input.authHints ?? []),
  ]
    .map(normalizeText)
    .filter(Boolean)
    .join(' ');
}

function inferAuthFromHints(
  input: ProviderServiceRecognitionInput,
  likelyAuthTypes: readonly ConnectorAuthType[],
): ConnectorAuthType {
  const hintText = [
    ...(input.authHints ?? []),
    input.serviceDescription ?? '',
    input.storageDescription ?? '',
  ].join(' ').toLowerCase();

  if (likelyAuthTypes.includes('basic_auth') && /\b(username|password|basic auth)\b/.test(hintText)) {
    return 'basic_auth';
  }
  if (likelyAuthTypes.includes('bearer_token') && /\b(bearer|token)\b/.test(hintText)) {
    return 'bearer_token';
  }
  if (likelyAuthTypes.includes('custom_header') && /\b(header|x-api-key|x-token|custom header)\b/.test(hintText)) {
    return 'custom_header';
  }
  if (likelyAuthTypes.includes('api_key') && /\b(api key|apikey|sk-|key)\b/.test(hintText)) {
    return 'api_key';
  }
  return likelyAuthTypes[0] ?? 'none';
}

function pastedKeyMatchesService(
  input: ProviderServiceRecognitionInput,
  service: KnownServiceCatalogEntry,
): string | null {
  const haystack = [
    input.serviceName,
    input.label,
    input.model,
    input.serviceDescription,
    input.storageDescription,
    ...(input.authHints ?? []),
  ].join(' ');

  if (!haystack.trim()) return null;
  if (service.serviceId === 'anthropic' && /sk-ant-[A-Za-z0-9_\-]+/i.test(haystack)) {
    return 'key:anthropic';
  }
  if (service.serviceId === 'perplexity' && /\bpplx-[A-Za-z0-9._-]{12,}\b/i.test(haystack)) {
    return 'key:perplexity';
  }
  if (service.serviceId === 'openai' && /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_\-]{12,}\b/i.test(haystack) && !/sk-ant-/i.test(haystack)) {
    return 'key:openai';
  }
  return null;
}

function buildCatalogEntry(template: KnownServiceTemplate): KnownServiceCatalogEntry {
  return {
    serviceId: template.serviceId,
    displayName: template.displayName,
    aliases: [...template.aliases],
    category: template.category,
    ...(template.storageSubtype ? { storageSubtype: template.storageSubtype } : {}),
    supportLevel: template.supportLevel,
    connectorType: template.connectorType,
    ...(template.preferredAdapterType ? { preferredAdapterType: template.preferredAdapterType } : {}),
    likelyAuthTypes: [...template.likelyAuthTypes],
    ...(template.defaultBaseUrl ? { defaultBaseUrl: template.defaultBaseUrl } : {}),
    urlPatterns: [...template.urlPatterns],
    capabilitySet: [...template.capabilitySet],
    requiredFields: [...template.requiredFields],
    optionalFields: [...template.optionalFields],
    knownModelPatterns: [...template.knownModelPatterns],
    validationHints: [...template.validationHints],
    activationRules: [...template.activationRules],
    safeDefaults: {
      enabled: template.safeDefaults?.enabled ?? false,
      timeoutMs: template.safeDefaults?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      retryPolicy: template.safeDefaults?.retryPolicy ?? DEFAULT_RETRY_POLICY,
      endpointTemplates: template.safeDefaults?.endpointTemplates ?? {},
      config: template.safeDefaults?.config ?? {},
      metadata: template.safeDefaults?.metadata ?? {},
    },
    classificationKeywords: [...template.classificationKeywords],
  };
}

export function getKnownServiceCatalog(): KnownServiceCatalogEntry[] {
  return KNOWN_SERVICE_TEMPLATES.map(buildCatalogEntry).sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function scoreService(service: KnownServiceCatalogEntry, input: ProviderServiceRecognitionInput): ScoredMatch {
  const combinedText = tokenize(input);
  const serviceName = normalizeText(input.serviceName);
  const label = normalizeText(input.label);
  const model = normalizeText(input.model);
  const host = endpointHost(input.endpoint);
  const path = endpointPath(input.endpoint);

  let score = 0;
  const signals: string[] = [];
  const aliases = service.aliases.map((entry) => entry.toLowerCase());
  let aliasMatched = false;

  for (const alias of aliases) {
    if (serviceName === alias || label === alias) {
      score += 0.45;
      signals.push(`exact alias:${alias}`);
      aliasMatched = true;
      break;
    }
  }

  if (!aliasMatched) {
    for (const alias of aliases) {
      if ((serviceName && serviceName.includes(alias)) || (label && label.includes(alias))) {
        score += 0.28;
        signals.push(`label alias:${alias}`);
        aliasMatched = true;
        break;
      }
    }
  }

  if (!aliasMatched) {
    for (const alias of aliases) {
      if (combinedText.includes(alias)) {
        score += 0.18;
        signals.push(`alias:${alias}`);
        aliasMatched = true;
        break;
      }
    }
  }

  for (const pattern of service.urlPatterns) {
    const normalizedPattern = pattern.toLowerCase();
    if (host && host.includes(normalizedPattern.replace(/^https?:\/\//, ''))) {
      score += 0.34;
      signals.push(`host:${normalizedPattern}`);
      break;
    }
    if (path && path.includes(normalizedPattern)) {
      score += 0.24;
      signals.push(`path:${normalizedPattern}`);
      break;
    }
  }

  for (const modelPattern of service.knownModelPatterns.map((entry) => entry.toLowerCase())) {
    if (model && model.includes(modelPattern)) {
      score += 0.22;
      signals.push(`model:${modelPattern}`);
      break;
    }
  }

  const keywordHits = service.classificationKeywords.filter((keyword) => combinedText.includes(keyword.toLowerCase()));
  if (keywordHits.length > 0) {
    score += Math.min(0.24, keywordHits.length * 0.06);
    signals.push(`keywords:${keywordHits.slice(0, 3).join('|')}`);
  }

  if (input.endpoint?.trim() && ['rest', 'webhook'].includes(service.connectorType) && (aliasMatched || keywordHits.length > 0)) {
    score += 0.14;
    signals.push('endpoint-present');
  }

  const authGuess = inferAuthFromHints(input, service.likelyAuthTypes);
  if (service.likelyAuthTypes.includes(authGuess) && authGuess !== 'none') {
    score += 0.05;
    signals.push(`auth:${authGuess}`);
  }

  const keySignal = pastedKeyMatchesService(input, service);
  if (keySignal) {
    score = Math.max(score + 0.5, RECOGNITION_THRESHOLD + 0.01);
    signals.push(keySignal);
  }

  return {
    service,
    score: Math.min(Number(score.toFixed(4)), 0.99),
    signals: unique(signals),
  };
}

function nextDraftId(serviceId: string, existingConnectors: readonly ProviderConnectorConfig[]): string {
  const base = serviceId.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'connector';
  const existingIds = new Set(existingConnectors.map((connector) => connector.id));
  let index = 1;
  let candidate = `${base}-${index}`;
  while (existingIds.has(candidate)) {
    index += 1;
    candidate = `${base}-${index}`;
  }
  return candidate;
}

function connectorDescriptorByType(
  catalog: readonly ProviderCatalogEntry[],
): Map<string, ConnectorTypeDescriptor> {
  return new Map(catalog.map((entry) => [entry.type, entry]));
}

function preferredCapabilities(
  service: KnownServiceCatalogEntry,
  descriptor: ConnectorTypeDescriptor | undefined,
): ConnectorCapability[] {
  if (!descriptor) return [...service.capabilitySet];
  const supported = service.capabilitySet.filter((capability) => descriptor.supportedCapabilities.includes(capability));
  return supported.length > 0 ? supported : [...descriptor.defaultCapabilities];
}

function allowedDraftMetadata(
  descriptor: ConnectorTypeDescriptor | undefined,
  metadata: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  if (!descriptor) return {};
  const allowedKeys = new Set(descriptor.metadataFields.map((field) => field.key));
  return Object.fromEntries(Object.entries(metadata).filter(([key]) => allowedKeys.has(key)));
}

function emptyActivationGuide(
  overrides: Partial<ConnectorActivationGuide> = {},
): ConnectorActivationGuide {
  return {
    connectorState: 'failed',
    validationStatus: 'failed',
    missingFields: [],
    requirements: [],
    activationAllowed: false,
    activationReason: 'Activation is blocked until I can classify and validate the connector safely.',
    validationSummary: 'Validation failed because Solomon could not safely assemble a complete connector draft.',
    nextSteps: ['Provide more specific connector details or configure the connector manually.'],
    warnings: [],
    missingFieldsPlain: 'I do not have enough safe information yet.',
    nextStepPlain: 'Add clearer details or set this connector up by hand.',
    warningPlain: 'Solomon kept this blocked to stay safe.',
    ...overrides,
  };
}

function recognitionSummaryPlain(params: {
  recognizedService: string | null;
  confidence: number;
  supportLevel: KnownServiceSupportLevel;
  requiresManualReview: boolean;
}): string {
  if (!params.recognizedService) {
    return 'Solomon could not safely tell what service this is.';
  }

  const confidence = Math.round(params.confidence * 100);
  if (params.supportLevel !== 'supported') {
    return `${params.recognizedService} was recognized at ${confidence}% confidence, but I cannot turn it on yet.`;
  }
  if (params.requiresManualReview) {
    return `${params.recognizedService} was recognized at ${confidence}% confidence. Please review it before you test it.`;
  }
  return `${params.recognizedService} was recognized at ${confidence}% confidence and a safe draft is ready to review.`;
}

function draftLabel(service: KnownServiceCatalogEntry, input: ProviderServiceRecognitionInput): string {
  const explicit = input.label?.trim() || input.serviceName?.trim();
  return explicit || service.displayName;
}

function buildSupportedDraft(
  service: KnownServiceCatalogEntry,
  input: ProviderServiceRecognitionInput,
  catalog: readonly ProviderCatalogEntry[],
  existingConnectors: readonly ProviderConnectorConfig[],
  authType: ConnectorAuthType,
): ConnectorDraftSuggestion | undefined {
  const adapterType = service.preferredAdapterType;
  if (!adapterType) return undefined;

  const descriptor = connectorDescriptorByType(catalog).get(adapterType);
  if (!descriptor) return undefined;

  const endpointParts = splitEndpoint(input.endpoint);
  const baseUrl = endpointParts.baseUrl ?? input.endpoint?.trim() ?? service.defaultBaseUrl;
  const capabilities = preferredCapabilities(service, descriptor);
  const id = nextDraftId(service.serviceId, existingConnectors);
  const label = draftLabel(service, input);
  const endpointTemplates = { ...service.safeDefaults.endpointTemplates };
  const config = { ...service.safeDefaults.config };
  const metadata = allowedDraftMetadata(descriptor, service.safeDefaults.metadata);
  const auth: Record<string, string> = {};

  // Extract pasted API key from serviceDescription so the activation guide
  // is computed with auth populated — prevents false "auth.apiKey missing" report.
  const descriptionHaystack = [
    input.serviceDescription ?? '',
    input.storageDescription ?? '',
    ...(input.authHints ?? []),
  ].join(' ');
  if ((service.serviceId === 'anthropic' || adapterType === 'anthropic')) {
    const m = descriptionHaystack.match(/sk-ant-[A-Za-z0-9._-]+/i);
    if (m) auth.apiKey = m[0];
  } else if ((service.serviceId === 'openai' || adapterType === 'openai')) {
    const m = descriptionHaystack.match(/\bsk-(?!ant-)(?:proj-|live-|test-)?[A-Za-z0-9._-]{12,}\b/i);
    if (m) auth.apiKey = m[0];
  } else if (service.serviceId === 'perplexity' || adapterType === 'perplexity') {
    const m = descriptionHaystack.match(/\bpplx-[A-Za-z0-9._-]{12,}\b/i);
    if (m) auth.apiKey = m[0];
  }

  if (adapterType === 'generic-rest' && endpointParts.path) {
    endpointTemplates.requestPath = endpointTemplates.requestPath || endpointParts.path;
  }
  if (adapterType === 'generic-webhook' && endpointParts.path) {
    endpointTemplates.deliveryPath = endpointTemplates.deliveryPath || endpointParts.path;
  }
  if (adapterType === 'postgres') {
    const parsed = parsePostgresEndpoint(input.endpoint);
    if (parsed.host) config.host = parsed.host;
    if (parsed.port) config.port = parsed.port;
    if (parsed.database) config.database = parsed.database;
    if (parsed.ssl !== undefined) config.ssl = parsed.ssl;
    if (parsed.username) auth.username = parsed.username;
    if (parsed.password) auth.password = parsed.password;
  }

  const connectorInput: ProviderConnectorInput = {
    id,
    type: descriptor.type,
    label,
    enabled: false,
    order: existingConnectors.length,
    connectorType: descriptor.connectorType,
    authType,
    ...(descriptor.supportsModel ? { model: input.model?.trim() || descriptor.defaultModel } : {}),
    ...(descriptor.supportsBaseUrl && baseUrl ? { baseUrl, endpoint: baseUrl } : {}),
    capabilities,
    endpointTemplates,
    auth,
    config,
    metadata,
    timeoutMs: service.safeDefaults.timeoutMs,
    retryPolicy: service.safeDefaults.retryPolicy,
  };

  const activationGuide = buildActivationGuide({
    connector: connectorInput,
    descriptor,
    draftMode: true,
  });

  return {
    draftState: 'READY_FOR_VALIDATION',
    connectorInput,
    displayLabel: label,
    connectorType: descriptor.connectorType,
    adapterType: descriptor.type,
    authType,
    ...(baseUrl ? { baseUrl } : {}),
    endpointTemplates,
    capabilities,
    timeoutMs: service.safeDefaults.timeoutMs,
    retryPolicy: service.safeDefaults.retryPolicy,
    metadata,
    config,
    enabled: false,
    activationGuide,
  };
}

function buildBlockedDraft(
  service: KnownServiceCatalogEntry,
  input: ProviderServiceRecognitionInput,
  authType: ConnectorAuthType,
): ConnectorDraftSuggestion {
  return {
    draftState: service.supportLevel === 'draft_only' ? 'MANUAL_REVIEW_REQUIRED' : 'BLOCKED',
    displayLabel: draftLabel(service, input),
    connectorType: service.connectorType,
    adapterType: service.preferredAdapterType,
    authType,
    ...(input.endpoint?.trim() || service.defaultBaseUrl
      ? { baseUrl: input.endpoint?.trim() || service.defaultBaseUrl }
      : {}),
    endpointTemplates: { ...service.safeDefaults.endpointTemplates },
    capabilities: [...service.capabilitySet],
    timeoutMs: service.safeDefaults.timeoutMs,
    retryPolicy: service.safeDefaults.retryPolicy,
    metadata: { ...service.safeDefaults.metadata },
    config: { ...service.safeDefaults.config },
    enabled: false,
    activationGuide: emptyActivationGuide({
      connectorState: 'failed',
      validationStatus: 'failed',
      nextSteps: ['Manual configuration is blocked until Solomon ships a compatible native adapter for this service class.'],
      warnings: ['Activation is blocked because this recognized service class is not fully supported yet.'],
    }),
  };
}

export function recognizeServiceInput(
  input: ProviderServiceRecognitionInput,
  catalog: readonly ProviderCatalogEntry[],
  existingConnectors: readonly ProviderConnectorConfig[] = [],
): ProviderServiceRecognitionResult {
  const services = getKnownServiceCatalog();
  const matches = services
    .map((service) => scoreService(service, input))
    .sort((a, b) => b.score - a.score || a.service.displayName.localeCompare(b.service.displayName));

  const best = matches[0];
  const second = matches[1];
  const lowConfidence = !best || best.score < RECOGNITION_THRESHOLD;
  const ambiguous = Boolean(best && second && best.score - second.score < AMBIGUITY_GAP);

  if (!best || lowConfidence) {
    const activationGuide = emptyActivationGuide({
      warnings: [
        'Low-confidence classification. I will not auto-draft or activate this connector.',
      ],
    });
    return {
      recognizedService: null,
      recognizedServiceId: null,
      recognitionConfidence: best?.score ?? 0,
      supportLevel: 'unrecognized',
      recognizedCategory: null,
      proposedCapabilities: [],
      activationAllowed: false,
      connectorState: activationGuide.connectorState,
      missingFields: activationGuide.missingFields,
      validationStatus: activationGuide.validationStatus,
      nextSteps: activationGuide.nextSteps,
      warnings: activationGuide.warnings,
      validationWarnings: [
        'Low-confidence classification. I will not auto-draft or activate this connector.',
      ],
      requiresManualReview: true,
      matchSignals: best?.signals ?? [],
      activationGuide,
      recognitionSummaryPlain: recognitionSummaryPlain({
        recognizedService: null,
        confidence: best?.score ?? 0,
        supportLevel: 'unrecognized',
        requiresManualReview: true,
      }),
    };
  }

  const service = best.service;
  const authType = inferAuthFromHints(input, service.likelyAuthTypes);
  const draft = service.supportLevel === 'supported'
    ? buildSupportedDraft(service, input, catalog, existingConnectors, authType)
    : buildBlockedDraft(service, input, authType);

  const validationWarnings = unique([
    ...service.validationHints,
    ...service.activationRules,
    ...(ambiguous ? ['Recognition is close to another known service. Manual review is required.'] : []),
    ...(service.supportLevel !== 'supported'
      ? ['Solomon recognizes this service class, but activation is blocked until a compatible adapter exists.']
      : []),
    'Recognized drafts remain disabled until validated and explicitly saved.',
  ]);

  const activationGuide = draft?.activationGuide ?? emptyActivationGuide({
    warnings: validationWarnings,
  });
  const warnings = unique([
    ...validationWarnings,
    ...activationGuide.warnings,
  ]);

  return {
    recognizedService: service.displayName,
    recognizedServiceId: service.serviceId,
    recognitionConfidence: best.score,
    supportLevel: service.supportLevel,
    recognizedCategory: service.category,
    ...(service.storageSubtype ? { storageSubtype: service.storageSubtype } : {}),
    proposedConnectorType: draft?.connectorType ?? service.connectorType,
    proposedAdapterType: draft?.adapterType ?? service.preferredAdapterType,
    proposedAuthType: authType,
    proposedCapabilities: draft?.capabilities ?? [...service.capabilitySet],
    activationAllowed: activationGuide.activationAllowed && !ambiguous,
    connectorState: activationGuide.connectorState,
    missingFields: activationGuide.missingFields,
    validationStatus: activationGuide.validationStatus,
    nextSteps: unique([
      ...activationGuide.nextSteps,
      ...(ambiguous ? ['Resolve the close-match ambiguity before activation.'] : []),
    ]),
    warnings,
    validationWarnings: warnings,
    requiresManualReview: ambiguous || service.supportLevel !== 'supported',
    matchSignals: unique([...best.signals, ...(second && ambiguous ? [`close-second:${second.service.serviceId}`] : [])]),
    activationGuide: {
      ...activationGuide,
      warnings,
      nextSteps: unique([
        ...activationGuide.nextSteps,
        ...(ambiguous ? ['Resolve the close-match ambiguity before activation.'] : []),
      ]),
    },
    recognitionSummaryPlain: recognitionSummaryPlain({
      recognizedService: service.displayName,
      confidence: best.score,
      supportLevel: service.supportLevel,
      requiresManualReview: ambiguous || service.supportLevel !== 'supported',
    }),
    ...(draft ? { draft } : {}),
  };
}

export function recognizeConnectorConfig(
  connector: ProviderConnectorConfig,
  catalog: readonly ProviderCatalogEntry[],
): ProviderServiceRecognitionResult {
  return recognizeServiceInput(
    {
      serviceName: connector.type,
      label: connector.label,
      endpoint: connector.baseUrl ?? connector.endpoint,
      model: connector.model,
      authHints: Object.keys(connector.auth),
      serviceDescription: [
        connector.connectorType,
        ...connector.capabilities,
      ].join(' '),
    },
    catalog,
    [connector],
  );
}

