// GHOST-CONTROL MCP CLIENT — Solomon's client for an EXTERNAL native-macOS control server
// that speaks MCP over stdio (the ghostwright/ghost-os pattern: a Swift binary exposing the
// accessibility tree + a set of action tools). This is the stdio counterpart to
// generic-mcp-connector.ts (HTTP) and a persistent-session sibling of dimos-mcp-client.ts
// (which is one-shot because its catalog is static).
//
// AUTHORITY BOUNDARY. `initialize` + `tools/list` are LIVE observation — Solomon really discovers
// what the Mac control server can do. Crucially, ghost-os mixes SAFE perception tools (inspect the
// accessibility tree, capture a screen) with COMMITTING action tools (press a button, run a recipe).
// This client NEVER decides on its own that an action tool is safe to fire: `classifyGhostTool`
// sorts every tool, and only READ/benign tools are ever invoked outside the governed device-action
// executor. Every committing tool must travel the propose -> confirm -> execute path via
// ghost-control-actuator.ts, so it stops at the before/after evidence square for an explicit yes.
//
// FAIL CLOSED: a tool this client cannot confidently classify as read-only is treated as COMMITTING.
// It also refuses to even map a tool whose name/description implies a prohibited act (password entry,
// payment, CAPTCHA, OAuth) — those are the operator's to perform, never Solomon's.
//
// The external binary is NOT bundled. It is resolved from SOLOMON_GHOST_MCP_CMD (a JSON array like
// ["/opt/homebrew/bin/ghost","serve"] or a bare path); absent that, ghost control is simply
// UNAVAILABLE and every surface degrades honestly rather than pretending. The live drive of a real
// Mac additionally needs macOS TCC grants (Accessibility, Input Monitoring) only the operator can give.
//
// BINARY PIN (WP3). SOLOMON_GHOST_SHA256 pins the sha256 of the resolved launch binary. A mismatch
// refuses to start the session ('binary_pin_mismatch'); no pin is reported honestly as 'unpinned'.
// Server-initiated notifications (and any unmatched message) are no longer silently dropped: they are
// kept in a bounded ring (recentNotifications()) and logged when SOLOMON_GHOST_DEBUG=1.

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants as fsConstants, readFileSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve as resolvePath } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { DeviceStepKind } from './device-action-governance.js';
import { logger } from '../utils/logging.js';

type GhostChild = ChildProcessByStdio<Writable, Readable, null>;

export type GhostToolRole = 'READ' | 'COMMIT' | 'PROHIBITED';

export interface GhostControlTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  /** How this tool is governed. READ runs live; COMMIT goes through propose->confirm->execute; PROHIBITED is never mapped. */
  role: GhostToolRole;
  /** The device-action step kind this tool actuates as, when driven through the governed executor. */
  stepKind: DeviceStepKind;
}

// Verbs that MUTATE the machine — anything carrying one is COMMITTING, full stop. Checked first and
// against the tool NAME (a `ghost_<verb>` server encodes intent in the verb), so a stray "find"/"open"
// in a prose description can never downgrade a real action to read-only. This is the fail-closed core:
// when in doubt, it commits.
const MUTATING_VERBS = new Set([
  'click', 'type', 'press', 'hotkey', 'key', 'drag', 'drop', 'long', 'run', 'exec', 'execute', 'save',
  'delete', 'remove', 'trash', 'learn', 'record', 'submit', 'send', 'post', 'publish', 'purchase', 'pay',
  'transfer', 'confirm', 'approve', 'move', 'resize', 'close', 'minimize', 'maximize', 'write', 'paste',
  'set', 'insert', 'window', 'quit', 'kill', 'launch', 'install', 'uninstall',
]);
// Verbs that only OBSERVE or reversibly reframe — read-only. Nothing here changes durable state.
const READONLY_VERBS = new Set([
  'context', 'state', 'find', 'read', 'inspect', 'element', 'at', 'screenshot', 'scroll', 'hover',
  'recipes', 'parse', 'screen', 'ground', 'annotate', 'status', 'get', 'list', 'wait', 'focus',
  'observe', 'describe', 'probe', 'query', 'show', 'view', 'diagnose', 'recall', 'snapshot',
]);
// Acts a human must do themselves — refuse to MAP at all (fail closed on the crux, not just gate it).
const PROHIBITED_RX = /\b(password|passcode|payment|credit[_-]?card|card[_-]?number|captcha|oauth|create[_-]?account|accept[_-]?terms)\b/i;
/** The same prohibited-act test, for another control server's classifier (Peekaboo) to share. */
export const PROHIBITED_TOOL_RX = PROHIBITED_RX;

