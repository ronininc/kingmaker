// CHROME PAGE HANDS — Sol Ghost acting on the PAGE of one exact window of the operator's own Google Chrome, through
// Hands of Horus (Peekaboo), under the same device-action governance as every Mac app (executeDeviceAction):
// perception is benign; each click is one committing step that runs only when the operator's spoken yes authorises
// exactly that step (confirmStepIndex), and a multi-click flow is the documented resume, one gated commit at a time.
//
// Chrome rarely exposes a page's web content to the accessibility tree (read live 2026-10-08: Discord showed only
// Chrome's own 43 controls). So a control on the page is found in this order:
//   1. the accessibility tree of THAT window, below the toolbar (an element id, clicked by id);
//   2. otherwise the words a person sees: a fresh exact-window capture (`see`, a READ tool) read with local Apple
//      Vision text recognition, exactly one line equal to the label, below the toolbar; clicked at that point through
//      the capture's own coordinate reference (Peekaboo's background delivery, no pointer moved). Two equal lines are
//      ambiguity and are never guessed.
// `context:<label>` asks for the secondary (right) click: the PAGE's own context menu (Discord's is page content).
//
// Fences, all fail closed, on top of operator-chrome-fence.ts (re-checked on a FRESH read before every press):
//  - only Sol Ghost (headless + these hands) and only Google Chrome; every other browser stays fenced;
//  - the money/credential label fence on the step (before any session opens) AND on the words actually pressed;
//  - never on a page showing a password field or a sign-in page, never on a chrome:// / password-manager page, never
//    on the address bar or Chrome's own controls (tab strip, toolbar: anything above the toolbar is not the page);
//  - never typing, never a key chord, a menu bar item or a window action here.
import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot, type DeviceRunState } from './device-action-executor.js';
import type { DeviceAction, DeviceActionStep } from './device-action-governance.js';
import { prohibitedLabelStep } from './ghost-control-actuator.js';
import type { GhostControlSession } from './ghost-control-mcp-client.js';
import { PROHIBITED_CONTROL_SPOKEN, prohibitedControlLabel } from './control-surface/authority/prohibited-control-label.js';
import { ghostResultImage } from './control-surface/providers/mac/ghost-backend.js';
import { matchElements, saveEvidenceImage, type MacNode } from './control-surface/providers/mac/backend.js';
import { chromeDriveRefusal, isOperatorChromeApp, operatorChromeDriveEnabled } from './operator-chrome-fence.js';
import { externalBrowserRefused } from './mac-control-intent.js';
import { PeekabooControlSession, parsePeekabooTree, peekabooMeta, peekabooOutcome, peekabooText, stripBidi, type PeekabooTree } from './peekaboo-hands-client.js';
import { defaultChromeOcr, looksLikeSignIn, type ChromeOcr, type OcrLine } from './chrome-by-hands.js';

type Box = { x: number; y: number; width: number; height: number };

/** One fresh read of the window: its element tree, the words on its page, and the capture's coordinate reference. */
export interface ChromePageRead {
  tree: PeekabooTree;
  /** Recognised lines BELOW the toolbar (normalized to the capture, top-left origin). */
  lines: OcrLine[];
  /** The capture's coordinate reference (a fresh exact-window `see`), or null. */
  reference: string | null;
  delivered: { width: number; height: number } | null;
  png: Buffer | null;
  /** Where the page starts in the capture (fraction of its height). */
  contentTop: number;
}

const fold = (s: unknown): string => stripBidi(s).normalize('NFKC').toLowerCase().replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim();

function rawBounds(tree: PeekabooTree, ref: string): Box | null {
  const b = (tree.raw.get(ref) as unknown as { bounds?: Partial<Box> } | undefined)?.bounds;
  return b && [b.x, b.y, b.width, b.height].every((v) => typeof v === 'number') ? b as Box : null;
}

/** The bottom edge of Chrome's toolbar (global points), or null. */
function toolbarBottom(tree: PeekabooTree): number | null {
  const bar = tree.nodes.find((n) => n.role === 'AXToolbar');
  const b = bar ? rawBounds(tree, bar.ref) : null;
  return b ? b.y + b.height : null;
}

