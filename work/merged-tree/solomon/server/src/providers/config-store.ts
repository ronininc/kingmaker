import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { logger } from '../utils/logging.js';
import { buildActivationGuide } from './activation-guide.js';
import { buildConnectorStatusSummary } from './status-summary.js';
import { getEnvPath } from '../utils/runtime-paths.js';
import { isGovernanceStorageReady } from '../storage/db.js';
import { getSealedSecret, storeSealedSecret } from '../storage/sealed-storage.js';
import type {
  ConnectorAuthFieldDefinition,
  ConnectorAuthType,
  ConnectorCatalogEntry,
  ConnectorCapability,
  ConnectorConfig,
  ConnectorHealthResult,
  ConnectorInput,
  ConnectorTypeDescriptor,
  ConnectorValidationIssue,
  ConnectorView,
  ProviderCatalogEntry,
  ProviderConnectorConfig,
  ProviderConnectorInput,
  ProviderConnectorView,
  ProviderHealthResult,
  RuntimeConnectorConfig,
  RetryPolicy,
} from './contracts.js';
import { maskSecret } from './contracts.js';
import { recognizeConnectorConfig } from './service-intelligence.js';

const ENV_PATH = getEnvPath();
const CONNECTORS_ENV_KEY = 'SOLOMON_CONNECTORS';
const EXECUTION_MODE_ENV_KEY = 'SOLOMON_EXECUTION_MODE';
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 1, backoffMs: 0 };

type EnvMap = Record<string, string>;
type PrimitiveConfig = Record<string, string | number | boolean>;

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sortConnectors(connectors: ConnectorConfig[]): ConnectorConfig[] {
  return [...connectors].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function catalogByType(catalog: readonly ConnectorTypeDescriptor[]): Map<string, ConnectorTypeDescriptor> {
  return new Map(catalog.map((entry) => [entry.type, entry]));
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return fallback;
}

function normalizeExecutionMode(value: unknown): 'standard' | 'high-risk' {
  return typeof value === 'string' && value.trim().toLowerCase() === 'high-risk'
    ? 'high-risk'
    : 'standard';
}

function normalizeNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseConfigFieldValue(raw: unknown, type: string): string | number | boolean | null {
  if (type === 'boolean') return normalizeBoolean(raw, false);
  if (type === 'number') return normalizeNumber(raw);
  const text = asTrimmedString(raw);
  return text || null;
}

function envText(key: string): string {
  return asTrimmedString(process.env[key]);
}

function isSecretAuthKey(key: string): boolean {
  return /(?:api.?key|token|password|secret|clientsecret|accesskey)/i.test(key);
}

function postgresEnvDefaults(): {
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  ssl?: boolean;
} {
  const port = normalizeNumber(process.env.PGPORT);
  const sslMode = envText('PGSSLMODE').toLowerCase();

  return {
    ...(envText('PGHOST') ? { host: envText('PGHOST') } : {}),
    ...(port !== null ? { port } : {}),
    ...(envText('PGDATABASE') ? { database: envText('PGDATABASE') } : {}),
    ...(envText('PGUSER') ? { username: envText('PGUSER') } : {}),
    ...(sslMode ? { ssl: sslMode !== 'disable' } : {}),
  };
}

function isLocalHostname(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1'].includes(hostname.toLowerCase());
}

function validateEndpointUrl(endpoint: string, field: string, issues: ConnectorValidationIssue[]): void {
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol)) {
      issues.push({ field, message: 'Endpoint must use http or https' });
      return;
    }
    if (url.protocol !== 'https:' && !isLocalHostname(url.hostname)) {
      issues.push({ field, message: 'External endpoints must use https unless targeting localhost' });
    }
  } catch {
    issues.push({ field, message: 'Endpoint must be a valid URL' });
  }
}

