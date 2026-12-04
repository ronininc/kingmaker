// CRM AS A CONNECTOR — "connect my CRM at crm.example.com" for ANY CRM, not just Ronin's.
//
// Kingmaker ships with no CRM (SOLOMON_CRM_DEFAULT=none). Connecting one rides the API-key handoff
// (api-key-handoff.ts): the CRM's key/token page opens in the owner's logged-in Chrome, and the owner gets a
// preconfigured terminal command that reads the token at a HIDDEN prompt (read -rs) and posts it to this
// instance's owner-console seal endpoint. The token is never on screen, never in argv (printf is a shell builtin,
// curl reads the body from stdin and the nonce header from a process-substituted config), never in a URL.
// The sealed vault entry is per CRM (crm-mcp:<host>) and holds {serverUrl, headers}; the CRM is then this device's
// home CRM (home-crm.ts, <data dir>/home-crm.json), which survives restarts.

import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { crmVaultServiceFor, homeCrm, isRoninHost, storeHomeCrm } from './home-crm.js';
import { sealConnectorSecretInVault, type CredentialShape } from '../connectors/live-capability-probes.js';
import type { VaultCredentialMetadata } from '../storage/credentials-vault.js';
import { noteRoninCrmConnectionChanged, roninCrmOwnerTenant } from './ronin-crm-mcp.js';
import { crmTargetAllowed, lockedCrmUrl } from './crm-transport-lock.js';

export interface CrmTarget { url: string; origin: string; host: string; serverUrl: string; keyPageUrl: string }

/** "crm.example.com", "https://crm.example.com/app" → the CRM's origin. http only for localhost. Pure. */
export function parseCrmAddress(raw: unknown): CrmTarget | null {
  const s = String(raw ?? '').trim().replace(/[.,!?]+$/, '').replace(/\s+dot\s+/gi, '.');
  if (!s || /\s/.test(s)) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
    const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) return null;
    if (!local && !/\.[a-z]{2,}$/i.test(u.hostname)) return null;
    return { url: u.toString(), origin: u.origin, host: u.hostname.toLowerCase(), serverUrl: `${u.origin}/mcp`, keyPageUrl: u.origin + '/' };
  } catch { return null; }
}

/** The address in "connect my CRM at crm.example.com" (or "on", "—"), or null. */
export function crmAddressIn(text: string): string | null {
  const m = String(text ?? '').match(/\bcrm\s+(?:at|on|from|is)\s+(\S+(?:\s+dot\s+\S+)*)/i);
  return m ? m[1]! : null;
}

export { isRoninHost };

