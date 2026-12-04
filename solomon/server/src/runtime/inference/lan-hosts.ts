// LAN HOST REGISTRY — the machines on the owner's own network that may run Solomon's BIG models.
//
// The design (owner's call): the M3 8 GB Mac is the EDGE GOVERNOR. Voice, intent classification and every
// governance decision run there on small quantized models (never one above ~4 GB). Deep reasoning, research
// passes and batch jobs run on bigger machines on the same local network (next: an M5 24 GB Mac). This
// module is the operator's list of those machines and the proof of which of them answer right now:
//   • a host is CONFIGURED by the operator, never self-registered. This is not the worker path
//     (distributed-worker-runtime.ts), where a worker process registers itself to take jobs and is refused
//     unless it runs on this machine; that device-keyed rule is untouched. A LAN host here is an inference
//     endpoint the owner named, and it only ever receives a prompt the router already placed on it;
//   • every address must be on the local network: loopback, RFC1918, link-local, a `.local` mDNS name, or a
//     Tailscale-style 100.64.0.0/10 address. A public address is refused with a plain reason, and a `.local`
//     name is re-checked at probe time against what it actually resolves to. The edge host is this Mac, so
//     it must be loopback;
//   • reachability is VERIFIED by a short probe (Ollama GET /api/tags, OpenAI-compatible GET /v1/models —
//     MLX's mlx_lm.server and llama.cpp's server both speak it). Reachable, models offered, latency and when
//     are recorded, and placement decides from that record, never from the config alone;
//   • a host that wants a token keeps it in sealed storage (scope `lan_inference_host:<id>`), the mechanism
//     every connector key uses. It is never in the config, never logged, never in a status payload (only
//     `tokenSealed: boolean`). Most LAN hosts need none.
//
// Configuration (both optional; with neither, only the edge — this Mac's own Ollama — exists):
//   SOLOMON_LAN_HOSTS        a JSON array of hosts; an entry here overrides a file entry with the same id
//   SOLOMON_LAN_HOSTS_FILE   a JSON file ({ "enabled": bool, "hosts": [...] } or [...]); default <data root>/models/lan-hosts.json
//
// THE OPERATOR'S SWITCH. Using other machines is an option, OFF until the operator turns it on (Settings ▸
// Other computers on my network, or `"enabled": true` in the file; SOLOMON_LAN_OFFLOAD=on|off overrides
// both). While it is off, configured hosts are kept and shown but none of them is used: the registry holds
// only the edge, lanPlacementEngaged() is false, and every caller runs the Mac path exactly as before.
// One host:
//   { "id": "m5", "label": "M5 Mac", "baseUrl": "http://m5.local:11434", "kind": "ollama", "role": "big",
//     "memoryGb": 24, "model": "<optional pin>", "auth": "none" | "sealed-token" }

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { classifyAddress } from '../native-web-fetch.js';
import { getNetworkPolicyMode } from '../network-policy.js';
import { getInstalledOllamaModels, getInstalledOllamaModelSizes, getOllamaEndpoint } from '../ollama-local-provider.js';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { isGovernanceStorageReady } from '../../storage/db.js';
import { getSealedSecret, storeSealedSecret } from '../../storage/sealed-storage.js';
import { logger } from '../../utils/logging.js';

export type LanHostKind = 'ollama' | 'openai-compatible';
export type LanHostRole = 'edge' | 'big';
export type LanHostAuth = 'none' | 'sealed-token';

export interface LanHostConfig {
  id: string;
  label: string;
  /** Normalized: scheme://host[:port][/prefix], no trailing slash (and no trailing /v1 for openai-compatible). */
  baseUrl: string;
  kind: LanHostKind;
  role: LanHostRole;
  /** The host's memory as the operator states it (GB, as sold). Lets placement pick the largest model that fits. */
  memoryGb?: number;
  /** Operator pin: the one model this host should serve deep work on. */
  model?: string;
  auth: LanHostAuth;
  /** 'default' is the edge synthesized from this Mac's own Ollama endpoint. */
  source: 'env' | 'file' | 'default';
}

