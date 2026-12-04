// CHROME BY HANDS — Sol Ghost reads pages in the operator's OWN signed-in Google Chrome with no extension and no
// Connect step (operator 2026-10-07: "it's literally able to drive chrome via the mac, i don't need a chrome
// connector to use it"). Headless (SOLOMON_HEADLESS=1) with Hands of Horus as the Mac hands (SOLOMON_MAC_HANDS=
// peekaboo) and Google Chrome installed, this is the browser web-read transport; the Solomon Chrome Connector stays
// an alternative when it is connected (browser-web-bridge.ts decides). People hear "your Chrome through Hands of
// Horus" — never the dependency's name, never "extension".
//
// One read, end to end (one at a time: an 8 GB Mac):
//  1. The URL was already screened by the caller (browser-web-bridge screenBrowserWebUrl) BEFORE anything opens.
//  2. Apple events (JXA, addressed to the VISIBLE Chrome's pid — a regular-policy com.google.Chrome process; a
//     headless Chrome of the same bundle never answers, and `open -a` is never used) make a NEW window holding ONE
//     new tab, without activating Chrome, so his existing tabs are never touched and his active tab never changes.
//     The tab first shows a local marker page whose title is a one-time nonce, so the hands can pin the exact
//     CoreGraphics window (Peekaboo's exact-window receipt) without listing his windows or reading their titles.
//  3. Our tab goes to the screened URL; Chrome's own `loading` flag is waited on, bounded by the turn's deadline.
//  4. The hands read ONLY that pinned window: inspect_ui (the accessibility tree) when Chrome exposes the page's web
//     content, otherwise a capture of that exact window read with local Apple Vision text recognition. Browser UI
//     (tab strip, toolbar) is cut off by the toolbar's bounds; the window holds only our tab anyway. A visible
//     password field (or a sign-in page) is SIGN_IN_REQUIRED: nothing is ever typed. Only if no text can be read at
//     all, Chrome's own title + URL of our tab are returned.
//  5. Only the tab it opened is closed, by its id — always, also after a failure or a timeout.
// The result is the extension's shape ({ state, url, title, text, links }), so browser-web-bridge runs the SAME
// normalizeBrowserWebResult (instruction-shaped lines dropped) and the SAME ledger-by-hash on it.
//
// No JavaScript runs in the page (Chrome's "Allow JavaScript from Apple Events" is never needed), no cookies are
// read, and nothing is clicked or typed: the hands here can only call READ tools (inspect_ui, image).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { headlessRuntime } from './headless-owner-console.js';
import { macHands, peekabooConfigured, PeekabooControlSession, PEEKABOO_TOOL_ROLES, peekabooMeta, parsePeekabooTree, type PeekabooTree } from './peekaboo-hands-client.js';
import type { GhostControlSession, GhostControlTool } from './ghost-control-mcp-client.js';
import { ghostResultImage } from './control-surface/providers/mac/ghost-backend.js';

/** How the lane is named to people. */
export const CHROME_BY_HANDS_LABEL = 'your Chrome through Hands of Horus';
export const CHROME_BY_HANDS_DETAIL = 'Web reads run in your signed-in Chrome through Hands of Horus (no connector needed). Chrome has to be open.';

// ── Availability ─────────────────────────────────────────────────────────────────────────────────────

function chromeInstalled(): boolean {
  return existsSync('/Applications/Google Chrome.app') || existsSync(join(homedir(), 'Applications', 'Google Chrome.app'));
}

let availabilityOverride: boolean | null = null;

/**
 * Is the Chrome-by-hands lane available? macOS, headless (Sol Ghost), Hands of Horus selected AND installed, and
 * Google Chrome installed. SOLOMON_CHROME_BY_HANDS=0 switches it off. No spawn, no Apple event.
 */
export function chromeByHandsAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  if (availabilityOverride !== null) return availabilityOverride;
  if (String(env.SOLOMON_CHROME_BY_HANDS ?? '').trim() === '0') return false;
  if (process.platform !== 'darwin') return false;
  return headlessRuntime(env) && macHands(env) === 'peekaboo' && peekabooConfigured(env) && chromeInstalled();
}

// ── Seams ────────────────────────────────────────────────────────────────────────────────────────────

/** Our tab: the visible Chrome's pid, Chrome's own window/tab ids (text), and the pinned CoreGraphics window. */
export interface ChromeTabRef { pid: number; windowId: string; tabId: string }
export interface ChromeTabInfo { url: string; title: string; loading: boolean }

