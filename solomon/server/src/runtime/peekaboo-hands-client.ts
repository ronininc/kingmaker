// PEEKABOO HANDS — CLIENT. Peekaboo (github.com/openclaw/Peekaboo, MIT licence; credited here, where it is invoked)
// as Solomon's native-macOS hands, over the SAME persistent stdio MCP session ghost-os uses (GhostControlSession),
// with Peekaboo's own tool table. NAMING (operator, 2026-10-07): everything a person sees or hears calls these hands
// "Hands of Horus"; only internal identifiers (SOLOMON_MAC_HANDS=peekaboo, SOLOMON_PEEKABOO_*, file names) name
// the dependency.
//
// SELECTION. SOLOMON_MAC_HANDS=peekaboo selects it; the launch command is SOLOMON_PEEKABOO_MCP_CMD (a JSON argv or a
// bare command line), default ["peekaboo","mcp"]. Unset, ghost-os stays the hands (mac-hands.ts).
//
// AUTHORITY. Peekaboo 4.9's MCP server runs under an immutable BACKGROUND-ONLY authority (read live 2026-10-07):
// it never focuses or cold-launches an app; a click/type/press is delivered to an exact process/window in place,
// and type/press need a FRESH exact-window snapshot (from inspect_ui/see) which one mutation makes stale. Solomon's
// governance sits on top of that, unchanged:
//  - EXACT-NAME role table (classifyPeekabooTool). An unknown tool is COMMIT (fail closed); a name or description
//    implying a prohibited act is PROHIBITED (the ghost-os rule, reused); `agent` and `analyze` (Peekaboo's own AI,
//    cloud keys) and `browser` (drives Chrome) are PROHIBITED here, so they are never mapped, never called and never
//    shown to a planner. Solomon governs; Peekaboo's agent does not.
//  - Multi-action tools (app, window, menu) are COMMIT as a whole; only their READ operations ('list') may back a
//    benign primitive, and the actuator fixes that action itself (READ_OPERATIONS).
//  - Results: a mutation that Peekaboo DISPATCHED but cannot verify comes back isError:true with
//    _meta.state 'dispatched_unverified' (live: every background click). That is an action performed, never a
//    failure to retry; only `mutation_dispatched:false` proves nothing happened (peekabooOutcome).
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { GhostControlSession, PROHIBITED_TOOL_RX, resolveExecutable, type GhostToolRole } from './ghost-control-mcp-client.js';
import type { DeviceStepKind } from './device-action-governance.js';
import type { MacNode } from './control-surface/providers/mac/backend.js';
import { isSecureRole, parseKeyCombo } from './control-surface/providers/mac/backend.js';

export type MacHandsKind = 'ghost' | 'peekaboo';

/** Which hands drive the Mac: SOLOMON_MAC_HANDS=peekaboo, else ghost-os (the default, unchanged). */
export function macHands(env: NodeJS.ProcessEnv = process.env): MacHandsKind {
  return String(env.SOLOMON_MAC_HANDS ?? '').trim().toLowerCase() === 'peekaboo' ? 'peekaboo' : 'ghost';
}

export const PEEKABOO_DEFAULT_CMD: readonly string[] = Object.freeze(['peekaboo', 'mcp']);

/** The Peekaboo MCP launch command: SOLOMON_PEEKABOO_MCP_CMD (JSON argv or a command line), default `peekaboo mcp`. */
export function resolvePeekabooCommand(env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } | null {
  const raw = String(env.SOLOMON_PEEKABOO_MCP_CMD ?? '').trim();
  if (!raw) return { command: PEEKABOO_DEFAULT_CMD[0], args: PEEKABOO_DEFAULT_CMD.slice(1) };
  if (raw.startsWith('[')) {
    try {
      const parts = (JSON.parse(raw) as unknown[]).map((p) => String(p));
      return parts.length && parts[0] ? { command: parts[0], args: parts.slice(1) } : null;
    } catch { return null; }
  }
  const [command, ...args] = raw.split(/\s+/);
  return command ? { command, args } : null;
}

