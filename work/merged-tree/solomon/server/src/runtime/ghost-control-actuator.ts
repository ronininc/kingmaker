// GHOST-CONTROL ACTUATOR — plugs the external ghost-os native-macOS control server into Solomon's
// EXISTING device-action governance as a first-class `mac_app` actuator. It implements the same
// DeviceActuator interface the browser and iMessage actuators implement, so the safety loop is reused
// verbatim: benign perception runs, the first committing step HALTS at the before/after evidence
// square, and a tool that presses/sends/deletes only fires after an explicit operator yes.
//
// This is the "governance-wrapping, not lane-building" integration: ghost-os supplies the native AX
// perception + action tools; device-action-executor.ts supplies the propose->confirm->commit spine;
// this file is the thin, honest bridge between them. A committing ghost tool is NEVER called except
// through executor.commit(), which the executor only reaches after gateDeviceStep() allowed it.

import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot, type DeviceRunState } from './device-action-executor.js';
import { classifyStep, type DeviceAction, type DeviceActionStep, type DeviceStepKind } from './device-action-governance.js';
import { PROHIBITED_CONTROL_SPOKEN, prohibitedControlLabel } from './control-surface/authority/prohibited-control-label.js';
import type { DeviceActionAuditSink } from './device-action-ledger.js';
import { GhostControlSession, classifyGhostTool, type GhostControlTool } from './ghost-control-mcp-client.js';
import { ghostResultImage } from './control-surface/providers/mac/ghost-backend.js';
import { importEvidenceFile, parseKeyCombo, saveEvidenceImage } from './control-surface/providers/mac/backend.js';
import { actionTargetsExternalBrowser } from './mac-control-intent.js';
import { CS_KEYS, getControlService } from './control-surface/contracts.js';
import { moneyControlHits } from './control-surface/authority/effect-model.js';
import { moneyTierEnabled } from './control-surface/authority/money-policy.js';

/** The broker approval a money step presses on (SOLOMON_MONEY_POLICY=spoken-second-confirm only): minted by the
 *  owner's yes + spoken second confirmation, already consumed by the continuation that runs this action. */
export interface GhostMoneyApproval { tenantId: string; approvalId: string }

/** Claim the ONE press a money approval allows, through the registered broker. No broker, no approval, or a
 *  broker without the money claim → refused (fail closed). */
export function claimGhostMoneyPress(money: GhostMoneyApproval | null | undefined): { ok: boolean; reason: string } {
  if (!money?.approvalId || !money.tenantId) return { ok: false, reason: 'no_money_approval' };
  const broker = getControlService<{ claimMoneyPress?: (input: GhostMoneyApproval) => { ok: boolean; reason: string } }>(CS_KEYS.broker);
  if (!broker || typeof broker.claimMoneyPress !== 'function') return { ok: false, reason: 'authority_unavailable' };
  try { return broker.claimMoneyPress({ tenantId: money.tenantId, approvalId: money.approvalId }); } catch { return { ok: false, reason: 'claim_failed' }; }
}

/** Which ghost-os tool name backs each executor primitive. Exact ghost-os v2 names are preferred;
 *  a server that names them differently is matched by verb (read-side primitives only among READ
 *  tools), and an operator may override by env — but an override is ROLE-CHECKED (see
 *  validateGhostToolMap): a benign primitive bound to a committing tool refuses the whole session. */
export interface GhostToolMap {
  inspect?: string;   // read the accessibility tree (READ)
  capture?: string;   // pin the live screen (READ)
  activate?: string;  // bring an app to the front (benign navigate — must be READ)
  focus?: string;     // focus a specific element (benign select — must be READ)
  insertText?: string;// fill a field without submitting (type_draft; a newline is refused)
  press?: string;     // press/click a committing element (COMMIT — gated)
  hotkey?: string;    // a key combination (COMMIT — gated; 'hotkey:<combo>' targets and submit/send with no target)
  scroll?: string;    // scroll (READ-side)
  window?: string;    // window management (COMMIT — gated; 'window:<action>' targets)
  find?: string;      // find elements (READ)
  menu?: string;      // menu bar item by path (COMMIT — gated; 'menu:A>B' targets)
  context?: string;   // frontmost app / pid (READ)
}