export interface RejectedLanHost { id: string; baseUrl: string; source: 'env' | 'file'; reason: string }

export type LanAddressClass = 'loopback' | 'private' | 'link-local' | 'tailscale' | 'mdns';
export type LanAddressCheck = { ok: true; addressClass: LanAddressClass } | { ok: false; reason: string };

export const EDGE_HOST_ID = 'this-mac';
export const LAN_HOST_TOKEN_SECRET_TYPE = 'bearerToken';
export const lanHostTokenScope = (hostId: string): string => `lan_inference_host:${hostId}`;

const HOST_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MDNS_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.local$/;

// ── Address policy ──────────────────────────────────────────────────────────────────────────────────
// The literal classifier is native-web-fetch's (the single complete IPv4/IPv6 classifier, including
// IPv4-mapped and 6to4 forms), read the other way round: the web fetcher allows only PUBLIC, this registry
// allows only what the web fetcher refuses as local.

/** Whether a hostname or IP literal is on the local network. Pure; no DNS. */
export function classifyLanHostname(hostnameRaw: string): LanAddressCheck {
  const hostname = String(hostnameRaw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!hostname) return { ok: false, reason: 'no host address was given' };
  if (hostname === 'localhost') return { ok: true, addressClass: 'loopback' };
  if (isIP(hostname)) {
    const cls = classifyAddress(hostname);
    switch (cls) {
      case 'LOOPBACK': return { ok: true, addressClass: 'loopback' };
      case 'PRIVATE': return { ok: true, addressClass: 'private' };
      case 'LINK_LOCAL': return { ok: true, addressClass: 'link-local' };
      case 'CGNAT': return { ok: true, addressClass: 'tailscale' };
      case 'CLOUD_METADATA': return { ok: false, reason: `${hostname} is the cloud metadata address, never a model host` };
      case 'PUBLIC': return { ok: false, reason: `${hostname} is a public internet address; a model host must be on your local network (this design runs no cloud inference)` };
      default: return { ok: false, reason: `${hostname} is not a usable host address (${cls.toLowerCase().replace(/_/g, ' ')})` };
    }
  }
  if (MDNS_RE.test(hostname)) return { ok: true, addressClass: 'mdns' };
  return {
    ok: false,
    reason: `${hostname} is a DNS name that could point anywhere; use the host's local address (10.x, 172.16-31.x, 192.168.x), its .local name, or its Tailscale 100.x address`,
  };
}