/** Apple events to Google Chrome. Every call addresses one pid; nothing here activates Chrome. */
export interface ChromeAppleEvents {
  /** The pids of regular-policy (visible) com.google.Chrome processes. Never launches anything. */
  visibleChromePids(): Promise<number[]>;
  /** A NEW window holding ONE new tab on `markerUrl`, waiting (bounded) until its title is `marker`. */
  openReadTab(pid: number, markerUrl: string, marker: string): Promise<{ windowId: string; tabId: string; titled: boolean }>;
  /** Point OUR tab at `url` and wait (bounded) for Chrome's loading flag to clear. */
  navigate(ref: ChromeTabRef, url: string, waitMs: number): Promise<ChromeTabInfo | null>;
  /** URL, title and loading state of OUR tab, or null when it is gone. */
  tabInfo(ref: ChromeTabRef): Promise<ChromeTabInfo | null>;
  /** Close OUR tab only (by its id). */
  closeTab(ref: ChromeTabRef): Promise<boolean>;
}

/** A hands read of the pinned window: the element tree plus element bounds (global display points). */
export interface ChromeWindowTree { tree: PeekabooTree; bounds: Map<string, { x: number; y: number; width: number; height: number }> }
export interface ChromeCapture { png: Buffer; width: number; height: number }

/** The Mac hands, scoped to one exact window. READ tools only. */
export interface ChromeHands {
  /** The CoreGraphics window id of the window whose title carries `marker` (exact-window receipt). */
  pinWindow(pid: number, marker: string): Promise<number | null>;
  inspect(pid: number, windowId: number): Promise<ChromeWindowTree | null>;
  /** A capture of that exact window (inline data; no file of ours). */
  capture(pid: number, windowId: number): Promise<ChromeCapture | null>;
  /** Optional: start the session early (in parallel with the Apple events that open the tab). */
  warm?(): Promise<void>;
  close(): Promise<void>;
}

/** One recognized line, box normalized to the image with a TOP-LEFT origin. */
export interface OcrLine { text: string; x: number; y: number; w: number; h: number }
export interface OcrMatch extends OcrLine { needle: string; line: string }
export type ChromeOcr = (png: Buffer, opts: { languageCorrection: boolean; find?: string[] }) => Promise<{ lines: OcrLine[]; found: OcrMatch[] }>;

export interface ChromeByHandsDeps {
  apple: ChromeAppleEvents;
  hands: () => ChromeHands;
  ocr: ChromeOcr;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

// ── Default transports ───────────────────────────────────────────────────────────────────────────────

/** Run a JXA script; argv go to run(argv). Stdin (a capture) is optional. Output is the script's return value. */
export function runJxa(script: string, args: string[], opts: { input?: Buffer; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } reject(new Error('APPLE_EVENT_TIMEOUT')); }, opts.timeoutMs ?? 15_000);
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      // Never echo stdin; stderr of osascript carries the script error only.
      else reject(new Error(`APPLE_EVENT_FAILED: ${err.replace(/\s+/g, ' ').trim().slice(0, 200)}`));
    });
    try { child.stdin.end(opts.input ?? undefined); } catch { /* closed */ }
  });
}

const FIND_TAB = `
function findTab(chrome, wid, tid) {
  const w = chrome.windows().find((x) => String(x.id()) === wid);
  if (!w) return null;
  const t = w.tabs().find((x) => String(x.id()) === tid);
  return t ? { w, t } : null;
}`;

const JXA_VISIBLE_PIDS = `ObjC.import('AppKit');
function run() {
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  const pids = [];
  for (let i = 0; i < apps.count; i++) {
    const a = apps.objectAtIndex(i);
    if (ObjC.unwrap(a.bundleIdentifier) === 'com.google.Chrome' && Number(a.activationPolicy) === 0 && !a.terminated) pids.push(Number(a.processIdentifier));
  }
  return JSON.stringify(pids);
}`;

const JXA_OPEN = `function run(argv) {
  const chrome = Application(Number(argv[0]));
  const w = chrome.Window().make();
  const t = w.activeTab;
  t.url = argv[1];
  const until = Date.now() + 3000;
  while (Date.now() < until && t.title() !== argv[2]) delay(0.1);
  return JSON.stringify({ windowId: String(w.id()), tabId: String(t.id()), titled: t.title() === argv[2] });
}`;

