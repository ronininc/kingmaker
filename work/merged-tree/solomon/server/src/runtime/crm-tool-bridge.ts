// CRM TOOL BRIDGE — Solomon drives the WHOLE CRM (first the Ronin CRM; any CRM that lists its tools with gates), not a
// fixed list of phrasings.
//
// Operator, 2026-10-05: "I should literally be able to open my CRM inside Solomon and then tell Solomon to do things and
// then they happen." The CRM lists ~72 tools on /mcp/solomon, each stamped with its gate (tools/list _meta:
// 'solomon/gate', or the Ronin CRM's original 'ronin/gate' — read | auto | confirm, plus argument rules in
// '…/gate_when'). Solomon reached ~30 of them through hand-written grammars; everything else was "I didn't catch a
// CRM action". The bridge reads the LIVE list, so every CRM tool — and every one the CRM adds later — is reachable
// without another grammar:
//   1. RANK    a deterministic keyword pass narrows the catalog to the few tools the words point at.
//   2. CHOOSE  one model call picks ONE tool and fills its arguments, matched to the hardware (operator, 2026-10-05: "on
//              8gb we use NIM, on bigger when we don't need it we don't use it"): an 8 GB-class host asks NIM first (local
//              is the fallback); a bigger host runs the local-first ladder, which reaches the cloud only when local fails.
//              The prompt carries the instruction and tool specs — never a CRM record — and emails / phone numbers are
//              swapped for placeholders before it can leave the machine. A clear single match with nothing to fill skips
//              the model entirely.
//   3. RESOLVE a name put in an id slot ("name:Spring Roofers") is resolved HERE against the CRM — contacts, campaigns,
//              acquisition deals, blog posts — so records never reach the model. Ambiguity is asked, never guessed.
//   4. GATE    the CRM's own gate decides: read and auto run on the operator's word; confirm waits for "go ahead".
//              (Operator decision, 2026-10-05: "changes run, gate sends".) Every send still passes the CRM's own
//              approvals, caps and breakers — this gate is Solomon's routing rule, not the only lock.

import type { McpToolDescriptor } from './generic-mcp-connector.js';
import { BOT_ROLE_META_KEY as ROLE_META_KEY } from './crm-bot-protocol.js';
import { normName, nameSimilarity, onRoninCrmConnectionChanged, RoninCrm } from './ronin-crm-mcp.js';
import { runNimReasoning, isNimConfigured } from './inference/nim-provider.js';
import { runReasoningWithFallback } from './inference/reasoning-router.js';
import { assessEgressSafety } from './inference/egress-guard.js';
import { detectModelHostMemoryGb } from './model-memory.js';
import { logger } from '../utils/logging.js';

export type CrmGate = 'read' | 'auto' | 'confirm';
type GateRule = { arg: string; in: unknown[]; gate: CrmGate };
type JsonProp = { type?: string | string[]; enum?: unknown[]; description?: string; items?: unknown; anyOf?: unknown[]; const?: unknown };
type JsonSchema = { type?: string; properties?: Record<string, JsonProp>; required?: string[] };

export interface CrmTool {
  name: string;
  title: string;
  description: string;
  schema: JsonSchema;
  readOnly: boolean;
  gate: CrmGate;
  gateWhen: GateRule[];
  /** The protocol role the CRM declares on the tool (tools/list `_meta['solomon/role']`, e.g. 'floor.settle'), else null. */
  role: string | null;
}

const GATES: readonly CrmGate[] = ['read', 'auto', 'confirm'];
const isGate = (v: unknown): v is CrmGate => (GATES as readonly unknown[]).includes(v);

const STRICTNESS: Record<CrmGate, number> = { read: 0, auto: 1, confirm: 2 };
// Any CRM declares a tool's gate under the neutral 'solomon/gate' (+ 'solomon/gate_when'); 'ronin/gate' is the same
// declaration under the Ronin CRM's original key (operator, 2026-10-06: Solomon goes into CRMs agnostically). When a
// CRM declares both, the stricter one counts — a second key can only raise a gate.
const GATE_KEYS = ['solomon/gate', 'ronin/gate'] as const;
const GATE_WHEN_KEYS = ['solomon/gate_when', 'ronin/gate_when'] as const;

