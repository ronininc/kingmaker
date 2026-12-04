import { listCredentialMetadata, type VaultCredentialMetadata } from '../storage/credentials-vault.js';
import {
  listServiceConnectionParticipationInventory,
  type ServiceCapability,
  type ServiceConnection,
  type ServiceRequiredConfig,
} from './service-connections.js';
import {
  ensureConnectorDescriptor,
  getConnectorDescriptor,
  generateConnectorDescriptor,
  type GenericConnectorDescriptor,
} from './universal-connector-descriptor.js';
import { logger } from '../utils/logging.js';

// ── VAULT -> SERVICE-CONNECTION REGISTRY BRIDGE ─────────────────────────────────
// "The operator added an account" => that service AUTO-APPEARS as an available
// ServiceConnection. This bridge reads the credential vault's METADATA ONLY (masked
// username, never the secret), and for each stored login registers an available service.
//
// If Solomon already ships an OFFICIAL connector for that service, the registration is
// tagged OFFICIAL_CONNECTOR. If not, the universal-adapter substrate GENERATES a
// descriptor on the fly (auto-build) and the registration is tagged GENERATED_ADAPTER —
// this is the "if no official connector exists, I have/builds one" path.
//
// HARD BOUNDARY: this module NEVER reads a secret. It calls listCredentialMetadata()
// (masked) and NEVER getCredentialForInjection(). No ServiceConnection it emits carries a
// plaintext credential. The live login-injection lane is a separate, governed runtime.

export type ConnectorOrigin = 'OFFICIAL_CONNECTOR' | 'GENERATED_ADAPTER';

export interface RegisteredVaultService {
  serviceId: string;
  account: string;
  displayName: string;
  /** From the vault metadata — already masked at rest. Safe to surface. */
  usernameMasked: string;
  connectorOrigin: ConnectorOrigin;
  /** A fully-formed, AVAILABLE ServiceConnection derived from the stored login. */
  connection: ServiceConnection;
  descriptor: GenericConnectorDescriptor;
  vaultCredentialId: string;
  registeredAt: string;
}

const registry = new Map<string, RegisteredVaultService>();

function registryKey(serviceId: string, account: string): string {
  return `${serviceId}::${account || 'default'}`;
}

function officialServiceIds(): Set<string> {
  try {
    return new Set(listServiceConnectionParticipationInventory().map((entry) => entry.id));
  } catch {
    // Static contract enumeration may run before any provider catalog is available; a
    // failure here means "treat everything as unofficial", never a crash.
    return new Set<string>();
  }
}

function inferCategory(serviceId: string): ServiceConnection['category'] {
  if (serviceId === 'gmail' || serviceId.startsWith('google_')) return 'Google Workspace';
  if (serviceId === 'ollama') return 'Local Intelligence';
  if (serviceId === 'openai' || serviceId === 'anthropic') return 'Optional AI';
  if (serviceId.includes('sms') || serviceId.includes('message') || serviceId.includes('twilio') || serviceId.includes('chat')) return 'Communication';
  return 'Business';
}

function inferAuthType(secretKind: string): ServiceConnection['authType'] {
  const kind = String(secretKind ?? '').trim().toLowerCase();
  if (kind === 'api_key') return 'api_key';
  if (kind === 'token') return 'bearer_token';
  return 'basic_auth';
}

function connectionFromVaultCredential(
  meta: VaultCredentialMetadata,
  descriptor: GenericConnectorDescriptor,
  origin: ConnectorOrigin,
): ServiceConnection {
  const capabilities: ServiceCapability[] = [...descriptor.capabilities];
  const writeRequiresApproval = capabilities.some((cap) => cap === 'create' || cap === 'update' || cap === 'bulkModify');
  const deleteRequiresHighRisk = capabilities.some((cap) => cap === 'delete' || cap === 'bulkModify');
  const requiredConfig: ServiceRequiredConfig[] = [
    {
      key: 'VAULT_CREDENTIAL',
      label: 'Operator login held in the credential vault',
      configured: true,
      secret: true,
    },
  ];
  const displayName = String(meta.displayName ?? '').trim() || descriptor.displayName;
  const originLabel = origin === 'OFFICIAL_CONNECTOR'
    ? 'Solomon ships an official governed connector for this service.'
    : 'No official connector shipped; Solomon generated a governed login-portal adapter for it.';
  return {
    serviceId: meta.service,
    displayName,
    category: inferCategory(meta.service),
    // The operator has stored a login, so the service is available to CONNECT. It is not
    // marked ACTIVE — activation only follows a real governed login/test in the live lane.
    status: 'READY_TO_CONNECT',
    authType: inferAuthType(meta.secretKind),
    configured: true,
    tested: false,
    active: false,
    capabilities,
    requiredConfig,
    lastTestResult: null,
    lastError: null,
    auditRequired: true,
    writeRequiresApproval,
    deleteRequiresHighRisk,
    // Action contracts for a login-portal adapter are resolved by the governed write
    // runtime at action time from the descriptor's field hints; none are fabricated here.
    actionContracts: [],
    customerSummary: `Operator login for ${displayName} is stored in the credential vault (${meta.usernameMasked}). ${originLabel}`,
    safetySummary: 'The stored secret is injected only at action time through the governed login-portal lane and is never surfaced, logged, or egressed. Writes require operator approval.',
    setupPortal: descriptor.loginUrl
      ? { url: descriptor.loginUrl, label: `Open ${displayName} login`, purpose: 'local_setup' }
      : null,
  };
}