function validateRetryPolicy(
  retryPolicy: Partial<RetryPolicy> | null | undefined,
  fieldPrefix: string,
  issues: ConnectorValidationIssue[],
): RetryPolicy {
  const maxAttempts = normalizeNumber(retryPolicy?.maxAttempts) ?? DEFAULT_RETRY_POLICY.maxAttempts;
  const backoffMs = normalizeNumber(retryPolicy?.backoffMs) ?? DEFAULT_RETRY_POLICY.backoffMs;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    issues.push({ field: `${fieldPrefix}.maxAttempts`, message: 'maxAttempts must be an integer between 1 and 5' });
  }
  if (!Number.isInteger(backoffMs) || backoffMs < 0 || backoffMs > 60_000) {
    issues.push({ field: `${fieldPrefix}.backoffMs`, message: 'backoffMs must be an integer between 0 and 60000' });
  }

  return {
    maxAttempts: Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : DEFAULT_RETRY_POLICY.maxAttempts,
    backoffMs: Number.isInteger(backoffMs) && backoffMs >= 0 ? backoffMs : DEFAULT_RETRY_POLICY.backoffMs,
  };
}

function authFieldsForType(
  descriptor: ConnectorTypeDescriptor,
  authType: ConnectorAuthType,
): readonly ConnectorAuthFieldDefinition[] {
  return descriptor.authFieldMap[authType] ?? [];
}

function validateAuthField(
  descriptor: ConnectorTypeDescriptor,
  authType: ConnectorAuthType,
  authKey: string,
  value: string,
  field: string,
  issues: ConnectorValidationIssue[],
): void {
  if (!value) return;

  if (descriptor.type === 'anthropic' && authType === 'api_key' && authKey === 'apiKey' && !value.startsWith('sk-ant-')) {
    issues.push({ field, message: 'Anthropic API keys must start with "sk-ant-"' });
  }
  if (descriptor.type === 'openai' && authType === 'api_key' && authKey === 'apiKey' && !value.startsWith('sk-')) {
    issues.push({ field, message: 'OpenAI API keys must start with "sk-"' });
  }
  if (descriptor.type === 'google' && authType === 'api_key' && authKey === 'apiKey' && !value.startsWith('AIza')) {
    issues.push({ field, message: 'Google Gemini API keys must start with "AIza"' });
  }
  // Claude Code's apiKey is optional (blank = subscription OAuth via `claude setup-token`); only
  // validate the format when one is actually supplied. validateAuthField already returns on !value.
  if (descriptor.type === 'claude-code' && authType === 'api_key' && authKey === 'apiKey' && !value.startsWith('sk-ant-')) {
    issues.push({ field, message: 'Claude Code API keys must start with "sk-ant-" (or leave blank for subscription OAuth)' });
  }
  if (authType === 'custom_header' && authKey === 'headerName' && !/^[A-Za-z0-9-]+$/.test(value)) {
    issues.push({ field, message: 'Custom header names may only contain letters, numbers, and dashes' });
  }
}

function normalizeCapabilities(
  requested: unknown,
  descriptor: ConnectorTypeDescriptor,
  field: string,
  issues: ConnectorValidationIssue[],
): ConnectorCapability[] {
  const raw = Array.isArray(requested) ? requested : descriptor.defaultCapabilities;
  const capabilities = raw
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim() as ConnectorCapability);

  if (capabilities.length === 0) {
    return [...descriptor.defaultCapabilities];
  }

  const unsupported = capabilities.filter((value) => !descriptor.supportedCapabilities.includes(value));
  if (unsupported.length > 0) {
    issues.push({
      field,
      message: `Unsupported capabilities for ${descriptor.label}: ${unsupported.join(', ')}`,
    });
  }

  return [...new Set(capabilities.filter((value) => descriptor.supportedCapabilities.includes(value)))];
}

function normalizeStructuredFields(
  input: unknown,
  fields: readonly { key: string; type: string; required?: boolean }[],
  fieldPrefix: string,
  issues: ConnectorValidationIssue[],
): PrimitiveConfig {
  const source = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const normalized: PrimitiveConfig = {};

  for (const field of fields) {
    const value = parseConfigFieldValue(source[field.key], field.type);
    if (value === null || value === '') {
      if (field.required) {
        issues.push({ field: `${fieldPrefix}.${field.key}`, message: `${field.key} is required` });
      }
      continue;
    }
    normalized[field.key] = value;
  }

  for (const key of Object.keys(source)) {
    if (!fields.some((field) => field.key === key)) {
      issues.push({ field: `${fieldPrefix}.${key}`, message: `Unsupported field "${key}"` });
    }
  }

  return normalized;
}