function normalizeBaseUrl(raw: string, kind: LanHostKind): { ok: true; url: string; hostname: string } | { ok: false; reason: string } {
  let url: URL;
  try { url = new URL(String(raw ?? '').trim()); } catch { return { ok: false, reason: 'the base URL could not be parsed' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: `scheme ${url.protocol} is not allowed (http or https only)` };
  // A credential in the URL would sit in a plain config file and every log line that prints the URL.
  if (url.username || url.password) return { ok: false, reason: 'the base URL carries a credential; seal the host token instead (auth: "sealed-token")' };
  if (url.search || url.hash) return { ok: false, reason: 'the base URL may not carry a query or fragment' };
  let path = url.pathname.replace(/\/+$/, '');
  if (kind === 'openai-compatible') path = path.replace(/\/v1$/i, '');
  return { ok: true, url: `${url.protocol}//${url.host}${path}`, hostname: url.hostname };
}

/** Validate one operator entry. Never throws; a refusal carries one plain reason. */
export function validateLanHostEntry(raw: unknown): { ok: true; host: Omit<LanHostConfig, 'source'> } | { ok: false; id: string; baseUrl: string; reason: string } {
  const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = String(e.id ?? '').trim();
  const baseUrlRaw = String(e.baseUrl ?? '').trim();
  const refuse = (reason: string) => ({ ok: false as const, id: id || '(no id)', baseUrl: baseUrlRaw, reason });
  if (!HOST_ID_RE.test(id)) return refuse('the id must be 1-64 letters, digits, dot, dash or underscore');
  const kind = String(e.kind ?? '').trim() as LanHostKind;
  if (kind !== 'ollama' && kind !== 'openai-compatible') return refuse('kind must be "ollama" or "openai-compatible"');
  const role = String(e.role ?? 'big').trim() as LanHostRole;
  if (role !== 'edge' && role !== 'big') return refuse('role must be "edge" or "big"');
  const auth = String(e.auth ?? 'none').trim() as LanHostAuth;
  if (auth !== 'none' && auth !== 'sealed-token') return refuse('auth must be "none" or "sealed-token"');
  if ('token' in e || 'apiKey' in e) return refuse('a token may not be written in the host config; seal it (auth: "sealed-token")');
  const base = normalizeBaseUrl(baseUrlRaw, kind);
  if (!base.ok) return refuse(base.reason);
  const address = classifyLanHostname(base.hostname);
  if (!address.ok) return refuse(address.reason);
  if (role === 'edge' && address.addressClass !== 'loopback') return refuse('the edge host is this Mac, so its address must be loopback (localhost or 127.0.0.1)');
  const memory = e.memoryGb === undefined || e.memoryGb === null || e.memoryGb === '' ? undefined : Number(e.memoryGb);
  if (memory !== undefined && !(Number.isFinite(memory) && memory > 0 && memory <= 4096)) return refuse('memoryGb must be a positive number of GB');
  const model = typeof e.model === 'string' && e.model.trim() ? e.model.trim().slice(0, 200) : undefined;
  const label = (typeof e.label === 'string' && e.label.trim() ? e.label.trim() : id).replace(/\s+/g, ' ').slice(0, 64);
  return { ok: true, host: { id, label, baseUrl: base.url, kind, role, auth, ...(memory !== undefined ? { memoryGb: memory } : {}), ...(model ? { model } : {}) } };
}

// ── Registry ────────────────────────────────────────────────────────────────────────────────────────

function parseHostList(text: string): unknown[] {
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) return parsed;
  const hosts = (parsed as { hosts?: unknown })?.hosts;
  if (Array.isArray(hosts)) return hosts;
  if (hosts === undefined && typeof (parsed as { enabled?: unknown })?.enabled === 'boolean') return []; // just the switch
  throw new Error('expected an array of hosts or { "hosts": [...] }');
}

export function lanHostsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const pinned = String(env.SOLOMON_LAN_HOSTS_FILE ?? '').trim();
  return pinned || join(getDataRoot(), 'models', 'lan-hosts.json');
}

function readSource(source: 'env' | 'file', env: NodeJS.ProcessEnv): { entries: unknown[]; error?: string } {
  try {
    if (source === 'env') {
      const text = String(env.SOLOMON_LAN_HOSTS ?? '').trim();
      return { entries: text ? parseHostList(text) : [] };
    }
    let text = '';
    try { text = readFileSync(lanHostsFilePath(env), 'utf8'); } catch { return { entries: [] }; } // no file: no hosts
    return { entries: text.trim() ? parseHostList(text) : [] };
  } catch (error) {
    return { entries: [], error: `${source === 'env' ? 'SOLOMON_LAN_HOSTS' : lanHostsFilePath(env)} is not valid: ${(error as Error).message}` };
  }
}

// ── The operator's switch ───────────────────────────────────────────────────────────────────────────

export type LanOffloadSource = 'env' | 'file' | 'default';
export interface LanOffloadSetting { enabled: boolean; source: LanOffloadSource }

function parseSwitch(raw: unknown): boolean | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (/^(?:1|on|true|yes)$/.test(v)) return true;
  if (/^(?:0|off|false|no)$/.test(v)) return false;
  return null;
}

