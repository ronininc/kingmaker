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
import { RONIN_CRM_VAULT_SERVICE } from '../runtime/ronin-crm-mcp.js';

export type ApiKeyHandoffProviderId = 'github' | 'stripe' | 'ronin-crm';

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
    keyNoun: 'Solomon CRM token',
    keyPageUrl: 'https://www.ronininc.org/admin/#connections',
    allowedHosts: ['www.ronininc.org'],
    liveWebService: 'key-ronin-crm',
    capabilityId: 'ronin.crm.read',
    vaultService: RONIN_CRM_VAULT_SERVICE,
    startPhrase: 'connect my CRM',
    guidance: 'Sign in if it asks, then on Connections find Solomon & Kingmaker, press Issue Solomon token, select the token it shows and copy it.',
    validate: validateRoninCrmToken,
    seal: ({ tenantId, secret, actorId }) => storeRoninCrmCredential({ tenantId, token: secret, actorId }),
  },
};

export function apiKeyHandoffProvider(value: unknown): ApiKeyHandoffProvider | null {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id as ApiKeyHandoffProviderId] : null;
}

export function listApiKeyHandoffProviders(): ApiKeyHandoffProvider[] {
  return Object.values(PROVIDERS);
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
  };
}
