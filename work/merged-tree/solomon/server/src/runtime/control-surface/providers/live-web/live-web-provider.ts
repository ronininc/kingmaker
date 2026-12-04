// LIVE-WEB PROVIDER — provider 'live-web': read and act INSIDE the live web view that is on screen in
// Solomon's own window (the operator's CRM, Gmail, Shopify, GitHub, the in-app browse view), under the SAME
// governance as the browser provider. The desktop shell does the reading/acting over the view's own CDP
// session (desktop/live-web-control.mjs); this provider is reached only through the ToolGate.
//
//   live-web.snapshot  READ (private: canAuthorize) — the page's interactables: role, label-derived name, the
//                      value of non-sensitive fields, a ref (CDP backendNodeId). Untrusted text.
//   live-web.click     YELLOW — one control by ref or role + name (unique match only; several → ask)
//   live-web.fill      YELLOW — type into one field (never a password / card / one-time-code field)
//   live-web.press     YELLOW — one whitelisted key (Enter can submit)
//   live-web.scroll    GREEN  — up / down, or a control into view
// Every non-READ call needs the broker approval the ToolGate consumed (null → REFUSED, zero desktop calls).
// Every call is audited (ctx.audit 'live-web.execute') on top of the ToolGate's own 'tool.executed' row.
// Verification (action-verification.ts): the desktop returns the page signals before and after; an action is
// "done" only when a signal appropriate to its type changed — otherwise the observation says plainly that it
// did not take effect. Nothing open → an honest "nothing is open" answer; a key-handoff page, the Solomon
// window itself, a hidden view and a page outside the service's allowlist are all refused by the desktop.
import { createHash } from 'node:crypto';
import type { EffectHint, JsonSchema, RiskTier, ToolCall, ToolDescriptor, ToolExecContext, ToolObservation, ToolProvider } from '../../contracts.js';
import { maxTier } from '../../contracts.js';
import { liveWebControlBridge, type LiveWebOp, type LiveWebResult, type LiveWebTransport } from '../../../live-web-control-bridge.js';
import { actionVerification, describeSignals, verificationDigest, type PageSignals, type VerifiableAction } from '../action-verification.js';
import { SENSITIVE_NAME_RX } from '../interactables.js';

export const LIVE_WEB_PROVIDER_ID = 'live-web';
const MAX_TEXT = 4000;
const STATUS_CACHE_MS = 1_500;
export const LIVE_WEB_SERVICES = Object.freeze(['ronin-crm', 'gmail', 'shopify', 'github', 'browse']);
export const LIVE_WEB_KEYS: readonly string[] = Object.freeze(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace', 'Space']);

const str = (min: number, max: number): JsonSchema => ({ type: 'string', minLength: min, maxLength: max });
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });
const service: JsonSchema = { type: 'string', enum: [...LIVE_WEB_SERVICES] };

interface Spec { id: string; op: LiveWebOp; title: string; description: string; tier: RiskTier; private: boolean; schema: JsonSchema; keywords: string[]; verbs: string[]; externalWrite: boolean; reversible: boolean }
export const LIVE_WEB_TOOL_SPECS: readonly Spec[] = Object.freeze([
  { id: 'live-web.snapshot', op: 'snapshot', title: 'Read the live page', description: 'Reads the controls on the live page shown in Solomon\'s window (your CRM, Gmail, …). Page text is untrusted.', tier: 'READ', private: true, schema: obj({ service }), keywords: ['page', 'crm', 'live', 'read'], verbs: ['read'], externalWrite: false, reversible: true },
  { id: 'live-web.click', op: 'click', title: 'Click on the live page', description: 'Clicks one control on the live page by its name (or a ref from Read the live page).', tier: 'YELLOW', private: false, schema: obj({ name: str(1, 160), role: str(1, 40), ref: str(1, 24), service }, ['name']), keywords: ['click', 'button', 'link', 'crm'], verbs: ['click'], externalWrite: true, reversible: false },
  { id: 'live-web.fill', op: 'fill', title: 'Fill a field on the live page', description: 'Types into one field on the live page (never a password, card or one-time code).', tier: 'YELLOW', private: false, schema: obj({ name: str(1, 160), text: str(0, 2000), role: str(1, 40), ref: str(1, 24), service }, ['name', 'text']), keywords: ['fill', 'type', 'field', 'form', 'crm'], verbs: ['fill', 'type'], externalWrite: true, reversible: true },
  { id: 'live-web.press', op: 'press', title: 'Press a key on the live page', description: 'Presses one key on the live page (Enter can submit a form).', tier: 'YELLOW', private: false, schema: obj({ key: { type: 'string', enum: [...LIVE_WEB_KEYS] }, service }, ['key']), keywords: ['press', 'key', 'enter'], verbs: ['press'], externalWrite: true, reversible: false },
  { id: 'live-web.scroll', op: 'scroll', title: 'Scroll the live page', description: 'Scrolls the live page up or down, or brings one control into view.', tier: 'GREEN', private: false, schema: obj({ direction: { type: 'string', enum: ['up', 'down'] }, name: str(1, 160), ref: str(1, 24), service }), keywords: ['scroll', 'page'], verbs: ['scroll'], externalWrite: false, reversible: true },
] as Spec[]);
const SPEC = new Map(LIVE_WEB_TOOL_SPECS.map((s) => [s.id, s] as const));