const JXA_NAV = `${FIND_TAB}
function run(argv) {
  const chrome = Application(Number(argv[0]));
  const hit = findTab(chrome, argv[1], argv[2]);
  if (!hit) return 'null';
  hit.t.url = argv[3];
  delay(0.25);
  const until = Date.now() + Number(argv[4]);
  while (Date.now() < until && hit.t.loading()) delay(0.2);
  return JSON.stringify({ url: String(hit.t.url()), title: String(hit.t.title()), loading: Boolean(hit.t.loading()) });
}`;

const JXA_INFO = `${FIND_TAB}
function run(argv) {
  const chrome = Application(Number(argv[0]));
  const hit = findTab(chrome, argv[1], argv[2]);
  if (!hit) return 'null';
  return JSON.stringify({ url: String(hit.t.url()), title: String(hit.t.title()), loading: Boolean(hit.t.loading()) });
}`;

const JXA_CLOSE = `${FIND_TAB}
function run(argv) {
  const chrome = Application(Number(argv[0]));
  const hit = findTab(chrome, argv[1], argv[2]);
  if (!hit) return 'gone';
  hit.t.close();
  return 'closed';
}`;

// Apple Vision text recognition on a PNG read from STDIN (a capture never touches our disk). argv[0] '1' = language
// correction; argv[1] JSON needles whose exact boxes are wanted (boundingBoxForRange). Boxes come back top-left.
const JXA_OCR = `ObjC.import('Foundation');
ObjC.import('Vision');
function run(argv) {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0;
  req.usesLanguageCorrection = argv[0] === '1';
  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $());
  handler.performRequestsError($([req]), null);
  const needles = JSON.parse(argv[1] || '[]').map((n) => String(n).toLowerCase());
  const results = req.results;
  const lines = []; const found = [];
  const box = (b) => ({ x: b.origin.x, y: 1 - b.origin.y - b.size.height, w: b.size.width, h: b.size.height });
  for (let i = 0; results && i < results.count; i++) {
    const obs = results.objectAtIndex(i);
    const cand = obs.topCandidates(1).objectAtIndex(0);
    const text = ObjC.unwrap(cand.string);
    const line = Object.assign({ text }, box(obs.boundingBox));
    lines.push(line);
    const low = text.toLowerCase();
    for (const n of needles) {
      let at = low.indexOf(n);
      while (at >= 0) {
        const r = cand.boundingBoxForRangeError($.NSMakeRange(at, n.length), null);
        if (r && !r.isNil()) found.push(Object.assign({ needle: n, line: text, text: text.substr(at, n.length) }, box(r.boundingBox)));
        at = low.indexOf(n, at + n.length);
      }
    }
  }
  return JSON.stringify({ lines, found });
}`;

const parseJson = <T>(raw: string): T | null => { try { return JSON.parse(raw) as T; } catch { return null; } };

export const defaultChromeAppleEvents: ChromeAppleEvents = {
  async visibleChromePids() { return parseJson<number[]>(await runJxa(JXA_VISIBLE_PIDS, [], { timeoutMs: 8000 })) ?? []; },
  async openReadTab(pid, markerUrl, marker) {
    const r = parseJson<{ windowId: string; tabId: string; titled: boolean }>(await runJxa(JXA_OPEN, [String(pid), markerUrl, marker], { timeoutMs: 12_000 }));
    if (!r || !r.windowId || !r.tabId) throw new Error('CHROME_TAB_NOT_OPENED');
    return r;
  },
  async navigate(ref, url, waitMs) {
    return parseJson<ChromeTabInfo>(await runJxa(JXA_NAV, [String(ref.pid), ref.windowId, ref.tabId, url, String(Math.max(500, waitMs))], { timeoutMs: waitMs + 8000 }));
  },
  async tabInfo(ref) { return parseJson<ChromeTabInfo>(await runJxa(JXA_INFO, [String(ref.pid), ref.windowId, ref.tabId], { timeoutMs: 8000 })); },
  async closeTab(ref) { return (await runJxa(JXA_CLOSE, [String(ref.pid), ref.windowId, ref.tabId], { timeoutMs: 8000 })) === 'closed'; },
};

export const defaultChromeOcr: ChromeOcr = async (png, opts) => {
  const raw = await runJxa(JXA_OCR, [opts.languageCorrection ? '1' : '0', JSON.stringify(opts.find ?? [])], { input: png, timeoutMs: 20_000 });
  return parseJson<{ lines: OcrLine[]; found: OcrMatch[] }>(raw) ?? { lines: [], found: [] };
};