/** The hosts file as written: missing → empty, unreadable JSON → an error (never silently replaced). */
function readHostsFile(env: NodeJS.ProcessEnv): { exists: boolean; enabled: boolean | null; hosts: unknown[]; error?: string } {
  let text = '';
  try { text = readFileSync(lanHostsFilePath(env), 'utf8'); } catch { return { exists: false, enabled: null, hosts: [] }; }
  if (!text.trim()) return { exists: true, enabled: null, hosts: [] };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return { exists: true, enabled: null, hosts: parsed };
    const obj = (parsed ?? {}) as { enabled?: unknown; hosts?: unknown };
    return { exists: true, enabled: typeof obj.enabled === 'boolean' ? obj.enabled : null, hosts: Array.isArray(obj.hosts) ? obj.hosts : [] };
  } catch (error) {
    return { exists: true, enabled: null, hosts: [], error: `${lanHostsFilePath(env)} is not valid JSON: ${(error as Error).message}` };
  }
}

/** Is using other machines on the network turned on? Off unless the operator turned it on. */
export function lanOffloadSetting(env: NodeJS.ProcessEnv = process.env): LanOffloadSetting {
  const forced = parseSwitch(env.SOLOMON_LAN_OFFLOAD);
  if (forced !== null) return { enabled: forced, source: 'env' };
  const file = readHostsFile(env);
  if (file.enabled !== null) return { enabled: file.enabled, source: 'file' };
  return { enabled: false, source: 'default' };
}

export type LanHostsFileEdit = { ok: true } | { ok: false; reason: string };

/** Rewrite the hosts file (temp file + rename), keeping whatever the operator's file already held. */
function editHostsFile(env: NodeJS.ProcessEnv, edit: (file: { enabled: boolean | null; hosts: unknown[] }) => { enabled: boolean | null; hosts: unknown[] }): LanHostsFileEdit {
  const current = readHostsFile(env);
  if (current.error) return { ok: false, reason: `${current.error}. Fix or remove it first; Solomon will not overwrite it.` };
  const next = edit({ enabled: current.enabled, hosts: current.hosts });
  const path = lanHostsFilePath(env);
  const body: Record<string, unknown> = {};
  if (next.enabled !== null) body.enabled = next.enabled;
  body.hosts = next.hosts;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return { ok: true };
}

/** Turn the option on or off in the hosts file. SOLOMON_LAN_OFFLOAD, when set, still wins (and is reported). */
export function setLanOffloadEnabled(enabled: boolean, env: NodeJS.ProcessEnv = process.env): LanHostsFileEdit {
  const out = editHostsFile(env, (file) => ({ ...file, enabled }));
  if (out.ok) logger.info('model-router-lan', `Other computers on the network turned ${enabled ? 'on' : 'off'}`, { enabled, envOverride: parseSwitch(env.SOLOMON_LAN_OFFLOAD) });
  return out;
}

/** Add or replace (same id) a big host in the file. Validated exactly like a hand-written entry. */
export function saveLanHost(raw: unknown, env: NodeJS.ProcessEnv = process.env): { ok: true; host: Omit<LanHostConfig, 'source'> } | { ok: false; reason: string } {
  const entry = { role: 'big', ...((raw ?? {}) as Record<string, unknown>) };
  if (entry.role !== 'big') return { ok: false, reason: 'only other computers can be added here; this Mac is already the edge' };
  const v = validateLanHostEntry(entry);
  if (!v.ok) return { ok: false, reason: v.reason };
  const { host } = v;
  const stored: Record<string, unknown> = { id: host.id, label: host.label, baseUrl: host.baseUrl, kind: host.kind, role: 'big', auth: host.auth };
  if (host.memoryGb !== undefined) stored.memoryGb = host.memoryGb;
  if (host.model) stored.model = host.model;
  const out = editHostsFile(env, (file) => ({ ...file, hosts: [...file.hosts.filter((h) => (h as { id?: unknown })?.id !== host.id), stored] }));
  return out.ok ? { ok: true, host } : out;
}

