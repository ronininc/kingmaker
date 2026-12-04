import type { McpServerConfig } from './generic-mcp-connector.js';
import { homeCrm } from './home-crm.js';

export const LOCKED_RONIN_ORIGIN = 'https://www.ronininc.org';
export const LOCKED_RONIN_MCP_URL = `${LOCKED_RONIN_ORIGIN}/mcp/solomon`;
const LOCKED_HOSTS = new Set(['ronininc.org', 'www.ronininc.org']);

/** undefined = unlocked; null = partial/forged lock; object = the exact supported binding. */
export function crmTransportLock(env: NodeJS.ProcessEnv = process.env): { origin: string; mcpUrl: string } | null | undefined {
  const tenant = (env.SOLOMON_CRM_LOCK_TENANT ?? '').trim();
  const rawHosts = (env.SOLOMON_CRM_LOCK_HOSTS ?? '').trim();
  const rawUrl = (env.SOLOMON_CRM_LOCK_MCP_URL ?? '').trim();
  if (!tenant && !rawHosts && !rawUrl) return undefined;
  const hosts = new Set(rawHosts.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (tenant !== 'ronininc' || hosts.size !== 2 || [...LOCKED_HOSTS].some((h) => !hosts.has(h))) return null;
  try {
    const endpoint = new URL(rawUrl);
    const home = homeCrm(env);
    if (endpoint.protocol !== 'https:' || endpoint.toString() !== LOCKED_RONIN_MCP_URL || !hosts.has(endpoint.hostname.toLowerCase())) return null;
    if (home.none || !hosts.has(home.host)) return null;
    return { origin: LOCKED_RONIN_ORIGIN, mcpUrl: LOCKED_RONIN_MCP_URL };
  } catch { return null; }
}

export function lockedCrmUrl(path: string, env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  const lock = crmTransportLock(env);
  return lock === undefined ? undefined : lock === null ? null : `${lock.origin}${path.startsWith('/') ? path : `/${path}`}`;
}

export function bindCrmConfigToLock(config: McpServerConfig, path: string, env: NodeJS.ProcessEnv = process.env): McpServerConfig | null {
  const url = lockedCrmUrl(path, env);
  return url === null ? null : url === undefined ? config : { ...config, serverUrl: url };
}

export function crmTargetAllowed(serverUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const lock = crmTransportLock(env);
  if (lock === undefined) return true;
  if (lock === null) return false;
  try { const u = new URL(serverUrl); return u.protocol === 'https:' && u.origin === lock.origin; } catch { return false; }
}
