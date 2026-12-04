// PEEKABOO CONTROL ACTUATOR — Peekaboo as the `mac_app` DeviceActuator, under the SAME device-action governance as
// ghost-os (ghost-control-actuator.ts): benign perception runs, the first committing step HALTS at the evidence square,
// and one operator yes unlocks exactly one committing step (executeDeviceAction). The fences are the ghost ones:
//  - EXTERNAL BROWSER: an action on Chrome/Safari/… is refused before any session opens; a navigate never launches one.
//    Sol Ghost (headless + these hands) is the one exception, for the operator's own Google Chrome only
//    (operator-chrome-fence.ts): perception is benign, a click / typed draft is one governed commit per yes, and
//    Chrome's own refusals (password page, chrome:// pages, address bar, browser UI, key chords) apply at the press.
//  - MONEY / CREDENTIAL LABEL: prohibitedLabelStep refuses the whole action before any session opens; the control a
//    step resolves to is checked again at press time (a "Continue" that matched "Continue to payment" is refused).
//  - Never typing into a secure field, a password manager or a privacy pane; a text field whose secure-ness cannot
//    be proven is not typed into either. A draft never contains a newline.
//  - The money tier (SOLOMON_MONEY_POLICY=spoken-second-confirm) claims its broker approval right before its press.
//  - verifyText: the text must NEWLY appear after the action, read fresh from the target process; a draft still sitting
//    in a text field is not evidence. Peekaboo's verify_state is its event-style wait (exact label, new only).
//  - The tool map is ROLE-CHECKED (validatePeekabooToolMap): a benign primitive can only reach a READ tool or a read
//    operation Solomon fixes itself; a refused map refuses the session.
// Peekaboo specifics: every acting call addresses the PINNED process (`PID:<n>` / pid) with an element id from a fresh
// snapshot of that process (one mutation stales a snapshot), so a relaunched app or a changed window is drift, not a
// guess. Peekaboo's background authority cannot cold-launch an app, so a navigate to an app that is not running
// starts it through LaunchServices (session.launchApp: `open -a`), then waits on Peekaboo's verify_state.
import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot, type DeviceRunState } from './device-action-executor.js';
import type { DeviceAction, DeviceActionStep, DeviceStepKind } from './device-action-governance.js';
import { PROHIBITED_CONTROL_SPOKEN, prohibitedControlLabel } from './control-surface/authority/prohibited-control-label.js';
import type { DeviceActionAuditEntry, DeviceActionAuditSink } from './device-action-ledger.js';
import type { GhostControlSession, GhostControlTool } from './ghost-control-mcp-client.js';
import { claimGhostMoneyPress, prohibitedLabelStep, type GhostMoneyApproval, type GhostSessionFactory } from './ghost-control-actuator.js';
import { ghostResultImage } from './control-surface/providers/mac/ghost-backend.js';
import { importEvidenceFile, isPasswordManagerApp, isPrivacyPane, matchElements, saveEvidenceImage, type MacNode } from './control-surface/providers/mac/backend.js';
import { externalBrowserRefused, isExternalBrowserApp } from './mac-control-intent.js';
import { chromeDriveRefusal, isOperatorChromeApp, operatorChromeDriveEnabled } from './operator-chrome-fence.js';
import { moneyControlHits } from './control-surface/authority/effect-model.js';
import { moneyTierEnabled } from './control-surface/authority/money-policy.js';
import {
  PEEKABOO_NEVER, PEEKABOO_TOOL_ROLES, PeekabooControlSession, READ_OPERATIONS, TEXT_ENTRY_ROLES,
  parsePeekabooApps, parsePeekabooTree, peekabooChord, peekabooOutcome, peekabooSecureKnown, peekabooText, sameAppName, stripBidi,
  type PeekabooTree,
} from './peekaboo-hands-client.js';

/** Which Peekaboo tool backs each actuator primitive. */
export interface PeekabooToolMap {
  inspect?: string;    // read the target process's element map (READ: inspect_ui)
  capture?: string;    // pin the live screen (READ: image)
  verify?: string;     // wait on structured predicates (READ: verify_state)
  apps?: string;       // list running apps (a READ operation of `app`: action 'list' only)
  insertText?: string; // type a draft into one field (TYPE: type, or paste into the focused field)
  press?: string;      // click one control (COMMIT: click)
  hotkey?: string;     // a key chord (COMMIT: press)
  window?: string;     // window management (COMMIT: window)
  menu?: string;       // menu bar item by path (COMMIT: menu)
}

