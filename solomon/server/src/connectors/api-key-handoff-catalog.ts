// API-key handoff catalog — for each provider Solomon can help the operator key,
// WHERE the key is created (the provider's own key page, opened in Solomon's
// governed browser), WHAT shape a real key has (checked before anything is
// sealed), WHERE it lands (the credentials-vault row the connector reads), and
// HOW the connector proves itself (the capability whose live probe runs).
//
// The operator creates and copies the key themselves. Solomon never clicks
// "create"/"reveal" and never types into these pages — the catalog only tells
// the desktop shell which page to show and which hosts that view may reach.
//
// desktop/live-web-workspace-policy.mjs mirrors `liveWebService`, `keyPageUrl`
// and `allowedHosts` for each entry (the shell cannot import TypeScript); the
// handoff test asserts the two stay identical.

import {
  storeGithubCredential,
  storeRoninCrmCredential,
  storeStripeCredential,
  validateGithubToken,
  validateRoninCrmToken,
  validateStripeKey,
  type CredentialShape,
} from './live-capability-probes.js';
import type { VaultCredentialMetadata } from '../storage/credentials-vault.js';
import { validateCrmToken } from '../runtime/crm-key-connect.js';
import { RONIN_CRM_VAULT_SERVICE } from '../runtime/ronin-crm-mcp.js';
import { noteCrmKeyChangedForSeats, RONIN_SEATS, RONIN_SEAT_ORIGIN, seatOrigin, storeSeatCredential, validateSeatToken, type RoninSeatId } from '../runtime/ronin-seats.js';

export type ApiKeyHandoffProviderId = 'github' | 'stripe' | 'ronin-crm' | 'crm' | 'ronin-approver' | 'ronin-seeker' | 'ronin-local';

export interface ApiKeyHandoffProvider {
  id: ApiKeyHandoffProviderId;
  label: string;
  /** What the operator is making, in the words Solomon speaks. */
  keyNoun: string;
  /** The provider's key-creation page. */
  keyPageUrl: string;
  /** The only hosts the handoff browser view may navigate to (sign-in included). */
  allowedHosts: readonly string[];
  /** The desktop live-web service id that shows this page. */
  liveWebService: string;
  /** Capability whose live probe proves the connector once the key is sealed. */
  capabilityId: string;
  /** The credentials-vault service the key is sealed under (the row the connector reads). */
  vaultService: string;
  /** What the operator says to start (or redo) this handoff. */
  startPhrase: string;
  /** What to pick on the provider page, spoken when the page opens. */
  guidance: string;
  validate: (secret: string) => CredentialShape;
  /** Seal into the credentials vault under the row the connector reads. */
  seal: (input: { tenantId: string; secret: string; actorId: string }) => VaultCredentialMetadata;
}

/** Where a seat token is minted: Ronin's admin Connections tab, or another home CRM's /connections (same seat contract). */
function seatKeyPage(): { url: string; hosts: readonly string[] } {
  const origin = seatOrigin();
  return origin && origin !== RONIN_SEAT_ORIGIN
    ? { url: `${origin}/connections`, hosts: [new URL(origin).hostname] }
    : { url: 'https://www.ronininc.org/admin/#connections', hosts: ['www.ronininc.org'] };
}

function seatProvider(seat: RoninSeatId, capabilityId: string, guidance: string): ApiKeyHandoffProvider {
  const s = RONIN_SEATS[seat];
  return {
    id: `ronin-${seat}` as ApiKeyHandoffProviderId,
    label: `Ronin CRM ${s.label}`,
    keyNoun: s.keyNoun,
    // Read when the handoff opens: the seats follow this device's home CRM.
    get keyPageUrl() { return seatKeyPage().url; },
    get allowedHosts() { return seatKeyPage().hosts; },
    liveWebService: `key-ronin-${seat}`,
    capabilityId,
    vaultService: s.vaultService,
    startPhrase: `connect my ${s.label} token`,
    guidance,
    validate: (secret) => validateSeatToken(seat, secret),
    seal: ({ tenantId, secret, actorId }) => storeSeatCredential({ seat, tenantId, token: secret, actorId }),
  };
}