export type CrmFetch = (url: string, init?: { method?: string; headers?: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;

/**
 * Find the CRM's MCP endpoint and its key page. Order: the MCP protected-resource metadata
 * (/.well-known/oauth-protected-resource: resource → serverUrl, resource_documentation → key page), then
 * <origin>/mcp answering like an MCP endpoint (200/401/403/405/406), then common token pages; else the origin.
 * Read-only GETs; never sends a credential.
 */
export async function discoverCrmEndpoints(target: CrmTarget, fetchImpl: CrmFetch = defaultFetch): Promise<CrmTarget> {
  const out = { ...target };
  const get = async (path: string) => { try { return await fetchImpl(`${target.origin}${path}`, { method: 'GET', headers: { accept: 'application/json' } }); } catch { return null; } };
  const meta = await get('/.well-known/oauth-protected-resource');
  if (meta && meta.status === 200) {
    try {
      const j = (await meta.json()) as Record<string, unknown>;
      const same = (v: unknown) => { try { const u = new URL(String(v)); return u.origin === target.origin ? u.toString() : null; } catch { return null; } };
      const resource = same(j.resource); if (resource) out.serverUrl = resource;
      const doc = same(j.resource_documentation); if (doc) out.keyPageUrl = doc;
    } catch { /* not JSON */ }
  }
  if (out.serverUrl === target.serverUrl) {
    const mcp = await get('/mcp');
    if (!mcp || ![200, 401, 403, 405, 406].includes(mcp.status)) {
      const wk = await get('/.well-known/mcp');
      if (wk && wk.status === 200) { try { const j = (await wk.json()) as Record<string, unknown>; const u = new URL(String(j.url ?? j.endpoint ?? '')); if (u.origin === target.origin) out.serverUrl = u.toString(); } catch { /* keep /mcp */ } }
    }
  }
  if (out.keyPageUrl === target.keyPageUrl) {
    for (const path of ['/settings/api', '/settings/tokens', '/admin/api-keys', '/account/api']) {
      const r = await get(path);
      if (r && r.status === 200) { out.keyPageUrl = `${target.origin}${path}`; break; }
    }
  }
  return out;
}

const defaultFetch: CrmFetch = async (url, init) => {
  const r = await fetch(url, { method: init?.method ?? 'GET', headers: init?.headers, redirect: 'manual', signal: AbortSignal.timeout(5000) });
  return { status: r.status, json: () => r.json() };
};

/** A CRM token: one line, no spaces or quotes (it rides a JSON body built by printf), 16–4096 chars. */
export function validateCrmToken(token: string): CredentialShape {
  const v = String(token ?? '').trim();
  if (!v) return { ok: false, reason: 'A CRM token is required.' };
  if (/[\s"\\]/.test(v)) return { ok: false, reason: 'The token must be one line with no spaces or quotes.' };
  if (v.length < 16 || v.length > 4096) return { ok: false, reason: 'That does not look like an API token.' };
  return { ok: true };
}

/** The exact JSON the MCP client parses (parseMcpServerConfig). */
export function crmVaultSecret(serverUrl: string, token: string): string {
  return JSON.stringify({ serverUrl, headers: { Authorization: `Bearer ${token.trim()}` } });
}

/**
 * Seal {serverUrl, headers} under this CRM's own vault entry and make it this device's home CRM (persisted).
 * Owner tenant only (only the owner's turns reach the CRM).
 */
export function storeHomeCrmCredential(params: { tenantId: string; token: string; target: CrmTarget; actorId: string }, env: NodeJS.ProcessEnv = process.env): VaultCredentialMetadata {
  const shape = validateCrmToken(params.token);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_CRM_TOKEN');
  if (params.tenantId !== roninCrmOwnerTenant(env)) throw new Error('CRM_OWNER_TENANT_ONLY');
  if (!crmTargetAllowed(params.target.serverUrl, env)) throw new Error('CRM_TENANT_LOCKED');
  const lockedServerUrl = lockedCrmUrl('/mcp/solomon', env);
  if (lockedServerUrl === null) throw new Error('CRM_TENANT_LOCKED');
  const target = lockedServerUrl ? { ...params.target, url: new URL(lockedServerUrl).origin, origin: new URL(lockedServerUrl).origin, host: new URL(lockedServerUrl).hostname, serverUrl: lockedServerUrl } : params.target;
  const meta = sealConnectorSecretInVault({
    provider: crmVaultServiceFor(target.host) as `crm-mcp:${string}`,
    tenantId: params.tenantId,
    secret: crmVaultSecret(target.serverUrl, params.token),
    displayName: `CRM (${target.host})`,
    fingerprintOf: params.token,
    metadata: { sealedBy: params.actorId, serverUrl: target.serverUrl, crmUrl: target.url },
  });
  storeHomeCrm({ url: target.url, serverUrl: target.serverUrl }, env);
  noteRoninCrmConnectionChanged();
  return meta;
}

// ── Opening the key page in his logged-in Chrome (seam for tests) ──────────────────────────────────────
export type CrmPageOpener = (url: string) => Promise<{ ok: boolean; reason?: string }>;
let opener: CrmPageOpener | null = null;
export function __setCrmPageOpenerForTests(fn: CrmPageOpener | null): void { opener = fn; }
let fetchOverride: CrmFetch | null = null;
export function __setCrmFetchForTests(fn: CrmFetch | null): void { fetchOverride = fn; }
export function crmFetch(): CrmFetch { return fetchOverride ?? defaultFetch; }

/** Open a URL in his visible, signed-in Chrome (never cold-launched; screened first). */
export async function openInOwnerChrome(url: string): Promise<{ ok: boolean; reason?: string }> {
  if (opener) return opener(url);
  try {
    const { ghostHandsDeps } = await import('./ghost-hands-lane.js');
    const { withChromeTab } = await import('./chrome-by-hands.js');
    const d = ghostHandsDeps();
    const pids = await d.where.apple.visibleChromePids().catch(() => [] as number[]);
    if (pids.length !== 1) return { ok: false, reason: pids.length ? 'more than one Chrome is running' : 'Chrome is not open' };
    const screened = await d.screen(url);
    if (!screened.ok) return { ok: false, reason: screened.reason };
    await withChromeTab(async () => {
      const marker = `solomon-open-${Date.now().toString(36)}`;
      const opened = await d.chrome.apple.openReadTab(pids[0]!, `data:text/html;charset=utf-8,${encodeURIComponent(`<title>${marker}</title>`)}`, marker);
      await d.chrome.apple.navigate({ pid: pids[0]!, windowId: opened.windowId, tabId: opened.tabId }, screened.url, 15_000);
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export { homeCrm };

// ── THE CRM CATALOG (data, no per-CRM code) ────────────────────────────────────────────────────────────
// hosts: a signed-in host matches when it IS one of these or a subdomain of one. keyPage / serverUrl are templates
// over {origin} (the matched host's https origin). keyPage null = probe the CRM (discoverCrmEndpoints).
export interface CrmCatalogEntry { id: string; label: string; hosts: readonly string[]; keyPage: string | null; serverUrl: string; skipSubdomains?: readonly string[] }
export const CRM_CATALOG: readonly CrmCatalogEntry[] = Object.freeze([
  { id: 'ronin', label: 'Ronin CRM', hosts: ['ronininc.org'], keyPage: '{origin}/admin/#connections', serverUrl: '{origin}/mcp/solomon' },
  { id: 'hubspot', label: 'HubSpot', hosts: ['app.hubspot.com', 'app-eu1.hubspot.com'], keyPage: '{origin}/private-apps/', serverUrl: 'https://mcp.hubspot.com/' },
  { id: 'salesforce', label: 'Salesforce', hosts: ['lightning.force.com', 'my.salesforce.com'], keyPage: '{origin}/lightning/settings/personal/ResetApiToken/home', serverUrl: '{origin}/services/mcp' },
  { id: 'pipedrive', label: 'Pipedrive', hosts: ['pipedrive.com'], keyPage: '{origin}/settings/api', serverUrl: '{origin}/mcp', skipSubdomains: ['www', 'api', 'developers', 'oauth'] },
  { id: 'gohighlevel', label: 'GoHighLevel', hosts: ['app.gohighlevel.com', 'app.leadconnectorhq.com'], keyPage: '{origin}/settings/private-integrations', serverUrl: 'https://services.leadconnectorhq.com/mcp/' },
  { id: 'zoho', label: 'Zoho CRM', hosts: ['crm.zoho.com', 'crm.zoho.eu', 'crm.zoho.in'], keyPage: 'https://api-console.zoho.com/', serverUrl: '{origin}/mcp' },
  { id: 'close', label: 'Close', hosts: ['app.close.com'], keyPage: '{origin}/settings/developer/api-keys/', serverUrl: 'https://mcp.close.com/mcp' },
  { id: 'copper', label: 'Copper', hosts: ['app.copper.com'], keyPage: '{origin}/companies/settings/integrations/api', serverUrl: '{origin}/mcp' },
  { id: 'monday', label: 'monday CRM', hosts: ['monday.com'], keyPage: '{origin}/apps/manage/tokens', serverUrl: 'https://mcp.monday.com/mcp', skipSubdomains: ['www', 'auth', 'api', 'support'] },
]);
/** Self-hosted CRMs: a signed-in host named crm.<domain> (or <x>.crm.<domain>) — probed for /mcp and a key page. */
const SELF_HOSTED_RX = /(?:^|\.)crm\.[a-z0-9-]+\.[a-z.]{2,}$/i;

export interface CrmCandidate { entryId: string; label: string; target: CrmTarget; probe: boolean }

function fill(t: string, origin: string): string { return t.replace(/\{origin\}/g, origin); }

/** The catalog entry (or self-hosted CRM) a host belongs to, resolved to its key page and endpoint. Pure. */
export function crmCandidateForHost(rawHost: string): CrmCandidate | null {
  const host = String(rawHost ?? '').replace(/^\./, '').toLowerCase();
  if (!host) return null;
  for (const e of CRM_CATALOG) {
    const base = e.hosts.find((h) => host === h || host.endsWith(`.${h}`));
    if (!base) continue;
    const sub = host === base ? '' : host.slice(0, -(base.length + 1));
    if (sub && e.skipSubdomains?.includes(sub.split('.').pop()!)) continue;
    const origin = `https://${host}`;
    return { entryId: e.id, label: e.label, probe: e.keyPage === null, target: { url: `${origin}/`, origin, host, serverUrl: fill(e.serverUrl, origin), keyPageUrl: e.keyPage ? fill(e.keyPage, origin) : `${origin}/` } };
  }
  if (SELF_HOSTED_RX.test(host)) {
    const t = parseCrmAddress(host);
    if (t) return { entryId: `self:${host}`, label: host, probe: true, target: t };
  }
  return null;
}

/** Which CRMs is he signed into? One candidate per catalog entry (the most specific host wins), self-hosted per host. */
export function detectSignedInCrms(hosts: readonly string[]): CrmCandidate[] {
  const byId = new Map<string, CrmCandidate>();
  for (const h of hosts) {
    const c = crmCandidateForHost(h);
    if (!c) continue;
    const prev = byId.get(c.entryId);
    if (!prev || c.target.host.split('.').length > prev.target.host.split('.').length) byId.set(c.entryId, c);
  }
  return [...byId.values()];
}

/** A CRM named by address ("crm.orosolu.org", "acme.pipedrive.com"): the catalog's entry, else a self-hosted probe. */
export function crmCandidateForAddress(raw: string): CrmCandidate | null {
  const t = parseCrmAddress(raw);
  if (!t) return null;
  return crmCandidateForHost(t.host) ?? { entryId: `self:${t.host}`, label: t.host, probe: true, target: t };
}

/** Pick one of several by what he said ("HubSpot", "the second one"). Pure. */
export function pickCrmCandidate(said: string, choices: readonly CrmCandidate[]): CrmCandidate | null {
  const t = String(said ?? '').toLowerCase();
  const ord = ['first', 'second', 'third', 'fourth', 'fifth'].findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  if (ord >= 0 && choices[ord]) return choices[ord]!;
  const hits = choices.filter((c) => t.includes(c.label.toLowerCase()) || t.includes(c.target.host) || t.includes(c.entryId));
  return hits.length === 1 ? hits[0]! : null;
}

// The hosts Chrome is signed into: cookie hosts (hosts only) + open tab hosts. Seam for tests.
export type SignedInHostsSource = () => Promise<string[]>;
let hostsOverride: SignedInHostsSource | null = null;
export function __setSignedInHostsForTests(fn: SignedInHostsSource | null): void { hostsOverride = fn; }
export async function signedInChromeHosts(): Promise<string[]> {
  if (hostsOverride) return hostsOverride();
  const out = new Set<string>();
  try { const { chromeSignedInHosts } = await import('./chrome-session-import.js'); for (const h of chromeSignedInHosts()) out.add(h); } catch { /* no Chrome profile */ }
  try {
    const { whereOpenDeps } = await import('./where-open.js');
    const d = whereOpenDeps();
    for (const pid of await d.apple.visibleChromePids().catch(() => [] as number[])) {
      for (const t of await d.apple.listTabs(pid).catch(() => [])) { try { out.add(new URL(t.url).hostname.toLowerCase()); } catch { /* skip */ } }
    }
  } catch { /* no Chrome */ }
  return [...out];
}

// ── THE ONE-SHOT TERMINAL WINDOW ────────────────────────────────────────────────────────────────────────
/** A one-time seal ticket for a handoff: the script carries it; the server keeps only its hash. */
export function mintSealTicket(): { ticket: string; hash: string } {
  const ticket = randomBytes(32).toString('hex');
  return { ticket, hash: sealTicketHash(ticket) };
}
export function sealTicketHash(ticket: string): string { return createHash('sha256').update(String(ticket), 'utf8').digest('hex'); }

/**
 * The generated .command script: one hidden prompt (read -rs), the key goes printf (a builtin: never argv) → curl's
 * stdin → http://127.0.0.1:<port> only (the one-time ticket rides the same body), output discarded (never logged),
 * history off, and the file deletes itself on any exit. It accepts nothing but the key.
 */
export function crmKeyTerminalScript(input: { handoffId: string; ticket: string; label: string; port: number }): string {
  if (!/^keyhandoff_[0-9a-f]+$/.test(input.handoffId)) throw new Error('KEY_HANDOFF_ID_INVALID');
  if (!/^[0-9a-f]{64}$/.test(input.ticket)) throw new Error('SEAL_TICKET_INVALID');
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('PORT_INVALID');
  const label = input.label.replace(/[^A-Za-z0-9 .-]/g, '').slice(0, 40) || 'CRM';
  return [
    '#!/bin/bash',
    'trap \'rm -f "$0"\' EXIT',
    'set +o history 2>/dev/null; unset HISTFILE',
    'clear 2>/dev/null || true',
    `printf '%s\\n\\n' 'Kingmaker: paste your ${label} API key here. It will not show on screen.'`,
    `printf 'API key: '`,
    'IFS= read -rs KEY; echo',
    'if [ -z "$KEY" ]; then echo "Nothing was pasted, so nothing was saved. You can close this window."; exit 1; fi',
    `CODE=$(printf '{"handoffId":"${input.handoffId}","ticket":"${input.ticket}","secret":"%s"}' "$KEY" | curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -X POST 'http://127.0.0.1:${input.port}/api/key-handoff/terminal/seal' -H 'content-type: application/json' --data-binary @- 2>/dev/null)`,
    'unset KEY',
    'if [ "$CODE" = "200" ]; then echo "Saved. You can close this window."; else echo "That did not save (code $CODE). Nothing was stored. You can close this window and ask Kingmaker again."; fi',
    '',
  ].join('\n');
}

export type TerminalLauncher = (file: string) => Promise<void>;
let launcherOverride: TerminalLauncher | null = null;
export function __setTerminalLauncherForTests(fn: TerminalLauncher | null): void { launcherOverride = fn; }

/** Write the script (0700, temp dir) and open it in a new Terminal window. Returns the path. */
export async function openCrmKeyTerminal(input: { handoffId: string; ticket: string; label: string; port: number }): Promise<string> {
  const file = join(tmpdir(), `kingmaker-crm-key-${randomBytes(6).toString('hex')}.command`);
  writeFileSync(file, crmKeyTerminalScript(input), { mode: 0o700, flag: 'wx' });
  chmodSync(file, 0o700);
  const launch = launcherOverride ?? ((f: string) => new Promise<void>((res, rej) => execFile('open', ['-a', 'Terminal', f], (e) => (e ? rej(e) : res()))));
  await launch(file);
  return file;
}