type PrimitiveRole = 'READ' | 'READ_OP' | 'TYPE' | 'COMMIT';
const PRIMITIVES: Record<keyof PeekabooToolMap, { env: string; role: PrimitiveRole; exact: string; op?: string }> = {
  inspect: { env: 'SOLOMON_PEEKABOO_TOOL_INSPECT', role: 'READ', exact: 'inspect_ui' },
  capture: { env: 'SOLOMON_PEEKABOO_TOOL_CAPTURE', role: 'READ', exact: 'image' },
  verify: { env: 'SOLOMON_PEEKABOO_TOOL_VERIFY', role: 'READ', exact: 'verify_state' },
  apps: { env: 'SOLOMON_PEEKABOO_TOOL_APPS', role: 'READ_OP', exact: 'app', op: 'list' },
  insertText: { env: 'SOLOMON_PEEKABOO_TOOL_INSERT', role: 'TYPE', exact: 'type' },
  press: { env: 'SOLOMON_PEEKABOO_TOOL_PRESS', role: 'COMMIT', exact: 'click' },
  hotkey: { env: 'SOLOMON_PEEKABOO_TOOL_HOTKEY', role: 'COMMIT', exact: 'press' },
  window: { env: 'SOLOMON_PEEKABOO_TOOL_WINDOW', role: 'COMMIT', exact: 'window' },
  menu: { env: 'SOLOMON_PEEKABOO_TOOL_MENU', role: 'COMMIT', exact: 'menu' },
};

/** The primitive→tool map from the advertised tools: exact Peekaboo names, an env override per primitive. */
export function resolvePeekabooToolMap(tools: GhostControlTool[], env: NodeJS.ProcessEnv = process.env): PeekabooToolMap {
  const names = new Set(tools.filter((t) => t.role !== 'PROHIBITED' && !PEEKABOO_NEVER.has(t.name)).map((t) => t.name));
  const map: PeekabooToolMap = {};
  for (const [k, spec] of Object.entries(PRIMITIVES) as Array<[keyof PeekabooToolMap, (typeof PRIMITIVES)[keyof PeekabooToolMap]]>) {
    const override = String(env[spec.env] ?? '').trim();
    if (override) map[k] = override;
    else if (names.has(spec.exact)) map[k] = spec.exact;
  }
  return map;
}

/**
 * Role check (the ghostToolMap rule, for Peekaboo). Every bound tool must be advertised, never PROHIBITED and never
 * one Solomon refuses outright (agent, analyze, browser, clipboard). A READ primitive (run WITHOUT confirmation) binds
 * only a READ tool; a READ_OP primitive binds only a multi-action tool whose fixed action is a read; the draft-typing
 * primitive binds only a typing tool; a committing primitive binds a COMMIT tool that is not a typing tool.
 * Returns the violations ('role_mismatch: …'); empty = ok.
 */
