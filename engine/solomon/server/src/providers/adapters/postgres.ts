import { checkServerIdentity } from 'node:tls';
import type { ConnectionOptions, PeerCertificate } from 'node:tls';
import { logger } from '../../utils/logging.js';
import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';
import { normalizeProviderError } from '../contracts.js';
import { createPostgresPool } from '../postgres-client.js';

const basicAuthFields = [
  {
    key: 'username',
    label: 'Username',
    secret: false,
    required: true,
    placeholder: 'postgres',
    description: 'Database user name.',
  },
  {
    key: 'password',
    label: 'Password',
    secret: true,
    required: true,
    placeholder: 'password',
    description: 'Database password.',
  },
] as const;

const descriptor = {
  type: 'postgres',
  connectorType: 'database',
  label: 'PostgreSQL',
  description: 'Native PostgreSQL connector for deterministic record lookup, governed analytics reads, and explicit writes.',
  defaultModel: 'n/a',
  supportsModel: false,
  supportsEndpoint: false,
  supportsBaseUrl: false,
  defaultAuthType: 'basic_auth',
  allowedAuthTypes: ['basic_auth'],
  capabilities: {
    declared: ['record_lookup', 'record_write', 'analytics_query', 'retrieval'],
    textGeneration: false,
    structuredJson: false,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['analytics_query', 'record_lookup'],
  supportedCapabilities: ['analytics_query', 'record_lookup', 'record_write', 'retrieval'],
  authFields: basicAuthFields,
  authFieldMap: {
    basic_auth: basicAuthFields,
  },
  configFields: [
    {
      key: 'host',
      label: 'Host',
      type: 'text',
      required: true,
      placeholder: 'db.internal',
      description: 'PostgreSQL host name.',
    },
    {
      key: 'port',
      label: 'Port',
      type: 'number',
      required: false,
      placeholder: '5432',
      description: 'Database port. Defaults to 5432.',
    },
    {
      key: 'database',
      label: 'Database',
      type: 'text',
      required: true,
      placeholder: 'solomon',
      description: 'Database name.',
    },
    {
      key: 'ssl',
      label: 'SSL',
      type: 'boolean',
      required: false,
      description: 'Enable TLS for the database connection. The server certificate and host name are verified against the system trust store (or the SSL CA Certificate below).',
    },
    {
      key: 'sslCa',
      label: 'SSL CA Certificate',
      type: 'text',
      required: false,
      placeholder: '-----BEGIN CERTIFICATE----- ... -----END CERTIFICATE-----',
      description: 'PEM CA certificate (or bundle) to trust for a self-signed or managed-database server. Setting it turns TLS on.',
    },
    {
      key: 'sslInsecureSkipVerify',
      label: 'Skip TLS Verification (INSECURE)',
      type: 'boolean',
      required: false,
      description: 'Accept any server certificate. Traffic is encrypted but not authenticated, so a man-in-the-middle can read or alter it. Use only when you cannot supply the CA.',
    },
    {
      key: 'contextEnabled',
      label: 'Use In Evaluation',
      type: 'boolean',
      required: false,
      description: 'When enabled, analytics_query results can feed governed decision context.',
    },
    {
      key: 'maxRows',
      label: 'Max Rows',
      type: 'number',
      required: false,
      placeholder: '25',
      description: 'Maximum number of rows retained in normalized output.',
    },
  ],
  routeFields: [
    {
      key: 'analyticsQuery',
      label: 'Analytics Query',
      type: 'text',
      required: false,
      placeholder: 'select revenue, cac from finance_metrics where tenant_id = :tenantId order by recorded_at desc limit :limit',
      description: 'Parameterized SQL used for governed analytics reads.',
    },
    {
      key: 'lookupQuery',
      label: 'Lookup Query',
      type: 'text',
      required: false,
      placeholder: 'select * from customer_events where tenant_id = :tenantId and user_id = :userId order by created_at desc limit :limit',
      description: 'Parameterized SQL used for governed record lookups.',
    },
    {
      key: 'writeQuery',
      label: 'Write Query',
      type: 'text',
      required: false,
      placeholder: 'insert into audit_events (tenant_id, action, payload_json) values (:tenantId, :action, :payloadJson)',
      description: 'Parameterized SQL used for explicit governed writes.',
    },
    {
      key: 'healthQuery',
      label: 'Health Query',
      type: 'text',
      required: false,
      placeholder: 'select 1 as ok',
      description: 'Optional SQL probe used during connector health checks.',
    },
  ],
  metadataFields: [
    {
      key: 'contextNamespace',
      label: 'Context Namespace',
      type: 'text',
      required: false,
      placeholder: 'finance_warehouse',
      description: 'Prefix used when PostgreSQL analytics are injected into governed context.',
    },
  ],
  healthCheckDescription: 'Runs a minimal PostgreSQL query using the configured credentials.',
} as const;

type Primitive = string | number | boolean | null;
type RowRecord = Record<string, Primitive>;

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 'true';
}

