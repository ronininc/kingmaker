// The Ronin CRM's vault configuration source — the ONE implementation (the revenue operator's reader and the
// "connect my CRM" key handoff used to carry two copies; both now resolve the token through this file).
//
// The secret lives under credentials-vault service "ronin-crm-mcp", account = the owner tenant
// (RONIN_CRM_TENANT, default "primary"), as JSON {"serverUrl", "headers": {"Authorization": "Bearer …"}}. The key
// handoff seals it (connectors/live-capability-probes storeRoninCrmCredential); RONIN_CRM_MCP_TOKEN in the env stays
// only a headless/dev override ahead of it (resolveRoninCrmConfig).
//
// - "Is one sealed?" answers from vault METADATA only — never decrypts, never writes an access row.
// - The release goes through the vault's ONE audited plaintext lane (getCredentialForInjection), and only when the
//   metadata index says a live credential exists — so a turn with no vaulted CRM token touches no secret.
// - The released secret is cached per credential id + updatedAt (+ purpose), so a turn does not write one
//   vault-access row per CRM call; a rotated, replaced or revoked credential misses the cache.

import { getCredentialForInjection, listCredentialMetadata } from '../storage/credentials-vault.js';
import { homeCrmVaultServices } from './home-crm.js';
import { RONIN_CRM_VAULT_SERVICE, roninCrmOwnerTenant, setRoninCrmVaultReader } from './ronin-crm-mcp.js';

export { RONIN_CRM_VAULT_SERVICE };

function liveCrmCredential(tenantId: string) {
  try {
    // This device's CRM: its own per-CRM entry (crm-mcp:<host>), Ronin's historical row, or nothing (no CRM).
    for (const service of homeCrmVaultServices()) {
      const hit = listCredentialMetadata(service).find((meta) => meta.account === tenantId && !meta.revokedAt);
      if (hit) return hit;
    }
    return null;
  } catch {
    // A locked/missing vault is "not configured", never a crash on the turn path.
    return null;
  }
}

/** Is a CRM token sealed in the vault for this tenant? Metadata only — never decrypts. */
export function isRoninCrmVaultConfigured(tenantId: string): boolean {
  return liveCrmCredential(tenantId) !== null;
}

/** Which kind of key is sealed (metadata only): 'master' (ronin_admin_, covers every Kingmaker seat), 'solomon', or
 *  null with none. A row sealed before the master key existed has no tokenKind and is a Solomon token. */
export function roninCrmVaultTokenKind(tenantId: string): 'master' | 'solomon' | null {
  const live = liveCrmCredential(tenantId);
  if (!live) return null;
  return live.metadata?.tokenKind === 'master' ? 'master' : 'solomon';
}

const released = new Map<string, string>();

/**
 * Release the sealed CRM config to the MCP transport — lazily, only when a CRM client is built, and audited
 * (credentials-vault access log, actor "ronin-crm-connector") once per credential version and purpose. The value
 * goes straight into an Authorization header — never into a turn, a log, or a response.
 */
export function readRoninCrmVaultSecret(tenantId: string, purpose = 'connector-transport'): string | null {
  const live = liveCrmCredential(tenantId);
  if (!live) return null;
  const key = `${live.id}:${live.updatedAt}:${purpose}`;
  const cached = released.get(key);
  if (cached !== undefined) return cached;
  try {
    const secret = getCredentialForInjection({ service: live.service, account: tenantId, actorId: 'ronin-crm-connector', purpose }).secret;
    // Only the current version is ever worth keeping.
    for (const k of released.keys()) if (k.startsWith(`${live.id}:`)) released.delete(k);
    released.set(key, secret);
    return secret;
  } catch {
    return null;
  }
}

/** The owner tenant's sealed CRM config (what resolveRoninCrm's vault fallback calls), or null. */
export function roninCrmVaultSecretReader(env: NodeJS.ProcessEnv = process.env): string | null {
  return readRoninCrmVaultSecret(roninCrmOwnerTenant(env));
}

/** Server startup: the CRM client reads the owner tenant's sealed token from the vault. */
export function wireRoninCrmVaultReader(env: NodeJS.ProcessEnv = process.env): void {
  setRoninCrmVaultReader(
    () => readRoninCrmVaultSecret(roninCrmOwnerTenant(env)),
    () => isRoninCrmVaultConfigured(roninCrmOwnerTenant(env)),
  );
}