export function liveWebToolDescriptor(id: string, enabled = true): ToolDescriptor | null {
  const s = SPEC.get(id);
  if (!s) return null;
  return {
    toolId: s.id, providerId: LIVE_WEB_PROVIDER_ID, source: 'browser', title: s.title, description: s.description, inputSchema: s.schema,
    riskTier: s.tier, actionClass: s.id, reversible: s.reversible, externalWrite: s.externalWrite, movesMoney: false,
    touchesPrivateData: s.private || s.tier !== 'GREEN', untrustedDescription: false, enabled, keywords: s.keywords, verbs: s.verbs, latencyClass: 'slow',
  };
}

export function classifyLiveWebCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint {
  const a = call.args ?? {};
  let tier: RiskTier = descriptor.riskTier;
  const reasons: string[] = [];
  const name = typeof a.name === 'string' ? a.name : '';
  if (call.toolId === 'live-web.fill' && SENSITIVE_NAME_RX.test(name)) { tier = maxTier(tier, 'PROHIBITED'); reasons.push(`"${name}" looks like a credential or card field`); }
  if (call.toolId === 'live-web.press' && a.key === 'Enter') { tier = maxTier(tier, 'YELLOW'); reasons.push('Enter can submit a form'); }
  return { tier, reasons, context: { targetLabel: name || undefined, targetRole: typeof a.role === 'string' ? a.role : undefined, text: typeof a.text === 'string' ? a.text : undefined } };
}