const READ_TOOLS = new Set(['inspect_ui', 'image']);

/** The hands over a Peekaboo session: READ tools role-checked against the advertised tool list before every call. */
export class PeekabooChromeHands implements ChromeHands {
  private session: GhostControlSession | null = null;
  private tools: Map<string, GhostControlTool> | null = null;
  constructor(private readonly factory: () => GhostControlSession = () => new PeekabooControlSession()) {}

  private async ensure(): Promise<GhostControlSession | null> {
    if (!this.session) this.session = this.factory();
    if (!this.session.available || !(await this.session.start())) return null;
    if (!this.tools) this.tools = new Map((await this.session.listTools()).map((t) => [t.name, t] as const));
    return this.session;
  }

  /** A READ tool, only when the server advertises it AND Solomon's table and the server's description agree. */
  private async read(tool: string, args: Record<string, unknown>): Promise<unknown | null> {
    if (!READ_TOOLS.has(tool) || PEEKABOO_TOOL_ROLES[tool] !== 'READ') return null;
    const s = await this.ensure();
    if (!s || this.tools?.get(tool)?.role !== 'READ') return null;
    const r = await s.call(tool, args, 30_000);
    return r.ok ? r.result : null;
  }

  private receipt(result: unknown): { pid: number | null; windowId: number | null } {
    const r = peekabooMeta(result).target_receipt as Record<string, unknown> | undefined;
    return { pid: Number(r?.pid) || null, windowId: Number(r?.window_id) || null };
  }

  async pinWindow(pid: number, marker: string): Promise<number | null> {
    const result = await this.read('inspect_ui', { app_target: `PID:${pid}:${marker}` });
    if (!result) return null;
    const r = this.receipt(result);
    const tree = parsePeekabooTree(result);
    // The receipt must name our pid, and the window it resolved must be the marker window.
    return r.pid === pid && r.windowId && tree.window.includes(marker) ? r.windowId : null;
  }

  async inspect(pid: number, windowId: number): Promise<ChromeWindowTree | null> {
    const result = await this.read('inspect_ui', { app_target: `PID:${pid}`, window_id: windowId, include_elements: true, fresh: true });
    if (!result) return null;
    const r = this.receipt(result);
    if (r.pid !== pid || r.windowId !== windowId) return null;
    const tree = parsePeekabooTree(result);
    const bounds = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const [ref, raw] of tree.raw) {
      const b = (raw as unknown as { bounds?: { x?: number; y?: number; width?: number; height?: number } }).bounds;
      if (b && [b.x, b.y, b.width, b.height].every((v) => typeof v === 'number')) bounds.set(ref, { x: b.x!, y: b.y!, width: b.width!, height: b.height! });
    }
    return { tree, bounds };
  }

  private image(result: unknown): ChromeCapture | null {
    const img = ghostResultImage(result);
    if (!img) return null;
    const size = (peekabooMeta(result).coordinate_context as { delivered_image_size?: { width?: number; height?: number } } | undefined)?.delivered_image_size;
    return { png: Buffer.from(img.data, 'base64'), width: Number(size?.width) || 0, height: Number(size?.height) || 0 };
  }

  async capture(pid: number, windowId: number): Promise<ChromeCapture | null> {
    const result = await this.read('image', { app_target: `PID:${pid}`, window_id: windowId, format: 'data', max_dimension: 2600 });
    if (!result) return null;
    const r = this.receipt(result);
    return r.pid === pid && r.windowId === windowId ? this.image(result) : null;
  }

  async warm(): Promise<void> { await this.ensure(); }

  async close(): Promise<void> {
    const s = this.session;
    this.session = null;
    this.tools = null;
    if (s) await s.close();
  }
}