/** A listed tool → a bridge tool. Raise-only: 'read' needs the tool's own readOnlyHint, and no gate means confirm. */
export function toCrmTool(d: McpToolDescriptor): CrmTool {
  const readOnly = d.annotations?.readOnlyHint === true;
  const declared = GATE_KEYS.map((k) => d._meta?.[k]).filter(isGate).sort((a, b) => STRICTNESS[b] - STRICTNESS[a])[0];
  let gate: CrmGate = declared ?? (readOnly ? 'read' : 'confirm');
  if (gate === 'read' && !readOnly) gate = 'confirm';
  const when = GATE_WHEN_KEYS.flatMap((k) => (Array.isArray(d._meta?.[k]) ? d._meta![k] as unknown[] : []));
  // First matching rule wins in crmGateFor, so a 'confirm' rule goes ahead of an 'auto' one for the same value.
  const gateWhen = when.filter((w): w is GateRule => !!w && typeof w === 'object' && typeof (w as GateRule).arg === 'string'
    && Array.isArray((w as GateRule).in) && isGate((w as GateRule).gate) && (w as GateRule).gate !== 'read')
    .sort((a, b) => STRICTNESS[b.gate] - STRICTNESS[a.gate]);
  const schema = (d.inputSchema && typeof d.inputSchema === 'object' ? d.inputSchema : {}) as JsonSchema;
  const role = typeof d._meta?.[ROLE_META_KEY] === 'string' ? d._meta[ROLE_META_KEY] as string : null;
  return { name: d.name, title: d.title || d.name.replace(/_/g, ' '), description: d.description || '', schema, readOnly, gate, gateWhen, role };
}

/** The gate for one concrete call: the first argument rule whose value matches wins, else the tool's gate. */
export function crmGateFor(tool: CrmTool, args: Record<string, unknown>): CrmGate {
  for (const w of tool.gateWhen) if (w.in.some((v) => v === args[w.arg])) return w.gate;
  return tool.gate;
}

// ── The catalog: the CRM's live tool list, cached briefly and dropped when the connection changes ─────────────
const CATALOG_TTL_MS = 5 * 60_000;
let catalog: { at: number; tools: CrmTool[] } | null = null;
let testCatalog: CrmTool[] | null = null;
onRoninCrmConnectionChanged(() => { catalog = null; });

/**
 * Outbound slice 3: the CRM lane tools that send or spend. Only the dispatch lane may call them, behind its gates
 * G1–G11 (runtime/outbound-dispatch.ts, runtime/outbound-crm-verify.ts), so the bridge and the work floor never
 * see them: a "go ahead" can never dispatch an item, submit a batch or buy a verification around those gates.
 */
export const SOLOMON_LANE_ONLY_TOOLS: ReadonlySet<string> = new Set(['outbound_dispatch', 'outbound_batch_submit', 'verify_emails']);
const bridgeable = (d: McpToolDescriptor): boolean => !SOLOMON_LANE_ONLY_TOOLS.has(String(d?.name ?? ''));

/** Any CRM's listed tools as bridge tools (the lane-only tools left out). */
export function crmToolsFromListing(listed: McpToolDescriptor[]): CrmTool[] { return listed.filter(bridgeable).map(toCrmTool); }

export async function crmToolCatalog(ronin: RoninCrm, now = Date.now()): Promise<CrmTool[]> {
  if (testCatalog) return testCatalog;
  if (catalog && now - catalog.at < CATALOG_TTL_MS) return catalog.tools;
  const tools = crmToolsFromListing(await ronin.tools());
  catalog = { at: now, tools };
  return tools;
}
/** The last catalog read (the synchronous router can't call the CRM); empty until the first read. */
export function cachedCrmToolCatalog(): CrmTool[] { return testCatalog ?? catalog?.tools ?? []; }
export function __setCrmToolCatalogForTests(tools: McpToolDescriptor[] | null): void { testCatalog = tools ? tools.filter(bridgeable).map(toCrmTool) : null; catalog = null; }

// ── 1. RANK ────────────────────────────────────────────────────────────────────────────────────────────────
const STOP = new Set(('a an the my our your me us i we you it its this that these those to of in on at for from by with and or but '
  + 'please can could would should will do does did is are was were be been am have has had get got go going make let lets '
  + 'what whats which who how when where why there here now just some any all every one two up down out into over about '
  + 'solomon hey ok okay so then also tell show give find look see check use crm ronin').split(' '));