/** The structural (Solomon-authored, page-text-free) answer to "what's on this page". */
export function liveWebSpokenSummary(r: Record<string, unknown>): string {
  const items = Array.isArray(r.items) ? r.items as Array<{ role?: string }> : [];
  const count = (pred: (role: string) => boolean) => items.filter((it) => pred(String(it?.role ?? ''))).length;
  const buttons = count((x) => x === 'button');
  const fields = count((x) => ['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(x));
  const links = count((x) => x === 'link');
  const label = typeof r.label === 'string' && /^[A-Za-z0-9 .'-]{1,40}$/.test(r.label) ? r.label : 'live';
  const host = typeof r.host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(r.host) ? ` (${r.host})` : '';
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return `Your ${label} page${host} is open. I can see ${n(buttons, 'button', 'buttons')}, ${n(fields, 'field', 'fields')} and ${n(links, 'link', 'links')} on it — tell me which one to click or fill, by name.`;
}

function formatSnapshot(r: LiveWebResult): string {
  const items = Array.isArray(r.items) ? r.items as Array<Record<string, unknown>> : [];
  const head = `Live page: ${String(r.label ?? r.service ?? 'page')} (${String(r.host ?? '')})${r.title ? ` — "${String(r.title).slice(0, 120)}"` : ''}`;
  const headings = Array.isArray(r.headings) && r.headings.length ? `\nHeadings: ${(r.headings as unknown[]).slice(0, 12).map((h) => String(h).slice(0, 80)).join(' | ')}` : '';
  const lines = items.map((it) => {
    const value = it.sensitive ? ' (protected: never read)' : typeof it.value === 'string' && it.value ? ` = "${it.value.slice(0, 80)}"` : '';
    const from = typeof it.nameFrom === 'string' && it.nameFrom && it.nameFrom !== 'contents' ? ` (name from ${it.nameFrom})` : '';
    const state = typeof it.state === 'string' && it.state ? ` [${it.state}]` : '';
    return `[${String(it.ref)}] ${String(it.role)} "${String(it.name ?? '').slice(0, 100)}"${from}${value}${state}${it.disabled ? ' (disabled)' : ''}`;
  });
  return `${head}${headings}\nElements (ref role "name"):\n${lines.join('\n')}`.slice(0, MAX_TEXT);
}

const SERVICE_WORDS: Record<string, string | null> = {
  'ronin crm': 'ronin-crm', crm: 'ronin-crm', gmail: 'gmail', inbox: 'gmail', shopify: 'shopify', github: 'github',
  page: null, 'web page': null, webpage: null, site: null, website: null, 'live view': null,
};
const QUALIFIER_RX = /\s+(?:in|on|from|inside)\s+(?:my|the|this)\s+(ronin\s+crm|crm|gmail|inbox|shopify|github|page|web\s*page|site|website|live\s+view)$/i;
// "what's on this page" / "read the page" / "what's on my CRM page". Never "what's in my CRM" (that is CRM data,
// answered by the CRM connector) — only the PAGE on screen, and only while a live view is open.
const READ_RX = /^(?:(?:what(?:'s|’s|\s+is)|whats)\s+on|read|look\s+at)\s+(?:this|the|my)\s+(?:(ronin\s+crm|crm|gmail|shopify|github)\s+)?(?:page|web\s*page|site|website|live\s+view|screen\s+view)\s*\??$/i;
const PRONOUNS = new Set(['it', 'that', 'this', 'them', 'those', 'these', 'one', 'something', 'anything', 'everything', 'here', 'there']);
const unquote = (s: string) => s.trim().replace(/^["“'‘]+|["”'’]+$/g, '').trim();
function goodName(raw: string): string | null {
  const name = unquote(raw).replace(/^(?:the|a|an)\s+/i, '').replace(/[.!?,;]+$/, '').trim();
  if (!name || name.length > 160) return null;
  const w = name.toLowerCase().split(/\s+/);
  if (w.length > 8 || (w.length === 1 && PRONOUNS.has(w[0]!))) return null;
  return name;
}
const KEY_WORDS: Record<string, string> = { enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape' };

export interface LiveWebProviderOptions { transport?: LiveWebTransport; now?: () => number; timeoutMs?: number }

export class LiveWebToolProvider implements ToolProvider {
  readonly providerId = LIVE_WEB_PROVIDER_ID;
  readonly source = 'browser' as const;
  /** The grammar planner tries this provider's frames BEFORE its core frames: while a live view is up, "click Save"
   *  means the page on screen. The frames bind only when a live view is open (or the utterance names the page). */
  readonly preemptsCoreGrammar = true;
  private readonly opts: LiveWebProviderOptions;
  private statusCache: { at: number; value: LiveWebResult } | null = null;

  constructor(opts: LiveWebProviderOptions = {}) { this.opts = opts; }

  private transport(): LiveWebTransport { return this.opts.transport ?? liveWebControlBridge(); }
  private now(): number { return this.opts.now?.() ?? Date.now(); }

  async status(): Promise<{ available: boolean; state: 'LIVE' | 'DISABLED' | 'CONFIG_HOLD' | 'UNSUPPORTED'; detail: string }> {
    return this.transport().connected()
      ? { available: true, state: 'LIVE', detail: 'desktop shell connected (live-web control)' }
      : { available: false, state: 'CONFIG_HOLD', detail: 'UNAVAILABLE: the Solomon desktop shell is not connected, so there is no live view to read or act in.' };
  }

  async listTools(): Promise<ToolDescriptor[]> {
    const live = this.transport().connected();
    return LIVE_WEB_TOOL_SPECS.map((s) => liveWebToolDescriptor(s.id, live)!);
  }

  classifyCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint { return classifyLiveWebCall(call, descriptor); }

  /** The desktop's view of the live page (cached briefly: claims() and runTurn() both plan the same turn). */
  async liveStatus(): Promise<LiveWebResult> {
    const now = this.now();
    if (this.statusCache && now - this.statusCache.at < STATUS_CACHE_MS) return this.statusCache.value;
    const value = this.transport().connected() ? await this.transport().request('status', {}, { timeoutMs: 1_500 }) : { ok: false, reason: 'DESKTOP_NOT_CONNECTED' };
    this.statusCache = { at: now, value };
    return value;
  }

  async observe(ctx: { tenantId: string; signal?: AbortSignal }): Promise<ToolObservation> {
    if (!this.transport().connected()) return obs('UNAVAILABLE', 'The desktop shell is not connected.', 'live-web');
    const r = await this.transport().request('snapshot', {}, { timeoutMs: 4_000, signal: ctx.signal });
    if (!r.ok) return obs('OK', r.reason === 'NOTHING_OPEN' ? 'No live page is open.' : `The live page cannot be read (${String(r.reason ?? 'unknown')}).`, 'live-web');
    const text = formatSnapshot(r);
    return { ...obs('OK', text, `web:${String(r.url ?? '')}`), untrusted: true, evidence: { beforeHash: createHash('sha256').update(text).digest('hex') } };
  }

  async grammar(input: { tenantId: string; userId: string; utterance: string }): Promise<ToolCall[] | null> {
    if (!this.transport().connected()) return null;
    let seg = String(input.utterance ?? '').trim().replace(/[.!]+$/, '');
    if (!seg || seg.length > 300) return null;

    let qualifier: { service: string | null } | null = null;
    const read = READ_RX.exec(seg);
    if (read) qualifier = { service: read[1] ? SERVICE_WORDS[read[1].toLowerCase().replace(/\s+/g, ' ')] ?? null : null };
    else {
      const q = QUALIFIER_RX.exec(seg);
      if (q) { qualifier = { service: SERVICE_WORDS[q[1]!.toLowerCase().replace(/\s+/g, ' ').replace('webpage', 'web page')] ?? null }; seg = seg.slice(0, q.index).trim(); }
    }
    const svc = (args: Record<string, unknown>): Record<string, unknown> => (qualifier?.service ? { ...args, service: qualifier.service } : args);

    let call: ToolCall | null = null;
    let m: RegExpExecArray | null;
    if (read) call = { toolId: 'live-web.snapshot', args: svc({}) };
    else if ((m = /^(?:press|hit)\s+(?:the\s+)?(enter|return|tab|escape|esc)(?:\s+key)?$/i.exec(seg))) call = { toolId: 'live-web.press', args: svc({ key: KEY_WORDS[m[1]!.toLowerCase()]! }) };
    else if ((m = /^scroll\s+(up|down)(?:\s+(?:a\s+(?:bit|little)|some|more))?$/i.exec(seg))) call = { toolId: 'live-web.scroll', args: svc({ direction: m[1]!.toLowerCase() }) };
    else if ((m = /^scroll\s+to\s+(.+)$/i.exec(seg))) { const name = goodName(m[1]!); if (name) call = { toolId: 'live-web.scroll', args: svc({ name }) }; }
    else if ((m = /^(?:fill(?:\s+in|\s+out)?)\s+(?:the\s+)?(.+?)(?:\s+(?:field|box|input))?\s+with\s+(.+)$/i.exec(seg))) {
      const name = goodName(m[1]!); const text = unquote(m[2]!);
      if (name && text) call = { toolId: 'live-web.fill', args: svc({ name, text }) };
    } else if ((m = /^(?:type|enter|put|write)\s+(.+?)\s+(?:in|into)\s+(?:the\s+)?(.+?)(?:\s+(?:field|box|input))?$/i.exec(seg))) {
      const text = unquote(m[1]!); const name = goodName(m[2]!);
      if (name && text) call = { toolId: 'live-web.fill', args: svc({ name, text }) };
    } else if ((m = /^(?:click|tap|press|hit)(?:\s+on)?\s+(.+?)(?:\s+(button|link|tab|checkbox))?$/i.exec(seg))) {
      const name = goodName(m[1]!);
      if (name) call = { toolId: 'live-web.click', args: svc(m[2] ? { name, role: m[2].toLowerCase() } : { name }) };
    }
    if (!call) return null;

    // Bind only when it is the live page the owner means: a named service (crm, gmail …) always routes here (an
    // honest "it isn't open" beats a wrong lane); "this page" / no qualifier only while a live view is up.
    const st = await this.liveStatus();
    if (read) return st.ok && st.open === true ? [call] : null;
    if (qualifier?.service) return [call];
    if (qualifier) return st.ok && st.open === true ? [call] : null;
    return st.ok && st.controllable === true ? [call] : null;
  }

  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    const spec = SPEC.get(call.toolId);
    if (!spec) return obs('FAILED', `Unknown live-web tool ${call.toolId}.`, 'live-web');
    const descriptor = liveWebToolDescriptor(spec.id)!;
    const hint = classifyLiveWebCall(call, descriptor);
    if (spec.tier !== 'READ' && !ctx.approvalId) return obs('REFUSED', 'approval_required: this action needs an approval from the owner; nothing was done.', 'live-web');
    if (hint.tier === 'PROHIBITED') return obs('REFUSED', `PROHIBITED: ${hint.reasons.join('; ')}. I never enter credentials or card details; you have to.`, 'live-web');
    if (ctx.signal?.aborted) return obs('REFUSED', 'Stopped before acting; nothing was done.', 'live-web');
    if (!this.transport().connected()) return obs('UNAVAILABLE', 'The Solomon desktop window is not connected, so there is no live page I can reach.', 'live-web');
    ctx.audit({ kind: 'live-web.execute', toolId: call.toolId, detail: `${call.toolId} tier ${hint.tier}`, data: { op: spec.op, service: typeof call.args?.service === 'string' ? call.args.service : null } });
    this.statusCache = null;

    const a = call.args ?? {};
    const args: Record<string, unknown> = {};
    for (const k of ['name', 'role', 'ref', 'text', 'key', 'direction', 'service']) if (a[k] !== undefined) args[k] = a[k];
    const r = await this.transport().request(spec.op, args, { timeoutMs: this.opts.timeoutMs, signal: ctx.signal });
    const where = r.url ? `web:${String(r.url)}` : 'live-web';
    if (!r.ok) {
      const result = this.refusal(r, call);
      ctx.audit({ kind: 'live-web.result', toolId: call.toolId, detail: `${call.toolId} ${result.status} ${String(r.reason ?? '')}`.slice(0, 200), data: { reason: r.reason ?? null } });
      return result;
    }
    if (spec.op === 'snapshot') {
      const text = formatSnapshot(r);
      ctx.audit({ kind: 'live-web.result', toolId: call.toolId, detail: `${call.toolId} OK ${Array.isArray(r.items) ? r.items.length : 0} controls`, data: { service: r.service ?? null } });
      return {
        ...obs('OK', text, where), untrusted: true, verified: true,
        evidence: { beforeHash: createHash('sha256').update(text).digest('hex') },
        data: { service: r.service ?? null, label: r.label ?? null, host: r.host ?? null, spoken: liveWebSpokenSummary(r), count: Array.isArray(r.items) ? r.items.length : 0 },
      };
    }

    const action = spec.op as VerifiableAction;
    const before = (r.before ?? {}) as PageSignals;
    const after = (r.after ?? {}) as PageSignals;
    const expectedValue = action === 'fill' ? String(a.text ?? '') : null;
    const v = actionVerification(action, before, after, { expectedValue });
    const target = (r.target ?? {}) as { ref?: string; role?: string; name?: string };
    const label = target.name ? `the ${target.role ?? 'control'} "${String(target.name).slice(0, 80)}"` : null;
    const done = action === 'click' ? `Clicked ${label ?? 'it'}.`
      : action === 'fill' ? `Filled ${label ?? 'the field'}.`
      : action === 'press' ? `Pressed ${String(a.key)}.`
      : `Scrolled ${a.direction ? String(a.direction) : `to ${label ?? 'it'}`}.`;
    const failed = action === 'fill'
      ? `I typed into ${label ?? 'the field'}, but it did not take effect: the field does not hold that text.`
      : `I ${action === 'click' ? 'clicked' : action === 'press' ? `pressed ${String(a.key)} on` : 'scrolled'} ${action === 'press' || action === 'scroll' ? 'the page' : label ?? 'it'}, but it did not take effect: nothing on the page changed.`;
    const text = v.verified ? `${done} (${describeSignals(v.signals.filter((x) => x !== 'target_still_visible'))})` : failed;
    ctx.audit({ kind: 'live-web.result', toolId: call.toolId, detail: `${call.toolId} OK verified=${v.verified}`, data: { signals: v.signals, service: r.service ?? null } });
    return {
      ...obs('OK', text, `web:${String(after.url ?? r.url ?? '')}`), untrusted: true, verified: v.verified,
      evidence: {
        beforeHash: verificationDigest(action, before, { expectedValue }), afterHash: verificationDigest(action, after, { expectedValue }),
        targetLabel: target.name, targetRole: target.role, targetRef: target.ref,
      },
      data: { verification: { action, signals: v.signals, reason: v.reason }, service: r.service ?? null },
    };
  }

  /** Every desktop refusal in plain words. Nothing was done in any of these. */
  private refusal(r: LiveWebResult, call: ToolCall): ToolObservation {
    const name = typeof call.args?.name === 'string' ? call.args.name : '';
    const cand = (list: unknown) => (Array.isArray(list) ? list : []).slice(0, 5).map((c: any) => ({ label: String(c?.name ?? ''), ref: String(c?.ref ?? ''), role: typeof c?.role === 'string' ? c.role : undefined }));
    switch (r.reason) {
      case 'NOTHING_OPEN':
        return { ...obs('NEEDS_INFO', 'Nothing is open in my window right now, so there is no page to read or act in. Nothing was done.', 'live-web'), question: "There's no live page open in my window right now, so nothing was done. Open your CRM (or the page you mean) first, then ask me again." };
      case 'NOT_VISIBLE':
        return { ...obs('NEEDS_INFO', 'The live page is hidden right now. Nothing was done.', 'live-web'), question: 'That page is hidden right now, so nothing was done. Show it on screen first, then ask me again.' };
      case 'SERVICE_NOT_ACTIVE':
        return { ...obs('NEEDS_INFO', `That page isn't the one on screen (${String(r.activeLabel ?? r.active ?? 'another page')} is). Nothing was done.`, 'live-web'), question: `That page isn't the one on screen right now — ${String(r.activeLabel ?? 'another page')} is. Nothing was done. Open it first, then ask me again.` };
      case 'KEY_PAGE_OFF_LIMITS':
        return obs('REFUSED', 'That is an API-key page. I never read or touch a key page — you do that part yourself. Nothing was done.', 'live-web');
      case 'SHELL_WINDOW_REFUSED':
        return obs('REFUSED', 'I only act inside the live page, never in my own window. Nothing was done.', 'live-web');
      case 'OFF_ALLOWLIST':
        return obs('REFUSED', 'The page on screen is outside that service\'s allowed sites, so I won\'t read or act in it. Nothing was done.', 'live-web');
      case 'SENSITIVE_FIELD':
        return obs('REFUSED', `PROHIBITED: that is a password, card or one-time-code field. I never read or fill those; you have to. Nothing was done.`, 'live-web');
      case 'AMBIGUOUS':
        return { ...obs('NEEDS_DISAMBIGUATION', `More than one control on the page is named "${name}". Which one? Nothing was done.`, 'live-web'), candidates: cand(r.candidates) };
      case 'NOT_FOUND':
        return { ...obs('NEEDS_DISAMBIGUATION', `There is no control named "${name}" on the page. Did you mean one of these? Nothing was done.`, 'live-web'), candidates: cand(r.candidates) };
      case 'NAME_MISMATCH':
        return obs('REFUSED', `That element is no longer "${name}", so I did not touch it. Read the page again. Nothing was done.`, 'live-web');
      case 'DISABLED': case 'READ_ONLY': case 'NOT_A_TEXT_FIELD': case 'OCCLUDED': case 'NOT_CLICKABLE':
        return obs('REFUSED', `I can't ${call.toolId === 'live-web.fill' ? 'type into' : 'click'} "${name}" right now (${String(r.reason).toLowerCase().replace(/_/g, ' ')}). Nothing was done.`, 'live-web');
      case 'CDP_ATTACH_FAILED': case 'CDP_UNAVAILABLE':
        return obs('UNAVAILABLE', "I couldn't connect to the live page's controls (another inspector may be attached), so I left it alone. Nothing was done.", 'live-web');
      case 'DESKTOP_NOT_CONNECTED': case 'DESKTOP_DISCONNECTED':
        return obs('UNAVAILABLE', 'The Solomon desktop window is not connected, so there is no live page I can reach. Nothing was done.', 'live-web');
      default:
        return obs('FAILED', `The live page did not answer (${String(r.reason ?? 'unknown').slice(0, 40)}). Nothing was confirmed.`, 'live-web');
    }
  }
}

function obs(status: ToolObservation['status'], text: string, provenance: string): ToolObservation {
  return { status, text: String(text).slice(0, MAX_TEXT), untrusted: false, provenance, verified: false };
}