/** Which primitives an env override may bind, and to what governance role. */
const PRIMITIVE_ROLES: Record<keyof GhostToolMap, { env: string; role: 'READ' | 'COMMIT' | 'TYPE' }> = {
  inspect: { env: 'SOLOMON_GHOST_TOOL_INSPECT', role: 'READ' },
  capture: { env: 'SOLOMON_GHOST_TOOL_CAPTURE', role: 'READ' },
  activate: { env: 'SOLOMON_GHOST_TOOL_ACTIVATE', role: 'READ' },
  focus: { env: 'SOLOMON_GHOST_TOOL_FOCUS', role: 'READ' },
  insertText: { env: 'SOLOMON_GHOST_TOOL_INSERT', role: 'TYPE' },
  press: { env: 'SOLOMON_GHOST_TOOL_PRESS', role: 'COMMIT' },
  hotkey: { env: 'SOLOMON_GHOST_TOOL_HOTKEY', role: 'COMMIT' },
  scroll: { env: 'SOLOMON_GHOST_TOOL_SCROLL', role: 'READ' },
  window: { env: 'SOLOMON_GHOST_TOOL_WINDOW', role: 'COMMIT' },
  find: { env: 'SOLOMON_GHOST_TOOL_FIND', role: 'READ' },
  menu: { env: 'SOLOMON_GHOST_TOOL_MENU', role: 'COMMIT' },
  context: { env: 'SOLOMON_GHOST_TOOL_CONTEXT', role: 'READ' },
};

/** The ghost-os v2 exact tool names, per primitive. */
const EXACT: Record<keyof GhostToolMap, string> = {
  inspect: 'ghost_read', capture: 'ghost_screenshot', activate: 'ghost_focus', focus: 'ghost_focus', insertText: 'ghost_type',
  press: 'ghost_click', hotkey: 'ghost_hotkey', scroll: 'ghost_scroll', window: 'ghost_window', find: 'ghost_find', menu: 'ghost_menu', context: 'ghost_context',
};

// Match the tool NAME first, then fall back to name+description. Matching prose is ambiguous — e.g.
// ghost_read's description "text from the screen" would otherwise hijack the /screen/ capture slot.
const pick = (tools: GhostControlTool[], rx: RegExp, role?: GhostControlTool['role']): string | undefined => {
  const eligible = tools.filter((t) => !role || t.role === role);
  return eligible.find((t) => rx.test(t.name))?.name
    ?? eligible.find((t) => rx.test(`${t.name} ${t.description ?? ''}`))?.name;
};

/** Resolve the primitive->tool map from the server's advertised tools, honouring env overrides. */
export function resolveGhostToolMap(tools: GhostControlTool[]): GhostToolMap {
  const env = (key: string) => { const v = String(process.env[key] ?? '').trim(); return v || undefined; };
  const names = new Set(tools.filter((t) => t.role !== 'PROHIBITED').map((t) => t.name));
  const exact = (k: keyof GhostToolMap) => (names.has(EXACT[k]) ? EXACT[k] : undefined);
  const o = (k: keyof GhostToolMap) => env(PRIMITIVE_ROLES[k].env);
  return {
    inspect: o('inspect') ?? exact('inspect') ?? pick(tools, /read|inspect|tree|perceive/i, 'READ'),
    capture: o('capture') ?? exact('capture') ?? pick(tools, /screenshot|capture/i, 'READ'),
    activate: o('activate') ?? exact('activate') ?? pick(tools, /focus|activate|front/i, 'READ'),
    focus: o('focus') ?? exact('focus') ?? pick(tools, /focus|select/i, 'READ'),
    insertText: o('insertText') ?? exact('insertText'),
    press: o('press') ?? exact('press') ?? pick(tools, /click|press|tap/i, 'COMMIT'),
    hotkey: o('hotkey') ?? exact('hotkey'),
    scroll: o('scroll') ?? exact('scroll'),
    window: o('window') ?? exact('window'),
    find: o('find') ?? exact('find'),
    menu: o('menu') ?? exact('menu'),
    context: o('context') ?? exact('context'),
  };
}

/**
 * Role check for a resolved map. Every bound tool must exist, must not be PROHIBITED, and must have the
 * governance role its primitive needs: READ primitives (which the executor runs WITHOUT confirmation)
 * may only bind READ tools; committing primitives bind COMMIT tools; the draft-typing primitive binds a
 * tool whose name is a type/insert verb. Returns the violations ('role_mismatch: …'); empty = ok.
 */
