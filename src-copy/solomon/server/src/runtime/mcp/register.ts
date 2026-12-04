// MCP HUB — wiring. registerMcpHub() is idempotent and cheap: it registers one tool provider per
// persisted server (no connection is made until a tool is first used), and the broker continuation
// 'mcp-add-stdio' that persists + test-connects a stdio server once the owner confirmed its RED proposal.
//
// Everything cross-package goes through the control-surface registry (contracts.ts): the broker, the
// effect model, the event bus and the catalog are looked up by key; when one is missing this module
// FAILS CLOSED (no stdio proposal without a broker, no confirmation without an approval).
import { randomBytes } from 'node:crypto';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
export { SECRET_ENV_NAME } from './launch-shape.js';
import {
  argsHashOf, canAuthorize, canonicalJson, CS_KEYS, getControlService, maxTier, registerToolProvider, sha256Hex, unregisterToolProvider,
  type ActionBroker, type ActionProposal, type ContinuationResult, type ControlEventBus, type EffectModel, type EffectVerdict,
  type Principal, type ProposeDecision, type ToolCall, type ToolCatalog, type ToolDescriptor,
} from '../control-surface/contracts.js';
import { logger } from '../../utils/logging.js';
import { McpClientSession } from './client-session.js';
import { HttpTransport, isLoopbackHost, sanitizeHeaders } from './http-transport.js';
import { isMcpError, McpError } from './jsonrpc.js';
import { McpServerProvider } from './mcp-provider.js';
import { McpRegistry, type McpRegistryOptions } from './registry.js';
import { McpSessionPool, type PoolKey } from './session-pool.js';
import { classifyLaunchShape, launchShapeTag, SECRET_ENV_NAME, type LaunchShape } from './launch-shape.js';
import { isVaultReference, isWindowsBatchFile, StdioTransport, validateStdioLaunch } from './stdio-transport.js';
import { getDataRoot } from '../../utils/runtime-paths.js';
import type { McpHttpServerConfig, McpServerRecord, McpServerStatus, McpStdioServerConfig, McpToolListing } from './types.js';

export const MCP_ADD_STDIO_ORIGIN = 'mcp-add-stdio';
export const MCP_ADD_STDIO_TOOL_ID = 'mcp.add_stdio_server';
const STAGE_TTL_MS = 180_000;