const PROVIDERS: Record<ApiKeyHandoffProviderId, ApiKeyHandoffProvider> = {
  github: {
    id: 'github',
    label: 'GitHub',
    keyNoun: 'GitHub token',
    keyPageUrl: 'https://github.com/settings/personal-access-tokens/new',
    allowedHosts: ['github.com'],
    liveWebService: 'key-github',
    capabilityId: 'github.read',
    vaultService: 'github',
    startPhrase: 'get me a GitHub key',
    guidance: 'Name it, pick the repositories and read permissions you want me to have, then generate it and press copy.',
    validate: validateGithubToken,
    seal: ({ tenantId, secret, actorId }) => storeGithubCredential({ tenantId, token: secret, actorId }),
  },
  stripe: {
    id: 'stripe',
    label: 'Stripe',
    keyNoun: 'Stripe key',
    keyPageUrl: 'https://dashboard.stripe.com/apikeys',
    allowedHosts: ['dashboard.stripe.com'],
    liveWebService: 'key-stripe',
    capabilityId: 'saas.stripe.read',
    vaultService: 'stripe',
    startPhrase: 'get me a Stripe key',
    guidance: 'A restricted key with read access is safest. Create it, reveal it, and press copy.',
    validate: validateStripeKey,
    seal: ({ tenantId, secret, actorId }) => storeStripeCredential({ tenantId, apiKey: secret, actorId }),
  },
  // The operator's own CRM. Its admin console routes tabs by URL hash, so the page opens on
  // Connections; the "Solomon & Kingmaker" card there issues the token (shown once).
  'ronin-crm': {
    id: 'ronin-crm',
    label: 'Ronin CRM',
    keyNoun: 'CRM key',
    keyPageUrl: 'https://www.ronininc.org/admin/#connections',
    allowedHosts: ['www.ronininc.org'],
    liveWebService: 'key-ronin-crm',
    capabilityId: 'ronin.crm.read',
    vaultService: RONIN_CRM_VAULT_SERVICE,
    startPhrase: 'connect my CRM',
    guidance: 'Sign in if it asks, then on Connections find Solomon & Kingmaker and issue the Kingmaker master key (one key for everything: the CRM, approvals, the Seeker dock, the Kingmaker desk), select the key it shows and copy it. Issue Solomon token also works here, for the CRM only.',
    validate: validateRoninCrmToken,
    // The master key also covers every Kingmaker seat with no token of its own (runtime/ronin-seats.ts), so tell them.
    seal: ({ tenantId, secret, actorId }) => { const meta = storeRoninCrmCredential({ tenantId, token: secret, actorId }); noteCrmKeyChangedForSeats(); return meta; },
  },
  // Kingmaker's seats on the same CRM (runtime/ronin-seats.ts): each its own token, prefix and vault slot.
  'ronin-approver': seatProvider('approver', 'ronin.approver.read', 'Sign in if it asks, then on Connections find Solomon & Kingmaker, press Issue Kingmaker approver token, select the token it shows and copy it.'),
  'ronin-seeker': seatProvider('seeker', 'ronin.seeker.read', 'Sign in if it asks, then on Connections find Solomon & Kingmaker, press Issue a Seeker token, select the token it shows and copy it.'),
  'ronin-local': seatProvider('local', 'ronin.local.capital', 'Sign in if it asks, then on Connections find Solomon & Kingmaker, press Issue a Kingmaker local token, select the token it shows and copy it.'),
  // ANY CRM (runtime/crm-key-connect.ts): the page, the endpoint and the vault entry are per handoff (the CRM
  // catalog + device scan pick them); the key arrives only through the one-shot Terminal window's seal.
  crm: {
    id: 'crm',
    label: 'your CRM',
    keyNoun: 'CRM API key',
    keyPageUrl: '',
    allowedHosts: [],
    liveWebService: 'key-crm',
    capabilityId: 'crm.read',
    vaultService: 'crm-mcp',
    startPhrase: 'connect my CRM',
    guidance: 'Create or copy an API key on that page.',
    validate: validateCrmToken,
    seal: () => { throw new Error('CRM_SEALS_THROUGH_TERMINAL'); },
  },
};

export function apiKeyHandoffProvider(value: unknown): ApiKeyHandoffProvider | null {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id as ApiKeyHandoffProviderId] : null;
}

/** The fixed-page providers (the desktop shell mirrors their pages). The per-handoff 'crm' entry is not listed. */
export function listApiKeyHandoffProviders(): ApiKeyHandoffProvider[] {
  return Object.values(PROVIDERS).filter((p) => p.keyPageUrl !== '');
}

/** Public, key-free view of a provider for the UI and the desktop shell. */
export function describeApiKeyHandoffProvider(provider: ApiKeyHandoffProvider) {
  return {
    id: provider.id,
    label: provider.label,
    keyNoun: provider.keyNoun,
    keyPageUrl: provider.keyPageUrl,
    allowedHosts: [...provider.allowedHosts],
    liveWebService: provider.liveWebService,
    capabilityId: provider.capabilityId,
    startPhrase: provider.startPhrase,
    // What to pick on the page: the owner console prints and speaks it as the steps (headless).
    guidance: provider.guidance,
  };
}