/** Remove a host from the file by id. A host set in SOLOMON_LAN_HOSTS is not in the file and stays. */
export function removeLanHost(id: string, env: NodeJS.ProcessEnv = process.env): LanHostsFileEdit & { removed?: boolean } {
  let removed = false;
  const out = editHostsFile(env, (file) => {
    const hosts = file.hosts.filter((h) => (h as { id?: unknown })?.id !== id);
    removed = hosts.length !== file.hosts.length;
    return { ...file, hosts };
  });
  return out.ok ? { ok: true, removed } : out;
}

const loggedRejections = new Set<string>();

/** This Mac's own Ollama endpoint (the existing local path), without a trailing slash. */
const localOllamaBaseUrl = (): string => getOllamaEndpoint().trim().replace(/\/+$/, '');

/** Same scheme, port and path, and the same host, where localhost / 127.0.0.1 / ::1 count as one. */
function sameLoopbackEndpoint(a: string, b: string): boolean {
  try {
    const x = new URL(a), y = new URL(b);
    const loop = (h: string) => { const c = classifyLanHostname(h); return c.ok && c.addressClass === 'loopback'; };
    const sameHost = x.hostname === y.hostname || (loop(x.hostname) && loop(y.hostname));
    return sameHost && x.protocol === y.protocol && x.port === y.port && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, '');
  } catch { return false; }
}

/**
 * The hosts in use (edge first) and every refused entry with its reason. Reads env + file on each call.
 * With the switch off only the edge is in use; `includeSwitchedOff` lists the configured big hosts anyway
 * (the Settings view), and nothing places work on that list.
 */
export function loadLanHostRegistry(env: NodeJS.ProcessEnv = process.env, opts: { includeSwitchedOff?: boolean } = {}): { hosts: LanHostConfig[]; rejected: RejectedLanHost[] } {
  const rejected: RejectedLanHost[] = [];
  const byId = new Map<string, LanHostConfig>();
  for (const source of ['file', 'env'] as const) {
    const { entries, error } = readSource(source, env);
    if (error) rejected.push({ id: '(config)', baseUrl: '', source, reason: error });
    for (const raw of entries) {
      const v = validateLanHostEntry(raw);
      if (!v.ok) { rejected.push({ id: v.id, baseUrl: v.baseUrl, source, reason: v.reason }); continue; }
      byId.set(v.host.id, { ...v.host, source }); // env, read second, overrides a file entry with the same id
    }
  }
  const hosts: LanHostConfig[] = [];
  let edge: LanHostConfig | null = null;
  const localEndpoint = localOllamaBaseUrl();
  for (const host of byId.values()) {
    if (host.role !== 'edge') { hosts.push(host); continue; }
    const source = host.source as 'env' | 'file';
    if (edge) { rejected.push({ id: host.id, baseUrl: host.baseUrl, source, reason: `only one edge host (this Mac) is allowed; ${edge.id} is already it` }); continue; }
    // The edge is served by the existing local path, which talks to SOLOMON_OLLAMA_ENDPOINT: an edge entry
    // naming any other address would log one host and run on another.
    if (host.kind !== 'ollama' || !sameLoopbackEndpoint(host.baseUrl, localEndpoint)) {
      rejected.push({ id: host.id, baseUrl: host.baseUrl, source, reason: `the edge is this Mac's own Ollama at ${localEndpoint}; change SOLOMON_OLLAMA_ENDPOINT to move it` });
      continue;
    }
    edge = host;
  }
  // No edge configured: the edge is the existing local path, this Mac's own Ollama endpoint.
  edge ??= { id: EDGE_HOST_ID, label: 'this Mac', baseUrl: localEndpoint, kind: 'ollama', role: 'edge', auth: 'none', source: 'default' };
  for (const r of rejected) {
    const key = `${r.source}|${r.id}|${r.reason}`;
    if (loggedRejections.has(key)) continue;
    loggedRejections.add(key);
    logger.warn('model-router-lan', 'LAN host refused', { id: r.id, source: r.source, reason: r.reason });
  }
  if (!opts.includeSwitchedOff && !lanOffloadSetting(env).enabled) return { hosts: [edge], rejected };
  return { hosts: [edge, ...hosts], rejected };
}