export function validateGhostToolMap(map: GhostToolMap, tools: GhostControlTool[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const problems: string[] = [];
  for (const [k, spec] of Object.entries(PRIMITIVE_ROLES) as Array<[keyof GhostToolMap, (typeof PRIMITIVE_ROLES)[keyof GhostToolMap]]>) {
    const name = map[k];
    if (!name) continue;
    const tool = byName.get(name);
    if (!tool) { problems.push(`role_mismatch: ${k} is bound to "${name}", which this ghost-os server does not advertise`); continue; }
    if (tool.role === 'PROHIBITED') { problems.push(`role_mismatch: ${k} is bound to the prohibited tool "${name}"`); continue; }
    if (spec.role === 'READ' && tool.role !== 'READ') problems.push(`role_mismatch: benign primitive ${k} is bound to the ${tool.role} tool "${name}" (it would run without confirmation)`);
    if (spec.role === 'COMMIT' && tool.role !== 'COMMIT') problems.push(`role_mismatch: committing primitive ${k} is bound to the ${tool.role} tool "${name}"`);
    if (spec.role === 'TYPE' && !/(^|_)(type|insert|dictation)(_|$)/i.test(name.replace(/^ghost[_-]?/i, '_'))) problems.push(`role_mismatch: draft typing is bound to "${name}", which is not a typing tool`);
  }
  return problems;
}

/** Pull the plain text a tools/call returned (MCP `{content:[{type:'text',text}]}`). */
function resultText(result: unknown): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
}

const MONEY_KINDS = new Set<DeviceStepKind>(['pay', 'purchase', 'transfer']);

/**
 * Build the DeviceActuator that drives ghost-os. `commit` is only ever reached after the executor's
 * gate allowed the step (operator confirmed after the live screen). Each committing kind is DISPATCHED
 * to its own tool — 'hotkey:<combo>' to the hotkey tool, 'window:<action>' to the window tool,
 * 'menu:A>B' to the menu tool, a send/submit with no target to Return, anything else with a target to
 * a click — and money moves are never performed (handed off). It re-inspects to VERIFY the change and
 * never claims a landing it did not observe. Screenshots land in the evidence dir.
 *
 * Under SOLOMON_MONEY_POLICY=spoken-second-confirm a money step (a pay/purchase/transfer kind, or a control
 * whose label is a money action: 'Pay Now', 'Checkout', 'Place order') is the money tier instead: it is
 * pressed only when `opts.money` names a money approval the broker lets this press claim exactly once.
 */
