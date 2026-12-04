// MAC BACKEND — the generic, app-agnostic contract every macOS actuator implements (WP3).
//
// There are no per-app recipes here: a backend knows how to read the frontmost app, observe the
// accessibility tree, find an element by its label, and perform a small set of generic actions
// (click, type, hotkey, scroll, app/window/menu control, screenshot, OCR, media, volume, undo,
// Shortcuts). ghost-os (ghost-backend.ts) is preferred; osascript/System Events
// (osascript-backend.ts) is the fallback. Governance (tiers, approvals, drift) lives in the mac
// provider and the authority spine, never in a backend. Shared pure helpers live here so every
// backend matches elements and refuses secure targets the SAME way.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getEvidenceScreenshotsDir } from '../../../../utils/runtime-paths.js';

export interface MacNode {
  /** Backend-scoped element reference ('ax:<pid>:<index>' for osascript, the element id for ghost). */
  ref: string;
  role: string;
  subrole?: string;
  /** Title, falling back to the description. */
  label: string;
  description?: string;
  /** Field value. ALWAYS null for a secure field — secure values are never read. */
  value: string | null;
  focused: boolean;
  secure: boolean;
  /** A stable identifier the backend can address the element by, when it has one. */
  identifier?: string;
}

export interface MacFrontmost { app: string; pid: number | null; window?: string; focusedRole?: string; focusedSecure?: boolean }

export type MacActionStatus = 'OK' | 'FAILED' | 'REFUSED' | 'UNAVAILABLE' | 'NEEDS_DISAMBIGUATION';

export interface MacActionResult {
  status: MacActionStatus;
  detail: string;
  /** PROHIBITED for a secure target / password manager; RED for a shell-capable app (Terminal). */
  refusal?: 'PROHIBITED' | 'RED' | 'target_drift' | 'too_long';
  candidates?: MacNode[];
  matched?: MacNode;
  data?: unknown;
}

export interface MacFindResult { status: 'FOUND' | 'NOT_FOUND' | 'AMBIGUOUS'; node?: MacNode; candidates: MacNode[] }

export interface MacTarget { ref?: string; label?: string; role?: string; app?: string; identifier?: string }

export interface MacEvidence { ok: boolean; path?: string; url?: string; detail: string }

/** Where an action must land: the app the operator was shown, and (when known) its pid. */
export interface MacBinding { app?: string; pid?: number | null }

/** A RUNNING app found by its bound pid (or its name), read without bringing it forward. */
export interface MacProcess { app: string; pid: number; frontmost: boolean }

/** One read of a (possibly background) process's own window, by pid. */
export interface MacProcessSnapshot { proc: MacProcess; window: string; nodes: MacNode[] }

export const DRIFT_DETAIL = 'The screen changed since I showed you; nothing was clicked.';
/** A drift refusal; `why` is for the audit trail, never spoken. */
export function driftResult(why?: string): MacActionResult {
  return { status: 'REFUSED', refusal: 'target_drift', detail: DRIFT_DETAIL, ...(why ? { data: { why } } : {}) };
}

/**
 * Why `front` is not the bound app, or null when it is. `strictPid` (after a re-focus) also requires the
 * front app to REPORT the bound pid; otherwise an unreported pid is tolerated, as it always was.
 */
export function bindingMismatch(front: MacFrontmost, bind: MacBinding, strictPid = false): string | null {
  if (bind.app && front.app.toLowerCase() !== bind.app.toLowerCase()) return `frontmost is ${front.app}, not ${bind.app}`;
  if (typeof bind.pid === 'number' && (strictPid ? front.pid !== bind.pid : front.pid !== null && front.pid !== bind.pid)) return `pid ${front.pid ?? 'unknown'} is not ${bind.pid}`;
  return null;
}

/** How long an activation may take to show up as the front app (ms between reads). Activation is async. */
export const REFOCUS_SETTLE_MS: readonly number[] = Object.freeze([0, 120, 250, 500]);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Read the front app until `ok(front)` holds or the settle schedule runs out. There is no activation event to
 * wait on through these backends, so this is a short BOUNDED re-read (about 0.9 s), never an open-ended poll.
 */