/** True once the operator has turned the option on and configured a big host. Until then the Mac runs exactly as before. */
export function lanPlacementEngaged(env: NodeJS.ProcessEnv = process.env): boolean {
  return loadLanHostRegistry(env).hosts.some((h) => h.role === 'big');
}

// ── Host tokens (sealed storage only) ───────────────────────────────────────────────────────────────

/** Seal a host's bearer token. The token is never logged; the sealed-storage audit line carries only the scope. */
export function sealLanHostToken(hostId: string, token: string): void {
  if (!HOST_ID_RE.test(String(hostId ?? ''))) throw new Error('LAN_HOST_ID_INVALID');
  if (!String(token ?? '').trim()) throw new Error('LAN_HOST_TOKEN_EMPTY');
  storeSealedSecret({ scope: lanHostTokenScope(hostId), secretType: LAN_HOST_TOKEN_SECRET_TYPE, clearText: String(token).trim(), metadata: { hostId } });
}

function tokenSealed(hostId: string): boolean {
  try {
    if (!isGovernanceStorageReady()) return false;
    return !!getSealedSecret({ scope: lanHostTokenScope(hostId), secretType: LAN_HOST_TOKEN_SECRET_TYPE });
  } catch { return false; }
}

/** Internal: the clear token for one host, or ''. Never serialize, log or echo the return value. */
export function readLanHostToken(hostId: string): string {
  try {
    if (!isGovernanceStorageReady()) return '';
    return getSealedSecret({ scope: lanHostTokenScope(hostId), secretType: LAN_HOST_TOKEN_SECRET_TYPE })?.clearText?.trim() ?? '';
  } catch { return ''; }
}

/** Replace any occurrence of the token in text a host sent back (some servers echo the header on a 401). */
export function scrubToken(text: string, token: string): string {
  return token ? String(text ?? '').split(token).join('[redacted]') : String(text ?? '');
}

// ── Reachability ────────────────────────────────────────────────────────────────────────────────────

export interface LanHostStatus {
  id: string;
  label: string;
  kind: LanHostKind;
  role: LanHostRole;
  baseUrl: string;
  memoryGb: number | null;
  pinnedModel: string | null;
  auth: LanHostAuth;
  tokenSealed: boolean;
  /** A probe has run against this exact id + address. */
  checked: boolean;
  reachable: boolean;
  models: string[];
  /** On-disk bytes per model when the host reports them (Ollama /api/tags); empty for openai-compatible. */
  modelSizes: Record<string, number>;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  error: string | null;
}

export interface LanProbeDeps {
  fetch?: typeof fetch;
  /** Resolve a hostname to its addresses (default: the OS resolver, which also answers .local over mDNS). */
  lookup?: (hostname: string) => Promise<string[]>;
  timeoutMs?: number;
  token?: (hostId: string) => string;
}

const statusCache = new Map<string, LanHostStatus>();
const cacheKey = (h: Pick<LanHostConfig, 'id' | 'baseUrl' | 'kind'>): string => `${h.id}|${h.kind}|${h.baseUrl}`;

export function lanProbeTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SOLOMON_LAN_PROBE_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 200 ? Math.min(Math.floor(n), 15_000) : 2_500;
}

/** How long a probe result stands before a big task re-probes. 0 = every big task re-probes. */
export function lanStatusTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SOLOMON_LAN_STATUS_TTL_MS);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 15_000;
}