/** Page nodes: everything whose top is below the toolbar. Chrome's own controls (tab strip, toolbar) are not the page. */
export function pageNodesOf(tree: PeekabooTree): MacNode[] {
  const bottom = toolbarBottom(tree);
  if (bottom === null) return [];
  return tree.nodes.filter((n) => { const b = rawBounds(tree, n.ref); return !!b && b.y >= bottom && n.role !== 'AXWindow'; });
}

/**
 * Exactly one recognised page line equal to `label`, or carrying it with at most 5 extra characters (an emoji or a
 * count badge). Alternatives are separated by `|`; an alternative ending in `*` matches a line that STARTS with it
 * (a two-tap button relabelled "Tap again to send…"). Two matching lines are ambiguity, never guessed. Pure.
 */
export function findPageLine(lines: OcrLine[], label: string): { line?: OcrLine; why?: string } {
  for (const alt of label.split('|').map((s) => s.trim()).filter(Boolean)) {
    const prefix = alt.endsWith('*');
    const want = fold(prefix ? alt.slice(0, -1) : alt);
    if (!want) continue;
    const exact = lines.filter((l) => (prefix ? fold(l.text).startsWith(want) : fold(l.text) === want));
    if (exact.length === 1) return { line: exact[0] };
    if (exact.length > 1) return { why: `"${alt.replace(/\*$/, '')}" shows ${exact.length} times on the page, so I won't guess which` };
    if (prefix) continue;
    const near = lines.filter((l) => { const t = fold(l.text); return t.length - want.length <= 5 && new RegExp(`(?:^|[^a-z0-9])${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`).test(t); });
    if (near.length === 1) return { line: near[0] };
    if (near.length > 1) return { why: `"${alt}" shows ${near.length} times on the page, so I won't guess which` };
  }
  return { why: `"${label.split('|')[0]!.replace(/\*$/, '')}" is not on the page` };
}

/** The hands session for one Chrome window: READ tools to see, `click` to press. */
export class ChromePageSession {
  private started = false;
  constructor(readonly session: GhostControlSession = new PeekabooControlSession(), private readonly ocr: ChromeOcr = defaultChromeOcr) {}

  async start(): Promise<boolean> {
    if (this.started) return true;
    if (!this.session.available || !(await this.session.start())) return false;
    const tools = new Map((await this.session.listTools()).map((t) => [t.name, t] as const));
    // Role check: perception only through READ tools, a press only through Peekaboo's COMMIT `click`.
    if (tools.get('see')?.role !== 'READ' || tools.get('inspect_ui')?.role !== 'READ' || tools.get('click')?.role !== 'COMMIT') return false;
    this.started = true;
    return true;
  }

  /** The exact CoreGraphics window of `pid` whose title carries `title` (an exact-window receipt), or null. */
  async pinByTitle(pid: number, title: string): Promise<number | null> {
    if (!(await this.start())) return null;
    const core = stripBidi(title).replace(/^\(\d+\+?\)\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!core) return null;
    const r = await this.session.call('inspect_ui', { app_target: `PID:${pid}:${core}` }, 30_000);
    if (!r.ok) return null;
    const receipt = peekabooMeta(r.result).target_receipt as { pid?: unknown; window_id?: unknown } | undefined;
    const tree = parsePeekabooTree(r.result);
    const wid = Number(receipt?.window_id) || null;
    return Number(receipt?.pid) === pid && wid && fold(tree.window).includes(fold(core)) ? wid : null;
  }