/**
 * Read the credential vault's METADATA and register every live login as an available
 * ServiceConnection. Officially-supported services are tagged OFFICIAL_CONNECTOR; any
 * other service has a universal adapter descriptor generated for it (auto-build) and is
 * tagged GENERATED_ADAPTER. Returns the registered services (masked metadata only).
 *
 * @param options.generateMissing default true — generate + persist a descriptor when a
 *  non-official service has none yet. Set false to only register services that already
 *  have an official connector or a previously-registered descriptor.
 */
export function registerVaultServicesIntoRegistry(options?: { service?: string; generateMissing?: boolean }): RegisteredVaultService[] {
  const generateMissing = options?.generateMissing ?? true;
  const official = officialServiceIds();
  const credentials = listCredentialMetadata(options?.service).filter((meta) => meta.revokedAt === null);

  const registered: RegisteredVaultService[] = [];
  for (const meta of credentials) {
    const isOfficial = official.has(meta.service);
    const origin: ConnectorOrigin = isOfficial ? 'OFFICIAL_CONNECTOR' : 'GENERATED_ADAPTER';

    let descriptor = getConnectorDescriptor(meta.service);
    if (!descriptor) {
      if (isOfficial) {
        // Official service without a persisted descriptor: derive a transient one from
        // its login URL so the available card is well-formed. We do NOT persist it —
        // the official adapter remains the authority.
        descriptor = generateConnectorDescriptor(meta.service, meta.loginUrl, { displayName: meta.displayName, origin: 'OPERATOR_PROVIDED' });
      } else if (generateMissing) {
        descriptor = ensureConnectorDescriptor(meta.service, meta.loginUrl, { displayName: meta.displayName }).descriptor;
      } else {
        // Unofficial, no descriptor, generation suppressed: skip — nothing to expose.
        continue;
      }
    }

    const connection = connectionFromVaultCredential(meta, descriptor, origin);
    const entry: RegisteredVaultService = {
      serviceId: meta.service,
      account: meta.account,
      displayName: connection.displayName,
      usernameMasked: meta.usernameMasked,
      connectorOrigin: origin,
      connection,
      descriptor,
      vaultCredentialId: meta.id,
      registeredAt: new Date().toISOString(),
    };
    registry.set(registryKey(meta.service, meta.account), entry);
    registered.push(entry);
  }

  logger.audit('vault-service-registry-bridge', 'Vault services registered as available connections', {
    count: registered.length,
    generated: registered.filter((entry) => entry.connectorOrigin === 'GENERATED_ADAPTER').length,
    official: registered.filter((entry) => entry.connectorOrigin === 'OFFICIAL_CONNECTOR').length,
  });
  return registered;
}

export function listRegisteredVaultServices(): RegisteredVaultService[] {
  return [...registry.values()];
}

export function getRegisteredVaultService(serviceId: string, account = 'default'): RegisteredVaultService | null {
  return registry.get(registryKey(String(serviceId).trim().toLowerCase(), String(account).trim() || 'default')) ?? null;
}

/** Unique available service ids across all registered accounts. */
export function availableRegisteredServiceIds(): string[] {
  return [...new Set([...registry.values()].map((entry) => entry.serviceId))];
}

/** Test-only: clear the in-memory registration map. */
export function __resetVaultServiceRegistryForTests(): void { registry.clear(); }