export function validatePeekabooToolMap(map: PeekabooToolMap, tools: GhostControlTool[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const problems: string[] = [];
  for (const [k, spec] of Object.entries(PRIMITIVES) as Array<[keyof PeekabooToolMap, (typeof PRIMITIVES)[keyof PeekabooToolMap]]>) {
    const name = map[k];
    if (!name) continue;
    const tool = byName.get(name);
    if (!tool) { problems.push(`role_mismatch: ${k} is bound to "${name}", which this Hands of Horus server does not advertise`); continue; }
    if (tool.role === 'PROHIBITED' || PEEKABOO_NEVER.has(name)) { problems.push(`role_mismatch: ${k} is bound to the prohibited tool "${name}"`); continue; }
    const table = PEEKABOO_TOOL_ROLES[name];
    if (spec.role === 'READ' && tool.role !== 'READ') problems.push(`role_mismatch: benign primitive ${k} is bound to the ${tool.role} tool "${name}" (it would run without confirmation)`);
    if (spec.role === 'READ_OP' && !(READ_OPERATIONS[name] ?? []).includes(spec.op ?? '')) problems.push(`role_mismatch: benign primitive ${k} is bound to "${name}", which has no read-only "${spec.op}" operation`);
    if (spec.role === 'TYPE' && table !== 'TYPE') problems.push(`role_mismatch: draft typing is bound to "${name}", which is not a typing tool`);
    if (spec.role === 'COMMIT' && (tool.role !== 'COMMIT' || table === 'TYPE')) problems.push(`role_mismatch: committing primitive ${k} is bound to the ${table === 'TYPE' ? 'typing' : tool.role} tool "${name}"`);
  }
  return problems;
}

const MONEY_KINDS = new Set<DeviceStepKind>(['pay', 'purchase', 'transfer']);
const WINDOW_ACTIONS = new Set(['close', 'minimize', 'restore', 'maximize']);
const fold = (s: unknown): string => stripBidi(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * How many displayed elements show `want`, per element identity (role, label, value). Evidence is what is displayed,
 * never a draft sitting in a text field or a secure value.
 */
function showing(tree: PeekabooTree | null, want: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of tree?.nodes ?? []) {
    if (n.secure || TEXT_ENTRY_ROLES.has(n.role)) continue;
    if (!fold(`${n.label} ${n.value ?? ''}`).includes(want)) continue;
    const key = `${n.role}\u0000${n.label}\u0000${n.value ?? ''}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

/**
 * Did `want` NEWLY appear: more displayed elements show it after the action than before, for some element identity
 * (a second identical "ok" in a chat counts; the "4" button that was always there does not).
 */
export function newlyShown(before: PeekabooTree | null, after: PeekabooTree | null, want: string): boolean {
  const w = fold(want);
  if (!w) return false;
  const prior = showing(before, w);
  for (const [key, n] of showing(after, w)) if (n > (prior.get(key) ?? 0)) return true;
  return false;
}

/** Resolve ONE control by label: actionable controls first, then any element. Ambiguity is never guessed. */
function resolveControl(tree: PeekabooTree, label: string, prefer: (n: MacNode) => boolean): { node?: MacNode; why?: string } {
  const preferred = tree.nodes.filter(prefer);
  for (const pool of [preferred, tree.nodes]) {
    if (!pool.length) continue;
    const found = matchElements(pool, { label });
    if (found.status === 'FOUND') return { node: found.node };
    if (found.status === 'AMBIGUOUS') return { why: `more than one control matches "${label}" (${found.candidates.map((c) => c.label).slice(0, 4).join(', ')})` };
  }
  return { why: `no match for "${label}"` };
}

/**
 * Build the DeviceActuator that drives Peekaboo for `app`. `commit` is only reached after the executor's gate
 * allowed the step. Dispatch mirrors ghost-os: 'hotkey:<combo>' → press, 'window:<action>' → window, 'menu:A>B' →
 * menu, a send/submit with no target → Return, a target → one click on the ONE control it resolves to.
 */
export function createPeekabooActuator(
  session: GhostControlSession,
  map: PeekabooToolMap,
  app: string,
  opts: { money?: GhostMoneyApproval | null; launchApp?: (app: string) => Promise<void> } = {},
): DeviceActuator {
  let pid: number | null = null;
  // Sol Ghost driving the operator's own Chrome (the fence in runPeekabooControlAction already let it through).
  const chromeDrive = isOperatorChromeApp(app) && operatorChromeDriveEnabled();
  const launch = opts.launchApp ?? ((name: string) => (session instanceof PeekabooControlSession ? session.launchApp(name) : Promise.reject(new Error('no app launcher'))));

  const runningPid = async (name: string): Promise<number | null> => {
    if (!map.apps) return null;
    const r = await session.call(map.apps, { action: 'list' });
    if (!r.ok) return null;
    const hits = parsePeekabooApps(peekabooText(r.result)).filter((a) => sameAppName(a.name, name));
    if (hits.length === 1) return hits[0].pid;
    if (hits.length > 1 && map.inspect) {
      // Several processes share the name (Shortcuts runs two): Peekaboo's own resolution of the name decides.
      const t = await session.call(map.inspect, { app_target: name });
      const tree = t.ok ? parsePeekabooTree(t.result) : null;
      return tree?.pid && hits.some((h) => h.pid === tree.pid) ? tree.pid : null;
    }
    return null;
  };
  const pinned = async (): Promise<number> => {
    if (pid) return pid;
    const p = await runningPid(app);
    if (!p) throw new Error(`${stripBidi(app)} is not running, so Hands of Horus has nothing to act on.`);
    pid = p;
    return p;
  };
  /** A FRESH read of the pinned process: its element map and a snapshot an action may use once. */
  const tree = async (): Promise<PeekabooTree> => {
    if (!map.inspect) throw new Error('Hands of Horus exposes no inspect_ui; nothing was done.');
    const p = await pinned();
    const r = await session.call(map.inspect, { app_target: `PID:${p}`, include_elements: true, fresh: true });
    if (!r.ok) throw new Error(`Hands of Horus could not read ${stripBidi(app)}: ${(peekabooText(r.result) || r.error || 'unknown').slice(0, 200)}`);
    const t = parsePeekabooTree(r.result);
    if (t.pid !== null && t.pid !== p) throw new Error(`target drift: read pid ${t.pid}, not ${p}`);
    return t;
  };
  const textOf = (t: PeekabooTree, target?: string): string => {
    const lines = t.nodes.map((n) => `${n.role} ${n.label}${!n.secure && n.value ? ` = ${n.value}` : ''}`.trim());
    const want = fold(target);
    return [`${t.app}${t.window ? ` — ${t.window}` : ''}`, ...(want ? lines.filter((l) => fold(l).includes(want)) : lines)].join('\n');
  };
  const dispatch = async (tool: string | undefined, args: Record<string, unknown>, what: string): Promise<{ ok: boolean; detail: string }> => {
    if (!tool) return { ok: false, detail: `Hands of Horus exposes no ${what} tool; nothing was done.` };
    const o = peekabooOutcome(await session.call(tool, args));
    if (o.outcome === 'confirmed' || o.outcome === 'dispatched') return { ok: true, detail: o.outcome };
    if (o.outcome === 'not_dispatched') return { ok: false, detail: `Hands of Horus did not ${what} (${o.detail || 'refused'}); nothing was done.` };
    return { ok: false, detail: `Hands of Horus ${what} failed after it may have started: ${o.detail || 'unknown'}. Look at the screen before trying again.` };
  };
  const pressKeys = async (chord: string): Promise<{ ok: boolean; detail: string }> => {
    const t = await tree();
    if (!t.snapshot) return { ok: false, detail: 'Hands of Horus returned no snapshot to press keys against; nothing was pressed.' };
    return dispatch(map.hotkey, { keys: [chord], snapshot: t.snapshot }, `press ${chord}`);
  };

  return {
    async navigate(target: string): Promise<void> {
      const name = target || app;
      const chromeHere = chromeDrive && isOperatorChromeApp(name);
      if (isExternalBrowserApp(name) && !chromeHere) throw new Error(`I don't drive outside web browsers; ${name} was not opened.`);
      let p = await runningPid(name);
      // His Chrome is never cold-launched by the hands (LaunchServices can route to a headless Chrome instance).
      if (!p && chromeHere) throw new Error('Google Chrome is not open on this Mac, so there is nothing to act on.');
      if (!p) {
        await launch(name);
        // Peekaboo's own wait (100 ms samples, hard-capped) for the launched app's window — no Solomon polling loop.
        if (map.verify) await session.call(map.verify, { app: name, predicates: [{ kind: 'window_exists', expected: true }], timeout_ms: 8000 });
        p = await runningPid(name);
        if (!p) throw new Error(`${name} did not start.`);
      }
      if (sameAppName(name, app)) pid = p;
    },
    async read(target?: string): Promise<string> {
      return textOf(await tree(), target);
    },
    async typeDraft(target: string, text: string): Promise<void> {
      if (!map.insertText) throw new Error('Hands of Horus exposes no text-entry tool; refusing to draft blind.');
      if (/[\r\n]/.test(String(text ?? ''))) throw new Error('A draft never contains a newline (it could submit); refusing to type it as a draft.');
      const t = await tree();
      const where = t.app || stripBidi(app);
      if (isPasswordManagerApp(where)) throw new Error(`I never type into ${where}; credentials are yours to enter.`);
      if (isPrivacyPane(where, t.window)) throw new Error('I never type into the System Settings privacy and security panes.');
      if (isExternalBrowserApp(where) && !(chromeDrive && isOperatorChromeApp(where))) throw new Error(`I don't type in outside web browsers (${where}).`);
      let node: MacNode | undefined;
      if (target) {
        const r = resolveControl(t, target, (n) => TEXT_ENTRY_ROLES.has(n.role));
        if (!r.node) throw new Error(`Hands of Horus found no single field to type into: ${r.why}; nothing was typed.`);
        node = r.node;
      } else {
        const focused = t.nodes.filter((n) => n.focused);
        if (focused.length !== 1) throw new Error('Hands of Horus cannot tell which field has focus; nothing was typed.');
        node = focused[0];
      }
      const raw = t.raw.get(node.ref)!;
      if (node.secure) throw new Error('That is a secure (password) field. I never type into it; you have to.');
      if (!peekabooSecureKnown(raw)) throw new Error(`Hands of Horus cannot tell whether "${node.label}" is a password field, so nothing was typed.`);
      if (prohibitedControlLabel(node.label)) throw new Error(PROHIBITED_CONTROL_SPOKEN);
      if (chromeDrive) { const why = chromeDriveRefusal({ nodes: t.nodes, kind: 'type', target: node }); if (why) throw new Error(why); }
      const args = map.insertText === 'paste'
        ? (node.focused ? { pid: t.pid ?? pid, text } : null)
        : { snapshot: t.snapshot, on: raw.id, text };
      if (!args) throw new Error(`Hands of Horus pastes only into the focused field, and "${node.label}" is not focused; nothing was typed.`);
      const r = await dispatch(map.insertText, args, 'type');
      if (!r.ok) throw new Error(r.detail);
    },
    async screenshot(): Promise<DeviceActuatorScreenshot> {
      if (!map.capture) return { path: '', previewUrl: '' };
      const p = await pinned().catch(() => null);
      const res = await session.call(map.capture, { app_target: p ? `PID:${p}` : stripBidi(app), format: 'data' });
      if (!res.ok) return { path: '', previewUrl: '' };
      const img = ghostResultImage(res.result);
      if (img) { const saved = saveEvidenceImage('peekaboo-evidence', img.data, img.mimeType); return { path: saved.path, previewUrl: saved.url }; }
      const reported = (peekabooText(res.result).match(/(\/[^\s"']+\.(?:png|jpe?g))/i) ?? [])[1] ?? '';
      const imported = importEvidenceFile('peekaboo-evidence', reported);
      // A path that does not exist is reported with NO preview: never a fabricated evidence URL.
      return imported ? { path: imported.path, previewUrl: imported.url } : { path: reported, previewUrl: '' };
    },
    async commit(step: DeviceActionStep): Promise<{ landed: boolean; landedUrl?: string; detail: string }> {
      const moneyOn = moneyTierEnabled();
      if (MONEY_KINDS.has(step.kind) && !moneyOn) return { landed: false, detail: 'Moving money is never done by Solomon; this step is handed to you. Nothing was pressed.' };
      const target = String(step.target ?? '');
      const moneyStep = moneyOn && (MONEY_KINDS.has(step.kind) || moneyControlHits([target, step.describe]).length > 0);
      if (moneyStep && (!target || target.startsWith('hotkey:') || target.startsWith('window:'))) {
        return { landed: false, detail: 'A money step is pressed only on its named control; nothing was pressed.' };
      }
      // In his Chrome only a click on the page itself: a key chord, a menu, a window action or a bare Return could
      // close or change his other tabs.
      if (chromeDrive && (!target || target.startsWith('hotkey:') || target.startsWith('window:') || target.startsWith('menu:'))) {
        return { landed: false, detail: chromeDriveRefusal({ nodes: [], kind: target.startsWith('menu:') ? 'menu' : target.startsWith('window:') ? 'window' : 'hotkey' })! };
      }
      const before = step.verifyText ? await tree() : null;
      let act: () => Promise<{ ok: boolean; detail: string }>;
      if (target.startsWith('hotkey:')) {
        const chord = peekabooChord(target.slice('hotkey:'.length));
        if (!chord) return { landed: false, detail: `Unparseable key combination "${target}"; nothing was pressed.` };
        act = () => pressKeys(chord);
      } else if (target.startsWith('window:')) {
        const action = target.slice('window:'.length) || 'close';
        if (!WINDOW_ACTIONS.has(action)) return { landed: false, detail: `"${action}" is not a window action Solomon performs; nothing was done.` };
        act = async () => dispatch(map.window, { action, app: `PID:${await pinned()}` }, `${action} the window`);
      } else if (target.startsWith('menu:')) {
        const parts = target.slice('menu:'.length).split('>').map((p) => p.trim()).filter(Boolean);
        act = async () => dispatch(map.menu, { action: 'click', app: `PID:${await pinned()}`, path: parts.join(' > ') }, `choose ${parts.join(' > ')}`);
      } else if (!target && (step.kind === 'send' || step.kind === 'submit')) {
        act = () => pressKeys('return');
      } else if (target) {
        // `context:<label>` = the secondary (right) click that opens that control's own context menu (where-open
        // recipes: a Discord group chat's menu). Same resolution, same fences; only the button differs.
        const right = /^context:/i.test(target);
        const label = right ? target.replace(/^context:/i, '').trim() : target;
        act = async () => {
          const t = await tree();
          const r = resolveControl(t, label, (n) => t.raw.get(n.ref)?.is_actionable === true);
          if (!r.node) return { ok: false, detail: `Hands of Horus found no single control to press: ${r.why}; nothing was pressed.` };
          if (r.node.secure) return { ok: false, detail: 'That is a secure (password) field. I never act on it; nothing was pressed.' };
          const reasons = prohibitedControlLabel(r.node.label);
          if (reasons) return { ok: false, detail: `PROHIBITED_CONTROL_LABEL: "${r.node.label}" ${reasons.join('; ')}. Nothing was pressed.` };
          if (chromeDrive) { const why = chromeDriveRefusal({ nodes: t.nodes, kind: 'click', target: r.node }); if (why) return { ok: false, detail: why }; }
          if (!t.snapshot) return { ok: false, detail: 'Hands of Horus returned no snapshot to click against; nothing was pressed.' };
          return dispatch(map.press, { on: t.raw.get(r.node.ref)!.id, snapshot: t.snapshot, ...(t.pid ? { pid: t.pid } : {}), ...(right ? { right: true } : {}) }, `${right ? 'open the menu on' : 'press'} "${r.node.label}"`);
        };
      } else {
        return { landed: false, detail: `No target for the ${step.kind} step; nothing was pressed.` };
      }
      // The money claim is spent right before the one press it authorizes.
      if (moneyStep) {
        const claim = claimGhostMoneyPress(opts.money);
        if (!claim.ok) return { landed: false, detail: `This step moves money: it needs your yes and then your spoken confirmation of the amount and who it goes to (${claim.reason}). Nothing was pressed.` };
      }
      const r = await act();
      if (!r.ok) return { landed: false, detail: r.detail };
      // Never trust the tool's own success. With verifyText it must NEWLY appear in the pinned process; otherwise the
      // landing is reported as UI-observed only, honestly.
      if (step.verifyText) {
        const want = stripBidi(step.verifyText).trim();
        let landed = false;
        const exactBefore = (before?.nodes ?? []).some((n) => fold(n.label) === fold(want));
        if (map.verify && pid) {
          // Peekaboo's own wait: an exact label that was NOT there before is the cleanest proof; otherwise it only
          // waits for the window to hold still before the fresh read below.
          const predicate = exactBefore || !want ? { kind: 'window_exists', expected: true } : { kind: 'element_exists', selector: { label: want }, expected: true };
          const v = await session.call(map.verify, { pid, predicates: [predicate], timeout_ms: 3000, stable_samples: 2 });
          landed = !exactBefore && !!want && v.ok && /^\s*verification satisfied/i.test(peekabooText(v.result));
        }
        if (!landed) landed = newlyShown(before, await tree(), want);
        return { landed, detail: landed ? `verified: "${step.verifyText}" present after the action` : `UNVERIFIED: "${step.verifyText}" not newly present after the action` };
      }
      return { landed: true, detail: 'action performed; UI-observed only (no verifyText supplied to corroborate)' };
    },
  };
}

export type PeekabooSessionFactory = GhostSessionFactory;

/**
 * Run one governed Peekaboo action end to end — the runGhostControlAction contract (same arguments, same honest
 * state; `ghostAvailable` reports whether the hands were reachable). The FIRST call (unconfirmed) stops at
 * AWAITING_CONFIRM having done only benign perception; `{ confirmed:true, confirmStepIndex }` fires exactly that one
 * committing step. Accessibility not granted to Peekaboo is UNAVAILABLE, said plainly.
 */
export async function runPeekabooControlAction(
  action: DeviceAction,
  opts: { confirmed?: boolean; confirmStepIndex?: number; resumeFrom?: number; audit?: DeviceActionAuditSink; session?: GhostControlSession; money?: GhostMoneyApproval | null; launchApp?: (app: string) => Promise<void> } = {},
  sessionFactory: PeekabooSessionFactory = () => new PeekabooControlSession(),
): Promise<DeviceRunState & { ghostAvailable: boolean }> {
  const refused = (reason: string, narration: string, at: Pick<DeviceActionAuditEntry, 'stepIndex' | 'kind' | 'risk' | 'describe'> = { stepIndex: -1, kind: 'plan', risk: 'n/a', describe: action.intent }): DeviceRunState & { ghostAvailable: boolean } => {
    opts.audit?.record({ phase: 'REFUSED', surface: action.surface, appTarget: action.appTarget, intent: action.intent, ...at, confirmed: false, landed: null, detail: reason, evidenceUrl: null, changeSummary: null });
    return { phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null, narration, applied: false, reason, ghostAvailable: true };
  };
  // EXTERNAL-BROWSER FENCE (fail closed, before any session opens). Sol Ghost's own Chrome passes, governed.
  if (externalBrowserRefused(action)) return refused('EXTERNAL_BROWSER_REFUSED', "I don't drive outside web browsers. I'll open that inside Solomon's own browser instead.");
  // MONEY / CREDENTIAL LABEL FENCE (fail closed, before any session opens).
  const labelRefusal = prohibitedLabelStep(action);
  if (labelRefusal) {
    const step = action.steps[labelRefusal.index];
    return refused(`PROHIBITED_CONTROL_LABEL: step ${labelRefusal.index} (${step.kind}) ${labelRefusal.reasons.join('; ')}`, PROHIBITED_CONTROL_SPOKEN, { stepIndex: labelRefusal.index, kind: step.kind, risk: 'PROHIBITED', describe: step.describe });
  }
  const owned = !opts.session;
  const session = opts.session ?? sessionFactory();
  const unavailable = (reason: string, narration: string): DeviceRunState & { ghostAvailable: boolean } => ({
    phase: 'FAILED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null, narration, applied: false, reason, ghostAvailable: false,
  });
  if (!session.available || !(await session.start())) {
    if (owned) await session.close();
    const pinProblem = session.lastError && session.lastError.startsWith('binary_pin');
    return pinProblem
      ? unavailable(`HANDS_OF_HORUS_UNAVAILABLE: ${session.lastError}`, 'Hands of Horus, the Mac control server, failed its binary pin check; it was not started.')
      : unavailable('HANDS_OF_HORUS_UNAVAILABLE', 'Hands of Horus, the Mac control server, is not installed or would not start.');
  }
  try {
    const tools = await session.listTools();
    const map = resolvePeekabooToolMap(tools);
    const problems = validatePeekabooToolMap(map, tools);
    if (problems.length) return refused(problems.join('; '), 'The Hands of Horus tool mapping is unsafe (a benign step would reach a committing tool), so I refused to start.');
    // Accessibility is what Peekaboo acts through; without it nothing can be read or pressed. Say so.
    if (tools.some((t) => t.name === 'permissions' && t.role === 'READ')) {
      const perm = await session.call('permissions', {});
      const meta = (perm.result as { _meta?: Record<string, unknown> } | undefined)?._meta ?? {};
      if (perm.ok && meta.accessibility === false) {
        return unavailable('HANDS_OF_HORUS_ACCESSIBILITY_NOT_GRANTED', 'Hands of Horus does not have Accessibility permission yet, so I can\'t see or press anything. Grant it in System Settings, Privacy & Security, Accessibility. Nothing was done.');
      }
    }
    const actuator = createPeekabooActuator(session, map, action.appTarget, { money: opts.money ?? null, launchApp: opts.launchApp });
    const state = await executeDeviceAction(action, actuator, { confirmed: opts.confirmed, confirmStepIndex: opts.confirmStepIndex, resumeFrom: opts.resumeFrom, audit: opts.audit });
    return { ...state, ghostAvailable: true };
  } finally {
    if (owned) await session.close();
  }
}