// A few spoken words that name what the tools call things.
const ALIASES: Record<string, string[]> = {
  turn: ['set', 'enable'], switch: ['set', 'daemon'], start: ['start', 'run'], stop: ['stop', 'pause'], kill: ['stop', 'off'],
  email: ['send', 'outreach'], emails: ['send', 'outreach'], text: ['send'], publish: ['publish', 'status', 'post'],
  waiting: ['queue', 'inbox', 'work'], todo: ['queue', 'work', 'task'], tasks: ['task', 'queue'], floor: ['work', 'queue', 'station'],
  bots: ['station', 'belt'], factory: ['station', 'belt'], money: ['revenue', 'readiness'], health: ['health', 'machine'],
  forecast: ['forecast', 'market'], kronos: ['forecast', 'market'], price: ['forecast', 'market', 'arv'], house: ['deal', 'acquisition'], property: ['deal', 'acquisition'],
  customer: ['contact', 'status'], client: ['contact', 'client'], people: ['contact', 'lead'], article: ['blog', 'post'], newsletter: ['newsletter', 'issue'],
};
const stem = (w: string): string => (w.length > 4 ? w.replace(/(?:ing|ies|ed|es|s)$/, '') : w);
function words(text: string): string[] {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9\s_-]+/g, ' ').split(/[\s_-]+/).filter((w) => w && !STOP.has(w));
}
function bag(text: string): Set<string> { return new Set(words(text).map(stem)); }

/** The tools an instruction's words point at, best first. Deterministic; a tool needs at least one real word hit. */
export function rankCrmTools(utterance: string, tools: CrmTool[], k = 8): Array<{ tool: CrmTool; score: number }> {
  const said = words(utterance);
  const terms = new Set<string>();
  for (const w of said) { terms.add(stem(w)); for (const a of ALIASES[w] ?? []) terms.add(stem(a)); }
  const scored = tools.map((tool) => {
    const name = bag(tool.name);
    const title = bag(tool.title);
    const desc = bag(tool.description.slice(0, 500));
    let score = 0;
    for (const t of terms) score += name.has(t) ? 4 : title.has(t) ? 2 : desc.has(t) ? 1 : 0;
    return { tool, score };
  }).filter((r) => r.score >= 2);
  return scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name)).slice(0, k);
}

// ── Routing: does this instruction belong to the CRM bridge? (synchronous — the cached catalog only) ─────────
/** Words that put an instruction in the CRM's territory when the operator isn't already in the CRM workspace. */
export const CRM_AREA_CUE = /\b(?:crm|pipeline|campaigns?|outreach|autopilot|newsletters?|blog\s+posts?|belts?|station|daemons?|partners?|affiliates?|ventures?|acquisitions?|wholesale|arv|underwrite|disposition|kronos|repair\s+tickets?|rep\s+requests?|work\s+queue|revenue\s+workflow|control\s+signals?|copy\s+desk|skill\s+library|my\s+skills?)\b/i;
export function belongsToCrmBridge(transcript: string, workspace?: string | null): boolean {
  const tools = cachedCrmToolCatalog();
  if (!tools.length) return false;
  const top = rankCrmTools(transcript, tools, 1)[0];
  if (!top) return false;
  // In the CRM workspace a plain tool match is enough; anywhere else it also needs a CRM word and a strong match.
  return workspace === 'crm' ? top.score >= 4 : CRM_AREA_CUE.test(transcript) && top.score >= 5;
}

// ── 2. CHOOSE ──────────────────────────────────────────────────────────────────────────────────────────────
export type PlannerLane = 'cloud-first' | 'local-first';
/** 8 GB-class hosts can't hold a model that picks well from dozens of tools, so they ask NIM first. */
export function crmPlannerLane(hostGb: number = detectModelHostMemoryGb()): PlannerLane { return hostGb <= 10 ? 'cloud-first' : 'local-first'; }

export interface CrmToolChoice { tool: CrmTool; args: Record<string, unknown>; say: string; via: 'deterministic' | 'local' | 'cloud' }
export type CrmChooseResult = { ok: true; choice: CrmToolChoice } | { ok: false; reason: string };
export interface CrmChooseDeps {
  hostGb?: number;
  nim?: typeof runNimReasoning;
  nimConfigured?: () => boolean;
  ladder?: typeof runReasoningWithFallback;
}

/** Emails and phone numbers never leave the machine: placeholders out, the real values back in locally. */
export function redactForCloud(text: string): { text: string; restore: (v: unknown) => unknown } {
  const map = new Map<string, string>();
  let n = 0;
  const swap = (m: string, kind: string) => { const key = `«${kind}${++n}»`; map.set(key, m); return key; };
  const out = String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => swap(m, 'email'))
    .replace(/(?:\+?\d[\d\s().-]{6,}\d)/g, (m) => (m.replace(/\D/g, '').length >= 7 ? swap(m, 'phone') : m));
  const restore = (v: unknown): unknown => {
    if (typeof v === 'string') { let s = v; for (const [k, real] of map) s = s.split(k).join(real); return s; }
    if (Array.isArray(v)) return v.map(restore);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)]));
    return v;
  };
  return { text: out, restore };
}