/** Peekaboo is the selected hands AND its launch binary exists (no spawn). */
export function peekabooConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (macHands(env) !== 'peekaboo') return false;
  const launch = resolvePeekabooCommand(env);
  const exe = launch ? resolveExecutable(launch.command, env) : null;
  if (!exe) return false;
  try { accessSync(exe, fsConstants.X_OK); return statSync(exe).isFile(); } catch { return false; }
}

// ── Roles ──────────────────────────────────────────────────────────────────────────────────────────

/** Peekaboo 4.9 tools by exact name. READ observes; TYPE enters text (a draft); COMMIT changes the Mac. */
export const PEEKABOO_TOOL_ROLES: Readonly<Record<string, 'READ' | 'TYPE' | 'COMMIT' | 'PROHIBITED'>> = Object.freeze({
  inspect_ui: 'READ', see: 'READ', image: 'READ', verify_state: 'READ', permissions: 'READ', scroll: 'READ', sleep: 'READ', dock: 'READ',
  type: 'TYPE', paste: 'TYPE',
  click: 'COMMIT', press: 'COMMIT', drag: 'COMMIT', set_value: 'COMMIT', action: 'COMMIT', select_text: 'COMMIT',
  app: 'COMMIT', window: 'COMMIT', menu: 'COMMIT', dialog: 'COMMIT', space: 'COMMIT', capture: 'COMMIT',
  // Never mapped, never called: Peekaboo's own AI (agent, analyze), its Chrome driver (browser), the shared clipboard.
  agent: 'PROHIBITED', analyze: 'PROHIBITED', browser: 'PROHIBITED', clipboard: 'PROHIBITED',
});

/** The read-only operations of COMMIT multi-action tools; a benign primitive may only ever call these actions. */
export const READ_OPERATIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  app: Object.freeze(['list']), window: Object.freeze(['list']), menu: Object.freeze(['list']),
});

/** Tools Solomon never calls through Peekaboo, whatever a server advertises. */
export const PEEKABOO_NEVER = new Set(['agent', 'analyze', 'browser', 'clipboard']);

/**
 * Classify one Peekaboo tool. PROHIBITED (name+description) first, exactly as for ghost-os; then the exact-name
 * table; an unknown tool is COMMIT (fail closed). The stepKind is what it would actuate as.
 */
export function classifyPeekabooTool(name: string, description = ''): { role: GhostToolRole; stepKind: DeviceStepKind } {
  const text = `${name} ${description}`.toLowerCase();
  if (PROHIBITED_TOOL_RX.test(text)) {
    const kind: DeviceStepKind = /password|passcode/.test(text) ? 'enter_password'
      : /payment|card/.test(text) ? 'enter_payment_card'
      : /captcha/.test(text) ? 'solve_captcha'
      : /oauth/.test(text) ? 'grant_oauth'
      : /account/.test(text) ? 'create_account' : 'accept_terms';
    return { role: 'PROHIBITED', stepKind: kind };
  }
  const role = PEEKABOO_TOOL_ROLES[name];
  if (role === 'PROHIBITED') return { role: 'PROHIBITED', stepKind: 'click' };
  if (role === 'READ') return { role: 'READ', stepKind: name === 'scroll' ? 'scroll' : 'read' };
  // TYPE is a draft (type_draft) but still a mutation of the screen: governed as COMMIT at the session level,
  // and bound only to the draft-typing primitive by the role check.
  if (role === 'TYPE') return { role: 'COMMIT', stepKind: 'type_draft' };
  if (role === 'COMMIT') return { role: 'COMMIT', stepKind: name === 'app' || name === 'window' ? 'delete' : 'click' };
  return { role: 'COMMIT', stepKind: 'click' };
}

