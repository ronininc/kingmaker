// ── REVENUE OPERATOR — "use my CRM as your tool and make me money" ────────────────────────────────────
//
// Measured on origin/main 4cf8054b: the operator said "use my CRM as your tool and make me money" and
// Solomon offered to BUILD a tool (make + tool → codegen); phrasings that did reach the CRM lane fell to
// "I didn't catch a CRM action in that". Nothing mapped a GOAL ("make me money") to "read the engine
// floor, say what is blocking it, and propose the governed steps that would start it".
//
// This module is PURE: it recognises the goal and turns the CRM's revenue readiness into a short spoken
// summary plus at most three proposed steps, each a phrase the CRM engine grammar (crm-engines.ts)
// already parses, so every step re-plans through the same governed write path at execution (the
// approval re-reads the batch hash then). Reading the CRM lives in ronin-crm-mcp; proposing the chain
// lives in governed-conversation-service.

const NEGATED = /\b(?:don'?t|do\s+not|never|stop\s+trying\s+to)\s+(?:\w+\s+){0,2}(?:make|use|run|turn|get)\b/i;
// A real build request ("build me a tool that tracks expenses", "make me a website that will make me money")
// names an artifact after the verb. Those stay with CodeGen.
const BUILD_ARTIFACT = /\b(?:build|create|make|generate|develop|write|code|scaffold|design)\s+(?:me\s+|us\s+)?(?:a|an|the|some)\s+(?:[\w-]+\s+){0,3}?(?:tool|app|application|site|website|web\s*app|dashboard|page|landing\s*page|cli|script|bot|tracker|store|shop|program|plugin|extension|game|api|widget)\b/i;

const CRM = String.raw`(?:my|our|the)\s+(?:ronin\s+)?crm`;
const MONEY = String.raw`(?:some\s+)?(?:money|cash|revenue|income)`;
const OPERATOR_GOAL: RegExp[] = [
  // "make me money", "make us some money", "make me money with/using my CRM"
  new RegExp(String.raw`\bmake\s+(?:me|us)\s+` + MONEY + String.raw`\b`, 'i'),
  // "use my CRM as your tool", "use my CRM to make (me) money"
  new RegExp(String.raw`\buse\s+` + CRM + String.raw`\s+(?:as\s+(?:your|a)\s+tool|to\s+(?:make|earn|bring\s+in)\s+(?:me\s+|us\s+)?` + MONEY + String.raw`)\b`, 'i'),
  // "get my CRM making money"
  new RegExp(String.raw`\bget\s+` + CRM + String.raw`\s+(?:making|earning|bringing\s+in)\s+(?:me\s+|us\s+)?` + MONEY + String.raw`\b`, 'i'),
  // "run my CRM and make me money" is caught by the first rule; "run/turn on the money engines / passive income"
  /\b(?:run|turn\s+on|switch\s+on|start(?:\s+up)?|fire\s+up|kick\s*off|power\s+up)\s+(?:the\s+|my\s+|our\s+)?(?:money(?:[\s-]making)?\s+engines?|passive[\s-]income(?:\s+(?:engines?|machine))?)\b/i,
  // "why isn't my CRM making money", "why aren't my engines making money"
  /\bwhy\s+(?:isn'?t|is\s+not|aren'?t|are\s+not|is\s+n't)\s+(?:my|our|the)\s+(?:ronin\s+)?(?:crm|engines?|money\s+engines?|business|machine)\s+(?:making|earning|bringing\s+in)\s+(?:me\s+|us\s+|any\s+)?(?:money|cash|revenue|income)\b/i,
  // "what's stopping the engines", "what is blocking my money engines"
  /\bwhat(?:'s|’s|\s+is|\s+are)\s+(?:stopping|blocking|holding\s+(?:back|up))\s+(?:the|my|our)\s+(?:money\s+|revenue\s+|passive[\s-]income\s+)?engines?\b/i,
];

/** The operator asked Solomon to drive the CRM toward revenue (a goal, not a single named action). */
export function isRevenueOperatorRequest(text: string): boolean {
  const t = String(text || '').trim();
  if (!t || NEGATED.test(t) || BUILD_ARTIFACT.test(t)) return false;
  return OPERATOR_GOAL.some((rx) => rx.test(t));
}

// ── Readiness (normalised from the CRM's revenue_readiness, or composed from older tools) ─────────────

export interface RevenueBlocker { id: string; severity: string; text: string; fix: string; operatorOnly: boolean }
export interface RevenueDaemon { id: string; label: string; on: boolean; sends: boolean }
export interface RevenueCampaign { id: string; name: string; status: string; queued: number | null; held: number | null }
export interface RevenueReadiness {
  /** Which CRM tool(s) this came from. 'fallback' = the CRM has no revenue_readiness yet. */
  source: 'revenue_readiness' | 'fallback';
  workflow: { state: 'active' | 'stopped' | 'unknown' };
  daemons: RevenueDaemon[];
  deliverability: { verifierConfigured: boolean | null; heldUnverified: number | null; bounceRate: number | null; breakerTripped: boolean | null; sendPausedUntil: string | null } | null;
  payments: { stripeConfigured: boolean | null; webhookReady: boolean | null } | null;
  google: { connected: boolean | null } | null;
  campaigns: RevenueCampaign[];
  /** Approvals waiting, per queue. */
  approvals: Record<string, number>;
  /** The frozen wholesale draft batch, when the CRM reports one. */
  wholesaleBatch: { count: number; manifestHash: string | null } | null;
  blockers: RevenueBlocker[];
  /** Plain note for the operator (e.g. the CRM needs a deploy for engine-health detail). */
  note: string | null;
}

/** Blocker ids only the operator can clear (a key, a sign-in, a payment account). */
const OPERATOR_ONLY_IDS = new Set(['EMAIL_VERIFY_MISSING', 'STRIPE_MISSING', 'GOOGLE_NOT_CONNECTED', 'SENDER_PAUSED']);

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : v === 1 || v === 0 ? v === 1 : null);
const numOrNull = (v: unknown): number | null => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

function workflowState(v: unknown): 'active' | 'stopped' | 'unknown' {
  const raw = (typeof v === 'string' ? v : str(obj(v)?.state) || (bool(obj(v)?.active) === true ? 'active' : bool(obj(v)?.active) === false ? 'stopped' : '')).toLowerCase();
  if (/^(?:active|running|on|started)$/.test(raw)) return 'active';
  if (/^(?:stopped|paused|off|inactive|idle)$/.test(raw)) return 'stopped';
  return 'unknown';
}

const SENDS_DAEMON = /\b(?:send|sender|sending|outreach|email|mail|sms|text|campaign|dial|call)/i;

function daemonsFrom(v: unknown): RevenueDaemon[] {
  const rows: unknown[] = Array.isArray(v) ? v : Array.isArray(obj(v)?.daemons) ? obj(v)!.daemons as unknown[] : obj(v) ? Object.entries(obj(v)!).map(([id, x]) => (obj(x) ? { id, ...obj(x)! } : { id, on: x })) : [];
  const out: RevenueDaemon[] = [];
  for (const r of rows) {
    const o = obj(r);
    if (!o) continue;
    const id = str(o.id ?? o.key ?? o.name).trim();
    if (!id) continue;
    const label = str(o.label ?? o.name ?? id).trim() || id;
    // The CRM's daemon_switchboard rows: {id, label, tier: safe|sends|publishes, controllable, enabled, always_on}.
    // Always-on (switchless) daemons are not engines the operator can turn on, so they are not counted.
    if (o.controllable === false || o.always_on === true) continue;
    const on = bool(o.on ?? o.enabled ?? o.armed ?? o.running) === true || /^(?:on|armed|running|active)$/i.test(str(o.state));
    const tier = str(o.tier).toLowerCase();
    const sends = tier === 'sends' || tier === 'publishes' || bool(o.sends ?? o.outbound) === true
      || (!tier && bool(o.sends ?? o.outbound) === null && SENDS_DAEMON.test(`${id} ${label}`));
    out.push({ id, label, on, sends });
  }
  return out;
}

function campaignsFrom(v: unknown): RevenueCampaign[] {
  // Accepts a plain list, {campaigns:[…]}, or the CRM's revenue_readiness shape {by_status, active, paused:[{id,name,queued,held}]}.
  const pausedRows = Array.isArray(obj(v)?.paused) ? (obj(v)!.paused as unknown[]).map((x) => (obj(x) ? { status: 'paused', ...obj(x)! } : x)) : [];
  const rows: unknown[] = Array.isArray(v) ? v : Array.isArray(obj(v)?.campaigns) ? obj(v)!.campaigns as unknown[] : pausedRows;
  const out: RevenueCampaign[] = [];
  for (const r of rows) {
    const o = obj(r);
    if (!o) continue;
    const name = str(o.name).trim();
    if (!name) continue;
    out.push({ id: str(o.id).trim() || name, name, status: str(o.status).toLowerCase() || 'unknown', queued: numOrNull(o.queued), held: numOrNull(o.held) });
  }
  return out;
}

function countsFrom(v: unknown): Record<string, number> {
  const o = obj(obj(v)?.byQueue) ?? obj(obj(v)?.by_queue) ?? obj(v);
  const out: Record<string, number> = {};
  if (!o) return out;
  for (const [k, n] of Object.entries(o)) { if (k === 'total') continue; const x = numOrNull(n); if (x !== null && x >= 0) out[k] = x; }
  return out;
}

function blockersFrom(v: unknown): RevenueBlocker[] {
  if (!Array.isArray(v)) return [];
  const out: RevenueBlocker[] = [];
  for (const r of v) {
    const o = obj(r);
    if (!o) continue;
    const id = str(o.id).trim().toUpperCase();
    const text = str(o.text ?? o.message).trim();
    if (!id && !text) continue;
    const flag = bool(o.operator_only ?? o.operatorOnly);
    out.push({ id: id || 'BLOCKER', severity: str(o.severity).toLowerCase() || 'info', text: text || id, fix: str(o.fix).trim(), operatorOnly: flag ?? OPERATOR_ONLY_IDS.has(id) });
  }
  return out;
}

/** The CRM's revenue_readiness, defensively: unknown fields ignored, missing fields tolerated. */
export function normalizeRevenueReadiness(raw: unknown, wholesale?: { count?: unknown; manifest_hash?: unknown } | null): RevenueReadiness {
  const r = obj(raw) ?? {};
  const d = obj(r.deliverability);
  const p = obj(r.payments);
  const g = obj(r.google);
  const approvals = countsFrom(r.approvals);
  // The CRM names it revenue_workflow {state, wholesale_batch:{count, manifest_hash}}; older shapes used workflow/approval_batch.
  const wfRaw = r.revenue_workflow ?? r.workflow;
  const wfObj = obj(wfRaw);
  const batch = wholesale ?? obj(wfObj?.wholesale_batch) ?? obj(wfObj?.approval_batch) ?? obj(r.approval_batch);
  const breaker = obj(d?.bounce_breaker);
  const batchCount = numOrNull(batch?.count);
  return {
    source: 'revenue_readiness',
    workflow: { state: workflowState(wfRaw) },
    daemons: daemonsFrom(r.daemons),
    deliverability: d ? {
      verifierConfigured: bool(d.verifierConfigured ?? d.verifier_configured),
      heldUnverified: numOrNull(d.heldUnverified ?? d.held_unverified),
      bounceRate: numOrNull(d.bounceRate ?? d.bounce_rate ?? breaker?.rate),
      breakerTripped: bool(d.breakerTripped ?? d.breaker_tripped ?? breaker?.tripped),
      sendPausedUntil: str(d.sendPausedUntil ?? d.send_paused_until) || null,
    } : null,
    payments: p ? { stripeConfigured: bool(p.stripeConfigured ?? p.stripe_configured), webhookReady: bool(p.webhookReady ?? p.webhook_ready ?? p.stripe_webhook_ready) } : null,
    google: g ? { connected: bool(g.connected) } : null,
    campaigns: campaignsFrom(r.campaigns),
    approvals,
    wholesaleBatch: batchCount !== null ? { count: batchCount, manifestHash: str(batch?.manifest_hash) || null } : null,
    blockers: blockersFrom(r.blockers),
    note: null,
  };
}

/** For a CRM that predates revenue_readiness: revenue_workflow_status + situation_report + list_campaigns. */
export function composeFallbackReadiness(input: {
  workflow: unknown; situation: unknown; campaigns: unknown; note: string;
}): RevenueReadiness {
  const wf = obj(input.workflow) ?? {};
  const batch = obj(wf.approval_batch);
  const count = numOrNull(batch?.count) ?? 0;
  const state = workflowState(wf.workflow);
  const campaigns = campaignsFrom(input.campaigns);
  const situation = obj(input.situation) ?? {};
  const approvals: Record<string, number> = {};
  if (count) approvals.wholesale = count;
  const unread = numOrNull(situation.unread_replies);
  if (unread) approvals.unread_replies = unread;
  const blockers: RevenueBlocker[] = [];
  if (state === 'stopped') blockers.push({ id: 'WORKFLOW_STOPPED', severity: 'high', text: 'The revenue workflow is stopped.', fix: 'Start the revenue workflow.', operatorOnly: false });
  if (count) blockers.push({ id: 'APPROVALS_WAITING', severity: 'medium', text: `${count} wholesale draft${count === 1 ? '' : 's'} wait for your approval.`, fix: 'Approve the wholesale batch.', operatorOnly: false });
  const paused = campaigns.filter((c) => c.status === 'paused');
  if (paused.length) blockers.push({ id: 'CAMPAIGNS_PAUSED', severity: 'medium', text: `${paused.length} campaign${paused.length === 1 ? ' is' : 's are'} paused.`, fix: 'Resume once deliverability is confirmed.', operatorOnly: false });
  return {
    source: 'fallback',
    workflow: { state },
    daemons: [],
    deliverability: null,
    payments: null,
    google: null,
    campaigns,
    approvals,
    wholesaleBatch: { count, manifestHash: str(batch?.manifest_hash) || null },
    blockers,
    note: input.note,
  };
}

// ── The plan ──────────────────────────────────────────────────────────────────────────────────────────

export interface RevenueOperatorHop { segment: string; route: 'crm' }
export interface RevenueOperatorPlan { spoken: string; blockers: RevenueBlocker[]; hops: RevenueOperatorHop[]; sendsHold: string | null }

export const MAX_REVENUE_HOPS = 3;

/** Why sending must stay off right now, or null when the CRM says it is safe. Unknown is NOT safe. */
export function sendsHoldReason(r: RevenueReadiness): string | null {
  const d = r.deliverability;
  if (!d) return 'I cannot see deliverability (no email verifier or bounce data from the CRM)';
  if (d.verifierConfigured !== true) return 'the email verifier is not configured, so addresses cannot be checked before they are mailed';
  if (d.breakerTripped === true) return `the bounce breaker is tripped${d.bounceRate !== null ? ` (bounce rate ${Math.round(d.bounceRate * (d.bounceRate <= 1 ? 100 : 1))}%)` : ''}`;
  if (d.sendPausedUntil) return `the sender is paused until ${d.sendPausedUntil}`;
  return null;
}

const sentenceCase = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const endDot = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/**
 * The readiness → 2–3 plain sentences (engine state; what only the operator can clear, with the fix; the
 * proposed steps) and at most three governed steps. Never proposes resuming a campaign or turning on a
 * sending daemon while sending is not provably safe — says the blocker instead.
 */
export function buildRevenueOperatorPlan(r: RevenueReadiness): RevenueOperatorPlan {
  const hops: RevenueOperatorHop[] = [];
  const add = (segment: string) => { if (hops.length < MAX_REVENUE_HOPS && !hops.some((h) => h.segment === segment)) hops.push({ segment, route: 'crm' }); };
  const sendsHold = sendsHoldReason(r);

  if (r.workflow.state === 'stopped') add('start the revenue workflow');
  const wholesale = r.wholesaleBatch?.count ?? r.approvals.wholesale ?? r.approvals.wholesale_outreach ?? 0;
  if (wholesale > 0) add('approve the wholesale batch');
  const paused = r.campaigns.filter((c) => c.status === 'paused');
  if (!sendsHold) for (const c of paused) add(`resume the ${c.name} campaign`);
  // Daemons: only once the workflow is running (starting it arms its own), never a sender while sending is held.
  if (r.workflow.state === 'active') for (const dmn of r.daemons.filter((x) => !x.on && (!x.sends || !sendsHold))) add(`turn on the ${dmn.id} daemon`);

  // Sentence 1: engine state.
  const onCount = r.daemons.filter((x) => x.on).length;
  const state = r.workflow.state === 'active' ? 'running' : r.workflow.state === 'stopped' ? 'stopped' : 'in an unknown state';
  const waiting = Object.values(r.approvals).reduce((a, b) => a + b, 0);
  const s1 = `Your revenue engines are ${state}${r.daemons.length ? `, with ${onCount} of ${r.daemons.length} daemons on` : ''}${waiting ? `, and ${waiting} item${waiting === 1 ? '' : 's'} wait for your approval` : ''}.`;

  // Sentence 2: what only the operator can clear (with the fix), and why sending stays off.
  const operatorOnly = r.blockers.filter((b) => b.operatorOnly);
  const parts: string[] = operatorOnly.slice(0, 3).map((b) => `${b.text.replace(/[.!]+$/, '')}${b.fix ? ` — ${b.fix[0]!.toLowerCase()}${b.fix.slice(1).replace(/[.!]+$/, '')}` : ''}`);
  const heldSenders = (paused.length || r.daemons.some((x) => x.sends && !x.on)) && sendsHold;
  let s2 = parts.length ? `Only you can clear: ${parts.join('; ')}.` : '';
  if (heldSenders) {
    const what = paused.length ? `resume ${paused.length === 1 ? `the ${paused[0]!.name} campaign` : `${paused.length} paused campaigns`} or turn on sending` : 'turn on sending';
    s2 = `${s2 ? `${s2} ` : ''}I will not ${what} while ${sendsHold}.`;
  }
  if (r.note) s2 = `${s2 ? `${s2} ` : ''}${endDot(r.note)}`;

  // Sentence 3: the proposal.
  const s3 = hops.length
    ? `I can take ${hops.length} step${hops.length === 1 ? '' : 's'}: ${hops.map((h, i) => `${i + 1}) ${h.segment}`).join(', ')} — each waits for your go ahead, and none sends or spends anything on its own.`
    : 'There is nothing for me to switch on right now; the blockers above are yours to clear first.';

  return { spoken: [s1, s2, s3].filter(Boolean).map(sentenceCase).join(' '), blockers: r.blockers, hops, sendsHold };
}

/** Where Solomon's runtime .env lives (the desktop runtime names it; dev reads server/.env). */
export function runtimeEnvPathHint(env: NodeJS.ProcessEnv = process.env): string {
  const p = String(env.SOLOMON_ENV_PATH ?? '').trim();
  return p || 'server/.env';
}

/**
 * The plain not-connected line for the revenue operator. The token's home is the encrypted vault (the "connect my
 * CRM" key handoff); RONIN_CRM_MCP_TOKEN in the runtime .env is named only as the headless/dev override.
 */
export function revenueOperatorNotConnected(env: NodeJS.ProcessEnv = process.env): string {
  return `I can't drive your CRM yet — I'm not connected to it, so I haven't read or changed anything. `
    + `Say "connect my CRM" and I'll open your CRM admin; press Issue Solomon token, copy it, and I'll keep it in the vault. `
    + `(Headless/dev override: add RONIN_CRM_MCP_TOKEN=<token> to ${runtimeEnvPathHint(env)} and restart Solomon.) Then ask me again and I will read the engines and propose the steps.`;
}