function buildLegacyConnectorInputs(env: EnvMap, catalog: readonly ConnectorTypeDescriptor[]): ConnectorInput[] {
  const byType = catalogByType(catalog);
  const configuredProviders = (env.SOLOMON_PROVIDERS ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const fallbackProvider = asTrimmedString(env.SOLOMON_PROVIDER).toLowerCase();
  const selectedTypes = configuredProviders.length > 0
    ? configuredProviders
    : [fallbackProvider || 'local'];

  return selectedTypes.map((type, index) => {
    const descriptor = byType.get(type);
    if (!descriptor) {
      throw new Error(`FAIL_CLOSED: Legacy provider "${type}" has no registered connector adapter module`);
    }

    if (type === 'anthropic') {
      return {
        id: 'anthropic-primary',
        type,
        label: 'Anthropic Runtime',
        enabled: true,
        order: index,
        authType: 'api_key',
        model: env.ANTHROPIC_MODEL ?? descriptor.defaultModel,
        baseUrl: env.ANTHROPIC_BASE_URL ?? '',
        endpoint: env.ANTHROPIC_BASE_URL ?? '',
        capabilities: [...descriptor.defaultCapabilities],
        auth: { apiKey: env.ANTHROPIC_API_KEY ?? '' },
      } satisfies ConnectorInput;
    }

    if (type === 'openai') {
      return {
        id: 'openai-primary',
        type,
        label: 'OpenAI Runtime',
        enabled: true,
        order: index,
        authType: 'api_key',
        model: env.OPENAI_MODEL ?? descriptor.defaultModel,
        baseUrl: env.OPENAI_BASE_URL ?? '',
        endpoint: env.OPENAI_BASE_URL ?? '',
        capabilities: [...descriptor.defaultCapabilities],
        auth: { apiKey: env.OPENAI_API_KEY ?? '' },
      } satisfies ConnectorInput;
    }

    if (type === 'google') {
      return {
        id: 'google-primary',
        type,
        label: 'Google Gemini Runtime',
        enabled: true,
        order: index,
        authType: 'api_key',
        model: env.GEMINI_MODEL ?? env.GOOGLE_MODEL ?? descriptor.defaultModel,
        baseUrl: env.GOOGLE_BASE_URL ?? '',
        endpoint: env.GOOGLE_BASE_URL ?? '',
        capabilities: [...descriptor.defaultCapabilities],
        auth: { apiKey: env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY ?? '' },
      } satisfies ConnectorInput;
    }

    return {
      id: 'local-core',
      type,
      label: 'Solomon Core',
      enabled: true,
      order: index,
      authType: descriptor.defaultAuthType,
      model: descriptor.defaultModel,
      capabilities: [...descriptor.defaultCapabilities],
      auth: {},
    } satisfies ConnectorInput;
  });
}

function parseConnectorsEnv(env: EnvMap): ConnectorInput[] | null {
  const raw = asTrimmedString(env[CONNECTORS_ENV_KEY]);
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`FAIL_CLOSED: ${CONNECTORS_ENV_KEY} is not valid JSON: ${(error as Error).message}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`FAIL_CLOSED: ${CONNECTORS_ENV_KEY} must contain a JSON array`);
  }

  return parsed as ConnectorInput[];
}

export function readEnvFile(): EnvMap {
  if (!existsSync(ENV_PATH)) return {};
  const lines = readFileSync(ENV_PATH, 'utf8').split('\n');
  const out: EnvMap = {};
  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith('#')) continue;
    const idx = stripped.indexOf('=');
    if (idx === -1) continue;
    const key = stripped.slice(0, idx).trim();
    const val = stripped.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

export function writeEnvFile(updates: EnvMap): void {
  let raw = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : '';
  for (const [key, value] of Object.entries(updates)) {
    const regex = new RegExp(`^(${key}=).*$`, 'm');
    if (regex.test(raw)) {
      raw = raw.replace(regex, `$1${value}`);
    } else {
      raw += `${raw.endsWith('\n') || raw.length === 0 ? '' : '\n'}${key}=${value}`;
    }
    process.env[key] = value;
  }
  writeFileSync(ENV_PATH, raw, 'utf8');
}

export function validateConnectorCollection(
  inputs: ProviderConnectorInput[],
  catalog: ProviderCatalogEntry[],
  existingConnectors: ProviderConnectorConfig[] = [],
): { connectors: ProviderConnectorConfig[]; issues: ConnectorValidationIssue[] } {
  const issues: ConnectorValidationIssue[] = [];
  const existingById = new Map(existingConnectors.map((connector) => [connector.id, connector]));
  const byType = catalogByType(catalog);
  const seenIds = new Set<string>();

  const connectors = inputs.map((input, index) => {
    const id = asTrimmedString(input.id);
    const type = asTrimmedString(input.type).toLowerCase();
    const label = asTrimmedString(input.label);
    const orderValue = normalizeNumber(input.order);
    const descriptor = byType.get(type);
    const existing = id ? existingById.get(id) : undefined;

    if (!id) {
      issues.push({ field: `connectors[${index}].id`, message: 'Connector id is required' });
    } else if (seenIds.has(id)) {
      issues.push({ field: `connectors[${index}].id`, message: `Duplicate connector id "${id}"` });
    } else {
      seenIds.add(id);
    }

    if (!descriptor) {
      issues.push({ field: `connectors[${index}].type`, message: `Unsupported connector adapter "${type || '(empty)'}"` });
    }
    if (!label) {
      issues.push({ field: `connectors[${index}].label`, message: 'Connector label is required' });
    }

    const enabled = normalizeBoolean(input.enabled, true);
    const resolvedDescriptor = descriptor ?? {
      type: type || 'unknown',
      connectorType: input.connectorType ?? 'internal_service',
      label: type || 'Unknown',
      description: '',
      defaultModel: 'n/a',
      supportsModel: false,
      supportsEndpoint: false,
      supportsBaseUrl: false,
      defaultAuthType: 'none' as ConnectorAuthType,
      allowedAuthTypes: ['none'] as const,
      capabilities: {
        declared: [],
        textGeneration: false,
        structuredJson: false,
        toolCalling: false,
        imageInput: false,
        streaming: false,
        contextWindow: null,
      },
      defaultCapabilities: [],
      supportedCapabilities: [],
      authFields: [],
      authFieldMap: { none: [] },
      configFields: [],
      routeFields: [],
      metadataFields: [],
      healthCheckDescription: '',
    };
    const postgresDefaults = resolvedDescriptor.type === 'postgres'
      ? postgresEnvDefaults()
      : null;

    const authType = (asTrimmedString(input.authType) || existing?.authType || resolvedDescriptor.defaultAuthType) as ConnectorAuthType;
    if (!resolvedDescriptor.allowedAuthTypes.includes(authType)) {
      issues.push({
        field: `connectors[${index}].authType`,
        message: `${resolvedDescriptor.label} does not support auth type "${authType || '(empty)'}"`,
      });
    }

    const modelValue = asTrimmedString(input.model);
    const model = resolvedDescriptor.supportsModel
      ? (modelValue || existing?.model || resolvedDescriptor.defaultModel)
      : resolvedDescriptor.defaultModel;
    if (resolvedDescriptor.supportsModel && !model) {
      issues.push({ field: `connectors[${index}].model`, message: 'Model is required for this connector' });
    }

    const baseUrl = asTrimmedString(input.baseUrl ?? input.endpoint) || existing?.baseUrl || existing?.endpoint || '';
    if (baseUrl && !resolvedDescriptor.supportsBaseUrl) {
      issues.push({
        field: `connectors[${index}].baseUrl`,
        message: `${resolvedDescriptor.label} does not support a custom base URL`,
      });
    } else if (baseUrl) {
      validateEndpointUrl(baseUrl, `connectors[${index}].baseUrl`, issues);
    }

    const capabilities = normalizeCapabilities(
      input.capabilities ?? existing?.capabilities,
      resolvedDescriptor,
      `connectors[${index}].capabilities`,
      issues,
    );

    const authInput = typeof input.auth === 'object' && input.auth !== null ? input.auth : {};
    const auth: Record<string, string> = {};
    const selectedAuthFields = authFieldsForType(resolvedDescriptor, authType);
    for (const field of selectedAuthFields) {
      const supplied = asTrimmedString(authInput[field.key]);
      const preserved = existing?.auth[field.key] ?? '';
      const sealedDefault = field.secret && id && isGovernanceStorageReady()
        ? (getSealedSecret({
            scope: `connector_auth:${id}`,
            secretType: field.key,
          })?.clearText ?? '')
        : '';
      const envDefault = postgresDefaults
        ? (field.key === 'username'
          ? (postgresDefaults.username ?? '')
          : '')
        : '';
      const value = supplied || preserved || sealedDefault || envDefault;
      auth[field.key] = value;
      if (enabled && field.required && !value) {
        issues.push({
          field: `connectors[${index}].auth.${field.key}`,
          message: `${field.label} is required for enabled ${resolvedDescriptor.label} connectors`,
        });
      }
      if (enabled) {
        validateAuthField(
          resolvedDescriptor,
          authType,
          field.key,
          value,
          `connectors[${index}].auth.${field.key}`,
          issues,
        );
      }
    }
    for (const key of Object.keys(authInput)) {
      if (!selectedAuthFields.some((field) => field.key === key)) {
        issues.push({
          field: `connectors[${index}].auth.${key}`,
          message: `Unsupported auth field "${key}" for auth type ${authType}`,
        });
      }
    }

    const rawConfigInput = typeof input.config === 'object' && input.config !== null ? input.config as Record<string, unknown> : {};
    const configInput = { ...rawConfigInput };
    if (postgresDefaults) {
      if (!asTrimmedString(configInput.host) && postgresDefaults.host) configInput.host = postgresDefaults.host;
      if (normalizeNumber(configInput.port) === null && postgresDefaults.port !== undefined) configInput.port = postgresDefaults.port;
      if (!asTrimmedString(configInput.database) && postgresDefaults.database) configInput.database = postgresDefaults.database;
      if (configInput.ssl === undefined && postgresDefaults.ssl !== undefined) configInput.ssl = postgresDefaults.ssl;
    }
    const legacyTimeoutMs = normalizeNumber(configInput.timeoutMs);
    delete configInput.timeoutMs;

    const config = normalizeStructuredFields(
      configInput,
      resolvedDescriptor.configFields,
      `connectors[${index}].config`,
      issues,
    );
    const endpointTemplates = Object.fromEntries(
      Object.entries(normalizeStructuredFields(
        input.endpointTemplates,
        resolvedDescriptor.routeFields,
        `connectors[${index}].endpointTemplates`,
        issues,
      )).map(([key, value]) => [key, String(value)]),
    );
    for (const [key, value] of Object.entries(endpointTemplates)) {
      const field = resolvedDescriptor.routeFields.find((entry) => entry.key === key);
      if (field?.type === 'url') {
        validateEndpointUrl(value, `connectors[${index}].endpointTemplates.${key}`, issues);
      }
    }

    const metadata = normalizeStructuredFields(
      input.metadata,
      resolvedDescriptor.metadataFields,
      `connectors[${index}].metadata`,
      issues,
    );

    const timeoutMs = normalizeNumber(input.timeoutMs) ?? legacyTimeoutMs ?? existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
      issues.push({ field: `connectors[${index}].timeoutMs`, message: 'timeoutMs must be an integer between 100 and 120000' });
    }

    const retryPolicy = validateRetryPolicy(
      input.retryPolicy ?? existing?.retryPolicy,
      `connectors[${index}].retryPolicy`,
      issues,
    );

    return {
      id: id || `invalid-${index}`,
      type,
      label: label || type || `connector-${index + 1}`,
      enabled,
      order: orderValue ?? index,
      connectorType: resolvedDescriptor.connectorType,
      authType,
      model,
      ...(baseUrl ? { baseUrl, endpoint: baseUrl } : {}),
      capabilities,
      endpointTemplates,
      auth,
      config,
      metadata,
      timeoutMs: Number.isInteger(timeoutMs) && timeoutMs >= 100 ? timeoutMs : DEFAULT_TIMEOUT_MS,
      retryPolicy,
    } satisfies ConnectorConfig;
  });

  return {
    connectors: sortConnectors(connectors),
    issues,
  };
}

export function assertValidConnectorCollection(
  inputs: ProviderConnectorInput[],
  catalog: ProviderCatalogEntry[],
  existingConnectors: ProviderConnectorConfig[] = [],
): ProviderConnectorConfig[] {
  const { connectors, issues } = validateConnectorCollection(inputs, catalog, existingConnectors);
  if (issues.length > 0) {
    throw new Error(`FAIL_CLOSED: Invalid connector configuration: ${issues.map((issue) => `${issue.field}: ${issue.message}`).join('; ')}`);
  }
  return connectors;
}

export function readRuntimeConnectorConfig(catalog: ProviderCatalogEntry[]): RuntimeConnectorConfig {
  const env = readEnvFile();
  const connectorInputs = parseConnectorsEnv(env);
  const executionMode = normalizeExecutionMode(env[EXECUTION_MODE_ENV_KEY]);

  if (connectorInputs) {
    return {
      connectors: assertValidConnectorCollection(connectorInputs, catalog),
      source: CONNECTORS_ENV_KEY,
      migratedFromLegacy: false,
      executionMode,
    };
  }

  const legacyInputs = buildLegacyConnectorInputs(env, catalog);
  let connectors: ProviderConnectorConfig[];
  try {
    connectors = assertValidConnectorCollection(legacyInputs, catalog);
  } catch {
    const localDescriptor = catalog.find((entry) => entry.type === 'local');
    if (!localDescriptor) throw new Error('FAIL_CLOSED: No local connector adapter is registered');
    connectors = [{
      id: 'local-core',
      type: 'local',
      label: 'Solomon Core',
      enabled: true,
      order: 0,
      connectorType: localDescriptor.connectorType,
      authType: localDescriptor.defaultAuthType,
      model: localDescriptor.defaultModel,
      capabilities: [...localDescriptor.defaultCapabilities],
      endpointTemplates: {},
      auth: {},
      config: {},
      metadata: {},
      timeoutMs: DEFAULT_TIMEOUT_MS,
      retryPolicy: DEFAULT_RETRY_POLICY,
    }];
  }

  if (legacyInputs.length > 0 && isGovernanceStorageReady()) {
    const hasLegacySecretMaterial = connectors.some((connector) =>
      Object.entries(connector.auth).some(([key, value]) => isSecretAuthKey(key) && value.trim().length > 0),
    );
    if (hasLegacySecretMaterial) {
      saveConnectorCollection(connectors);
      logger.audit('config', 'Legacy connector secrets migrated into sealed storage', {
        connectorIds: connectors.map((connector) => connector.id),
      });
    }
  }

  return {
    connectors,
    source: legacyInputs.length === 0 ? 'default-local' : 'legacy-env',
    migratedFromLegacy: true,
    executionMode,
  };
}

export function buildConnectorViews(
  connectors: ProviderConnectorConfig[],
  catalog: ProviderCatalogEntry[],
  healthById: Map<string, ProviderHealthResult> = new Map(),
): ProviderConnectorView[] {
  const byType = catalogByType(catalog);
  return sortConnectors(connectors).map((connector) => {
    const descriptor = byType.get(connector.type);
    if (!descriptor) {
      throw new Error(`FAIL_CLOSED: Connector "${connector.id}" references unknown adapter "${connector.type}"`);
    }

    const authFields = [...authFieldsForType(descriptor, connector.authType)];
    const authStatus = authFields.reduce<Record<string, { configured: boolean; masked: string }>>((acc, field) => {
      const value = connector.auth[field.key] ?? '';
      acc[field.key] = {
        configured: value.length > 0,
        masked: field.secret ? maskSecret(value) : value,
      };
      return acc;
    }, {});

    return {
      id: connector.id,
      type: connector.type,
      label: connector.label,
      enabled: connector.enabled,
      order: connector.order,
      connectorType: connector.connectorType,
      authType: connector.authType,
      model: connector.model,
      baseUrl: connector.baseUrl,
      endpoint: connector.baseUrl,
      providerLabel: descriptor.label,
      capabilities: descriptor.capabilities,
      selectedCapabilities: connector.capabilities,
      supportedCapabilities: [...descriptor.supportedCapabilities],
      allowedAuthTypes: [...descriptor.allowedAuthTypes],
      authFields,
      routeFields: [...descriptor.routeFields],
      metadataFields: [...descriptor.metadataFields],
      authStatus,
      endpointTemplates: connector.endpointTemplates,
      config: connector.config,
      metadata: connector.metadata,
      timeoutMs: connector.timeoutMs,
      retryPolicy: connector.retryPolicy,
      health: healthById.get(connector.id),
      statusSummary: buildConnectorStatusSummary(
        connector,
        buildActivationGuide({
          connector,
          descriptor,
          health: healthById.get(connector.id),
        }),
        healthById.get(connector.id),
      ),
      recognition: recognizeConnectorConfig(connector, catalog),
      activationGuide: buildActivationGuide({
        connector,
        descriptor,
        health: healthById.get(connector.id),
      }),
    };
  });
}

function buildLegacyEnvMirror(connectors: ProviderConnectorConfig[]): EnvMap {
  const sorted = sortConnectors(connectors);
  const enabled = sorted.filter((connector) => connector.enabled);
  const primary = enabled[0]?.type ?? 'local';
  const persistedConnectors = sorted.map((connector) => {
    const auth = Object.fromEntries(
      Object.entries(connector.auth).map(([key, value]) => {
        if (isSecretAuthKey(key) && value.trim()) {
          storeSealedSecret({
            scope: `connector_auth:${connector.id}`,
            secretType: key,
            clearText: value,
            metadata: {
              connectorId: connector.id,
              connectorType: connector.type,
            },
          });
          return [key, ''];
        }
        return [key, value];
      }),
    );
    return { ...connector, auth };
  });
  const mirror: EnvMap = {
    [CONNECTORS_ENV_KEY]: JSON.stringify(persistedConnectors),
    [EXECUTION_MODE_ENV_KEY]: normalizeExecutionMode(process.env[EXECUTION_MODE_ENV_KEY]),
    SOLOMON_PROVIDER: primary,
    SOLOMON_PROVIDERS: enabled.length > 0 ? enabled.map((connector) => connector.type).join(',') : 'local',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: '',
    ANTHROPIC_BASE_URL: '',
    OPENAI_API_KEY: '',
    OPENAI_MODEL: '',
    OPENAI_BASE_URL: '',
  };

  const firstAnthropic = enabled.find((connector) => connector.type === 'anthropic') ?? sorted.find((connector) => connector.type === 'anthropic');
  if (firstAnthropic) {
    mirror.ANTHROPIC_API_KEY = '';
    mirror.ANTHROPIC_MODEL = firstAnthropic.model;
    mirror.ANTHROPIC_BASE_URL = firstAnthropic.baseUrl ?? '';
  }

  const firstOpenAi = enabled.find((connector) => connector.type === 'openai') ?? sorted.find((connector) => connector.type === 'openai');
  if (firstOpenAi) {
    mirror.OPENAI_API_KEY = '';
    mirror.OPENAI_MODEL = firstOpenAi.model;
    mirror.OPENAI_BASE_URL = firstOpenAi.baseUrl ?? '';
  }

  return mirror;
}

export function saveConnectorCollection(connectors: ProviderConnectorConfig[]): void {
  writeEnvFile(buildLegacyEnvMirror(connectors));
  logger.audit('config', 'Connector configuration updated', {
    connectorCount: connectors.length,
    enabledCount: connectors.filter((connector) => connector.enabled).length,
    connectorIds: connectors.map((connector) => connector.id),
  });
}

export function readCurrentConnectorCollection(catalog: ProviderCatalogEntry[]): ProviderConnectorConfig[] {
  return readRuntimeConnectorConfig(catalog).connectors;
}

