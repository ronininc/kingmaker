// Deterministic grammar planner (WP2) — the FIRST planner the agent loop tries.
//
// Core frames, then every provider's grammar() (goals, reminders, MCP, …). A ToolCall is emitted only when its
// toolId exists in the catalog's planner view (enabled, not PROHIBITED) AND every required argument is bound
// from the utterance itself (the call validates against the tool's input schema). Anything else → null.
//
// Deliberately never:
//  - turns a bare word into a URL ("visit my mom tomorrow" is not momtomorrow.com; "open youtube" is null),
//  - reads "write me a …" as typing, "lock in the deal" as locking the screen, or "what's next …" as next track,
//  - guesses an app: "open <X>" resolves X through the AppDirectory (installed apps) and needs a confident match.
// Multi-step: split on " and then " / " then " / " and " ONLY when every segment parses; an app opened or focused
// in an earlier segment carries to a later click/type segment of the same utterance.
import {
  CS_KEYS, getControlService, listToolProviders,
  type AppDirectory, type JsonSchema, type ToolCall, type ToolCatalog, type ToolDescriptor, type ToolProvider,
} from '../contracts.js';
import { validateAgainstSchema } from './schema-validate.js';
import { parseSmallNumber, splitSteps, stripPoliteness } from './text.js';

export const APP_RESOLVE_MIN_SCORE = 0.75;
const MAX_APP_WORDS = 5;
const MAX_LABEL_WORDS = 6;

export interface GrammarPlan { calls: ToolCall[]; frames: string[] }
export interface GrammarInput {
  tenantId: string;
  userId: string;
  utterance: string;
  catalog: ToolCatalog;
  appDirectory?: AppDirectory | null;
  providers?: ToolProvider[];
  /** The operator's previous request in this conversation: what "give that to Claude" hands over. */
  previousRequest?: string | null;
}

interface Ctx {
  view: Map<string, ToolDescriptor>;
  apps: AppDirectory | null;
  providers: ToolProvider[];
  tenantId: string;
  userId: string;
  lastApp: string | null;
  previousRequest?: string | null;
}
type Parsed = { calls: ToolCall[]; frame: string } | null;

// ── URLs ─────────────────────────────────────────────────────────────────────────────────────────────
const TLDS = 'com|org|net|io|ai|dev|co|edu|gov|me|us|uk|ca|de|fr|es|it|nl|info|biz|xyz|tv|ly|gg|so|sh|to|news|tech|site|online|store|blog|cloud|page|website';
const DOMAIN_RX = new RegExp(`^(?:www\\.)?[a-z0-9](?:[a-z0-9-]{0,62})(?:\\.[a-z0-9-]{1,63})*\\.(?:${TLDS})(?::\\d{2,5})?(?:/[^\\s]*)?$`, 'i');
const SPOKEN_DOT = new RegExp(`\\s+dot\\s+(${TLDS})\\b`, 'gi');

/** An explicit URL or a domain.tld (spoken "example dot com" too). Never a bare word. */
export function asUrl(target: string): string | null {
  const t = target.trim().replace(SPOKEN_DOT, '.$1').replace(/[),.;!?]+$/, '');
  if (/^https?:\/\/[^\s]+$/i.test(t)) {
    try { const u = new URL(t); return u.hostname.includes('.') || u.hostname === 'localhost' ? t : null; } catch { return null; }
  }
  if (/\s/.test(t) || !DOMAIN_RX.test(t)) return null;
  const slash = t.indexOf('/');
  const host = (slash === -1 ? t : t.slice(0, slash)).toLowerCase();
  return `https://${host}${slash === -1 ? '' : t.slice(slash)}`;
}