const verbTokens = (name: string): string[] =>
  name.toLowerCase().replace(/^ghost[_-]?/, '').split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Classify one ghost-os tool into how Solomon may use it. The read/commit split is decided from the
 * tool NAME's verbs (reliable for a `ghost_<verb>` server) with a MUTATING verb winning over any
 * read-only verb — so `ghost_drag` and `ghost_window` (which move/close things) are COMMITTING even
 * though their prose says "find" or "open". A name with no recognised verb is COMMITTING (fail closed).
 * PROHIBITED is detected across name+description so a password/payment tool is refused regardless.
 */
export function classifyGhostTool(name: string, description = ''): { role: GhostToolRole; stepKind: DeviceStepKind } {
  const text = `${name} ${description}`.toLowerCase();
  if (PROHIBITED_RX.test(text)) {
    const kind: DeviceStepKind = /password|passcode/.test(text) ? 'enter_password'
      : /payment|card/.test(text) ? 'enter_payment_card'
      : /captcha/.test(text) ? 'solve_captcha'
      : /oauth/.test(text) ? 'grant_oauth'
      : /account/.test(text) ? 'create_account' : 'accept_terms';
    return { role: 'PROHIBITED', stepKind: kind };
  }
  const tokens = verbTokens(name);
  const mutating = tokens.find((t) => MUTATING_VERBS.has(t));
  if (mutating) {
    const kind: DeviceStepKind = ['send', 'post', 'publish'].includes(mutating) ? 'send'
      : ['submit', 'save', 'run', 'exec', 'execute'].includes(mutating) ? 'submit'
      : ['delete', 'remove', 'trash', 'close', 'kill', 'quit', 'uninstall'].includes(mutating) ? 'delete'
      : 'click';
    return { role: 'COMMIT', stepKind: kind };
  }
  if (tokens.some((t) => READONLY_VERBS.has(t))) {
    const kind: DeviceStepKind = tokens.includes('scroll') ? 'scroll'
      : tokens.includes('hover') ? 'hover'
      : tokens.includes('focus') ? 'focus' : 'read';
    return { role: 'READ', stepKind: kind };
  }
  // No recognised verb at all — treat as committing rather than assume it is safe to fire.
  return { role: 'COMMIT', stepKind: 'click' };
}

/** Resolve the external ghost-os launch command. Returns null when it is not configured. */
export function resolveGhostControlCommand(): { command: string; args: string[] } | null {
  const raw = String(process.env.SOLOMON_GHOST_MCP_CMD ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('[')) {
    try {
      const parts = (JSON.parse(raw) as unknown[]).map((p) => String(p));
      if (!parts.length || !parts[0]) return null;
      return { command: parts[0], args: parts.slice(1) };
    } catch { return null; }
  }
  const [command, ...args] = raw.split(/\s+/);
  return command ? { command, args } : null;
}

interface PendingRequest { resolve(value: { result?: unknown; error?: unknown }): void }

export type GhostPinStateKind = 'unpinned' | 'pinned' | 'mismatch' | 'unreadable';
export interface GhostPinState { state: GhostPinStateKind; detail: string; binary: string | null; sha256?: string }

/** The absolute executable a launch command names (a PATH lookup for a bare name), or null when absent. */
export function resolveExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (command.includes('/')) return isAbsolute(command) ? command : resolvePath(command);
  for (const dir of String(env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, command);
    try { accessSync(candidate, fsConstants.X_OK); if (statSync(candidate).isFile()) return candidate; } catch { /* keep looking */ }
  }
  return null;
}

const pinCache = new Map<string, string>();
function fileSha256(path: string): string {
  const st = statSync(path);
  const key = `${path}\u0000${st.size}\u0000${st.mtimeMs}`;
  const hit = pinCache.get(key);
  if (hit) return hit;
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  pinCache.set(key, digest);
  return digest;
}

/**
 * Check the launch binary against SOLOMON_GHOST_SHA256. 'unpinned' when no pin is configured (the
 * status reports it honestly); 'mismatch' refuses the session; 'unreadable' (pin set but the binary
 * cannot be resolved or read) also refuses — a pin that cannot be checked is not a pass.
 */