export async function settleFront(read: () => Promise<MacFrontmost | null>, ok: (f: MacFrontmost) => boolean, delays: readonly number[] = REFOCUS_SETTLE_MS): Promise<MacFrontmost | null> {
  let last: MacFrontmost | null = null;
  for (const d of delays) {
    if (d) await sleep(d);
    last = await read();
    if (last && ok(last)) return last;
  }
  return last;
}

/**
 * LOSING FOCUS IS NOT DRIFT. Inside an already-approved step, bring the bound app back to the front when the
 * owner has since moved to another app — then re-verify that app AND pid are frontmost. `focus` is the
 * backend's own primitive: it must only bring a RUNNING app forward (never launch one), must target the
 * bound pid when there is one, and returns a refusal reason (quit, relaunched under another pid), an
 * 'unavailable' marker when it has no way to focus, or null once it asked the app to come forward.
 * Anything short of the bound app/pid observed in front is drift, and nothing was clicked.
 * Returns the observed front (and whether it had to re-focus), or the result to answer with.
 */
export async function refocusBound(
  bind: MacBinding,
  io: { front: () => Promise<MacFrontmost | null>; focus: (bind: MacBinding) => Promise<{ refuse?: string; unavailable?: string } | null> },
): Promise<{ front?: MacFrontmost; refocused?: boolean; result?: MacActionResult }> {
  const front = await io.front();
  if (!front) return { result: { status: 'UNAVAILABLE', detail: 'The frontmost app could not be read, so nothing was done.' } };
  if (!bind.app && typeof bind.pid !== 'number') return { front, refocused: false };
  if (!bindingMismatch(front, bind)) return { front, refocused: false };
  const asked = await io.focus(bind);
  if (asked?.unavailable) return { result: { status: 'UNAVAILABLE', detail: asked.unavailable } };
  if (asked?.refuse) return { result: driftResult(asked.refuse) };
  const now = await settleFront(io.front, (f) => !bindingMismatch(f, bind, true));
  if (!now) return { result: driftResult('the frontmost app could not be read after the re-focus') };
  const still = bindingMismatch(now, bind, true);
  return still ? { result: driftResult(`after the re-focus: ${still}`) } : { front: now, refocused: true };
}

export interface MacBackend {
  readonly kind: 'ghost' | 'peekaboo' | 'osascript' | 'composite' | 'fake';
  available(): Promise<{ ok: boolean; detail: string }>;
  // Reads
  frontmost(): Promise<MacFrontmost | null>;
  observe(opts?: { app?: string }): Promise<MacNode[]>;
  find(query: { label: string; role?: string; app?: string }): Promise<MacFindResult>;
  listApps(): Promise<string[]>;
  screenshot(): Promise<MacEvidence>;
  ocr(evidencePath: string): Promise<{ ok: boolean; text: string; detail: string }>;
  // Actions
  click(target: MacTarget, bind: MacBinding): Promise<MacActionResult>;
  type(text: string, bind: MacBinding & { allowRed?: boolean }): Promise<MacActionResult>;
  hotkey(keys: string[], bind: MacBinding): Promise<MacActionResult>;
  scroll(direction: 'up' | 'down', amount: number, bind: MacBinding): Promise<MacActionResult>;
  openApp(app: string): Promise<MacActionResult>;
  focusApp(app: string): Promise<MacActionResult>;
  quitApp(app: string): Promise<MacActionResult>;
  hideApp(app: string): Promise<MacActionResult>;
  menu(path: string[], bind: MacBinding): Promise<MacActionResult>;
  windowClose(bind: MacBinding): Promise<MacActionResult>;
  /**
   * Make the bound app (same pid) frontmost again inside an approved step, or refuse as drift (see
   * refocusBound). OK when it is in front (detail says whether it was brought back). Never launches.
   */
  refocus?(bind: MacBinding): Promise<MacActionResult>;
  /**
   * PRESSING IN THE BACKGROUND (a Mac in use: stealing focus is unreliable — macOS 14+ may decline it — and
   * rude). Find the bound app's RUNNING process by its pinned pid (that pid must still be that app), else by
   * name (exactly one), WITHOUT bringing it forward. A quit app or a changed pid is a drift refusal.
   */
  locate?(bind: MacBinding): Promise<{ proc?: MacProcess; result?: MacActionResult }>;
  /** Read that pid's own window (not the front app's), or null when this backend cannot. Never focuses. */
  observeProcess?(proc: MacProcess): Promise<MacProcessSnapshot | null>;
  /**
   * Press ONE control of that pid with the accessibility press action (AXPress) — never a synthesized mouse
   * event, never an activation. The target is re-bound in that pid's tree (a ref from observeProcess, or a
   * unique label + role) and re-verified at the moment of the press. UNAVAILABLE (nothing done) when the
   * control has no press action or the backend cannot act in the background: the caller may then bring the
   * app forward and click, and must say so.
   */
  pressInBackground?(target: MacTarget, proc: MacProcess): Promise<MacActionResult>;
  media(action: 'play' | 'pause' | 'next' | 'previous'): Promise<MacActionResult>;
  volume(input: { level?: number; delta?: number; mute?: boolean }): Promise<MacActionResult>;
  undo(bind: MacBinding): Promise<MacActionResult>;
  listShortcuts(): Promise<{ ok: boolean; names: string[]; detail: string }>;
  runShortcut(name: string): Promise<MacActionResult>;
  shutdown?(): Promise<void>;
}

