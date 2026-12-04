// The operator's read-only GitHub token, for every module that reads GitHub (the capability scout, the
// capability search, advisory checks and candidate research). One resolver, so there is one place that
// decides where the token comes from.
//
// Order: credentials vault first, legacy secrets-layer scope second, GITHUB_TOKEN last. Null means
// anonymous. The value only ever goes into an Authorization header; it is never logged or persisted.

import { githubCredentialScope, isGithubConfigured, readConnectorSecret } from '../connectors/live-capability-probes.js';
import { logger } from '../utils/logging.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';

/** Who is reading the token and why — recorded by the vault on every read. */
export interface GithubTokenReader {
  actorId: string;
  purpose: string;
}

/** The capability search's own readers (search, advisories, research) share this purpose. */
export const CAPABILITY_SEARCH_TOKEN_PURPOSE = 'github-capability-search';

/**
 * True when the owner pinned the capability search to anonymous GitHub reads
 * (SOLOMON_CAPABILITY_SEARCH_GITHUB_AUTH=anonymous). The vault is then not read at all for those readers.
 */
export function capabilitySearchIsAnonymous(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_CAPABILITY_SEARCH_GITHUB_AUTH ?? '').trim().toLowerCase() === 'anonymous';
}

/**
 * 'auto' (the desktop default): the token the owner SEALED in the vault when there is one, anonymous when there
 * is not — never a GITHUB_TOKEN that happens to be in the launching shell, which is not the read-only token he
 * chose. Any other value (unset, 'vault') keeps the full order below.
 */
export function capabilitySearchIsVaultOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_CAPABILITY_SEARCH_GITHUB_AUTH ?? '').trim().toLowerCase() === 'auto';
}

export function resolveReadOnlyGithubToken(reader: GithubTokenReader, tenantId: string = LOCAL_PRIMARY_TENANT): string | null {
  const capabilitySearch = reader.purpose === CAPABILITY_SEARCH_TOKEN_PURPOSE;
  if (capabilitySearch && capabilitySearchIsAnonymous()) return null;
  try {
    if (isGithubConfigured(tenantId)) {
      const sealed = readConnectorSecret('github', tenantId, githubCredentialScope(tenantId), reader).trim();
      if (sealed) return sealed;
    }
  } catch (error) {
    logger.warn(reader.actorId, 'Sealed GitHub token unreadable; using fallback', { error: error instanceof Error ? error.message : String(error) });
  }
  if (capabilitySearch && capabilitySearchIsVaultOnly()) return null;
  return String(process.env.GITHUB_TOKEN ?? '').trim() || null;
}