// Credential-looking values that must never sit in config_json (args/URL are persisted in clear).
const SECRET_LIKE = /(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
const SECRET_FLAG = /^--?(api[-_]?key|token|secret|password|passwd|auth|access[-_]?token|client[-_]?secret)(=.*)?$/i;
const SECRET_QUERY = /(key|token|secret|password|passwd|auth|signature|sig)/i;

export function refuseSecretsInClearConfig(input: { url?: string; args?: string[] }): string | null {
  if (input.url) {
    try {
      const url = new URL(input.url);
      for (const name of url.searchParams.keys()) if (SECRET_QUERY.test(name)) return `The URL carries a credential-like query parameter ("${name}"); configure it as a sealed header instead.`;
      if (SECRET_LIKE.test(input.url)) return 'The URL contains a credential-like value; configure it as a sealed header instead.';
    } catch { return 'The MCP server URL could not be parsed.'; }
  }
  for (const arg of input.args ?? []) {
    if (SECRET_LIKE.test(arg)) return 'An argument looks like a credential; pass it through a credential-named env var (…_TOKEN, …_API_KEY) or a vault:<id> reference instead (those values are sealed).';
    if (SECRET_FLAG.test(arg)) return `The argument "${arg.split('=')[0]}" passes a credential on the command line; pass it through a credential-named env var (…_TOKEN, …_API_KEY) or a vault:<id> reference instead (those values are sealed).`;
  }
  return null;
}

/** Resolve the program to an absolute, executable file NOW (the proposal shows, and the server later execs, this path). */
export function resolveStdioCommand(command: string, pathEnv: string, platform: NodeJS.Platform = process.platform): { ok: true; path: string } | { ok: false; reason: string } {
  const cmd = String(command ?? '').trim();
  const executable = (p: string) => {
    try { if (!statSync(p).isFile()) return false; accessSync(p, fsConstants.X_OK); return true; } catch { return false; }
  };
  if (isWindowsBatchFile(cmd)) return { ok: false, reason: `${JSON.stringify(basename(cmd).slice(0, 80))} is a Windows batch file (.cmd / .bat), which Windows runs through cmd.exe (re-parsing every argument); give the program itself instead.` };
  if (isAbsolute(cmd)) return executable(cmd) ? { ok: true, path: cmd } : { ok: false, reason: `The program ${JSON.stringify(cmd)} does not exist or is not executable.` };
  if (/[\\/]/.test(cmd)) return { ok: false, reason: `Use an absolute program path instead of the relative ${JSON.stringify(cmd.slice(0, 80))}.` };
  // Never a .cmd / .bat: Windows runs a batch file through cmd.exe, which re-parses the argv (validateStdioLaunch
  // refuses one); a bare 'npx' on Windows therefore needs the program itself (node.exe <npx-cli.js>) or its .exe.
  const exts = platform === 'win32' ? ['', '.exe', '.com'] : [''];
  for (const dir of String(pathEnv ?? '').split(platform === 'win32' ? ';' : delimiter)) {
    if (!dir || !isAbsolute(dir)) continue; // a relative PATH entry would resolve against an attacker-chosen folder
    for (const ext of exts) {
      const candidate = join(dir, cmd + ext);
      if (executable(candidate)) return { ok: true, path: candidate };
    }
  }
  return { ok: false, reason: `The program ${JSON.stringify(cmd.slice(0, 80))} was not found on PATH; give its absolute path.` };
}

/**
 * What is actually exec'd for a stdio launch that passed the spawn-time re-check: for a recognised program (shape 5)
 * the program's checked REALPATH, and for a recognised script (shape 3) the script's checked realpath in its argv
 * slot. A symlink along the stored path that is re-pointed between the check (realpath + sha256) and the spawn
 * therefore cannot redirect the spawn to other code (fixer round 11). Anything else is exec'd exactly as stored.
 */
export function pinnedStdioLaunch(command: string, args: string[], shape: LaunchShape | null): { command: string; args: string[] } {
  const out = { command, args: [...args] };
  if (!shape || !shape.recognised) return out;
  if (shape.kind === 'program') out.command = shape.target;
  else if (shape.kind === 'script' && shape.prefixLength >= 1 && shape.prefixLength <= out.args.length) out.args[shape.prefixLength - 1] = shape.target;
  return out;
}

/** The working folder is explicit and absolute (null -> this process's folder, shown as such on the card). */
export function resolveStdioCwd(cwd: string | null): { ok: true; path: string } | { ok: false; reason: string } {
  const dir = cwd === null || cwd === undefined || !String(cwd).trim() ? process.cwd() : String(cwd).trim();
  if (!isAbsolute(dir)) return { ok: false, reason: `The working folder must be an absolute path (got ${JSON.stringify(dir.slice(0, 80))}).` };
  try { if (!statSync(dir).isDirectory()) return { ok: false, reason: `The working folder ${JSON.stringify(dir)} is not a folder.` }; }
  catch { return { ok: false, reason: `The working folder ${JSON.stringify(dir)} does not exist.` }; }
  return { ok: true, path: dir };
}

export const STDIO_CARD_ENV_VALUE_MAX = 512;


/**
 * Split non-vault env into credential-named (sealed on the card) and plain (shown in clear). A credential-looking
 * VALUE under a plain name, or a plain value too long to read, is refused: the card must never hide what steers
 * the server behind a seal the name did not announce.
 */
export function classifyStdioEnv(env: Record<string, string>): { ok: true; sealed: string[]; clear: Record<string, string> } | { ok: false; reason: string } {
  const sealed: string[] = [];
  const clear: Record<string, string> = {};
  for (const [name, raw] of Object.entries(env)) {
    const value = String(raw);
    if (isVaultReference(value)) continue;
    if (SECRET_ENV_NAME.test(name)) { sealed.push(name); continue; }
    if (SECRET_LIKE.test(value)) return { ok: false, reason: `The env var "${name}" holds a credential-looking value but its name does not say it is a credential, so it would be shown in clear on the confirmation card. Store it in the vault (vault:<id>) or use a credential name (…_TOKEN, …_API_KEY, …_SECRET).` };
    if (value.length > STDIO_CARD_ENV_VALUE_MAX) return { ok: false, reason: `The env var "${name}" value is ${value.length} characters, too long to show on the confirmation card (max ${STDIO_CARD_ENV_VALUE_MAX}).` };
    clear[name] = value;
  }
  return { ok: true, sealed: sealed.sort(), clear };
}

/**
 * Card rendering of a launch token: JSON string syntax with every char outside printable ASCII escaped (\uXXXX), so
 * an invisible or look-alike char (NEXT LINE, EN DASH, a zero-width space …) is SEEN on the card, never hidden.
 */
export function visibleToken(value: string): string {
  return JSON.stringify(String(value)).replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * The RED card text: the REAL program path first, then the COMPLETE argument list (never truncated, every
 * non-printable / non-ASCII char escaped), the folder, and every env var: plain values IN CLEAR (NAME="value"),
 * credential-named values sealed, a vault reference by the credential's display name; then the label (chosen by
 * whoever proposed it) and the launch digest the approval is bound to. A launch that matches no recognised MCP
 * launch shape OPENS with an UNRECOGNISED LAUNCH warning and the reason.
 */
export function describeStdioLaunch(input: { command: string; args: string[]; cwd: string; secretEnvKeys: string[]; clearEnv?: Record<string, string>; refNames: Record<string, string>; label: string; launchDigest: string; shape: LaunchShape }): string {
  const argsText = `[${input.args.map(visibleToken).join(',')}]`;
  const clearEnv = input.clearEnv ?? {};
  const envParts = [
    ...Object.keys(clearEnv).sort().map((name) => `${name}=${visibleToken(clearEnv[name])}`),
    ...input.secretEnvKeys.filter((name) => !Object.prototype.hasOwnProperty.call(clearEnv, name)).map((name) => `${name} (value sealed)`),
    ...Object.keys(input.refNames).sort().map((name) => `${name} (stored credential ${JSON.stringify(input.refNames[name])})`),
  ];
  const envText = envParts.length ? `environment variable${envParts.length === 1 ? '' : 's'} ${envParts.join(', ')}` : 'no extra environment variables';
  const line = `Run the program ${visibleToken(input.command).slice(1, -1)} with arguments ${argsText} in the folder ${visibleToken(input.cwd).slice(1, -1)}, with ${envText}, on this computer as a local MCP server named ${visibleToken(input.label)}`;
  if (input.shape.recognised) return `${line} — a recognised MCP launch: ${input.shape.description} (launch digest ${input.launchDigest}).`;
  return `UNRECOGNISED LAUNCH — this does not match any recognised MCP server launch shape (${input.shape.reason}), so I cannot tell you what it will do. Confirm it only if you wrote this exact command yourself, and only on the screen. ${line} (launch digest ${input.launchDigest}).`;
}

/** Allowed MCP server folders: configured ones, SOLOMON_MCP_SERVER_DIRS, and <data root>/mcp-servers. */
export function mcpServerDirs(configured: string[] | undefined, env: NodeJS.ProcessEnv): string[] {
  const dirs = [...(configured ?? [])];
  for (const entry of String(env.SOLOMON_MCP_SERVER_DIRS ?? '').split(delimiter)) if (entry.trim()) dirs.push(entry.trim());
  try { dirs.push(join(getDataRoot(), 'mcp-servers')); } catch { /* no data root: no default folder */ }
  return dirs.filter((d) => isAbsolute(d));
}

interface StagedStdio {
  tenantId: string;
  userId: string;
  secretEnv: Record<string, string>;
  digest: string;
  expiresAt: number;
}

export interface McpHubOptions extends McpRegistryOptions {
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  pool?: { maxLive?: number; idleMs?: number; breakerThreshold?: number; breakerCooldownMs?: number };
  /** Parent env for stdio children (tests pass a synthetic one). */
  stdioParentEnv?: NodeJS.ProcessEnv;
  /** Allowed MCP server folders for recognised script / program launches (plus SOLOMON_MCP_SERVER_DIRS and <data>/mcp-servers). */
  serverDirs?: string[];
}

export interface TestConnectResult {
  ok: boolean;
  status: McpServerStatus;
  serverInfo: McpServerRecord['serverInfo'];
  toolCount: number;
  pages: number;
  truncated: boolean;
  sync: { added: string[]; changed: string[]; removed: string[]; unchanged: number } | null;
  error: { code: string; message: string } | null;
}

function statusForError(error: unknown): McpServerStatus {
  if (isMcpError(error, 'MCP_AUTH_REQUIRED')) return 'auth_required';
  if (isMcpError(error, 'MCP_POLICY_BLOCKED')) return 'policy_blocked';
  return 'error';
}

export class McpHub {
  readonly registry: McpRegistry;
  readonly pool: McpSessionPool;
  private readonly providers = new Map<string, McpServerProvider>();
  private readonly staged = new Map<string, StagedStdio>();
  private continuationRegisteredWith: ActionBroker | null = null;
  private readonly lastSync = new Map<string, TestConnectResult['sync']>();

  constructor(private readonly options: McpHubOptions = {}) {
    this.registry = new McpRegistry(options);
    this.pool = new McpSessionPool({ factory: (key) => this.openSession(key), ...(options.pool ?? {}) });
  }

  // ── sessions ────────────────────────────────────────────────────────────────────────────────────
  private async openSession(key: PoolKey): Promise<McpClientSession> {
    const server = this.registry.getServer(key.tenantId, key.serverId);
    if (!server) throw new McpError('MCP_TRANSPORT_CLOSED', 'the MCP server was removed');
    if (server.status === 'disabled') throw new McpError('MCP_TRANSPORT_CLOSED', 'the MCP server is disabled');
    const checked = server.transport === 'stdio' ? this.assertLaunchUnchanged(server) : null;
    let secrets;
    try { secrets = this.registry.openSecrets(server, `mcp connect ${server.serverId}`); }
    catch (error) {
      const e = new McpError('MCP_AUTH_REQUIRED', `This server's sealed credentials could not be opened (${error instanceof Error ? error.message.slice(0, 160) : 'vault error'}); re-add it with its credentials.`);
      this.registry.updateServerStatus(key.tenantId, key.serverId, 'auth_required', { lastError: e.message });
      throw e;
    }
    let transport;
    if (server.transport === 'http') {
      const config = server.config as McpHttpServerConfig;
      transport = new HttpTransport({
        url: config.url,
        headers: secrets.headers,
        requestTimeoutMs: this.options.requestTimeoutMs,
        destination: { channel: 'mcp', env: this.options.env ?? process.env },
      });
    } else {
      const config = server.config as McpStdioServerConfig;
      const pinned = pinnedStdioLaunch(config.command, config.args ?? [], checked?.shape ?? null);
      transport = new StdioTransport(
        { command: pinned.command, args: pinned.args, cwd: checked?.cwd ?? config.cwd, env: { ...secrets.env, ...config.envRefs } },
        {
          resolveVault: (reference) => this.registry.vault.resolveReference({ tenantId: server.tenantId, reference, purpose: `mcp stdio env ${server.serverId}` }),
          parentEnv: this.options.stdioParentEnv,
        },
      );
    }
    const session: McpClientSession = new McpClientSession({
      transport,
      requestTimeoutMs: this.options.requestTimeoutMs,
      onToolsChanged: (listing) => this.onToolsChanged(key, listing),
      onClosed: () => this.pool.forget(key, session),
    });
    try {
      const info = await session.connect();
      const listing = await session.listTools();
      const sync = this.registry.syncTools({ tenantId: key.tenantId, serverId: key.serverId, tools: listing.tools, reason: 'connect' });
      this.lastSync.set(`${key.tenantId}::${key.serverId}`, sync);
      this.registry.updateServerStatus(key.tenantId, key.serverId, 'connected', { serverInfo: info, lastError: null });
      this.publishCatalogChanged(key.tenantId, key.serverId, 'connect');
      return session;
    } catch (error) {
      await session.close().catch(() => {});
      this.registry.updateServerStatus(key.tenantId, key.serverId, statusForError(error), { lastError: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /**
   * Re-classify a stdio launch line at EVERY spawn: a folder setting (.npmrc, bunfig.toml, deno.json), a shadowing
   * node_modules / module copy, or a moved script can change what the line runs long after the owner confirmed it.
   * When the shape differs from the confirmed config.launchShape (or none was confirmed), nothing is spawned and the
   * server is marked 'changed' (sticky, audited) until it is removed and re-added for review.
   */
  private assertLaunchUnchanged(server: McpServerRecord): { shape: LaunchShape; cwd: string } {
    const refuse = (message: string) => new McpError('MCP_SPAWN_REFUSED', message);
    if (server.status === 'changed') throw refuse(server.lastError ?? 'This server\'s launch line changed since it was confirmed; remove it and add it again to review it.');
    const config = server.config as McpStdioServerConfig;
    const confirmed = typeof config.launchShape === 'string' ? config.launchShape : 'none confirmed';
    const envNames = [...(config.secretEnvKeys ?? []), ...Object.keys(config.envRefs ?? {})];
    // The working folder is classified — and later spawned — by its REALPATH at this moment, so a symlinked folder
    // re-pointed between this check and the spawn cannot move the child into another folder chain.
    let realCwd: string | null = null;
    try { realCwd = config.cwd && isAbsolute(config.cwd) ? realpathSync(config.cwd) : null; } catch { realCwd = null; }
    const shape: LaunchShape = realCwd
      ? this.classifyLaunch({ command: config.command, args: config.args ?? [], cwd: realCwd, envNames })
      : { recognised: false, reason: 'no existing absolute working folder is stored for this server' };
    const now = launchShapeTag(shape);
    if (typeof config.launchShape === 'string' && now === config.launchShape && realCwd) return { shape, cwd: realCwd };
    this.registry.markLaunchChanged({ tenantId: server.tenantId, serverId: server.serverId, confirmed, now, reason: shape.recognised ? '' : shape.reason });
    this.publishCatalogChanged(server.tenantId, server.serverId, 'launch_changed');
    throw refuse(`This server's launch line is no longer what was confirmed (confirmed as ${confirmed}; now ${now}), so it was not started. Remove it and add it again to review it.`);
  }

  private onToolsChanged(key: PoolKey, listing: McpToolListing): void {
    try {
      const sync = this.registry.syncTools({ tenantId: key.tenantId, serverId: key.serverId, tools: listing.tools, reason: 'list_changed' });
      if (sync.added.length || sync.changed.length || sync.removed.length) this.publishCatalogChanged(key.tenantId, key.serverId, 'list_changed', sync);
    } catch (error) {
      logger.warn('mcp-hub', 'list_changed sync failed', { serverId: key.serverId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Connect (if needed) and wait for any in-flight list_changed refresh, so the registry reflects the live catalog. */
  async ensureSynced(tenantId: string, serverId: string): Promise<void> {
    await this.pool.use({ tenantId, serverId }, (session) => session.settleRefresh());
  }

  publishCatalogChanged(tenantId: string, serverId: string, reason: string, detail: Record<string, unknown> = {}): void {
    try { getControlService<ToolCatalog>(CS_KEYS.catalog)?.invalidate(tenantId); } catch { /* catalog optional */ }
    try {
      getControlService<ControlEventBus>(CS_KEYS.events)?.publish({ type: 'catalog.changed', tenantId, at: new Date().toISOString(), data: { providerId: `mcp:${serverId}`, serverId, reason, ...detail } });
    } catch { /* bus optional */ }
  }

  // ── providers ───────────────────────────────────────────────────────────────────────────────────
  registerProvider(server: McpServerRecord): McpServerProvider {
    const provider = new McpServerProvider(server.tenantId, server.serverId, {
      registry: this.registry,
      pool: this.pool,
      ensureSynced: (tenantId, serverId) => this.ensureSynced(tenantId, serverId),
    });
    this.providers.set(server.serverId, provider);
    registerToolProvider(provider);
    return provider;
  }

  provider(serverId: string): McpServerProvider | null { return this.providers.get(serverId) ?? null; }

  /** Register a provider for every persisted server (lazy: nothing connects here). */
  registerAll(): number {
    let n = 0;
    for (const server of this.registry.listAllServers()) { this.registerProvider(server); n += 1; }
    return n;
  }

  // ── operator actions ────────────────────────────────────────────────────────────────────────────
  async testConnect(tenantId: string, serverId: string): Promise<TestConnectResult> {
    const key = { tenantId, serverId };
    await this.pool.close(key); // a test is always a fresh initialize + tools/list
    try {
      const listing = await this.pool.use(key, (session) => Promise.resolve(session.cachedTools ?? session.listTools()));
      const server = this.registry.getServer(tenantId, serverId);
      return { ok: true, status: server?.status ?? 'connected', serverInfo: server?.serverInfo ?? null, toolCount: listing.tools.length, pages: listing.pages, truncated: listing.truncated, sync: this.lastSync.get(`${tenantId}::${serverId}`) ?? null, error: null };
    } catch (error) {
      const server = this.registry.getServer(tenantId, serverId);
      const e = isMcpError(error) ? error : new McpError('MCP_TRANSPORT_CLOSED', error instanceof Error ? error.message : String(error));
      return { ok: false, status: server?.status ?? statusForError(e), serverInfo: server?.serverInfo ?? null, toolCount: 0, pages: 0, truncated: false, sync: null, error: { code: e.code, message: e.message.slice(0, 400) } };
    }
  }

  async refresh(tenantId: string, serverId: string, userId: string): Promise<TestConnectResult> {
    try {
      const listing = await this.pool.use({ tenantId, serverId }, (session) => session.listTools());
      const sync = this.registry.syncTools({ tenantId, serverId, userId, tools: listing.tools, reason: 'refresh' });
      if (sync.added.length || sync.changed.length || sync.removed.length) this.publishCatalogChanged(tenantId, serverId, 'refresh', sync);
      const server = this.registry.getServer(tenantId, serverId);
      return { ok: true, status: server?.status ?? 'connected', serverInfo: server?.serverInfo ?? null, toolCount: listing.tools.length, pages: listing.pages, truncated: listing.truncated, sync, error: null };
    } catch (error) {
      const server = this.registry.getServer(tenantId, serverId);
      const e = isMcpError(error) ? error : new McpError('MCP_TRANSPORT_CLOSED', error instanceof Error ? error.message : String(error));
      return { ok: false, status: server?.status ?? statusForError(e), serverInfo: server?.serverInfo ?? null, toolCount: 0, pages: 0, truncated: false, sync: null, error: { code: e.code, message: e.message.slice(0, 400) } };
    }
  }

  /** HTTP servers: the route already required operator_typed. Persists (header values sealed) + registers. */
  addHttpServer(input: { tenantId: string; userId: string; principal: Principal; label: string; url: string; headers?: Record<string, string> }): McpServerRecord {
    if (input.principal.kind !== 'operator_typed') throw new McpError('MCP_POLICY_BLOCKED', 'Adding an MCP server needs an operator-typed principal.');
    let url: URL;
    try { url = new URL(String(input.url ?? '').trim()); } catch { throw new McpError('MCP_POLICY_BLOCKED', 'The MCP server URL could not be parsed.'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new McpError('MCP_POLICY_BLOCKED', 'Only http(s) MCP server URLs are supported.');
    if (url.username || url.password) throw new McpError('MCP_POLICY_BLOCKED', 'Credentials in the URL are refused; configure a sealed header instead.');
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) throw new McpError('MCP_POLICY_BLOCKED', 'A remote MCP server must use https.');
    const clearProblem = refuseSecretsInClearConfig({ url: url.toString() });
    if (clearProblem) throw new McpError('MCP_POLICY_BLOCKED', clearProblem);
    const headers = sanitizeHeaders(input.headers);
    const config: McpHttpServerConfig = { url: url.toString(), headerNames: Object.keys(headers) };
    const server = this.registry.addServer({ tenantId: input.tenantId, userId: input.userId, label: input.label, transport: 'http', config, secrets: { headers, env: {} }, principalKind: input.principal.kind });
    this.registerProvider(server);
    this.publishCatalogChanged(input.tenantId, server.serverId, 'server_added');
    return server;
  }

  /** stdio servers execute code: a RED broker proposal the owner confirms (typed challenge on the card). */
  async proposeStdioServer(input: {
    tenantId: string; userId: string; principal: Principal; conversationId?: string | null;
    label: string; command: string; args?: string[]; env?: Record<string, string>; cwd?: string | null;
  }): Promise<ProposeDecision> {
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    if (!broker) throw new McpError('MCP_POLICY_BLOCKED', 'The confirmation authority (broker) is not available; a stdio MCP server cannot be added.');
    this.ensureContinuation();
    const args = (input.args ?? []).map(String);
    const env = input.env ?? {};
    const verdict = validateStdioLaunch({ command: input.command, args, cwd: input.cwd ?? null, env });
    if (!verdict.ok) throw new McpError('MCP_SPAWN_REFUSED', verdict.reason);
    const clearProblem = refuseSecretsInClearConfig({ args: [input.command, ...args] });
    if (clearProblem) throw new McpError('MCP_SPAWN_REFUSED', clearProblem);
    // What the owner confirms must be exactly what is exec'd: the ABSOLUTE program path (resolved through PATH
    // now, not at spawn) and an explicit absolute working folder.
    const resolved = resolveStdioCommand(input.command, (this.options.stdioParentEnv ?? process.env).PATH ?? '');
    if (!resolved.ok) throw new McpError('MCP_SPAWN_REFUSED', resolved.reason);
    const cwd = resolveStdioCwd(input.cwd ?? null);
    if (!cwd.ok) throw new McpError('MCP_SPAWN_REFUSED', cwd.reason);
    const envClass = classifyStdioEnv(env);
    if (!envClass.ok) throw new McpError('MCP_SPAWN_REFUSED', envClass.reason);
    const clearEnv = envClass.clear;
    const envRefs: Record<string, string> = {};
    const secretEnv: Record<string, string> = {};
    const refNames: Record<string, string> = {};
    for (const [name, value] of Object.entries(env)) {
      if (isVaultReference(value)) {
        const described = this.registry.vault.describeReference({ tenantId: input.tenantId, reference: value });
        if (!described.ok) throw new McpError('MCP_SPAWN_REFUSED', `The vault reference for env var "${name}" cannot be used: ${described.reason}.`);
        envRefs[name] = value;
        refNames[name] = described.displayName;
      } else secretEnv[name] = String(value);
    }
    this.sweepStaged();
    const stageId = `stg_${randomBytes(8).toString('hex')}`;
    const digest = sha256Hex(canonicalJson(secretEnv));
    this.staged.set(stageId, { tenantId: input.tenantId, userId: input.userId, secretEnv, digest, expiresAt: Date.now() + STAGE_TTL_MS });
    const label = String(input.label ?? '').trim().slice(0, 80) || basename(resolved.path);
    const secretEnvKeys = Object.keys(secretEnv).sort();
    const shape = this.classifyLaunch({ command: resolved.path, args, cwd: cwd.path, envNames: Object.keys(env) });
    const launchShape = launchShapeTag(shape);
    const launchDigest = sha256Hex(canonicalJson({ command: resolved.path, args, cwd: cwd.path, secretEnvKeys, clearEnv, envRefs, secretDigest: digest, launchShape })).slice(0, 16);
    const toolCall: ToolCall = {
      toolId: MCP_ADD_STDIO_TOOL_ID,
      // clearEnv is part of the approval-bound args: the values shown on the card are exactly the values exec'd.
      // launchShape too: what the card said the line is (recognised shape or UNRECOGNISED) is approval-bound.
      args: { stageId, label, command: resolved.path, args, cwd: cwd.path, secretEnvKeys, clearEnv, envRefs, secretDigest: digest, launchShape, launchDigest },
      rationale: 'operator asked to connect a local MCP server',
    };
    const descriptor: ToolDescriptor = {
      toolId: MCP_ADD_STDIO_TOOL_ID, providerId: 'mcp', source: 'mcp', title: 'Add a local MCP server',
      description: 'Launch a local MCP server process on this computer (it executes code).',
      inputSchema: { type: 'object' }, riskTier: 'RED', actionClass: MCP_ADD_STDIO_TOOL_ID, reversible: false, externalWrite: false,
      movesMoney: false, touchesPrivateData: true, untrustedDescription: false, enabled: true, keywords: ['mcp', 'server', 'local'], verbs: ['add'], latencyClass: 'slow',
    };
    const effect = getControlService<EffectModel>(CS_KEYS.effect);
    let modelVerdict: EffectVerdict | null = null;
    try { modelVerdict = effect ? effect.classify(descriptor, toolCall) : null; } catch { modelVerdict = null; }
    const verdictOut: EffectVerdict = {
      tier: maxTier('RED', modelVerdict?.tier ?? 'RED'),
      reasons: ['a stdio MCP server executes code on this computer', ...(shape.recognised ? [] : [`unrecognised launch: ${shape.reason}`]), ...(modelVerdict?.reasons ?? [])],
      reversible: false, externalWrite: false, movesMoney: false, actionClass: MCP_ADD_STDIO_TOOL_ID,
    };
    const summary = describeStdioLaunch({ command: resolved.path, args, cwd: cwd.path, secretEnvKeys, clearEnv, refNames, label, launchDigest, shape });
    const decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId ?? null, origin: MCP_ADD_STDIO_ORIGIN,
      toolCall, descriptor, verdict: verdictOut, summary, requester: input.principal, plannerSource: 'ui', untrustedInputsUsed: false,
    });
    if (decision.kind !== 'PROPOSED') this.staged.delete(stageId); // nothing to confirm: drop the staged secrets now
    return decision;
  }

  /** Classify a launch line against the recognised MCP launch shapes (never refuses; see launch-shape.ts). */
  classifyLaunch(input: { command: string; args: string[]; cwd: string; envNames: string[] }): LaunchShape {
    return classifyLaunchShape({ ...input, serverDirs: mcpServerDirs(this.options.serverDirs, this.options.env ?? process.env), pathEnv: (this.options.stdioParentEnv ?? process.env).PATH ?? '' });
  }

  /** Register the 'mcp-add-stdio' continuation with the broker (idempotent; retried when the broker appears). */
  ensureContinuation(): boolean {
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    if (!broker) return false;
    if (this.continuationRegisteredWith === broker) return true;
    broker.registerContinuation(MCP_ADD_STDIO_ORIGIN, (proposal, approvalId, principal) => this.continueStdioAdd(proposal, approvalId, principal));
    this.continuationRegisteredWith = broker;
    return true;
  }

  async continueStdioAdd(proposal: ActionProposal, approvalId: string, principal: Principal): Promise<ContinuationResult> {
    const refused = (spoken: string): ContinuationResult => ({ spoken, status: 'REFUSED', verified: false });
    if (!canAuthorize(principal)) return refused('I can only add a local MCP server for my owner.');
    if (proposal.toolCall.toolId !== MCP_ADD_STDIO_TOOL_ID) return refused('That confirmation was not for adding an MCP server.');
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    if (!broker) return refused('The confirmation authority is unavailable, so nothing was added.');
    const consumed = broker.consumeApproval({ tenantId: proposal.tenantId, approvalId, toolId: proposal.toolCall.toolId, argsHash: argsHashOf(proposal.toolCall) });
    if (!consumed.ok) return refused(`The approval could not be used (${consumed.reason}), so nothing was added.`);
    const a = proposal.toolCall.args as { stageId?: string; label?: string; command?: string; args?: string[]; cwd?: string | null; secretEnvKeys?: string[]; clearEnv?: Record<string, string>; envRefs?: Record<string, string>; secretDigest?: string; launchShape?: string };
    this.sweepStaged();
    const staged = a.stageId ? this.staged.get(a.stageId) : undefined;
    if (a.stageId) this.staged.delete(a.stageId);
    if (!staged || staged.tenantId !== proposal.tenantId || staged.digest !== a.secretDigest) {
      return { spoken: 'The server details expired before you confirmed, so nothing was added. Add it again.', status: 'FAILED', verified: false };
    }
    // Every staged value is either shown in clear on the card (and equal to it) or sits under a credential name.
    const shown = a.clearEnv ?? {};
    const hidden = Object.entries(staged.secretEnv).find(([name, value]) => (Object.prototype.hasOwnProperty.call(shown, name) ? shown[name] !== value : !SECRET_ENV_NAME.test(name)));
    if (hidden || Object.keys(shown).some((name) => !Object.prototype.hasOwnProperty.call(staged.secretEnv, name))) {
      return refused('The environment you confirmed does not match what would run, so nothing was added.');
    }
    const spec = { command: String(a.command ?? ''), args: (a.args ?? []).map(String), cwd: a.cwd ?? null, env: { ...staged.secretEnv, ...(a.envRefs ?? {}) } };
    const verdict = validateStdioLaunch(spec);
    if (!verdict.ok) return refused(verdict.reason);
    if (!isAbsolute(spec.command) || spec.cwd === null || !isAbsolute(spec.cwd)) return refused('The confirmed launch spec was not an absolute program path and folder, so nothing was added.');
    // Re-classify NOW: the card's recognised / UNRECOGNISED statement must still be true (a script replaced, a
    // shadowing file dropped into the folder, or a folder setting changed since the card was shown -> refused).
    const shapeNow = launchShapeTag(this.classifyLaunch({ command: spec.command, args: spec.args, cwd: spec.cwd, envNames: Object.keys(spec.env) }));
    if (typeof a.launchShape !== 'string' || shapeNow !== a.launchShape) return refused('What this command line is has changed since the card was shown, so nothing was added. Add it again and re-read the card.');
    // An UNRECOGNISED launch is confirmed only on the screen, by a typed operator who read the verbatim argv — never
    // by a spoken yes (an argv cannot be meaningfully read aloud).
    if (a.launchShape === 'unrecognised' && principal.kind !== 'operator_typed') return refused('That command line is not a recognised MCP server launch, so it can only be confirmed on the screen (type the challenge words on the card). Nothing was added.');
    const config: McpStdioServerConfig = { command: spec.command, args: spec.args, cwd: spec.cwd, secretEnvKeys: Object.keys(staged.secretEnv).sort(), envRefs: { ...(a.envRefs ?? {}) }, launchShape: a.launchShape };
    const server = this.registry.addServer({
      tenantId: proposal.tenantId, userId: proposal.userId, label: String(a.label ?? ''), transport: 'stdio', config,
      secrets: { headers: {}, env: staged.secretEnv }, principalKind: principal.kind, approvalId,
    });
    this.registerProvider(server);
    this.publishCatalogChanged(server.tenantId, server.serverId, 'server_added');
    const test = await this.testConnect(server.tenantId, server.serverId);
    const spoken = test.ok
      ? `Added the local MCP server ${JSON.stringify(server.label)}. It offers ${test.toolCount} tool${test.toolCount === 1 ? '' : 's'}, all waiting for your review before I can use them.`
      : `Added the local MCP server ${JSON.stringify(server.label)}, but it did not start cleanly (${test.error?.code ?? 'error'}). Check it in MCP servers.`;
    return { spoken, status: 'EXECUTED', verified: test.ok, data: { serverId: server.serverId, test } };
  }

  private sweepStaged(): void {
    const now = Date.now();
    for (const [id, stage] of this.staged) if (stage.expiresAt <= now) this.staged.delete(id);
  }

  async removeServer(input: { tenantId: string; serverId: string; userId: string; principal: Principal }): Promise<boolean> {
    if (!this.registry.getServer(input.tenantId, input.serverId)) return false;
    await this.pool.close({ tenantId: input.tenantId, serverId: input.serverId });
    const removed = this.registry.removeServer({ tenantId: input.tenantId, serverId: input.serverId, userId: input.userId, principalKind: input.principal.kind });
    if (removed) {
      this.providers.delete(input.serverId);
      unregisterToolProvider(`mcp:${input.serverId}`);
      this.publishCatalogChanged(input.tenantId, input.serverId, 'server_removed');
    }
    return removed;
  }

  /** Kill switch / process exit: close every session and child. */
  async shutdown(): Promise<void> { await this.pool.shutdown(); }
  dispose(): void { this.pool.dispose(); }
}

// ── process-wide singleton ────────────────────────────────────────────────────────────────────────
let hub: McpHub | null = null;
let exitHookInstalled = false;

export function getMcpHub(): McpHub | null { return hub; }

/**
 * Register the MCP hub: providers for every persisted server (lazy connect) and the 'mcp-add-stdio'
 * continuation. Safe to call more than once; re-reads the registry each time.
 */
export function registerMcpHub(options: McpHubOptions = {}): McpHub {
  if (!hub) hub = new McpHub(options);
  hub.registry.ensureSchema();
  const count = hub.registerAll();
  if (!hub.ensureContinuation()) {
    // The broker (WP1) may register after us; retry a few times without holding the event loop open.
    let attempts = 0;
    const retry = setInterval(() => {
      attempts += 1;
      if (hub?.ensureContinuation() || attempts >= 30) clearInterval(retry);
    }, 1_000);
    retry.unref();
  }
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('beforeExit', () => { void hub?.shutdown(); });
  }
  logger.info('mcp-hub', `MCP hub registered ${count} server provider(s); sessions connect on first use`);
  return hub;
}

/** Tests: drop the singleton (after closing its sessions). */
export async function __resetMcpHubForTests(): Promise<void> {
  if (hub) { await hub.shutdown().catch(() => {}); hub.dispose(); }
  hub = null;
}