/** A GhostControlSession that launches Peekaboo, classifies with the Peekaboo table and pins SOLOMON_PEEKABOO_SHA256. */
export class PeekabooControlSession extends GhostControlSession {
  private readonly launcher: ((app: string) => Promise<void>) | null;
  constructor(launch = resolvePeekabooCommand(), opts: { launchApp?: (app: string) => Promise<void> } = {}) {
    super(launch, { classify: classifyPeekabooTool, pinEnv: 'SOLOMON_PEEKABOO_SHA256', clientName: 'solomon-peekaboo-hands' });
    this.launcher = opts.launchApp ?? null;
  }
  /** How a not-yet-running app is started (Peekaboo's background authority cannot cold-launch): LaunchServices. */
  async launchApp(app: string): Promise<void> {
    if (this.launcher) return this.launcher(app);
    const { execFile } = await import('node:child_process');
    await new Promise<void>((resolve, reject) => {
      execFile('/usr/bin/open', ['-a', app], { timeout: 15_000 }, (error) => (error ? reject(error) : resolve()));
    });
  }
}

// ── Results ────────────────────────────────────────────────────────────────────────────────────────

export interface PeekabooCall { ok: boolean; result?: unknown; error?: string }

/** The `_meta` object of a Peekaboo tools/call result. */
export function peekabooMeta(result: unknown): Record<string, unknown> {
  const meta = (result as { _meta?: unknown } | undefined)?._meta;
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : {};
}

/** Plain text of a Peekaboo result. */
export function peekabooText(result: unknown): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text as string).join('\n');
}

export type PeekabooOutcome = 'confirmed' | 'dispatched' | 'not_dispatched' | 'error';

/**
 * What a mutating call did. `confirmed`: Peekaboo observed the change. `dispatched`: delivered, effect unverifiable
 * (isError:true with state dispatched_unverified — an action performed; observe, never retry). `not_dispatched`:
 * refused or failed before anything was sent (nothing happened). `error`: a transport failure, or an error whose
 * dispatch state Peekaboo did not report — treated as possibly performed (never retried, never "nothing done").
 */