// ── Element matching (shared) ────────────────────────────────────────────────────────────────────

const norm = (s: string | undefined | null): string => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRx = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function levelOf(node: MacNode, label: string): 0 | 1 | 2 | 3 {
  const want = norm(label);
  if (!want) return 0;
  const texts = [node.label, node.description, node.identifier].map(norm).filter(Boolean);
  if (texts.some((t) => t === want)) return 3;                                      // exact
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRx(want)}($|[^\\p{L}\\p{N}])`, 'u');
  if (texts.some((t) => word.test(t))) return 2;                                     // whole word(s)
  if (texts.some((t) => t.includes(want))) return 1;                                 // substring
  return 0;
}

/**
 * Match an element by label: an EXACT label beats a whole-word match, which beats a substring match.
 * A tie at the best level is AMBIGUOUS (the caller asks which one); nothing at all is NOT_FOUND with
 * the nearest candidates. An optional role filter narrows first. This is the fix for the legacy
 * "press the first element whose title contains the label" behaviour ("Send" pressing "Send Later").
 */
export function matchElements(nodes: MacNode[], query: { label: string; role?: string }): MacFindResult {
  const role = norm(query.role);
  const pool = role ? nodes.filter((n) => norm(n.role) === role || norm(n.subrole) === role) : nodes;
  let best = 0;
  let hits: MacNode[] = [];
  for (const n of pool) {
    const lv = levelOf(n, query.label);
    if (lv === 0) continue;
    if (lv > best) { best = lv; hits = [n]; } else if (lv === best) hits.push(n);
  }
  if (hits.length === 1) return { status: 'FOUND', node: hits[0], candidates: hits };
  if (hits.length > 1) return { status: 'AMBIGUOUS', candidates: hits.slice(0, 8) };
  return { status: 'NOT_FOUND', candidates: nearestCandidates(pool, query.label) };
}

function nearestCandidates(nodes: MacNode[], label: string): MacNode[] {
  const want = norm(label);
  const scored = nodes.filter((n) => n.label).map((n) => ({ n, s: jaroWinkler(norm(n.label), want) }));
  return scored.filter((x) => x.s >= 0.7).sort((a, b) => b.s - a.s).slice(0, 5).map((x) => x.n);
}

/** Jaro-Winkler similarity in [0,1]. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aM = new Array<boolean>(a.length).fill(false);
  const bM = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i += 1) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j += 1) {
      if (bM[j] || a[i] !== b[j]) continue;
      aM[i] = true; bM[j] = true; matches += 1; break;
    }
  }
  if (!matches) return 0;
  let t = 0; let k = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (!aM[i]) continue;
    while (!bM[k]) k += 1;
    if (a[i] !== b[k]) t += 1;
    k += 1;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix += 1;
  return jaro + prefix * 0.1 * (1 - jaro);
}

// ── Refusal lists (shared) ───────────────────────────────────────────────────────────────────────

/** Apps Solomon never types into: credential stores. Typing there is PROHIBITED (README Amendment V). */
export const PASSWORD_MANAGER_APPS: readonly string[] = Object.freeze(['Keychain Access', '1Password', '1Password 7', '1Password 8', 'Bitwarden', 'Dashlane', 'LastPass', 'Passwords']);
/** Shell-capable apps: typing there can run commands, so it needs a RED confirmation. */
export const SHELL_APPS: readonly string[] = Object.freeze(['Terminal', 'iTerm', 'iTerm2', 'Warp', 'Ghostty', 'Alacritty', 'kitty']);

export function isSecureRole(role?: string | null, subrole?: string | null): boolean {
  return role === 'AXSecureTextField' || subrole === 'AXSecureTextField';
}
export function isPasswordManagerApp(app?: string | null): boolean {
  const a = norm(app);
  return !!a && PASSWORD_MANAGER_APPS.some((p) => norm(p) === a);
}
export function isShellApp(app?: string | null): boolean {
  const a = norm(app);
  return !!a && SHELL_APPS.some((p) => norm(p) === a);
}
/** System Settings privacy/security panes (TCC grants, passwords, FileVault …). */
export function isPrivacyPane(app?: string | null, window?: string | null): boolean {
  const a = norm(app);
  if (a !== 'system settings' && a !== 'system preferences') return false;
  return /privacy|security|passwords|touch id|login password|filevault|users & groups/i.test(String(window ?? ''));
}

/**
 * The typing refusal every backend applies before a single keystroke: a secure focused field or a
 * credential app is PROHIBITED; a privacy pane is PROHIBITED; a shell app is RED (refused unless the
 * call was confirmed at RED).
 */
export function typingRefusal(front: MacFrontmost | null, opts: { allowRed?: boolean } = {}): MacActionResult | null {
  if (!front) return { status: 'UNAVAILABLE', detail: 'The frontmost app could not be read, so nothing was typed.' };
  if (front.focusedSecure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'The focused field is a secure (password) field. I never type into it; you have to.' };
  if (isPasswordManagerApp(front.app)) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: `I never type into ${front.app}; credentials are yours to enter.` };
  if (isPrivacyPane(front.app, front.window)) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'I never type into the System Settings privacy and security panes.' };
  if (isShellApp(front.app) && !opts.allowRed) return { status: 'REFUSED', refusal: 'RED', detail: `Typing into ${front.app} can run commands; that needs a high-risk confirmation naming ${front.app}.` };
  return null;
}

export const MAX_PASTE_CHARS = 2000;

// ── Key combos (shared) ──────────────────────────────────────────────────────────────────────────

export type Modifier = 'command' | 'shift' | 'option' | 'control';
const MOD_ALIASES: Record<string, Modifier> = {
  cmd: 'command', command: 'command', '⌘': 'command', meta: 'command', super: 'command',
  shift: 'shift', '⇧': 'shift',
  opt: 'option', option: 'option', alt: 'option', '⌥': 'option',
  ctrl: 'control', control: 'control', '⌃': 'control',
};
/** macOS virtual key codes for named keys. */
export const NAMED_KEY_CODES: Readonly<Record<string, number>> = Object.freeze({
  return: 36, enter: 76, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53,
  forwarddelete: 117, home: 115, end: 119, pageup: 116, pagedown: 121,
  left: 123, right: 124, down: 125, up: 126,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
});

export interface ParsedCombo { modifiers: Modifier[]; key: string; keyCode: number | null; canonical: string }

/** Parse ['cmd','shift','n'] (or 'cmd+shift+n') into modifiers + one key. Null when unparseable. */
export function parseKeyCombo(keys: string[] | string): ParsedCombo | null {
  const parts = (Array.isArray(keys) ? keys : String(keys).split('+')).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  if (!parts.length || parts.length > 5) return null;
  const modifiers: Modifier[] = [];
  let key: string | null = null;
  for (const p of parts) {
    const mod = MOD_ALIASES[p];
    if (mod) { if (!modifiers.includes(mod)) modifiers.push(mod); continue; }
    if (key !== null) return null; // two non-modifier keys
    key = p;
  }
  if (!key) return null;
  const keyCode = NAMED_KEY_CODES[key] ?? null;
  if (keyCode === null && [...key].length !== 1) return null;
  const order: Modifier[] = ['command', 'control', 'option', 'shift'];
  const sorted = order.filter((m) => modifiers.includes(m));
  const short: Record<Modifier, string> = { command: 'cmd', control: 'ctrl', option: 'option', shift: 'shift' };
  return { modifiers: sorted, key, keyCode, canonical: [...sorted.map((m) => short[m]), key].join('+') };
}

// ── Observation helpers (shared) ─────────────────────────────────────────────────────────────────

/** Compact AX outline: at most maxLines 'role|label|ref' lines and maxChars chars; secure values never. */
export function compactOutline(nodes: MacNode[], maxLines = 150, maxChars = 4000): string {
  const lines: string[] = [];
  let used = 0;
  for (const n of nodes) {
    if (lines.length >= maxLines) break;
    const label = n.label.replace(/[|\n\r\t]/g, ' ').slice(0, 80);
    const line = `${n.role}|${label}|${n.ref}${n.secure ? '|secure' : ''}${n.focused ? '|focused' : ''}`;
    if (used + line.length + 1 > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/** Structural hash of what is on screen: roles, labels, values (never secure values) and focus. */
export function treeHash(front: MacFrontmost | null, nodes: MacNode[]): string {
  const h = createHash('sha256');
  h.update(`${front?.app ?? ''}\u0000${front?.pid ?? ''}\u0000${front?.window ?? ''}\n`);
  for (const n of nodes) h.update(`${n.role}\u0000${n.label}\u0000${n.secure ? '' : (n.value ?? '')}\u0000${n.focused ? 1 : 0}\n`);
  return h.digest('hex');
}

// ── Evidence (shared) ────────────────────────────────────────────────────────────────────────────

export const EVIDENCE_URL_PREFIX = '/evidence-screenshots/';

/** A fresh evidence file path under getEvidenceScreenshotsDir() and its public URL. */
export function newEvidenceFile(prefix: string, ext = 'png'): { path: string; url: string } {
  const file = `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  return { path: join(getEvidenceScreenshotsDir(), file), url: `${EVIDENCE_URL_PREFIX}${file}` };
}