export function createGhostControlActuator(session: GhostControlSession, map: GhostToolMap, app: string, opts: { money?: GhostMoneyApproval | null } = {}): DeviceActuator {
  // Real ghost-os tools address an element by `query` (its text/name/identifier) and scope to `app`
  // (auto-focused if needed) — not a bare `{id}`. Thread the action's app through every call.
  const inspectText = async (target?: string): Promise<string> => {
    if (!map.inspect) return '';
    const res = await session.call(map.inspect, { app, ...(target ? { query: target } : {}) });
    return res.ok ? resultText(res.result) : '';
  };
  const run = async (tool: string | undefined, args: Record<string, unknown>, what: string): Promise<{ ok: boolean; detail: string }> => {
    if (!tool) return { ok: false, detail: `ghost-os exposes no ${what} tool; nothing was done.` };
    const res = await session.call(tool, { app, ...args });
    return res.ok ? { ok: true, detail: '' } : { ok: false, detail: `ghost-os ${what} failed: ${res.error ?? 'unknown'}` };
  };
  return {
    async navigate(target: string): Promise<void> {
      if (map.activate) await session.call(map.activate, { app: target || app });
    },
    read: inspectText,
    async typeDraft(target: string, text: string): Promise<void> {
      if (!map.insertText) throw new Error('ghost-os exposes no text-entry tool; refusing to draft blind.');
      if (/[\r\n]/.test(String(text ?? ''))) throw new Error('A draft never contains a newline (it could submit); refusing to type it as a draft.');
      const res = await session.call(map.insertText, { app, text, ...(target ? { query: target } : {}) });
      if (!res.ok) throw new Error(`ghost-os typing failed: ${res.error ?? 'unknown'}`);
    },
    async screenshot(): Promise<DeviceActuatorScreenshot> {
      if (!map.capture) return { path: '', previewUrl: '' };
      const res = await session.call(map.capture, { app });
      if (!res.ok) return { path: '', previewUrl: '' };
      const img = ghostResultImage(res.result);
      if (img) { const saved = saveEvidenceImage('ghost-evidence', img.data, img.mimeType); return { path: saved.path, previewUrl: saved.url }; }
      const reported = resultText(res.result).trim();
      const imported = importEvidenceFile('ghost-evidence', reported);
      // A path that does not exist is reported as-is with NO preview: never a fabricated evidence URL.
      return imported ? { path: imported.path, previewUrl: imported.url } : { path: reported, previewUrl: '' };
    },
    async select(step: DeviceActionStep): Promise<void> {
      const query = (step.target ?? '').replace(/^__recipient__:/, '');
      if (!map.focus) throw new Error('ghost-os exposes no focus/select tool for this recipient.');
      await session.call(map.focus, { app, query });
    },
    async commit(step: DeviceActionStep): Promise<{ landed: boolean; landedUrl?: string; detail: string }> {
      const moneyOn = moneyTierEnabled();
      if (MONEY_KINDS.has(step.kind) && !moneyOn) return { landed: false, detail: 'Moving money is never done by Solomon; this step is handed to you. Nothing was pressed.' };
      const target = String(step.target ?? '');
      const moneyStep = moneyOn && (MONEY_KINDS.has(step.kind) || moneyControlHits([target, step.describe]).length > 0);
      // A money step presses its NAMED control (or menu item) only — never a bare Return, a hotkey or a window op.
      if (moneyStep && (!target || target.startsWith('hotkey:') || target.startsWith('window:'))) {
        return { landed: false, detail: 'A money step is pressed only on its named control; nothing was pressed.' };
      }
      const before = step.verifyText ? await inspectText() : '';
      let act: () => Promise<{ ok: boolean; detail: string }>;
      if (target.startsWith('hotkey:')) {
        const combo = parseKeyCombo(target.slice('hotkey:'.length));
        if (!combo) return { landed: false, detail: `Unparseable key combination "${target}"; nothing was pressed.` };
        act = () => run(map.hotkey, { keys: combo.canonical.split('+') }, 'hotkey');
      } else if (target.startsWith('window:')) {
        act = () => run(map.window, { action: target.slice('window:'.length) || 'close' }, 'window');
      } else if (target.startsWith('menu:')) {
        act = () => run(map.menu, { path: target.slice('menu:'.length).split('>').map((p) => p.trim()).filter(Boolean) }, 'menu');
      } else if (!target && (step.kind === 'send' || step.kind === 'submit')) {
        act = () => run(map.hotkey, { keys: ['return'] }, 'hotkey');
      } else if (target) {
        act = () => run(map.press, { query: target }, 'click');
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
      // Never trust the tool's own success. With verifyText, the text must NEWLY appear after the action;
      // otherwise the landing is reported as UI-observed only, honestly.
      if (step.verifyText) {
        const after = await inspectText();
        const landed = after.includes(step.verifyText) && !before.includes(step.verifyText);
        return { landed, detail: landed ? `verified: "${step.verifyText}" present after the action` : `UNVERIFIED: "${step.verifyText}" not newly present after the action` };
      }
      return { landed: true, detail: 'action performed; UI-observed only (no verifyText supplied to corroborate)' };
    },
  };
}

/** Turn a requested ghost-os committing action into a governed DeviceAction (open -> inspect -> act). */
export function buildGhostControlAction(opts: {
  app: string; elementId: string; describe: string; intent: string;
  stepKind?: DeviceStepKind; verifyText?: string;
}): DeviceAction {
  return {
    surface: 'mac_app',
    appTarget: opts.app,
    intent: opts.intent,
    steps: [
      { kind: 'navigate', target: opts.app, describe: `bring ${opts.app} to the front` },
      { kind: 'read', describe: `inspect the ${opts.app} accessibility tree` },
      { kind: opts.stepKind ?? 'click', target: opts.elementId, describe: opts.describe, verifyText: opts.verifyText },
    ],
  };
}

/**
 * The first step that presses, or types into, a control whose LABEL the control-surface effect model makes
 * PROHIBITED: a committing step's target (its description when it has none, i.e. a bare Return), or the field a
 * draft is typed into. A pay/purchase/transfer step TYPE is not the only money step: "click Buy" is one too.
 */
export function prohibitedLabelStep(action: DeviceAction): { index: number; reasons: string[] } | null {
  for (const [index, step] of action.steps.entries()) {
    const risk = classifyStep(step.kind);
    const label = risk === 'COMMITTING' || risk === 'UNKNOWN' ? (step.target || step.describe) : step.kind === 'type_draft' ? step.target : '';
    const reasons = prohibitedControlLabel(label);
    if (reasons) return { index, reasons };
  }
  return null;
}

export type GhostSessionFactory = () => GhostControlSession;

/**
 * Run one governed ghost-os action end to end: open a session, resolve AND role-check the tool map,
 * drive it through the device-action executor, then close the session. The FIRST call (unconfirmed)
 * stops at AWAITING_CONFIRM having done only benign perception; re-invoke with `{ confirmed:true,
 * confirmStepIndex }` to fire exactly that one committing step. `opts.audit` hash-chains every step
 * transition (pass deviceActionLedgerSink). `opts.session` reuses an already-started session owned by
 * the caller (it is not closed here). Returns the executor's honest state.
 */
export async function runGhostControlAction(
  action: DeviceAction,
  opts: { confirmed?: boolean; confirmStepIndex?: number; resumeFrom?: number; audit?: DeviceActionAuditSink; session?: GhostControlSession; money?: GhostMoneyApproval | null } = {},
  sessionFactory: GhostSessionFactory = () => new GhostControlSession(),
): Promise<DeviceRunState & { ghostAvailable: boolean }> {
  // EXTERNAL-BROWSER FENCE (fail closed, before any session opens): ghost-os never opens or drives
  // Chrome/Safari/Firefox/Brave/Arc/Edge. The web opens inside Solomon's in-app browser instead.
  if (actionTargetsExternalBrowser(action)) {
    opts.audit?.record({ phase: 'REFUSED', surface: action.surface, appTarget: action.appTarget, intent: action.intent, stepIndex: -1, kind: 'plan', risk: 'n/a', describe: action.intent, confirmed: false, landed: null, detail: 'EXTERNAL_BROWSER_REFUSED', evidenceUrl: null, changeSummary: null });
    return {
      phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null,
      narration: "I don't drive outside web browsers. I'll open that inside Solomon's own browser instead.",
      applied: false, reason: 'EXTERNAL_BROWSER_REFUSED', ghostAvailable: true,
    };
  }
  // MONEY / CREDENTIAL LABEL FENCE (fail closed, before any session opens): a step whose control label is a money
  // action or a credential ('Buy', 'Pay Now', 'Checkout', 'Password', and their fullwidth or zero-width disguises)
  // is refused outright, confirmed or not. Solomon drives up to that step and hands it to the operator.
  const labelRefusal = prohibitedLabelStep(action);
  if (labelRefusal) {
    const step = action.steps[labelRefusal.index];
    const reason = `PROHIBITED_CONTROL_LABEL: step ${labelRefusal.index} (${step.kind}) ${labelRefusal.reasons.join('; ')}`;
    opts.audit?.record({ phase: 'REFUSED', surface: action.surface, appTarget: action.appTarget, intent: action.intent, stepIndex: labelRefusal.index, kind: step.kind, risk: 'PROHIBITED', describe: step.describe, confirmed: false, landed: null, detail: reason, evidenceUrl: null, changeSummary: null });
    return {
      phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null,
      narration: PROHIBITED_CONTROL_SPOKEN, applied: false, reason, ghostAvailable: true,
    };
  }
  const owned = !opts.session;
  const session = opts.session ?? sessionFactory();
  if (!session.available || !(await session.start())) {
    if (owned) await session.close();
    const pinProblem = session.lastError && session.lastError.startsWith('binary_pin');
    return {
      phase: 'FAILED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null,
      narration: pinProblem ? 'The native Mac control server (ghost-os) failed its binary pin check; it was not started.' : 'The native Mac control server (ghost-os) is not installed or not granted permission.',
      applied: false, reason: pinProblem ? `GHOST_CONTROL_UNAVAILABLE: ${session.lastError}` : 'GHOST_CONTROL_UNAVAILABLE', ghostAvailable: false,
    };
  }
  try {
    const tools = await session.listTools();
    const map = resolveGhostToolMap(tools);
    const problems = validateGhostToolMap(map, tools);
    if (problems.length) {
      const reason = problems.join('; ');
      opts.audit?.record({ phase: 'REFUSED', surface: action.surface, appTarget: action.appTarget, intent: action.intent, stepIndex: -1, kind: 'plan', risk: 'n/a', describe: action.intent, confirmed: false, landed: null, detail: reason, evidenceUrl: null, changeSummary: null });
      return {
        phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null,
        narration: 'The ghost-os tool mapping is unsafe (a benign step would reach a committing tool), so I refused to start.',
        applied: false, reason, ghostAvailable: true,
      };
    }
    const actuator = createGhostControlActuator(session, map, action.appTarget, { money: opts.money ?? null });
    const state = await executeDeviceAction(action, actuator, { confirmed: opts.confirmed, confirmStepIndex: opts.confirmStepIndex, resumeFrom: opts.resumeFrom, audit: opts.audit });
    return { ...state, ghostAvailable: true };
  } finally {
    if (owned) await session.close();
  }
}

/** Re-export so callers classifying a raw tool name share the client's single source of truth. */
export { classifyGhostTool };