function unprobedStatus(host: LanHostConfig): LanHostStatus {
  // The edge at this Mac's own Ollama endpoint is the existing local path: until the registry probes it, its
  // models are the ones the local provider's own readiness probe already cached.
  const localEdge = host.role === 'edge' && sameLoopbackEndpoint(host.baseUrl, localOllamaBaseUrl());
  return {
    id: host.id, label: host.label, kind: host.kind, role: host.role, baseUrl: host.baseUrl,
    memoryGb: host.memoryGb ?? null, pinnedModel: host.model ?? null, auth: host.auth,
    tokenSealed: host.auth === 'sealed-token' ? tokenSealed(host.id) : false,
    checked: false, reachable: false,
    models: localEdge ? getInstalledOllamaModels() : [],
    modelSizes: localEdge ? getInstalledOllamaModelSizes() : {},
    latencyMs: null, lastCheckedAt: null, error: null,
  };
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const found = await dnsLookup(hostname, { all: true });
  return found.map((a) => a.address);
}

function describeFetchError(error: unknown, timeoutMs: number): string {
  const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `no answer within ${timeoutMs} ms`;
  const code = e?.cause?.code;
  if (code === 'ECONNREFUSED') return 'connection refused (nothing is listening there)';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'the host closed the connection';
  if (code === 'UND_ERR_CONNECT_TIMEOUT') return 'the connection timed out';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'host unreachable on the network';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the name did not resolve';
  return String(code ?? e?.cause?.message ?? e?.message ?? error).slice(0, 200);
}

/** Re-check, at connect time, that a NAME still resolves only to a local address (a .local name can be spoofed). */
async function resolvedAddressCheck(host: LanHostConfig, lookup: (h: string) => Promise<string[]>): Promise<string | null> {
  const hostname = new URL(host.baseUrl).hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) return null; // a literal was classified when the entry was validated
  let addresses: string[];
  try { addresses = await lookup(hostname); } catch (error) { return `${hostname} did not resolve (${(error as { code?: string })?.code ?? 'lookup failed'})`; }
  if (addresses.length === 0) return `${hostname} did not resolve`;
  for (const address of addresses) {
    const cls = classifyLanHostname(address);
    if (!cls.ok) return `${hostname} resolves to ${address}, which is not on your local network`;
    if (host.role === 'edge' && cls.addressClass !== 'loopback') return `${hostname} resolves to ${address}; the edge must be this Mac`;
  }
  return null;
}