export function checkGhostBinaryPin(
  launch: { command: string; args: string[] } | null = resolveGhostControlCommand(),
  env: NodeJS.ProcessEnv = process.env,
  pinEnv = 'SOLOMON_GHOST_SHA256',
): GhostPinState {
  const pin = String(env[pinEnv] ?? '').trim().toLowerCase();
  const binary = launch ? resolveExecutable(launch.command, env) : null;
  if (!pin) return { state: 'unpinned', detail: 'unpinned', binary };
  if (!/^[0-9a-f]{64}$/.test(pin)) return { state: 'unreadable', detail: 'binary_pin_malformed', binary };
  if (!binary) return { state: 'unreadable', detail: 'binary_pin_unverifiable: launch binary not found', binary };
  let digest: string;
  try { digest = fileSha256(binary); } catch { return { state: 'unreadable', detail: 'binary_pin_unverifiable: launch binary unreadable', binary }; }
  return digest === pin
    ? { state: 'pinned', detail: 'pinned', binary, sha256: digest }
    : { state: 'mismatch', detail: 'binary_pin_mismatch', binary, sha256: digest };
}

/** How a session classifies and pins the server it launches (ghost-os by default; Peekaboo passes its own). */
export interface GhostSessionOptions {
  /** Governance role of each advertised tool (default classifyGhostTool). */
  classify?: (name: string, description: string) => { role: GhostToolRole; stepKind: DeviceStepKind };
  /** The env var holding the launch binary's sha256 pin (default SOLOMON_GHOST_SHA256). */
  pinEnv?: string;
  /** clientInfo.name sent in the MCP handshake. */
  clientName?: string;
}

/**
 * A persistent line-delimited JSON-RPC session over an external MCP server's stdio. Unlike the
 * one-shot DimOS conversation, a device-action run issues several tools/call over one live process
 * (inspect -> capture -> press), so the child stays up for the run and is closed at the end.
 */
export class GhostControlSession {
  private child: GhostChild | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private initialized = false;
  private readonly notifications: Array<{ method: string; at: string }> = [];
  private lastErrorCode: string | null = null;

  constructor(private readonly launch = resolveGhostControlCommand(), private readonly sessionOpts: GhostSessionOptions = {}) {}

  get available(): boolean { return this.launch != null; }
  /** Why the last start() failed ('binary_pin_mismatch', 'GHOST_MCP_HANDSHAKE_FAILED', …), or null. */
  get lastError(): string | null { return this.lastErrorCode; }
  /** Server notifications and unmatched messages seen on this session (bounded; never silently dropped). */
  recentNotifications(): Array<{ method: string; at: string }> { return this.notifications.slice(); }
  /** The pin state of this session's launch binary. */
  pinState(): GhostPinState { return checkGhostBinaryPin(this.launch, process.env, this.sessionOpts.pinEnv); }

  private noteUnmatched(method: string): void {
    this.notifications.push({ method, at: new Date().toISOString() });
    if (this.notifications.length > 50) this.notifications.shift();
    if (String(process.env.SOLOMON_GHOST_DEBUG ?? '') === '1') logger.info('ghost-control', `ghost-os message not tied to a request: ${method}`);
  }

  private send(method: string, params?: Record<string, unknown>, notify = false): Promise<{ result?: unknown; error?: unknown }> {
    return new Promise((resolve) => {
      const child = this.child;
      if (!child) { resolve({ error: 'GHOST_MCP_NOT_STARTED' }); return; }
      const envelope: Record<string, unknown> = { jsonrpc: '2.0', method, params: params ?? {} };
      if (!notify) { const id = this.nextId++; envelope.id = id; this.pending.set(id, { resolve }); }
      try { child.stdin.write(`${JSON.stringify(envelope)}\n`); }
      catch (error) { resolve({ error: `GHOST_MCP_WRITE_FAILED:${error instanceof Error ? error.message : String(error)}` }); }
      if (notify) resolve({ result: null });
    });
  }

