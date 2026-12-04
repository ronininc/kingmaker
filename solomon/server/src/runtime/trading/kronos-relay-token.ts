// The Kronos relay's CRM token (the CRM's ENRICH_RUNNER_TOKEN), sealed in Solomon's credentials vault. Read only to hand
// to the relay child through its environment (kronos-supervisor.ts); never logged, never returned.

import { getCredentialForInjection, listCredentialMetadata, storeCredential } from '../../storage/credentials-vault.js';

export const KRONOS_RELAY_VAULT_SERVICE = 'kronos-relay';

export function storeRelayToken(token: string, actor: string): void {
  storeCredential({ service: KRONOS_RELAY_VAULT_SERVICE, account: 'primary', displayName: 'Kronos relay → CRM Markets room', username: 'kronos-relay', secret: token, secretKind: 'token', metadata: { sealedBy: actor } });
}

export function relayTokenFromVault(): string | null {
  try {
    if (!listCredentialMetadata(KRONOS_RELAY_VAULT_SERVICE).some((m) => m.account === 'primary' && !m.revokedAt)) return null;
    return getCredentialForInjection({ service: KRONOS_RELAY_VAULT_SERVICE, account: 'primary', actorId: 'kronos-supervisor', purpose: 'start the Kronos relay' }).secret;
  } catch { return null; }
}