/** Save base64 image bytes as evidence. */
export function saveEvidenceImage(prefix: string, base64: string, mimeType = 'image/png'): { path: string; url: string } {
  const ext = /jpe?g/i.test(mimeType) ? 'jpg' : 'png';
  const target = newEvidenceFile(prefix, ext);
  writeFileSync(target.path, Buffer.from(base64, 'base64'));
  return target;
}

/** Copy an existing image file into the evidence dir (a backend that returns a path elsewhere). */
export function importEvidenceFile(prefix: string, sourcePath: string): { path: string; url: string } | null {
  if (!sourcePath || !existsSync(sourcePath)) return null;
  const ext = /\.jpe?g$/i.test(sourcePath) ? 'jpg' : 'png';
  const target = newEvidenceFile(prefix, ext);
  copyFileSync(sourcePath, target.path);
  return target;
}

/**
 * Resolve an evidence URL ('/evidence-screenshots/<file>') or a path to an absolute file INSIDE the
 * evidence dir. Returns null for anything that escapes it (.., symlinks out, other dirs).
 */
export function resolveInsideEvidenceDir(urlOrPath: string): string | null {
  const raw = String(urlOrPath ?? '').trim();
  if (!raw) return null;
  const dir = getEvidenceScreenshotsDir();
  const candidate = raw.startsWith(EVIDENCE_URL_PREFIX) ? join(dir, basename(raw.slice(EVIDENCE_URL_PREFIX.length))) : resolve(raw);
  let real: string;
  let realDir: string;
  try { realDir = realpathSync(dir); } catch { return null; }
  try { real = existsSync(candidate) ? realpathSync(candidate) : resolve(candidate); } catch { return null; }
  return real === realDir || !real.startsWith(realDir + sep) ? null : real;
}