function propType(p: JsonProp): string {
  if (p.enum) return p.enum.map((v) => JSON.stringify(v)).join('|');
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (Array.isArray(p.type)) return p.type.join('|');
  if (p.type) return p.type;
  if (Array.isArray(p.anyOf)) return (p.anyOf as JsonProp[]).map(propType).join('|');
  return 'any';
}
function toolSpec(t: CrmTool): string {
  const req = new Set(t.schema.required ?? []);
  const args = Object.entries(t.schema.properties ?? {}).map(([k, p]) => `${k}${req.has(k) ? '*' : ''}:${propType(p)}`).join(', ');
  return `- ${t.name} — ${t.description.replace(/\s+/g, ' ').slice(0, 280)}${args ? ` | args: ${args}` : ' | no args'}`;
}

const SYSTEM = 'You route ONE instruction from the owner of a CRM to ONE of the listed CRM tools. Reply with JSON only, no prose: '
  + '{"tool":"<tool name>","args":{...},"say":"<a short line: what you will do, in plain words>"} '
  + 'or {"tool":null,"why":"<why no listed tool does this>"}. '
  + 'Use only argument names from that tool\'s args (* = required). Never invent an id: when the instruction names a record '
  + '(a contact, campaign, deal, blog post) put "name:<the name as said>" in that *_id argument. Keep «placeholders» exactly as written.';

function extractJson(text: string): Record<string, unknown> | null {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  if (start < 0) return null;
  for (let end = s.lastIndexOf('}'); end > start; end = s.lastIndexOf('}', end - 1)) {
    try { const v = JSON.parse(s.slice(start, end + 1)); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { /* shorter */ }
  }
  return null;
}

/** Keep only the tool's own arguments; coerce the obvious ("5" → 5, "true" → true); drop what can't fit. */
export function fitArgs(tool: CrmTool, raw: unknown): Record<string, unknown> {
  const props = tool.schema.properties ?? {};
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const p = props[k];
    if (!p || v === null || v === undefined || v === '') continue;
    const types = Array.isArray(p.type) ? p.type : p.type ? [p.type] : [];
    let x: unknown = v;
    if ((types.includes('number') || types.includes('integer')) && typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) x = Number(v);
    if (types.includes('boolean') && typeof v === 'string' && /^(?:true|false)$/i.test(v.trim())) x = v.trim().toLowerCase() === 'true';
    if (p.enum && !p.enum.includes(x)) continue;
    if (p.const !== undefined && x !== p.const) continue;
    out[k] = x;
  }
  return out;
}

/** A call only ever runs after the operator's approval — their command for an 'auto' tool, their "go ahead" for a
 *  'confirm' one, the owner's approval at the orb for a floor task — so a tool that asks for operator_go_ahead gets it
 *  here, at run time, never from the model. */
export function withOperatorApproval(tool: CrmTool, args: Record<string, unknown>): Record<string, unknown> {
  return Object.hasOwn(tool.schema.properties ?? {}, 'operator_go_ahead') ? { ...args, operator_go_ahead: true } : args;
}

/** The required arguments still missing (an unresolved "name:" counts as present — resolution handles it). */
export function missingRequired(tool: CrmTool, args: Record<string, unknown>): string[] {
  return (tool.schema.required ?? []).filter((k) => args[k] === undefined);
}

async function askModel(prompt: string, deps: CrmChooseDeps): Promise<{ text: string; via: 'local' | 'cloud' } | null> {
  const lane = crmPlannerLane(deps.hostGb);
  const nim = deps.nim ?? runNimReasoning;
  const nimOn = (deps.nimConfigured ?? isNimConfigured)();
  const ladder = deps.ladder ?? runReasoningWithFallback;
  if (lane === 'cloud-first' && nimOn && assessEgressSafety(prompt).safe) {
    const r = await nim(prompt, { system: SYSTEM, maxTokens: 400, timeoutMs: 15_000 });
    logger.audit('crm-tool-bridge', 'Tool pick asked of NIM (8 GB-class host)', { ok: r.ok, model: r.model, latencyMs: r.latencyMs });
    if (r.ok) return { text: r.response, via: 'cloud' };
  }
  // Local first. On a bigger host the ladder may still reach the cloud — only when local fails ("when we need it").
  const r = await ladder(`${SYSTEM}\n\n${prompt}`, { purpose: 'crm-tool-pick', minAcceptableChars: 8, timeoutMs: 25_000, allowEscalation: lane === 'local-first' });
  return r.ok ? { text: r.response, via: r.escalated ? 'cloud' : 'local' } : null;
}