function normalizePrimitive(value: unknown): Primitive {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('FAIL_CLOSED: PostgreSQL returned a non-finite numeric value');
    }
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

function normalizeRows(rows: unknown[], maxRows: number): RowRecord[] {
  return rows.slice(0, maxRows).map((row) => {
    if (!row || typeof row !== 'object') {
      throw new Error('FAIL_CLOSED: PostgreSQL rows must be JSON-like objects');
    }
    return Object.fromEntries(
      Object.entries(row as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, normalizePrimitive(value)]),
    );
  });
}

function numericMetrics(rows: RowRecord[]): { latest: Record<string, number>; average: Record<string, number> } {
  if (rows.length === 0) {
    return { latest: {}, average: {} };
  }

  const latest: Record<string, number> = {};
  const sums = new Map<string, { total: number; count: number }>();

  for (const [key, value] of Object.entries(rows[0])) {
    if (typeof value === 'number') {
      latest[key] = value;
    }
  }

  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value !== 'number') continue;
      const current = sums.get(key) ?? { total: 0, count: 0 };
      current.total += value;
      current.count += 1;
      sums.set(key, current);
    }
  }

  return {
    latest,
    average: Object.fromEntries(
      [...sums.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, Number((value.total / value.count).toFixed(6))]),
    ),
  };
}

function buildParameterBag(context: ProviderRunContext): Record<string, unknown> {
  const payload = context.payload && typeof context.payload === 'object' && !Array.isArray(context.payload)
    ? context.payload as Record<string, unknown>
    : {};

  return {
    ...payload,
    tenantId: payload.tenantId ?? context.request?.tenantId ?? null,
    userId: payload.userId ?? payload.subjectUserId ?? context.request?.userId ?? null,
    subjectUserId: payload.subjectUserId ?? payload.userId ?? context.request?.userId ?? null,
    framework: payload.framework ?? context.request?.framework ?? null,
    queryText: payload.queryText ?? payload.query ?? context.request?.query ?? null,
    declaredValue: payload.declaredValue ?? context.request?.declaredValue ?? null,
    limit: payload.limit ?? 25,
    payloadJson: payload.payloadJson ?? JSON.stringify(payload.payload ?? payload),
  };
}

function compileNamedQuery(query: string, params: Record<string, unknown>): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const seen = new Map<string, number>();

  const text = query.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_match, name) => {
    const current = seen.get(name);
    if (current) {
      return `$${current}`;
    }
    const index = values.length + 1;
    seen.set(name, index);
    values.push(params[name] ?? null);
    return `$${index}`;
  });

  return { text, values };
}

function queryForCapability(
  connector: Parameters<ProviderModule['createAdapter']>[0],
  capability: ConnectorCapability,
): string {
  const routes = connector.endpointTemplates;
  if (capability === 'analytics_query') {
    return asText(routes.analyticsQuery);
  }
  if (capability === 'record_lookup' || capability === 'retrieval') {
    return asText(routes.lookupQuery) || asText(routes.analyticsQuery);
  }
  if (capability === 'record_write') {
    return asText(routes.writeQuery);
  }
  return '';
}

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g;