  /** A fresh read of ONE exact window: tree + capture + the words below the toolbar. Throws on drift. */
  async read(pid: number, windowId: number): Promise<ChromePageRead> {
    if (!(await this.start())) throw new Error('Hands of Horus is not reachable, so nothing was read.');
    const r = await this.session.call('see', { app_target: `PID:${pid}`, window_id: windowId, include_elements: true }, 60_000);
    if (!r.ok) throw new Error(`Hands of Horus could not see the Chrome window: ${(peekabooText(r.result) || r.error || 'unknown').slice(0, 160)}`);
    const meta = peekabooMeta(r.result);
    const receipt = meta.target_receipt as { pid?: unknown; window_id?: unknown } | undefined;
    if (Number(receipt?.pid) !== pid || Number(receipt?.window_id) !== windowId) throw new Error('target drift: the capture was not of the pinned Chrome window');
    const tree = parsePeekabooTree(r.result);
    const ctx = meta.coordinate_context as { reference_id?: unknown; delivered_image_size?: { width?: unknown; height?: unknown }; logical_bounds?: Partial<Box> } | undefined;
    const img = ghostResultImage(r.result);
    const png = img ? Buffer.from(img.data, 'base64') : null;
    const delivered = ctx?.delivered_image_size && Number(ctx.delivered_image_size.width) > 0 ? { width: Number(ctx.delivered_image_size.width), height: Number(ctx.delivered_image_size.height) } : null;
    const lb = ctx?.logical_bounds;
    const bottom = toolbarBottom(tree);
    const contentTop = lb && bottom !== null && Number(lb.height) > 0 ? Math.max(0, Math.min(0.5, (bottom - Number(lb.y)) / Number(lb.height))) : 0.12;
    let lines: OcrLine[] = [];
    if (png) {
      const ocr = await this.ocr(png, { languageCorrection: true });
      lines = ocr.lines.filter((l) => l.y >= contentTop && l.text.trim()).sort((a, b) => (Math.abs(a.y - b.y) < Math.max(a.h, b.h) * 0.5 ? a.x - b.x : a.y - b.y));
    }
    return { tree, lines, reference: typeof ctx?.reference_id === 'string' && ctx.reference_id ? ctx.reference_id : tree.snapshot, delivered, png, contentTop };
  }

  /** One press. `on` = an element id from `snapshot`; `at` = image pixels of the capture `reference`. */
  async press(target: { on: string; snapshot: string } | { at: { x: number; y: number }; reference: string }, opts: { right: boolean; pid: number }): Promise<{ ok: boolean; detail: string }> {
    const args: Record<string, unknown> = 'on' in target
      ? { on: target.on, snapshot: target.snapshot, pid: opts.pid }
      : { coords: `${Math.round(target.at.x)},${Math.round(target.at.y)}`, coordinate_space: 'image_pixels', coordinate_reference: target.reference, pid: opts.pid };
    if (opts.right) args.right = true;
    const o = peekabooOutcome(await this.session.call('click', args, 30_000));
    if (o.outcome === 'confirmed' || o.outcome === 'dispatched') return { ok: true, detail: o.outcome };
    if (o.outcome === 'not_dispatched') return { ok: false, detail: `Hands of Horus did not press it (${o.detail || 'refused'}); nothing was pressed.` };
    return { ok: false, detail: `Hands of Horus's press failed after it may have started: ${o.detail || 'unknown'}. Look at the screen before trying again.` };
  }

  async close(): Promise<void> { this.started = false; await this.session.close(); }
}

/** Why a press on this read is refused (a sentence), or null. The password/sign-in/settings/address-bar fences. */
export function pageRefusal(read: ChromePageRead, url: string | null): string | null {
  const why = chromeDriveRefusal({ nodes: read.tree.nodes, kind: 'click' });
  if (why) return why;
  if (looksLikeSignIn(url ?? '', read.lines.map((l) => l.text.trim()))) return 'This page is asking you to sign in. I never act on a sign-in page; that part is yours, and nothing was done.';
  return null;
}

/**
 * The DeviceActuator for one pinned Chrome window. `commit` runs only after the executor's gate allowed that one
 * step. Reads are fresh every time (one press stales a capture).
 */