// ── keys ─────────────────────────────────────────────────────────────────────────────────────────────
const MODIFIERS: Record<string, string> = { cmd: 'command', command: 'command', '⌘': 'command', shift: 'shift', opt: 'option', option: 'option', alt: 'option', ctrl: 'control', control: 'control', fn: 'fn' };
const NAMED_KEYS: Record<string, string> = {
  enter: 'return', return: 'return', esc: 'escape', escape: 'escape', tab: 'tab', space: 'space', spacebar: 'space', delete: 'delete', backspace: 'delete',
  up: 'up', down: 'down', left: 'left', right: 'right', home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown',
};
/** "command s" / "cmd+shift+4" / "enter" → ['command','s'] … or null when it is not a key combo. */
export function parseKeyCombo(raw: string): string[] | null {
  let t = raw.toLowerCase().trim().replace(/^the\s+/, '').replace(/\s+(?:key|keys)$/, '').replace(/\s+arrow$/, '');
  t = t.replace(/\bpage\s+(up|down)\b/g, 'page$1');
  const tokens = t.split(/\s*\+\s*|\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 5) return null;
  const keys: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    const last = i === tokens.length - 1;
    if (MODIFIERS[tok]) { if (last) return null; keys.push(MODIFIERS[tok]!); continue; }
    if (!last) return null;
    if (NAMED_KEYS[tok]) keys.push(NAMED_KEYS[tok]!);
    else if (/^f(?:[1-9]|1[0-2])$/.test(tok)) keys.push(tok);
    else if (/^[a-z0-9]$/.test(tok) && keys.length > 0) keys.push(tok);
    else return null;
  }
  return keys.length ? keys : null;
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────
function cleanTarget(raw: string): string {
  return raw.trim()
    .replace(/^(?:up\s+)/i, '')
    .replace(/^(?:the|my)\s+/i, '')
    .replace(/\s+(?:app|application)$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
}
async function resolveApp(ctx: Ctx, spoken: string): Promise<string | null> {
  const target = cleanTarget(spoken);
  if (!target || !ctx.apps || target.split(/\s+/).length > MAX_APP_WORDS || /["“”]/.test(target)) return null;
  try {
    const r = await ctx.apps.resolveApp(target);
    return r && r.app && Number(r.score) >= APP_RESOLVE_MIN_SCORE ? r.app : null;
  } catch { return null; }
}
/**
 * The app name inside "open …" as people say it: "my Chrome.", "the Notes app". The real app directory
 * scores "my Chrome." 0.63 (below APP_RESOLVE_MIN_SCORE) and "Chrome" 0.99, so the possessive, a trailing
 * "app" and end punctuation (a voice transcript ends in a period) come off before resolving. Pure.
 */
export function appPhrase(raw: string): string {
  return String(raw ?? '').trim().replace(/[.!?,;:]+$/, '').replace(/^(?:my|the|your|our)\s+/i, '').replace(/\s+app$/i, '').trim();
}
const LABEL_REJECT = new Set(['with', 'about', 'for', 'my', 'your', 'our', 'their', 'his', 'her', 'him', 'them', 'us', 'me', 'against', 'into', 'on', 'because', 'if', 'when', 'than', 'that']);
const PRONOUN_LABELS = new Set(['it', 'that', 'this', 'them', 'those', 'these', 'one', 'something', 'anything', 'everything']);
function cleanLabel(raw: string): string | null {
  let label = raw.trim().replace(/^(?:the|a|an)\s+/i, '').replace(/\s+(?:button|link|tab|icon)$/i, '').trim();
  label = label.replace(/[.!?,;:]+$/, '').trim();
  if (!label || /^(?:button|link|tab|icon)$/i.test(label)) return null;
  const w = label.toLowerCase().split(/\s+/);
  if (w.length > MAX_LABEL_WORDS) return null;
  if (w.length === 1 && PRONOUN_LABELS.has(w[0]!)) return null;
  if (w.some((x) => LABEL_REJECT.has(x))) return null;
  return label;
}
function mcpName(s: string): string { return s.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim(); }

/** Keep a call only if the tool is in the planner view and the args validate (every required arg bound). */
function accept(ctx: Ctx, call: ToolCall): ToolCall | null {
  const d = ctx.view.get(call.toolId);
  if (!d) return null;
  return validateAgainstSchema(call.args, d.inputSchema).length === 0 ? call : null;
}
function one(ctx: Ctx, frame: string, call: ToolCall): Parsed {
  const ok = accept(ctx, call);
  return ok ? { calls: [ok], frame } : null;
}

// ── core frames ──────────────────────────────────────────────────────────────────────────────────────
async function coreFrames(seg: string, ctx: Ctx): Promise<Parsed> {
  let m: RegExpExecArray | null;

  // run (the) shortcut <name>
  if ((m = /^run\s+(?:the\s+|my\s+)?shortcut\s+(?:"([^"]+)"|“([^”]+)”|(.+))$/i.exec(seg))) {
    const name = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    return name ? one(ctx, 'run-shortcut', { toolId: 'mac.run_shortcut', args: { name } }) : null;
  }

  // open|launch|start <app|url>
  if ((m = /^(?:open|launch|start)\s+(?:up\s+)?(.+)$/i.exec(seg))) {
    const url = asUrl(m[1]!);
    if (url) return one(ctx, 'open-url', { toolId: 'browser.open_url', args: { url } });
    const app = await resolveApp(ctx, appPhrase(m[1]!));
    if (!app) return null;
    const r = one(ctx, 'open-app', { toolId: 'mac.open_app', args: { app }, expect: app });
    if (r) ctx.lastApp = app;
    return r;
  }

  // drive <app> — take the app over by device control (see appAddressedFrame for "drive <app> and ask it to …")
  if ((m = /^drive\s+(.+)$/i.exec(seg))) {
    const app = await resolveApp(ctx, appPhrase(m[1]!));
    if (!app) return null;
    const r = one(ctx, 'drive-app', { toolId: 'mac.open_app', args: { app }, expect: app });
    if (r) ctx.lastApp = app;
    return r;
  }

  // go to | navigate to | browse to | visit <url>
  if ((m = /^(?:go\s+to|navigate\s+to|browse\s+to|visit)\s+(.+)$/i.exec(seg))) {
    const url = asUrl(m[1]!);
    return url ? one(ctx, 'go-to-url', { toolId: 'browser.open_url', args: { url } }) : null;
  }

  // switch to | focus (on) <app>
  if ((m = /^(?:switch\s+to|focus(?:\s+on)?)\s+(.+)$/i.exec(seg))) {
    const app = await resolveApp(ctx, m[1]!);
    if (!app) return null;
    const r = one(ctx, 'focus-app', { toolId: 'mac.focus_app', args: { app }, expect: app });
    if (r) ctx.lastApp = app;
    return r;
  }

  // quit | close <app>
  if ((m = /^(?:quit|close)\s+(.+)$/i.exec(seg))) {
    const app = await resolveApp(ctx, m[1]!);
    return app ? one(ctx, 'quit-app', { toolId: 'mac.quit_app', args: { app } }) : null;
  }

  // type "<text>" [in <app>] | type the following: <text>
  if ((m = /^type\s+the\s+following\s*:?\s+(.+)$/i.exec(seg))) {
    const text = m[1]!.trim();
    const args: Record<string, unknown> = { text };
    if (ctx.lastApp) args.app = ctx.lastApp;
    return one(ctx, 'type-following', { toolId: 'mac.type_text', args, expect: text.slice(0, 60) });
  }
  if ((m = /^type\s+(?:"([^"]+)"|“([^”]+)”)(?:\s+(?:in|into)\s+(.+))?$/i.exec(seg))) {
    const text = (m[1] ?? m[2] ?? '').trim();
    if (!text) return null;
    const args: Record<string, unknown> = { text };
    if (m[3]) { const app = await resolveApp(ctx, m[3]); if (!app) return null; args.app = app; }
    else if (ctx.lastApp) args.app = ctx.lastApp;
    return one(ctx, 'type-quoted', { toolId: 'mac.type_text', args, expect: text.slice(0, 60) });
  }

  // press <combo>
  if ((m = /^press\s+(.+)$/i.exec(seg))) {
    const keys = parseKeyCombo(m[1]!);
    if (keys) return one(ctx, 'press-keys', { toolId: 'mac.hotkey', args: { keys } });
  }

  // click|press|tap (on) "<label>"|<label> [in <app>]
  if ((m = /^(?:click|press|tap)(?:\s+on)?\s+(.+)$/i.exec(seg))) {
    const rest = m[1]!.trim();
    let label: string | null = null;
    let app: string | null = null;
    const q = /^(?:the\s+)?(?:"([^"]+)"|“([^”]+)”)(?:\s+(?:button|link|tab|icon))?(?:\s+(?:in|on)\s+(.+))?$/i.exec(rest);
    if (q) {
      label = (q[1] ?? q[2] ?? '').trim() || null;
      if (q[3]) { app = await resolveApp(ctx, q[3]); if (!app) return null; }
    } else {
      const inApp = /^(.+?)\s+in\s+(.+)$/i.exec(rest);
      if (inApp) {
        const resolved = await resolveApp(ctx, inApp[2]!);
        if (resolved) { app = resolved; label = cleanLabel(inApp[1]!); }
      }
      if (!app) label = cleanLabel(rest);
    }
    if (!label) return null;
    const args: Record<string, unknown> = { label };
    const target = app ?? ctx.lastApp;
    if (target) args.app = target;
    return one(ctx, 'click', { toolId: 'mac.click', args });
  }

  // scroll up|down [n]
  if ((m = /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\w+)(?:\s+(?:times|time|pages|page|lines|clicks))?)?$/i.exec(seg))) {
    const args: Record<string, unknown> = { direction: m[1]!.toLowerCase() };
    if (m[2]) { const n = parseSmallNumber(m[2]); if (n === null || n < 1) return null; args.amount = n; }
    return one(ctx, 'scroll', { toolId: 'mac.scroll', args });
  }

  // search (the web) for <q>
  if ((m = /^search(?:\s+(?:the\s+web|the\s+internet|online|google))?\s+for\s+(.+)$/i.exec(seg))) {
    const query = m[1]!.trim();
    return query ? one(ctx, 'web-search', { toolId: 'browser.search', args: { query } }) : null;
  }

  // media
  if (/^(?:play|resume)(?:\s+(?:the\s+)?(?:music|playback|song|track)|\s+some\s+music)?$/i.test(seg)) return one(ctx, 'media-play', { toolId: 'mac.media', args: { action: 'play' } });
  if (/^pause(?:\s+(?:the\s+)?(?:music|playback|song|track|video))?$/i.test(seg)) return one(ctx, 'media-pause', { toolId: 'mac.media', args: { action: 'pause' } });
  if (/^(?:(?:next|skip)\s+(?:(?:this|the)\s+)?(?:song|track)|play\s+the\s+next\s+(?:song|track))$/i.test(seg)) return one(ctx, 'media-next', { toolId: 'mac.media', args: { action: 'next' } });
  if (/^(?:previous\s+(?:song|track)|(?:play|go\s+back\s+to)\s+the\s+previous\s+(?:song|track))$/i.test(seg)) return one(ctx, 'media-previous', { toolId: 'mac.media', args: { action: 'previous' } });

  // volume
  if ((m = /^(?:turn\s+(?:the\s+)?volume\s+(up|down)|turn\s+(up|down)\s+the\s+volume|volume\s+(up|down))$/i.exec(seg))) {
    const dir = (m[1] ?? m[2] ?? m[3])!.toLowerCase();
    return one(ctx, 'volume-step', { toolId: 'mac.volume', args: { delta: dir === 'up' ? 10 : -10 } });
  }
  if ((m = /^(?:set\s+(?:the\s+)?volume\s+to|turn\s+(?:the\s+)?volume\s+to|volume\s+to)\s+(\w+)\s*(?:%|percent)?$/i.exec(seg))) {
    const level = parseSmallNumber(m[1]);
    return level !== null && level <= 100 ? one(ctx, 'volume-level', { toolId: 'mac.volume', args: { level } }) : null;
  }
  if (/^mute(?:\s+(?:the\s+)?(?:sound|audio|volume|speakers?|computer|mac))?$/i.test(seg)) return one(ctx, 'mute', { toolId: 'mac.volume', args: { mute: true } });
  if (/^unmute(?:\s+(?:the\s+)?(?:sound|audio|volume|speakers?|computer|mac))?$/i.test(seg)) return one(ctx, 'unmute', { toolId: 'mac.volume', args: { mute: false } });

  // use|call|run <tool> [on|with <server>] — an MCP tool by name; only when it needs no arguments.
  if ((m = /^(?:use|call|run)\s+(.+?)(?:\s+(?:on|with|from|in|via)\s+(.+))?$/i.exec(seg))) {
    const toolPhrase = mcpName(m[1]!.replace(/^(?:the|my)\s+/i, '').replace(/\s+tool$/i, ''));
    const serverPhrase = m[2] ? mcpName(m[2].replace(/^(?:the|my)\s+/i, '').replace(/\s+(?:mcp\s+)?server$|\s+mcp$/i, '')) : null;
    if (!toolPhrase) return null;
    const matches = [...ctx.view.values()].filter((d) => {
      if (d.source !== 'mcp') return false;
      const [, server, name] = d.toolId.split(':');
      if (!name || mcpName(name) !== toolPhrase) return false;
      return serverPhrase ? mcpName(server ?? '') === serverPhrase : true;
    });
    if (matches.length !== 1) return null;
    return one(ctx, 'mcp-by-name', { toolId: matches[0]!.toolId, args: {} });
  }
  return null;
}