// Single-line inputs strip newlines and env-style values carry literal "\n", so rebuild
// each PEM block from its base64 body rather than trusting the pasted layout.
function normalizeCaBundle(raw: string): string {
  const blocks = [...raw.replace(/\\n/g, '\n').matchAll(PEM_CERTIFICATE)].map(([, body]) => body.replace(/\s+/g, ''));
  if (blocks.length === 0 || blocks.some((body) => !/^[A-Za-z0-9+/]+={0,2}$/.test(body))) {
    throw new Error('PostgreSQL SSL CA Certificate is malformed: expected one or more PEM blocks (-----BEGIN CERTIFICATE----- ... -----END CERTIFICATE-----)');
  }
  return blocks
    .map((body) => `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`)
    .join('');
}

function tlsEnabled(config: Record<string, unknown>): boolean {
  return asBoolean(config.ssl) || asText(config.sslCa).length > 0;
}

function tlsVerificationSkipped(config: Record<string, unknown>): boolean {
  return tlsEnabled(config) && asBoolean(config.sslInsecureSkipVerify);
}

function sslOptions(config: Record<string, unknown>): ConnectionOptions | undefined {
  if (!tlsEnabled(config)) return undefined;
  if (tlsVerificationSkipped(config)) return { rejectUnauthorized: false };
  const ca = asText(config.sslCa);
  const host = asText(config.host);
  return {
    rejectUnauthorized: true,
    // pg sends no SNI for an IP host, and Node then matches the certificate against a fallback
    // name ("localhost") instead of the IP. Bind the identity check to the configured host.
    checkServerIdentity: (_servername: string, cert: PeerCertificate) => checkServerIdentity(host, cert),
    ...(ca ? { ca: normalizeCaBundle(ca) } : {}),
  };
}

export function postgresTlsVerificationWarning(config: Record<string, unknown>): string | null {
  return tlsVerificationSkipped(config)
    ? 'PostgreSQL TLS certificate verification is OFF (Skip TLS Verification). Traffic is encrypted but the server is not authenticated, so a man-in-the-middle can read or alter client data. Supply the SSL CA Certificate and turn this off.'
    : null;
}

const TLS_VERIFICATION_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

// Turns a rejected server certificate into the fix the operator needs. Worded to stay out of
// the health classifier's keyword buckets so the guidance itself reaches the UI.
function describeTlsVerificationFailure(error: unknown, host: string): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !TLS_VERIFICATION_ERROR_CODES.has(code)) return null;
  const detail = error instanceof Error ? error.message : code;
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return `PostgreSQL server certificate does not cover host "${host}" (${code}: ${detail}). Set Host to a name the certificate lists, or reissue the certificate for this host.`;
  }
  return `PostgreSQL server certificate was rejected (${code}: ${detail}). Add the server's CA in SSL CA Certificate; only turn on Skip TLS Verification (INSECURE) if you accept an unauthenticated connection.`;
}