export function createChromePageActuator(page: ChromePageSession, where: { pid: number; windowId: number; url: () => Promise<string | null> }): DeviceActuator {
  let last: ChromePageRead | null = null;
  const fresh = async () => { last = await page.read(where.pid, where.windowId); return last; };
  const text = (r: ChromePageRead) => r.lines.map((l) => l.text.trim()).join('\n');
  return {
    async navigate(): Promise<void> { await fresh(); },
    async read(target?: string): Promise<string> {
      const r = await fresh();
      const all = text(r);
      if (!target) return all;
      const want = fold(target);
      return all.split('\n').filter((l) => fold(l).includes(want)).join('\n');
    },
    async typeDraft(): Promise<void> { throw new Error('Typing in a Chrome page is not part of this lane; nothing was typed.'); },
    async screenshot(): Promise<DeviceActuatorScreenshot> {
      const r = last ?? await fresh().catch(() => null);
      if (!r?.png) return { path: '', previewUrl: '' };
      const saved = saveEvidenceImage('chrome-page-evidence', r.png.toString('base64'), 'image/png');
      return { path: saved.path, previewUrl: saved.url };
    },
    async commit(step: DeviceActionStep): Promise<{ landed: boolean; detail: string }> {
      const raw = String(step.target ?? '').trim();
      if (!raw || /^(?:hotkey|window|menu):/i.test(raw)) {
        return { landed: false, detail: chromeDriveRefusal({ nodes: [], kind: /^menu:/i.test(raw) ? 'menu' : /^window:/i.test(raw) ? 'window' : 'hotkey' })! };
      }
      const right = /^context:/i.test(raw);
      const label = raw.replace(/^context:/i, '').trim();
      const r = await fresh();
      const refusal = pageRefusal(r, await where.url().catch(() => null));
      if (refusal) return { landed: false, detail: refusal };
      // 1. The accessibility tree of THIS window, page area only.
      const nodes = pageNodesOf(r.tree);
      const press = (t: { on: string; snapshot: string } | { at: { x: number; y: number }; reference: string }) => page.press(t, { right, pid: where.pid });
      let pressed: { ok: boolean; detail: string } | null = null;
      let pressedLabel = '';
      for (const alt of label.split('|').map((s) => s.trim()).filter(Boolean)) {
        const found = nodes.length ? matchElements(nodes, { label: alt }) : { status: 'NOT_FOUND' as const };
        if (found.status === 'AMBIGUOUS') return { landed: false, detail: `More than one control on the page matches "${alt}", so I won't guess; nothing was pressed.` };
        if (found.status === 'FOUND' && found.node && r.tree.snapshot) {
          const node = found.node;
          if (node.secure) return { landed: false, detail: 'That is a secure (password) field. I never act on it; nothing was pressed.' };
          const reasons = prohibitedControlLabel(node.label);
          if (reasons) return { landed: false, detail: `PROHIBITED_CONTROL_LABEL: "${node.label}" ${reasons.join('; ')}. Nothing was pressed.` };
          const why = chromeDriveRefusal({ nodes: r.tree.nodes, kind: 'click', target: node });
          if (why) return { landed: false, detail: why };
          pressedLabel = node.label;
          pressed = await press({ on: r.tree.raw.get(node.ref)!.id, snapshot: r.tree.snapshot });
          break;
        }
      }
      // 2. The words on the page, read from a fresh capture of this exact window.
      if (!pressed) {
        const hit = findPageLine(r.lines, label);
        if (!hit.line) return { landed: false, detail: `I couldn't find it on the page: ${hit.why}. Nothing was pressed.` };
        if (!r.reference || !r.delivered) return { landed: false, detail: 'The capture carried no coordinate reference, so I would be guessing where to press; nothing was pressed.' };
        const words = hit.line.text.trim();
        const reasons = prohibitedControlLabel(words);
        if (reasons) return { landed: false, detail: `PROHIBITED_CONTROL_LABEL: "${words}" ${reasons.join('; ')}. Nothing was pressed.` };
        const why = chromeDriveRefusal({ nodes: r.tree.nodes, kind: 'click', target: { ref: 'ocr', role: 'AXStaticText', label: words, value: null, focused: false, secure: false } });
        if (why) return { landed: false, detail: why };
        if (hit.line.y < r.contentTop) return { landed: false, detail: `"${words}" is part of Chrome itself, not the page. Nothing was pressed.` };
        const cx = (hit.line.x + hit.line.w / 2) * r.delivered.width;
        const cy = (hit.line.y + hit.line.h / 2) * r.delivered.height;
        pressedLabel = words;
        pressed = await press({ at: { x: cx, y: cy }, reference: r.reference });
      }
      if (!pressed.ok) return { landed: false, detail: pressed.detail };
      const how = right ? `opened the menu on "${pressedLabel}"` : `pressed "${pressedLabel}"`;
      if (step.verifyText) {
        const before = r.lines.filter((l) => fold(l.text).includes(fold(step.verifyText))).length;
        const after = (await fresh().catch(() => null))?.lines.filter((l) => fold(l.text).includes(fold(step.verifyText))).length ?? 0;
        const landed = after > before;
        return { landed, detail: landed ? `verified: "${step.verifyText}" present after the action (${how})` : `UNVERIFIED: "${step.verifyText}" not newly present after the action (${how})` };
      }
      return { landed: true, detail: `${how}; UI-observed only` };
    },
  };
}