// A derived date / time a provider computed from the words ("at 6" → 'T18:00', '2026-10-01T18:00:00Z'). Strict shape
// only, so it cannot carry free text.
const DERIVED_TIME_RX = /^(?:\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?|T?\d{1,2}:\d{2}(?::\d{2})?)$/;
const bindNorm = (x: string) => String(x ?? '').toLowerCase().replace(/[“”"‘’']/g, '').replace(/\s+/g, ' ').trim();
/** The contract for provider.grammar: "Return calls ONLY when every required argument is bound from the utterance
 *  itself". Every STRING argument (recursively) must appear in the utterance, be one of the schema's enum values, or be
 *  a strictly-shaped derived date/time; otherwise the call is not a direct command and grammar does not emit it. */
function boundFromUtterance(args: Record<string, unknown>, schema: JsonSchema, utterance: string): boolean {
  const said = bindNorm(utterance);
  const check = (value: unknown, sch: JsonSchema | undefined): boolean => {
    if (typeof value === 'string') {
      const enumValues = Array.isArray((sch as { enum?: unknown[] } | undefined)?.enum) ? (sch as { enum: unknown[] }).enum : null;
      if (enumValues && enumValues.includes(value)) return true;
      if (DERIVED_TIME_RX.test(value.trim())) return true;
      const v = bindNorm(value);
      return v.length > 0 && said.includes(v);
    }
    if (Array.isArray(value)) return value.every((x) => check(x, (sch as { items?: JsonSchema } | undefined)?.items));
    if (value && typeof value === 'object') {
      const props = ((sch as { properties?: Record<string, JsonSchema> } | undefined)?.properties) ?? {};
      return Object.entries(value as Record<string, unknown>).every(([k, x]) => check(x, props[k]));
    }
    return true; // numbers, booleans, null: validated by the schema; they carry no free text
  };
  return check(args ?? {}, schema);
}

/** A provider that declares `preemptsCoreGrammar` (the live-web provider: while a live page is on screen, "click
 *  Save" means that page) is tried BEFORE the core frames; its grammar binds only in that situation. */
function preempts(provider: ToolProvider): boolean { return (provider as { preemptsCoreGrammar?: unknown }).preemptsCoreGrammar === true; }

async function providerFrames(seg: string, ctx: Ctx, which: 'preempt' | 'rest' = 'rest'): Promise<Parsed> {
  for (const provider of ctx.providers) {
    if (typeof provider.grammar !== 'function') continue;
    if (preempts(provider) !== (which === 'preempt')) continue;
    let calls: ToolCall[] | null = null;
    try { calls = await provider.grammar({ tenantId: ctx.tenantId, userId: ctx.userId, utterance: seg }); } catch { calls = null; }
    if (!Array.isArray(calls) || !calls.length) continue;
    const accepted = calls.map((c) => {
      if (!c || typeof c.toolId !== 'string') return null;
      // A provider's grammar may only emit ITS OWN tools (never, say, mac.type_text from an MCP server) ...
      const d = ctx.view.get(c.toolId);
      if (!d || d.providerId !== provider.providerId) return null;
      // ... and only with arguments the owner actually said.
      const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
      if (!boundFromUtterance(args, d.inputSchema, seg)) return null;
      return accept(ctx, { toolId: c.toolId, args, ...(c.expect ? { expect: c.expect } : {}) });
    });
    if (accepted.every((c): c is ToolCall => !!c)) return { calls: accepted, frame: `provider:${provider.providerId}` };
  }
  return null;
}

async function parseSegment(raw: string, ctx: Ctx): Promise<Parsed> {
  const seg = stripPoliteness(raw).text;
  if (!seg) return null;
  return (await providerFrames(seg, ctx, 'preempt')) ?? (await coreFrames(seg, ctx)) ?? (await providerFrames(seg, ctx, 'rest'));
}

// ── app-addressed prompts ────────────────────────────────────────────────────────────────────────────
// Operator 2026-10-07: "if i tell sol ghost to drive claude … it does it by using the device control". An utterance
// that names an INSTALLED app as the one to talk to drives that app on this Mac. It never calls the app's makers'
// API instead:
//   drive Claude                                  → open it
//   drive Claude and ask it to <prompt> | drive Claude to <prompt>
//   open/use/switch to Claude and ask it to <prompt> | use Claude to <prompt>
//   tell/ask Claude to <prompt> | ask Claude <question> | tell Claude that <message> | get Claude to <prompt>
// → open the app, type the prompt (a draft), press Return. Return is YELLOW: it is proposed and runs only on the
// owner's yes. The app must resolve in the AppDirectory with confidence, and the prompt must follow an explicit
// separator ("to", "that", a comma or colon; a question word after "ask"), so "tell Sarah to call me" or "tell the
// Music team to rehearse" never become device calls.
const ADDRESS_PRONOUNS = new Set(['me', 'you', 'him', 'her', 'them', 'us', 'it', 'everyone', 'everybody', 'someone', 'somebody', 'anyone', 'myself', 'yourself']);
const ASK_IT = String.raw`(?:,\s*)?and\s+(?:then\s+)?(?:ask|tell)\s+(?:it|him|her|them)\s+(?:to\s+|that\s+)?(.+)`;
const QUESTION_START = /^(?:what|who|whom|whose|when|where|why|how|which|whether|if|is|are|was|were|can|could|should|would|will|do|does|did)\b/i;

/** The shortest app prefix (≤ MAX_APP_WORDS words) the AppDirectory resolves whose remainder `fits`; `fits` returns
 *  the prompt, '' when nothing more is allowed and none was said, or null when the remainder does not fit. */
async function appThen(ctx: Ctx, phrase: string, fits: (rest: string) => string | null): Promise<{ app: string; prompt: string } | null> {
  const w = phrase.trim().split(/\s+/).filter(Boolean);
  for (let k = 1; k <= Math.min(MAX_APP_WORDS, w.length); k += 1) {
    const head = w.slice(0, k).join(' ');
    const prompt = fits(w.slice(k).join(' ').trim());
    if (prompt === null) continue;
    const first = head.toLowerCase().replace(/^(?:the|my)\s+/, '').split(/\s+/)[0] ?? '';
    if (ADDRESS_PRONOUNS.has(first.replace(/[,.:;!?]+$/, ''))) return null;
    const app = await resolveApp(ctx, appPhrase(head.replace(/[,:;]+$/, '')));
    if (app) return { app, prompt: prompt.trim() };
  }
  return null;
}

// HAND-OFF (operator, live 2026-10-07: "Give that to Claude, please." … "in the chat that I already have open" became
// web searches): "give/hand/pass/send/forward that (task) to <App> [in the chat I already have open]" hands his
// PREVIOUS request to that app: open it, type the request into the chat that is open (a draft), and Return waits for
// his yes like every app-addressed prompt. With no previous request the agent asks what to give it (agent-loop).
const HAND_OFF = /^(?:give|hand|pass|send|forward|take)\s+(?:that|this|it)(?:\s+(?:task|request|question|job|one|prompt))?\s+(?:over\s+)?to\s+(.+?)(?:\s*,?\s*(?:in|into)\s+the\s+(?:chat|conversation|window|thread)\s+(?:that\s+)?(?:i\s+)?(?:already\s+)?(?:have\s+)?(?:open|opened))?\s*$/i;

/** "give that task to Claude in the chat I already have open" → { appPhrase: 'Claude' }. Pure. */
export function parseHandOff(utterance: string): { appPhrase: string } | null {
  const text = stripPoliteness(String(utterance ?? '')).text.trim().replace(/[.!,]+$/, '').replace(/,?\s*please$/i, '');
  const m = HAND_OFF.exec(text);
  return m && m[1]!.trim() ? { appPhrase: m[1]!.trim().replace(/[,.]+$/, '') } : null;
}

/** The installed app a hand-off names (resolved with confidence by the AppDirectory), or null. */
export async function handOffApp(input: GrammarInput): Promise<string | null> {
  const h = parseHandOff(input.utterance);
  if (!h) return null;
  const view = new Map((await input.catalog.list(input.tenantId)).map((d) => [d.toolId, d] as const));
  const apps = input.appDirectory === undefined ? (getControlService<AppDirectory>(CS_KEYS.appDirectory) ?? null) : input.appDirectory;
  return resolveApp({ view, apps, providers: [], tenantId: input.tenantId, userId: input.userId, lastApp: null }, appPhrase(h.appPhrase));
}

async function appAddressedFrame(utterance: string, ctx: Ctx): Promise<Parsed> {
  const text = utterance.trim().replace(/[.!]+$/, '');
  let m: RegExpExecArray | null;
  let hit: { app: string; prompt: string } | null = null;
  let frame = '';
  const handOff = parseHandOff(text);
  if (handOff) {
    const prompt = String(ctx.previousRequest ?? '').trim();
    const app = prompt ? await resolveApp(ctx, appPhrase(handOff.appPhrase)) : null;
    if (!app) return null;
    const calls: Array<ToolCall | null> = [
      accept(ctx, { toolId: 'mac.open_app', args: { app }, expect: app }),
      accept(ctx, { toolId: 'mac.type_text', args: { text: prompt.slice(0, 2_000), app }, expect: prompt.slice(0, 60) }),
      accept(ctx, { toolId: 'mac.hotkey', args: { keys: ['return'] } }),
    ];
    if (!calls.every((c): c is ToolCall => !!c)) return null;
    ctx.lastApp = app;
    return { calls, frame: 'hand-off' };
  }
  if ((m = /^drive\s+(.+)$/i.exec(text))) {
    frame = 'drive-app-prompt';
    hit = await appThen(ctx, m[1]!, (rest) => {
      if (!rest) return '';
      const r = new RegExp(`^(?:${ASK_IT}|to\\s+(.+)|:\\s*(.+))$`, 'i').exec(rest);
      return r ? (r[1] ?? r[2] ?? r[3] ?? null) : null;
    });
  } else if ((m = /^(?:open|launch|start|use|switch\s+to|go\s+to)\s+(.+)$/i.exec(text))) {
    const use = /^use\b/i.test(text);
    frame = 'open-app-ask';
    hit = await appThen(ctx, m[1]!, (rest) => {
      const r = new RegExp(`^(?:${ASK_IT}${use ? '|to\\s+(.+)' : ''})$`, 'i').exec(rest);
      return r ? (r[1] ?? r[2] ?? null) : null;
    });
  } else if ((m = /^(ask|tell|get)\s+(.+)$/i.exec(text))) {
    const verb = m[1]!.toLowerCase();
    frame = `${verb}-app`;
    hit = await appThen(ctx, m[2]!, (rest) => {
      const sep = /^(?:,\s*|:\s*)(.+)$/.exec(rest) ?? (verb === 'get' ? /^to\s+(.+)$/i.exec(rest) : /^(?:to|that)\s+(.+)$/i.exec(rest));
      if (sep) return sep[1]!;
      if (verb === 'ask' && QUESTION_START.test(rest)) return rest;
      return null;
    });
  }
  if (!hit) return null;
  const calls: Array<ToolCall | null> = [accept(ctx, { toolId: 'mac.open_app', args: { app: hit.app }, expect: hit.app })];
  if (hit.prompt) {
    calls.push(accept(ctx, { toolId: 'mac.type_text', args: { text: hit.prompt, app: hit.app }, expect: hit.prompt.slice(0, 60) }));
    calls.push(accept(ctx, { toolId: 'mac.hotkey', args: { keys: ['return'] } }));
  } else if (frame !== 'drive-app-prompt') {
    return null;
  }
  if (!calls.every((c): c is ToolCall => !!c)) return null;
  ctx.lastApp = hit.app;
  return { calls, frame };
}

/** The app-addressed frame alone ("drive Claude", "tell Claude to …"), for the task detector: an utterance that names
 *  an installed app as the one to talk to is device control whatever its prompt is about. Null otherwise. */
export async function planAppAddressed(input: GrammarInput): Promise<GrammarPlan | null> {
  const utterance = stripPoliteness(input.utterance).text;
  if (!utterance || utterance.length > 400 || !/^(?:drive|ask|tell|get|open|launch|start|use|switch\s+to|go\s+to|give|hand|pass|send|forward|take)\b/i.test(utterance)) return null;
  const view = new Map((await input.catalog.list(input.tenantId)).map((d) => [d.toolId, d] as const));
  if (!view.size) return null;
  const apps = input.appDirectory === undefined ? (getControlService<AppDirectory>(CS_KEYS.appDirectory) ?? null) : input.appDirectory;
  const p = await appAddressedFrame(utterance, { view, apps, providers: [], tenantId: input.tenantId, userId: input.userId, lastApp: null, previousRequest: input.previousRequest ?? null });
  return p ? { calls: p.calls, frames: [p.frame] } : null;
}

export async function planWithGrammar(input: GrammarInput): Promise<GrammarPlan | null> {
  const utterance = stripPoliteness(input.utterance).text;
  if (!utterance || utterance.length > 400) return null;
  const view = new Map((await input.catalog.list(input.tenantId)).map((d) => [d.toolId, d] as const));
  if (!view.size) return null;
  const apps = input.appDirectory === undefined ? (getControlService<AppDirectory>(CS_KEYS.appDirectory) ?? null) : input.appDirectory;
  const listed = new Set([...view.values()].map((d) => d.providerId));
  const providers = (input.providers ?? listToolProviders()).filter((p) => listed.has(p.providerId));
  const base = { view, apps, providers, tenantId: input.tenantId, userId: input.userId, previousRequest: input.previousRequest ?? null };

  // Before splitting on " and ": a prompt typed into an app may itself contain " and ".
  const addressed = await appAddressedFrame(utterance, { ...base, lastApp: null });
  if (addressed) return { calls: addressed.calls, frames: [addressed.frame] };

  const segments = splitSteps(utterance);
  if (segments.length > 1) {
    const ctx: Ctx = { ...base, lastApp: null };
    const calls: ToolCall[] = [];
    const frames: string[] = [];
    let all = true;
    for (const s of segments) {
      const p = await parseSegment(s, ctx);
      if (!p) { all = false; break; }
      calls.push(...p.calls); frames.push(p.frame);
    }
    if (all && calls.length) return { calls, frames };
  }
  const whole = await parseSegment(utterance, { ...base, lastApp: null });
  return whole ? { calls: whole.calls, frames: [whole.frame] } : null;
}