async function withPool<T>(
  connector: Parameters<ProviderModule['createAdapter']>[0],
  fn: (pool: Awaited<ReturnType<typeof createPostgresPool>>) => Promise<T>,
): Promise<T> {
  const pool = await createPostgresPool({
    host: asText(connector.config.host),
    port: asNumber(connector.config.port, 5432),
    database: asText(connector.config.database),
    user: asText(connector.auth.username),
    password: asText(connector.auth.password),
    ssl: sslOptions(connector.config),
    connectionTimeoutMillis: connector.timeoutMs,
    query_timeout: connector.timeoutMs,
  });

  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

// Read templates run in a READ ONLY transaction on one connection, forced onto the extended
// protocol so the template is exactly one statement (no "commit; delete ..." escape). The
// transaction always rolls back: a read has nothing to keep.
async function queryReadOnly(
  pool: Awaited<ReturnType<typeof createPostgresPool>>,
  text: string,
  values: unknown[] = [],
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    let result;
    try {
      result = await client.query({ text, values, queryMode: 'extended' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    await client.query('ROLLBACK');
    return result;
  } finally {
    client.release();
  }
}

class PostgresAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    const start = Date.now();
    const host = asText(this.connector.config.host);
    const database = asText(this.connector.config.database);
    const username = asText(this.connector.auth.username);
    const password = asText(this.connector.auth.password);

    if (!host || !database || !username || !password) {
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'DEGRADED' as const,
        checkedAt: new Date().toISOString(),
        message: 'PostgreSQL connector is missing required connection fields',
      };
    }

    const healthQuery = asText(this.connector.endpointTemplates.healthQuery) || 'select 1 as ok';

    try {
      await withPool(this.connector, async (pool) => {
        await queryReadOnly(pool, healthQuery);
      });
      const tlsWarning = postgresTlsVerificationWarning(this.connector.config);
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'ACTIVE' as const,
        checkedAt: new Date().toISOString(),
        message: tlsWarning
          ? `PostgreSQL connector validated successfully. WARNING: ${tlsWarning}`
          : 'PostgreSQL connector validated successfully',
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('connector-postgres', 'Health check failed', error);
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'FAILED' as const,
        checkedAt: new Date().toISOString(),
        message: describeTlsVerificationFailure(error, asText(this.connector.config.host)) ?? (error instanceof Error ? error.message : String(error)),
        latencyMs: Date.now() - start,
      };
    }
  }

  async execute(context: ProviderRunContext) {
    const query = queryForCapability(this.connector, context.capability);
    if (!query) {
      throw new Error(`FAIL_CLOSED: PostgreSQL connector requires a query for capability ${context.capability}`);
    }

    const maxRows = Math.max(1, Math.min(500, asNumber(this.connector.config.maxRows, 25)));
    const parameterBag = buildParameterBag(context);
    const compiled = compileNamedQuery(query, parameterBag);
    const isWrite = context.capability === 'record_write';
    const start = Date.now();

    try {
      const result = await withPool(this.connector, async (pool) => (
        isWrite ? pool.query(compiled.text, compiled.values) : queryReadOnly(pool, compiled.text, compiled.values)
      ));
      const latencyMs = Date.now() - start;
      const rows = normalizeRows(result.rows, maxRows);
      const metrics = numericMetrics(rows);

      return {
        connectorId: this.connector.id,
        connectorType: this.connector.type,
        connectorRuntimeType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerLabel: this.connector.label,
        capabilities: this.descriptor.capabilities,
        capabilityUsed: context.capability,
        usage: { latencyMs, retryCount: 0 },
        normalized: {
          sourceConnectorId: this.connector.id,
          sourceConnectorType: this.connector.type,
          sourceConnectorRuntimeType: this.connector.connectorType,
          sourceConnectorLabel: this.connector.label,
          capabilityUsed: context.capability,
          payloadKind: context.capability === 'record_write' ? 'ack' : 'records',
          normalizedPayload: context.capability === 'record_write'
            ? {
                rowCount: result.rowCount ?? rows.length,
                rows,
              }
            : {
                rowCount: rows.length,
                rows,
                columns: rows[0] ? Object.keys(rows[0]) : [],
                latestRow: rows[0] ?? null,
                latestNumericMetrics: metrics.latest,
                averageNumericMetrics: metrics.average,
                contextNamespace: asText(this.connector.metadata.contextNamespace) || this.connector.id,
              },
          integrityFlags: [
            'POSTGRES_PARAMETERIZED',
            'POSTGRES_NORMALIZED',
            ...(isWrite ? [] : ['POSTGRES_READ_ONLY_TXN']),
            ...(tlsVerificationSkipped(this.connector.config) ? ['POSTGRES_TLS_UNVERIFIED'] : []),
          ],
          executionMetadata: { latencyMs, retryCount: 0 },
        },
      };
    } catch (error) {
      const normalized = normalizeProviderError(error, 'postgres_request_failed', true);
      throw new Error(`FAIL_CLOSED: ${describeTlsVerificationFailure(error, asText(this.connector.config.host)) ?? normalized.message}`);
    }
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new PostgresAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;