  private onData(chunk: Buffer): void {
    this.buffer += String(chunk);
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf('\n');
      if (!line) continue;
      let msg: { id?: unknown; result?: unknown; error?: unknown };
      try { msg = JSON.parse(line) as typeof msg; } catch { continue; }
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const waiter = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        waiter.resolve({ result: msg.result, error: msg.error });
      } else {
        const method = typeof (msg as { method?: unknown }).method === 'string' ? String((msg as { method?: unknown }).method) : `unmatched-response:${String(msg.id)}`;
        this.noteUnmatched(method);
      }
    }
  }

  /** Spawn the server and complete the MCP handshake. Idempotent. Returns false if unavailable/failed. */
  async start(timeoutMs = 20_000): Promise<boolean> {
    if (this.initialized) return true;
    if (!this.launch) { this.lastErrorCode = 'GHOST_MCP_NOT_CONFIGURED'; return false; }
    const pin = this.pinState();
    if (pin.state === 'mismatch' || pin.state === 'unreadable') { this.lastErrorCode = pin.detail.startsWith('binary_pin') ? pin.detail.split(':')[0] : 'binary_pin_mismatch'; return false; }
    let child: GhostChild;
    try {
      child = spawn(this.launch.command, this.launch.args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    } catch { this.child = null; this.lastErrorCode = 'GHOST_MCP_SPAWN_ERROR'; return false; }
    this.child = child;
    child.on('error', () => { this.failAll('GHOST_MCP_SPAWN_ERROR'); });
    child.on('exit', () => { this.failAll('GHOST_MCP_EXITED'); });
    child.stdout.on('data', (chunk) => this.onData(chunk as Buffer));
    const init = await this.withTimeout(this.send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: this.sessionOpts.clientName ?? 'solomon-ghost-control', version: '1' },
    }), timeoutMs);
    if (!init || init.error || !init.result) { this.lastErrorCode = 'GHOST_MCP_HANDSHAKE_FAILED'; await this.close(); return false; }
    // Per MCP: announce we are ready before issuing requests. A server that ignores it is unharmed.
    await this.send('notifications/initialized', {}, true);
    this.initialized = true;
    this.lastErrorCode = null;
    return true;
  }

  private failAll(reason: string): void {
    for (const [id, waiter] of this.pending) { this.pending.delete(id); waiter.resolve({ error: reason }); }
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return Promise.race([promise, new Promise<null>((resolve) => { const t = setTimeout(() => resolve(null), ms); t.unref?.(); })]);
  }

  /** List the server's tools, classified by governance role. */
  async listTools(timeoutMs = 20_000): Promise<GhostControlTool[]> {
    if (!this.initialized && !(await this.start())) return [];
    const res = await this.withTimeout(this.send('tools/list'), timeoutMs);
    const list = (res?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    return list.map((tool) => {
      const name = String(tool.name ?? '');
      const description = typeof tool.description === 'string' ? tool.description : undefined;
      const { role, stepKind } = (this.sessionOpts.classify ?? classifyGhostTool)(name, description ?? '');
      return { name, description, inputSchema: tool.inputSchema, role, stepKind };
    }).filter((tool) => tool.name);
  }

  /**
   * Call one tool. Governance is enforced by the CALLER (the actuator only invokes committing tools
   * after the executor's gate allowed the step); this is the raw transport.
   */
  async call(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (!this.initialized && !(await this.start())) return { ok: false, error: 'GHOST_MCP_UNAVAILABLE' };
    const res = await this.withTimeout(this.send('tools/call', { name, arguments: args }), timeoutMs);
    if (!res) return { ok: false, error: 'GHOST_MCP_TIMEOUT' };
    if (res.error) return { ok: false, error: typeof res.error === 'string' ? res.error : JSON.stringify(res.error).slice(0, 300) };
    const result = res.result as { isError?: boolean } | undefined;
    if (result?.isError === true) return { ok: false, error: 'GHOST_TOOL_ERROR', result: res.result };
    return { ok: true, result: res.result };
  }

  async close(): Promise<void> {
    this.initialized = false;
    this.failAll('GHOST_MCP_CLOSED');
    const child = this.child; this.child = null;
    if (!child) return;
    try { child.stdin.end(); } catch { /* already gone */ }
    try { child.kill('SIGTERM'); } catch { /* already exited */ }
  }
}

/** One-shot readiness probe: is a ghost-os control server configured AND does it hand shake + list tools? */
export async function probeGhostControl(): Promise<{ available: boolean; live: boolean; toolCount: number; readTools: number; committingTools: number; pin: GhostPinStateKind; error?: string }> {
  const session = new GhostControlSession();
  if (!session.available) return { available: false, live: false, toolCount: 0, readTools: 0, committingTools: 0, pin: 'unpinned', error: 'GHOST_MCP_NOT_CONFIGURED' };
  const pin = session.pinState().state;
  try {
    const started = await session.start();
    if (!started) return { available: true, live: false, toolCount: 0, readTools: 0, committingTools: 0, pin, error: session.lastError ?? 'GHOST_MCP_HANDSHAKE_FAILED' };
    const tools = await session.listTools();
    return {
      available: true, live: tools.length > 0, toolCount: tools.length,
      readTools: tools.filter((t) => t.role === 'READ').length,
      committingTools: tools.filter((t) => t.role === 'COMMIT').length,
      pin,
    };
  } finally { await session.close(); }
}