const defaultDeps: ChromeByHandsDeps = {
  apple: defaultChromeAppleEvents,
  hands: () => new PeekabooChromeHands(),
  ocr: defaultChromeOcr,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
let depsOverride: Partial<ChromeByHandsDeps> | null = null;
export function chromeByHandsDeps(): ChromeByHandsDeps { return { ...defaultDeps, ...(depsOverride ?? {}) }; }

/** Test seam: fake Apple events / hands / OCR, and force availability. Pass null to restore the real ones. */
export function __setChromeByHandsForTests(deps: Partial<ChromeByHandsDeps> | null, available: boolean | null = null): void {
  depsOverride = deps;
  availabilityOverride = available;
}

// ── One tab at a time ────────────────────────────────────────────────────────────────────────────────

let chain: Promise<unknown> = Promise.resolve();
let waiting = 0;
export const CHROME_BY_HANDS_MAX_QUEUE = 4;
export function chromeByHandsQueueDepth(): number { return waiting; }

/** Run `job` with Chrome to ourselves: one hands session, one tab, one job at a time. */
export async function withChromeTab<T>(job: () => Promise<T>): Promise<T> {
  waiting += 1;
  const run = chain.then(job, job);
  chain = run.catch(() => undefined);
  try { return await run; } finally { waiting -= 1; }
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────

/** The extension's result shape, for normalizeBrowserWebResult. */
export interface ChromeRawRead { state: 'READ' | 'BLOCKED' | 'SIGN_IN_REQUIRED'; url?: string; title?: string; text?: string; links?: Array<{ href: string; text: string; context: string }>; reason?: string; via?: 'accessibility' | 'vision' | 'title-only' }

export interface OpenedTab { ref: ChromeTabRef; cgWindowId: number; hands: ChromeHands; deps: ChromeByHandsDeps }

/** Open OUR tab (new window, marker page, pinned exact window). Throws with an operator-sayable reason. */
export async function openChromeTab(deps: ChromeByHandsDeps): Promise<OpenedTab> {
  const pids = await deps.apple.visibleChromePids().catch(() => [] as number[]);
  if (pids.length === 0) throw new Error('Google Chrome is not open on this Mac. Open Chrome and ask again.');
  if (pids.length > 1) throw new Error('More than one Google Chrome is running, so I could not tell which one is yours.');
  const pid = pids[0]!;
  const marker = `solomon-read-${randomBytes(8).toString('hex')}`;
  const markerUrl = `data:text/html;charset=utf-8,${encodeURIComponent(`<title>${marker}</title>`)}`;
  const hands = deps.hands();
  // The hands' session starts while Chrome opens the tab (a cold start is seconds on an 8 GB Mac).
  const warming = hands.warm ? hands.warm().catch(() => undefined) : Promise.resolve();
  let opened: { windowId: string; tabId: string };
  try { opened = await deps.apple.openReadTab(pid, markerUrl, marker); } catch (error) {
    await warming;
    await hands.close().catch(() => undefined);
    throw error;
  }
  const ref: ChromeTabRef = { pid, windowId: opened.windowId, tabId: opened.tabId };
  try {
    await warming;
    const cgWindowId = await hands.pinWindow(pid, marker);
    if (!cgWindowId) throw new Error('Hands of Horus could not find the Chrome window I opened, so nothing was read.');
    return { ref, cgWindowId, hands, deps };
  } catch (error) {
    await deps.apple.closeTab(ref).catch(() => false);
    await hands.close().catch(() => undefined);
    throw error;
  }
}

/** Close ONLY our tab and the hands session. Never throws. */
export async function closeChromeTab(tab: OpenedTab): Promise<void> {
  await tab.deps.apple.closeTab(tab.ref).catch(() => false);
  await tab.hands.close().catch(() => undefined);
}

const CONTENT_ROLES = new Set(['AXStaticText', 'AXHeading', 'AXLink', 'AXCell', 'AXListItem', 'AXTextArea', 'AXButton', 'AXRadioButton', 'AXCheckBox', 'AXMenuItem', 'AXImage']);
const SIGN_IN_PATH = /(?:^|\/)(?:log-?in|sign-?in|sign_in|signin|auth(?:orize)?|sso|session|sessions|oauth|accounts?\/(?:login|signin))(?:\/|$|\?)/i;
const SIGN_IN_HOST = /^(?:accounts|login|auth|signin|sso|id)\./i;
const PASSWORD_LINE = /^(?:password|passwort|contraseña|mot de passe|forgot (?:your )?password\??|enter (?:your )?password)$/i;

/** Where page content starts in the window, as a fraction of its height (the toolbar's bottom edge). */
export function contentTop(win: ChromeWindowTree | null, imageHeight = 0): number {
  const fallback = imageHeight > 0 ? Math.min(0.3, 90 / imageHeight) : 0.1;
  if (!win) return fallback;
  const node = (role: string) => win.tree.nodes.find((n) => n.role === role);
  const w = node('AXWindow');
  const bar = node('AXToolbar');
  const wb = w ? win.bounds.get(w.ref) : undefined;
  const tb = bar ? win.bounds.get(bar.ref) : undefined;
  if (!wb || !tb || wb.height <= 0) return fallback;
  return Math.max(0, Math.min(0.5, (tb.y + tb.height - wb.y) / wb.height));
}

/** Page nodes of the tree (below the toolbar). */
function pageNodes(win: ChromeWindowTree): Array<{ role: string; label: string; value: string | null; secure: boolean; y: number }> {
  const top = (() => {
    const bar = win.tree.nodes.find((n) => n.role === 'AXToolbar');
    const b = bar ? win.bounds.get(bar.ref) : undefined;
    return b ? b.y + b.height : Number.NEGATIVE_INFINITY;
  })();
  const out: Array<{ role: string; label: string; value: string | null; secure: boolean; y: number }> = [];
  for (const n of win.tree.nodes) {
    const b = win.bounds.get(n.ref);
    if (!b || b.y < top) continue;
    out.push({ role: n.role, label: n.label, value: n.value, secure: n.secure, y: b.y });
  }
  return out;
}

/** The page's own text from the accessibility tree, when Chrome exposes its web content. */
export function accessibilityPageText(win: ChromeWindowTree): { text: string; passwordField: boolean } {
  const nodes = pageNodes(win);
  const lines: string[] = [];
  for (const n of nodes.sort((a, b) => a.y - b.y)) {
    if (!CONTENT_ROLES.has(n.role)) continue;
    const t = (n.label || (n.secure ? '' : n.value ?? '')).trim();
    if (t && t !== lines[lines.length - 1]) lines.push(t);
  }
  return { text: lines.join('\n'), passwordField: nodes.some((n) => n.secure) };
}

/** Recognized lines below the toolbar, in reading order. */
export function visionPageLines(lines: OcrLine[], top: number): OcrLine[] {
  return lines.filter((l) => l.y >= top && l.text.trim())
    .sort((a, b) => (Math.abs(a.y - b.y) < Math.max(a.h, b.h) * 0.5 ? a.x - b.x : a.y - b.y));
}

const BREADCRUMB = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})((?:\s*[›>]\s*[^›>]+)*)\s*$/i;
const FULL_URL = /\bhttps?:\/\/[^\s<>"'›]+/gi;

/**
 * Links a person can SEE on the page (the visible text has no hrefs): a full URL, or a search engine's breadcrumb
 * ("github.com › openclaw › Peekaboo" → https://github.com/openclaw/Peekaboo, stopping at a truncated "…" segment).
 * The line after a breadcrumb is its title; the next lines are its context.
 */
export function visibleLinks(lines: string[]): Array<{ href: string; text: string; context: string }> {
  const out: Array<{ href: string; text: string; context: string }> = [];
  lines.forEach((line, i) => {
    const crumb = line.trim().match(BREADCRUMB);
    if (crumb && (/[›>]/.test(crumb[2] ?? '') || /^https?:\/\//i.test(line.trim()))) {
      const segments: string[] = [];
      for (const raw of (crumb[2] ?? '').split(/[›>]/).map((s) => s.trim()).filter(Boolean)) {
        if (/[…]|\.\.\./.test(raw) || /\s/.test(raw)) break;
        segments.push(encodeURIComponent(raw));
      }
      const next = lines[i + 1] && !BREADCRUMB.test(lines[i + 1]!.trim()) ? lines[i + 1]! : '';
      out.push({ href: `https://${crumb[1]!.toLowerCase()}/${segments.join('/')}`, text: next, context: lines.slice(i + 1, i + 4).join(' ') });
      return;
    }
    for (const m of line.matchAll(FULL_URL)) out.push({ href: m[0].replace(/[),.;:]+$/, ''), text: line.trim(), context: line.trim() });
  });
  return out;
}

/** Does the page look like a sign-in page (Chrome showed no fields we can see, so the URL and the words decide)? */
export function looksLikeSignIn(finalUrl: string, lines: string[]): boolean {
  try {
    const u = new URL(finalUrl);
    if (SIGN_IN_HOST.test(u.hostname) || SIGN_IN_PATH.test(u.pathname)) return true;
  } catch { /* not a URL */ }
  return lines.some((l) => PASSWORD_LINE.test(l.trim()));
}

/** Read what OUR tab shows through the hands. */
export async function readOpenedTab(tab: OpenedTab, info: ChromeTabInfo): Promise<ChromeRawRead & { lines: OcrLine[] }> {
  const { hands, ref, cgWindowId, deps } = tab;
  const win = await hands.inspect(ref.pid, cgWindowId);
  if (win) {
    const ax = accessibilityPageText(win);
    if (ax.passwordField) return { state: 'SIGN_IN_REQUIRED', reason: 'The page asks for a password. Sign in directly in Chrome; Solomon never types passwords.', lines: [] };
    if (ax.text.length >= 200) {
      if (looksLikeSignIn(info.url, ax.text.split('\n'))) return { state: 'SIGN_IN_REQUIRED', reason: 'The page asks you to sign in. Sign in once in Chrome; Solomon never types passwords.', lines: [] };
      return { state: 'READ', url: info.url, title: info.title, text: ax.text, links: visibleLinks(ax.text.split('\n')), via: 'accessibility', lines: [] };
    }
  }
  const shot = await hands.capture(ref.pid, cgWindowId);
  if (shot) {
    const ocr = await deps.ocr(shot.png, { languageCorrection: true });
    shot.png.fill(0);
    const lines = visionPageLines(ocr.lines, contentTop(win, shot.height));
    const textLines = lines.map((l) => l.text.trim());
    if (looksLikeSignIn(info.url, textLines)) return { state: 'SIGN_IN_REQUIRED', reason: 'The page asks you to sign in. Sign in once in Chrome; Solomon never types passwords.', lines };
    if (textLines.length) return { state: 'READ', url: info.url, title: info.title, text: textLines.join('\n'), links: visibleLinks(textLines), via: 'vision', lines };
  }
  if (looksLikeSignIn(info.url, [])) return { state: 'SIGN_IN_REQUIRED', reason: 'The page asks you to sign in. Sign in once in Chrome; Solomon never types passwords.', lines: [] };
  // Nothing readable: Chrome's own title and URL of our tab, said as exactly that.
  return { state: 'READ', url: info.url, title: info.title, text: '', links: [], via: 'title-only', lines: [] };
}

export interface ChromeReadOptions { deadlineMs: number; signal?: AbortSignal; /** Extra settle for app pages that render after load. */ settleMs?: number }

/**
 * Read one (already screened) URL in a tab of the operator's Chrome that this function opens and closes.
 * Never throws: a miss is BLOCKED with a reason.
 */
export async function readPageByHands(url: string, options: ChromeReadOptions, deps: ChromeByHandsDeps = chromeByHandsDeps()): Promise<ChromeRawRead> {
  if (waiting >= CHROME_BY_HANDS_MAX_QUEUE) return { state: 'BLOCKED', reason: 'Chrome already has a full queue of reads; not adding another.' };
  return withChromeTab(async () => {
    const start = deps.now();
    const left = () => options.deadlineMs - (deps.now() - start);
    if (options.signal?.aborted) return { state: 'BLOCKED', reason: 'The turn ended before Chrome was asked.' } as ChromeRawRead;
    let tab: OpenedTab;
    try { tab = await openChromeTab(deps); } catch (error) { return { state: 'BLOCKED', reason: error instanceof Error ? error.message : String(error) } as ChromeRawRead; }
    try {
      const info = await tab.deps.apple.navigate(tab.ref, url, Math.max(1000, Math.min(left() - 1500, 20_000)));
      if (!info) return { state: 'BLOCKED', reason: 'The Chrome tab I opened went away before the page loaded.' } as ChromeRawRead;
      const settle = Math.min(options.settleMs ?? 0, Math.max(0, left() - 2500));
      if (settle > 0) await deps.sleep(settle);
      if (options.signal?.aborted) return { state: 'BLOCKED', reason: 'The turn ended before Chrome finished the read.' } as ChromeRawRead;
      const fresh = (await tab.deps.apple.tabInfo(tab.ref)) ?? info;
      const read = await readOpenedTab(tab, fresh);
      const { lines: _lines, ...raw } = read;
      return raw;
    } catch (error) {
      return { state: 'BLOCKED', reason: `Chrome could not read the page: ${error instanceof Error ? error.message : String(error)}`.slice(0, 240) } as ChromeRawRead;
    } finally {
      await closeChromeTab(tab);
    }
  });
}

/** Test seam: reset the queue (a hung test job must not wedge the next test). */
export function __resetChromeByHandsQueue(): void { chain = Promise.resolve(); waiting = 0; }