export function peekabooOutcome(res: PeekabooCall): { outcome: PeekabooOutcome; detail: string } {
  const meta = peekabooMeta(res.result);
  const detail = (peekabooText(res.result) || res.error || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (res.ok && meta.mutation_dispatched !== false) return { outcome: meta.state === 'confirmed_change' || meta.effect === 'confirmed' ? 'confirmed' : 'dispatched', detail };
  if (meta.mutation_dispatched === true) return { outcome: 'dispatched', detail };
  if (meta.mutation_dispatched === false || meta.dispatch_state === 'none') return { outcome: 'not_dispatched', detail };
  // No result at all (the request never reached Peekaboo: unavailable/timeout) is not a dispatch either.
  if (!res.result && /UNAVAILABLE|NOT_STARTED|NOT_CONFIGURED|WRITE_FAILED|CLOSED|EXITED|SPAWN/.test(String(res.error ?? ''))) return { outcome: 'not_dispatched', detail };
  return { outcome: 'error', detail };
}

// ── Element maps ───────────────────────────────────────────────────────────────────────────────────

/** One element of `_meta.ui_elements` (inspect_ui / see with include_elements). */
export interface PeekabooElement {
  id: string;
  ax_role?: string; role?: string; role_description?: string; subrole?: string;
  label?: string; title?: string; description?: string; identifier?: string; value?: unknown; placeholder?: string;
  is_actionable?: boolean; is_enabled?: boolean;
  focused?: boolean; is_focused?: boolean; isFocused?: boolean;
}

// Invisible bidi marks (WhatsApp's process name is "‎WhatsApp"; Calculator's display is "‎4").
const BIDI_RX = /[‎‏‪-‮⁦-⁩]/g;
export const stripBidi = (v: unknown): string => String(v ?? '').replace(BIDI_RX, '');
const clean = (v: unknown, max = 240): string => stripBidi(v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Roles a person types into. A value read from one is a draft, not evidence that something landed. */
export const TEXT_ENTRY_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField', 'AXSecureTextField']);

/** Is this element a password field? (AX role/subrole, or the role description macOS gives one: "secure text field".) */
export function peekabooSecure(e: PeekabooElement): boolean {
  return isSecureRole(e.ax_role, e.subrole) || /secure/i.test(String(e.role_description ?? ''));
}

/**
 * Can secure-ness be proven either way? A password field is AXTextField + subrole AXSecureTextField; Peekaboo
 * reports the role description ("text field" vs "secure text field") and sometimes the subrole. A text-entry
 * element with neither cannot be ruled out, so it is not typed into.
 */
export function peekabooSecureKnown(e: PeekabooElement): boolean {
  if (peekabooSecure(e)) return true;
  if (!TEXT_ENTRY_ROLES.has(String(e.ax_role ?? ''))) return true;
  return typeof e.subrole === 'string' || (typeof e.role_description === 'string' && e.role_description.trim().length > 0);
}

export const peekabooFocused = (e: PeekabooElement): boolean => e.focused === true || e.is_focused === true || e.isFocused === true;

export function peekabooNode(e: PeekabooElement): MacNode {
  const secure = peekabooSecure(e);
  const id = clean(e.identifier, 120);
  return {
    ref: `pkb:${e.id}`,
    role: clean(e.ax_role, 80) || 'AXUnknown',
    subrole: clean(e.subrole, 80) || undefined,
    label: clean(e.label) || clean(e.title) || clean(e.description) || clean(e.placeholder),
    description: clean(e.description) || undefined,
    value: secure ? null : (clean(e.value, 200) || null),
    focused: peekabooFocused(e),
    secure,
    identifier: id || undefined,
  };
}

/** One inspect_ui / see read: the app, its window, the pinned pid, the snapshot id and the element map. */
export interface PeekabooTree {
  app: string; window: string; pid: number | null; snapshot: string | null; truncated: boolean;
  nodes: MacNode[];
  /** The raw Peekaboo element behind each node ref. */
  raw: Map<string, PeekabooElement>;
}

export function parsePeekabooTree(result: unknown): PeekabooTree {
  const meta = peekabooMeta(result);
  const text = peekabooText(result);
  const list = Array.isArray(meta.ui_elements) ? meta.ui_elements as PeekabooElement[] : [];
  const receipt = meta.target_receipt && typeof meta.target_receipt === 'object' ? meta.target_receipt as Record<string, unknown> : {};
  const pid = Number(receipt.pid);
  const raw = new Map<string, PeekabooElement>();
  const nodes: MacNode[] = [];
  for (const e of list) {
    if (!e || typeof e.id !== 'string' || !e.id) continue;
    const node = peekabooNode(e);
    raw.set(node.ref, e);
    nodes.push(node);
  }
  return {
    app: clean((text.match(/^Application:\s*(.+)$/m) ?? [])[1], 120),
    window: clean((text.match(/^Window:\s*(.+)$/m) ?? [])[1], 200),
    pid: Number.isFinite(pid) && pid > 0 ? pid : null,
    snapshot: typeof meta.snapshot_id === 'string' && meta.snapshot_id ? meta.snapshot_id : (text.match(/Snapshot ID:\s*(\S+)/) ?? [])[1] ?? null,
    truncated: /truncated/i.test(text),
    nodes, raw,
  };
}

/** `app list` → the running apps ("[ok] Claude (PID: 78353)"); `active` marks the [ok] entry. */
export function parsePeekabooApps(text: string): Array<{ name: string; pid: number; active: boolean }> {
  const out: Array<{ name: string; pid: number; active: boolean }> = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = line.match(/^\s*\[(\w+)\]\s+(.+?)\s+\(PID:\s*(\d+)\)\s*$/);
    if (m) out.push({ name: m[2].trim(), pid: Number(m[3]), active: m[1].toLowerCase() === 'ok' });
  }
  return out;
}

/** Name equality the way a person means it: bidi marks, case and spacing ignored. */
export const sameAppName = (a: unknown, b: unknown): boolean => {
  const n = (v: unknown) => stripBidi(v).normalize('NFKC').toLowerCase().replace(/\.app$/, '').replace(/\s+/g, ' ').trim();
  return !!n(a) && n(a) === n(b);
};

const PEEKABOO_KEY: Record<string, string> = { esc: 'escape', backspace: 'delete' };
/** A key chord in Peekaboo's spelling ('cmd+shift+n', 'return', 'escape'), or null when unparseable. */
export function peekabooChord(keys: string[] | string): string | null {
  const combo = parseKeyCombo(keys);
  if (!combo) return null;
  return [...combo.canonical.split('+').slice(0, -1), PEEKABOO_KEY[combo.key] ?? combo.key].join('+');
}