let defaultDeps: CrmChooseDeps = {};
/** Test seam: the model calls (and host size) every caller of chooseCrmTool gets unless it passes its own. */
export function __setCrmChooseDepsForTests(deps: CrmChooseDeps | null): void { defaultDeps = deps ?? {}; }

/** Pick ONE CRM tool for an instruction and fill its arguments. Returns why not when nothing fits. */
export async function chooseCrmTool(utterance: string, tools: CrmTool[], deps: CrmChooseDeps = defaultDeps): Promise<CrmChooseResult> {
  const ranked = rankCrmTools(utterance, tools, 8);
  if (!ranked.length) return { ok: false, reason: 'no CRM tool matches those words' };
  const [top, next] = ranked;
  // One clear winner with nothing to fill needs no model ("what's waiting on the floor?" → solomon_work_queue): no
  // required argument and nothing the words could set (only numeric knobs such as a limit).
  const onlyKnobs = (t: CrmTool) => Object.values(t.schema.properties ?? {}).every((p) => !p.enum && (p.type === 'number' || p.type === 'integer'));
  if (top && missingRequired(top.tool, {}).length === 0 && onlyKnobs(top.tool) && (!next || top.score >= 2 * next.score)) {
    return { ok: true, choice: { tool: top.tool, args: {}, say: `run ${top.tool.title}`, via: 'deterministic' } };
  }
  const { text: safeUtterance, restore } = redactForCloud(utterance);
  const prompt = `Instruction: "${safeUtterance.replace(/"/g, "'")}"\n\nTools:\n${ranked.map((r) => toolSpec(r.tool)).join('\n')}`;
  const answer = await askModel(prompt, deps);
  if (!answer) return { ok: false, reason: 'no model was available to pick the CRM tool' };
  const parsed = extractJson(answer.text);
  if (!parsed) return { ok: false, reason: 'the tool pick came back unreadable' };
  if (parsed.tool === null || parsed.tool === undefined) return { ok: false, reason: String(parsed.why ?? 'no listed CRM tool does that') };
  const tool = ranked.find((r) => r.tool.name === parsed.tool)?.tool;
  if (!tool) return { ok: false, reason: `the pick "${String(parsed.tool)}" is not one of the matching CRM tools` };
  const args = fitArgs(tool, restore(parsed.args));
  const say = String(restore(parsed.say) ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || tool.title;
  return { ok: true, choice: { tool, args, say, via: answer.via } };
}

// ── 3. RESOLVE names in id slots — locally, against the CRM ────────────────────────────────────────────────
const NAME_PREFIX = /^name:\s*/i;
/** A value the model left as a name: "name:…", or plain words where an id belongs. */
function nameIn(key: string, v: unknown): string | null {
  if (typeof v !== 'string' || !/_id$/.test(key)) return null;
  if (NAME_PREFIX.test(v)) return v.replace(NAME_PREFIX, '').trim() || null;
  return /\s/.test(v.trim()) ? v.trim() : null;
}
function pickByName<T>(rows: T[], name: string, label: (r: T) => string): T[] {
  const want = normName(name);
  const exact = rows.filter((r) => normName(label(r)) === want);
  if (exact.length) return exact;
  const contains = rows.filter((r) => { const n = normName(label(r)); return n.includes(want) || want.includes(n); });
  if (contains.length) return contains;
  const close = rows.map((r) => ({ r, s: nameSimilarity(name, label(r)) })).filter((x) => x.s >= 0.8).sort((a, b) => b.s - a.s);
  return close.length === 1 || (close.length > 1 && close[0]!.s - close[1]!.s >= 0.1) ? [close[0]!.r] : close.map((x) => x.r);
}
const list = (names: string[]) => names.slice(0, 5).join('; ');

/**
 * Names are looked up through the owner's CRM connection (its contact, campaign, deal and post lookups). Any other
 * CRM — one attached by a binding — offers no lookup Solomon knows, so a name in an id slot is asked, never guessed.
 */
export async function resolveNamedArgs(ronin: RoninCrm | { label: string }, tool: CrmTool, args: Record<string, unknown>): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; question: string }> {
  const out = { ...args };
  for (const [key, value] of Object.entries(args)) {
    const name = nameIn(key, value);
    if (!name) continue;
    if (!(ronin instanceof RoninCrm)) return { ok: false, question: `I need the ${key.replace(/_/g, ' ')} for "${name}" — I can't look names up in ${ronin.label}.` };
    if (key === 'contact_id' || (key === 'deal_id' && tool.name === 'move_deal')) {
      const { matches } = await ronin.resolveContact(name);
      if (matches.length !== 1) return { ok: false, question: matches.length ? `Which "${name}"? ${list(matches.map((c) => c.name))}.` : `I can't find "${name}" in ${ronin.label}.` };
      if (key === 'contact_id') { out[key] = matches[0]!.id; continue; }
      const deals = (await ronin.getContact(matches[0]!.id)).deals;
      if (!deals.length) return { ok: false, question: `${matches[0]!.name} has no deal in ${ronin.label}.` };
      out[key] = deals[0]!.id; // newest-updated first, as the CRM returns them
    } else if (key === 'campaign_id') {
      const { campaigns } = await ronin.listCampaigns();
      const hit = pickByName(campaigns, name, (c) => c.name);
      if (hit.length !== 1) return { ok: false, question: hit.length ? `Which campaign? ${list(hit.map((c) => c.name))}.` : `No campaign called "${name}". I see: ${list(campaigns.map((c) => c.name)) || 'none'}.` };
      out[key] = hit[0]!.id;
    } else if (key === 'deal_id') {
      const res = await ronin.findDeals({ q: name, limit: 5 });
      if (res.total !== 1) return { ok: false, question: res.total ? `${res.total} deals match "${name}" — which one? ${list(res.deals.map((d) => d.address))}.` : `No acquisition deal matches "${name}".` };
      out[key] = res.deals[0]!.id;
    } else if (key === 'post_id') {
      const data = await ronin.callTool<{ posts?: Array<{ id: string; title: string }> }>('list_blog_posts', { limit: 200 });
      const posts = Array.isArray(data?.posts) ? data.posts : [];
      const hit = pickByName(posts, name, (p) => p.title);
      if (hit.length !== 1) return { ok: false, question: hit.length ? `Which post? ${list(hit.map((p) => p.title))}.` : `No blog post titled "${name}".` };
      out[key] = hit[0]!.id;
    } else {
      return { ok: false, question: `I need the ${key.replace(/_/g, ' ')} for "${name}" — I can't look that one up by name yet.` };
    }
  }
  return { ok: true, args: out };
}