/** Probe one host now. Never throws; the result is also remembered for placement and the status read. */
export async function probeLanHost(host: LanHostConfig, deps: LanProbeDeps = {}): Promise<LanHostStatus> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? lanProbeTimeoutMs();
  const started = Date.now();
  const base = unprobedStatus(host);
  const finish = (s: Partial<LanHostStatus>): LanHostStatus => {
    const status: LanHostStatus = { ...base, checked: true, lastCheckedAt: new Date().toISOString(), ...s };
    statusCache.set(cacheKey(host), status);
    return status;
  };
  const fail = (error: string) => finish({ reachable: false, models: [], modelSizes: {}, latencyMs: null, error });

  // Offline is the operator's explicit "no network": only this Mac's own loopback is still in reach.
  let offline = false;
  try { offline = getNetworkPolicyMode() === 'OFFLINE'; } catch { /* posture unreadable: not offline */ }
  const address = classifyLanHostname(new URL(host.baseUrl).hostname);
  if (offline && !(address.ok && address.addressClass === 'loopback')) {
    return fail('Solomon is in offline mode, so hosts on the network are out of reach');
  }
  const addressProblem = await resolvedAddressCheck(host, deps.lookup ?? defaultLookup);
  if (addressProblem) return fail(addressProblem);
  const token = host.auth === 'sealed-token' ? (deps.token ?? readLanHostToken)(host.id) : '';
  if (host.auth === 'sealed-token' && !token) return fail('this host needs a token and none is sealed for it');

  const path = host.kind === 'ollama' ? '/api/tags' : '/v1/models';
  try {
    const res = await fetchImpl(`${host.baseUrl}${path}`, {
      method: 'GET',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      redirect: 'manual', // a redirect could point off the local network; it is an error, not a hop
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status < 200 || res.status >= 300) return fail(`HTTP ${res.status} from ${path}`); // incl. an opaque redirect (0)
    const body = await res.json() as Record<string, unknown>;
    const models: string[] = [];
    const modelSizes: Record<string, number> = {};
    if (host.kind === 'ollama') {
      for (const m of Array.isArray(body?.models) ? body.models as Array<Record<string, unknown>> : []) {
        const name = String(m?.name ?? '').trim();
        if (!name) continue;
        models.push(name);
        const size = Number(m?.size);
        if (Number.isFinite(size) && size > 0) modelSizes[name] = size;
      }
    } else {
      for (const m of Array.isArray(body?.data) ? body.data as Array<Record<string, unknown>> : []) {
        const name = String(m?.id ?? '').trim();
        if (name) models.push(name);
      }
    }
    return finish({ reachable: true, models, modelSizes, latencyMs: Date.now() - started, error: null });
  } catch (error) {
    return fail(scrubToken(describeFetchError(error, timeoutMs), token));
  }
}

/** The last known status of every configured host (no network). Edge first. */
export function cachedLanHostStatuses(env: NodeJS.ProcessEnv = process.env): LanHostStatus[] {
  return loadLanHostRegistry(env).hosts.map((h) => statusCache.get(cacheKey(h)) ?? unprobedStatus(h));
}

/**
 * Statuses for placement. Big hosts whose probe is older than lanStatusTtlMs are re-probed first when
 * `refreshBig` (a deep task is about to be placed); the edge is never probed here, so a voice turn waits
 * on nothing.
 */
export async function currentLanHostStatuses(opts: { refreshBig?: boolean; deps?: LanProbeDeps; env?: NodeJS.ProcessEnv } = {}): Promise<LanHostStatus[]> {
  const env = opts.env ?? process.env;
  const ttl = lanStatusTtlMs(env);
  return Promise.all(loadLanHostRegistry(env).hosts.map(async (h) => {
    const cached = statusCache.get(cacheKey(h));
    const stale = !cached?.lastCheckedAt || Date.now() - Date.parse(cached.lastCheckedAt) >= ttl;
    if (h.role === 'big' && opts.refreshBig && stale) return probeLanHost(h, opts.deps);
    return cached ?? unprobedStatus(h);
  }));
}

/** Probe every configured host (edge included) in parallel. */
export async function verifyLanHosts(deps: LanProbeDeps = {}, env: NodeJS.ProcessEnv = process.env): Promise<LanHostStatus[]> {
  const statuses = await Promise.all(loadLanHostRegistry(env).hosts.map((h) => probeLanHost(h, deps)));
  logger.info('model-router-lan', 'LAN hosts verified', {
    hosts: statuses.map((s) => ({ id: s.id, role: s.role, reachable: s.reachable, models: s.models.length, latencyMs: s.latencyMs, error: s.error })),
  });
  return statuses;
}

/** A host failed mid-task: remember it as unreachable so the next placement re-probes instead of retrying blind. */
export function markLanHostUnreachable(host: LanHostConfig, error: string): void {
  const prior = statusCache.get(cacheKey(host)) ?? unprobedStatus(host);
  statusCache.set(cacheKey(host), { ...prior, checked: true, reachable: false, error, lastCheckedAt: new Date().toISOString() });
}

/** Tests only: forget every probe result and logged rejection. */
export function __resetLanHostStatus(): void {
  statusCache.clear();
  loggedRejections.clear();
}
