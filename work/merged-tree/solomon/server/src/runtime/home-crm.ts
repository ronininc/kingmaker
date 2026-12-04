// HOME CRM — the one CRM this device calls "my CRM". Each Solomon / Kingmaker install may belong to a different
// person with a different CRM; SOLOMON_HOME_CRM_URL (the device's own .env / launch environment) names it. Unset
// means the default (the Ronin Inc CRM), exactly as before. It is only a URL: no CRM is special-cased here.
//
// KINGMAKER ships with NO CRM: its launcher sets SOLOMON_CRM_DEFAULT=none. Then, until the owner connects one
// ("connect my CRM at crm.example.com"), there is no home CRM at all: no Ronin URL, no Ronin MCP, no Ronin machine
// catalog, and every "my CRM" turn answers honestly with an offer to connect one. A connected CRM is remembered in
// <data dir>/home-crm.json (per instance, survives restarts); SOLOMON_HOME_CRM_URL still overrides it.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Ronin Inc's admin — the default home CRM when this device names none. */
export const DEFAULT_HOME_CRM_URL = 'https://www.ronininc.org/admin/';
const RONIN_HOSTS = ['ronininc.org'];

export interface HomeCrm {
  /** The page "open my CRM" opens. */
  url: string;
  origin: string;
  host: string;
  /** True when SOLOMON_HOME_CRM_URL or a connected (stored) CRM set it (false = the Ronin default, or none). */
  configured: boolean;
  /** True when this device has NO CRM (SOLOMON_CRM_DEFAULT=none and none connected). url/origin/host are ''. */
  none: boolean;
  source: 'env' | 'stored' | 'default' | 'none';
  /** True when the home CRM is the Ronin Inc CRM the hand-driving machine catalog was inventoried from. */
  isRonin: boolean;
}

function parse(raw: unknown): URL | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
    return u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname)) ? u : null;
  } catch { return null; }
}

export function isRoninHost(host: string): boolean {
  const h = host.toLowerCase();
  return RONIN_HOSTS.some((r) => h === r || h.endsWith(`.${r}`));
}

/** SOLOMON_CRM_DEFAULT=none — this install (Kingmaker) ships with no CRM until the owner connects one. */
export function crmDefaultNone(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_CRM_DEFAULT ?? '').trim().toLowerCase() === 'none';
}

/** Where this instance remembers its connected CRM (one file per data dir, so instances stay independent). */
export function homeCrmStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = String(env.SOLOMON_DATA_DIR ?? '').trim()
    || (String(env.SOLOMON_RUNTIME_ROOT ?? '').trim() ? join(String(env.SOLOMON_RUNTIME_ROOT).trim(), 'data') : join(process.cwd(), 'data'));
  return join(dataDir, 'home-crm.json');
}

export interface StoredHomeCrm { url: string; serverUrl: string; connectedAt: string }

export function readStoredHomeCrm(env: NodeJS.ProcessEnv = process.env): StoredHomeCrm | null {
  try {
    const raw = JSON.parse(readFileSync(homeCrmStorePath(env), 'utf8')) as Partial<StoredHomeCrm>;
    return parse(raw.url) ? { url: String(raw.url), serverUrl: String(raw.serverUrl ?? ''), connectedAt: String(raw.connectedAt ?? '') } : null;
  } catch { return null; }
}

/** Mark a CRM as this device's home CRM (written after its token is sealed). No secret is ever written here. */
export function storeHomeCrm(input: { url: string; serverUrl: string; now?: number }, env: NodeJS.ProcessEnv = process.env): StoredHomeCrm {
  const u = parse(input.url);
  if (!u) throw new Error('HOME_CRM_URL_INVALID');
  const row: StoredHomeCrm = { url: u.toString(), serverUrl: input.serverUrl, connectedAt: new Date(input.now ?? Date.now()).toISOString() };
  const path = homeCrmStorePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(row, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return row;
}

const NONE: HomeCrm = { url: '', origin: '', host: '', configured: false, none: true, source: 'none', isRonin: false };

/** This device's home CRM: SOLOMON_HOME_CRM_URL, else the connected (stored) one, else Ronin — or none under the flag. */
export function homeCrm(env: NodeJS.ProcessEnv = process.env): HomeCrm {
  const fromEnv = parse(env.SOLOMON_HOME_CRM_URL);
  const stored = fromEnv ? null : readStoredHomeCrm(env);
  const set = fromEnv ?? (stored ? parse(stored.url) : null);
  if (!set && crmDefaultNone(env)) return { ...NONE };
  const u = set ?? new URL(DEFAULT_HOME_CRM_URL);
  return { url: u.toString(), origin: u.origin, host: u.hostname.toLowerCase(), configured: Boolean(set), none: false, source: fromEnv ? 'env' : set ? 'stored' : 'default', isRonin: isRoninHost(u.hostname) };
}

/** What every "my CRM" turn says on a device with no CRM: an offer, never a clarification loop. */
export const NO_CRM_OFFER = 'No CRM is connected on this device yet. Want to connect one? Say "connect my CRM at" and its web address, like "connect my CRM at crm.example.com".';

/** Does this utterance lean on "my CRM" (open it, ask it, run it)? */
export function mentionsCrm(text: string): boolean {
  return /\bcrms?\b/i.test(String(text ?? ''));
}

/** The CRM MCP endpoint to assume when none is configured: Ronin's /mcp/solomon, or the home CRM's /mcp. */
export function homeCrmDefaultMcpUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const h = homeCrm(env);
  if (h.none || !h.configured || h.isRonin) return null;
  if (h.source === 'stored') { const s = readStoredHomeCrm(env)?.serverUrl; if (s) return s; }
  return `${h.origin}/mcp`;
}

/** The credentials-vault service the home CRM's {serverUrl, headers} is sealed under: one entry per CRM host. */
export function crmVaultServiceFor(host: string): string {
  return `crm-mcp:${host.toLowerCase().replace(/^www\./, '')}`;
}

/** The vault services to read, in order, for this device's CRM config (Ronin keeps its historical row). */
export function homeCrmVaultServices(env: NodeJS.ProcessEnv = process.env): string[] {
  const h = homeCrm(env);
  if (h.none) return [];
  if (h.isRonin) return [crmVaultServiceFor(h.host), 'ronin-crm-mcp'];
  // Another CRM: its own entry; the legacy single row only on a device that still defaults to Ronin.
  return crmDefaultNone(env) ? [crmVaultServiceFor(h.host)] : [crmVaultServiceFor(h.host), 'ronin-crm-mcp'];
}

/**
 * On a device with no CRM, the honest answer to a turn that leans on "my CRM" ("open my CRM", "who's in my CRM",
 * "run my CRM tonight"): the offer. Null when the device has a CRM, the words are not about one, or they ARE the
 * connect request (the key-handoff lane owns "connect my CRM").
 */
export function noCrmAnswer(text: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const t = String(text ?? '');
  if (!mentionsCrm(t) || /\b(?:re)?connect\b|\b(?:key|token)s?\b/i.test(t)) return null;
  return homeCrm(env).none ? NO_CRM_OFFER : null;
}