// ── Results, said plainly (deterministic and local — CRM data never goes to a model to be phrased) ──────────
const label = (o: Record<string, unknown>): string => String(o.name ?? o.title ?? o.address ?? o.slug ?? o.symbol ?? o.id ?? '').slice(0, 80);
function scalar(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number' || typeof v === 'string') return String(v).replace(/\s+/g, ' ').slice(0, 120);
  return null;
}
export function formatCrmResult(tool: CrmTool, data: unknown, max = 900): string {
  if (data === null || data === undefined) return `${tool.title}: done.`;
  if (typeof data !== 'object') return String(data).replace(/\s+/g, ' ').trim().slice(0, max);
  if (Array.isArray(data)) data = { items: data };
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    const key = k.replace(/_/g, ' ');
    if (Array.isArray(v)) {
      const names = v.filter((x) => x && typeof x === 'object').map((x) => label(x as Record<string, unknown>)).filter(Boolean);
      parts.push(`${key}: ${v.length}${names.length ? ` (${names.slice(0, 5).join('; ')}${v.length > 5 ? '; …' : ''})` : ''}`);
    } else if (v && typeof v === 'object') {
      const inner = Object.entries(v as Record<string, unknown>).map(([ik, iv]) => { const s = scalar(iv); return s === null ? null : `${ik.replace(/_/g, ' ')} ${s}`; }).filter(Boolean).slice(0, 4);
      if (inner.length) parts.push(`${key}: ${inner.join(', ')}`);
    } else {
      const s = scalar(v);
      if (s !== null) parts.push(`${key}: ${s}`);
    }
    if (parts.join('. ').length > max) break;
  }
  const out = parts.join('. ');
  return (out ? `${tool.title} — ${out}` : `${tool.title}: done.`).slice(0, max);
}