export interface ChromePageRunOptions {
  pid: number;
  windowId: number;
  /** The tab's current URL (for the sign-in fence), read fresh before a press. */
  url?: () => Promise<string | null>;
  confirmed?: boolean;
  confirmStepIndex?: number;
  resumeFrom?: number;
  page?: ChromePageSession;
}

/**
 * Run one governed action on one pinned Chrome window (the runPeekabooControlAction contract). The first call
 * (unconfirmed) stops at AWAITING_CONFIRM having only looked; `{ confirmed, confirmStepIndex }` fires exactly that one
 * committing step; `resumeFrom` continues a multi-commit flow one gated step at a time.
 */
export async function runChromePageAction(action: DeviceAction, opts: ChromePageRunOptions): Promise<DeviceRunState & { ghostAvailable: boolean }> {
  const refused = (reason: string, narration: string): DeviceRunState & { ghostAvailable: boolean } => (
    { phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null, narration, applied: false, reason, ghostAvailable: true });
  if (!isOperatorChromeApp(action.appTarget) || !operatorChromeDriveEnabled() || externalBrowserRefused(action)) {
    return refused('EXTERNAL_BROWSER_REFUSED', "I only act on pages in your own Chrome, and only in Kingmaker. Nothing was done.");
  }
  if (action.steps.some((s) => s.kind === 'type_draft' || s.kind === 'submit' || s.kind === 'send' || s.kind === 'pay' || s.kind === 'purchase' || s.kind === 'transfer')) {
    return refused('PAGE_STEP_NOT_ALLOWED', 'In your Chrome pages I only click controls I read back to you; typing, sending and paying are not part of this. Nothing was done.');
  }
  const label = prohibitedLabelStep(action);
  if (label) return refused(`PROHIBITED_CONTROL_LABEL: step ${label.index} ${label.reasons.join('; ')}`, PROHIBITED_CONTROL_SPOKEN);
  const owned = !opts.page;
  const page = opts.page ?? new ChromePageSession();
  try {
    if (!(await page.start())) {
      return { phase: 'FAILED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null, narration: 'Hands of Horus, the Mac control server, is not installed, would not start, or does not offer a safe read/press pair.', applied: false, reason: 'HANDS_OF_HORUS_UNAVAILABLE', ghostAvailable: false };
    }
    const actuator = createChromePageActuator(page, { pid: opts.pid, windowId: opts.windowId, url: opts.url ?? (async () => null) });
    const state = await executeDeviceAction(action, actuator, { confirmed: opts.confirmed, confirmStepIndex: opts.confirmStepIndex, resumeFrom: opts.resumeFrom });
    return { ...state, ghostAvailable: true };
  } finally {
    if (owned) await page.close().catch(() => undefined);
  }
}

/**
 * Run every committing step of `action` in order under ONE spoken yes that read the whole flow back (the WhatsApp
 * app's two-part pattern, generalised): each commit is still its own gated step (confirmStepIndex = that step), and
 * the flow stops at the first one that does not land. Returns the last run state.
 */
export async function runConfirmedFlow(
  action: DeviceAction,
  run: (o: { confirmed: true; confirmStepIndex: number; resumeFrom?: number }) => Promise<DeviceRunState & { ghostAvailable: boolean }>,
): Promise<DeviceRunState & { ghostAvailable: boolean; commitsLanded: number }> {
  const commits = action.steps.map((s, i) => ({ s, i })).filter(({ s }) => !['navigate', 'read', 'scroll', 'hover', 'focus', 'select', 'type_draft'].includes(s.kind)).map(({ i }) => i);
  if (!commits.length) return { ...(await run({ confirmed: true, confirmStepIndex: -1 })), commitsLanded: 0 };
  let state = await run({ confirmed: true, confirmStepIndex: commits[0]! });
  let landed = state.phase === 'COMPLETED' || (state.phase === 'AWAITING_CONFIRM' && state.pendingStep === commits[1]) ? 1 : 0;
  for (let k = 1; k < commits.length; k += 1) {
    if (state.phase !== 'AWAITING_CONFIRM' || state.pendingStep !== commits[k]) break;
    state = await run({ confirmed: true, confirmStepIndex: commits[k]!, resumeFrom: commits[k]! });
    if (state.phase === 'COMPLETED' || (state.phase === 'AWAITING_CONFIRM' && state.pendingStep === commits[k + 1])) landed += 1;
  }
  return { ...state, commitsLanded: landed };
}
