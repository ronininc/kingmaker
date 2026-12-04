// THE BRIEFING — live reads + audit (the I/O half of status-brief.ts).
//
// Local first, then the CRM: the window comes from Solomon's OWN audit chain (the previous brief's record),
// then every figure is read live from the owner's CRM over its authenticated MCP connector — the CRM is the
// control plane the engines report through. Each read has its own deadline; a read that fails or times out
// is returned as { ok:false } and its line is DROPPED from the brief (never estimated).
//
// Every brief that is delivered, and every brief withheld from an unrecognised voice, is appended to the
// hash-chained governed audit (governed_mutation_events). That record is also where the next brief's window
// starts — per figure, and only for a figure the brief actually READ: a brief with the CRM disconnected, or
// whose revenue or leads read failed, reported nothing for that figure, so its next window still starts at the
// last brief that did (nothing in the gap goes unreported). Read-only: nothing here writes to the CRM.

import { randomUUID } from 'node:crypto';

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { resolveAssistantIdentity } from './assistant-identity.js';
import { deviceTimezone } from './device-location.js';
import { RONIN_CRM_CONNECT_HINT, resolveRoninCrm, type RoninContact, type RoninCrm } from './ronin-crm-mcp.js';
import {
  composeStatusBrief,
  resolveBriefWindow,
  type BriefContentRead,
  type BriefEngineRead,
  type BriefEngineState,
  type BriefLeadsRead,
  type BriefRead,
  type BriefRevenueRead,
  type BriefWindow,
  type StatusBrief,
} from './status-brief.js';
import type { AuthAccountRole } from '../../../contracts/types.js';
import { normalizeTenantId } from './tenant-context.js';
import { dmBriefLine, dmBriefSince, type DmBriefRead } from './crm-dm-bridge.js';

export const STATUS_BRIEF_DELIVERED = 'statusBrief.delivered';
export const STATUS_BRIEF_WITHHELD = 'statusBrief.withheld';
const STATUS_BRIEF_ENTITY = 'status_brief';
/** Per-read deadline. Three reads run in parallel, well inside the ~45 s voice-turn budget. */
export const STATUS_BRIEF_READ_TIMEOUT_MS = 8_000;
/** list_leads caps a page at 100; a window holding more says "at least 100". */
const LEADS_PAGE = 100;
/** How many delivered records a baseline lookup walks back through (a run of failed briefs longer than this
 *  is far past the 7-day window cap anyway). */
const BASELINE_SCAN = 200;

/** Who may hear the brief or read its audit: the owner surfaces' roles. The sovereign local owner is ROOT. */
export const STATUS_BRIEF_ROLES: ReadonlyArray<AuthAccountRole> = ['ROOT', 'OPERATOR'];

/** The figures a brief reports over a window. Each keeps its own baseline: the last brief that read it. */
export type BriefFigure = 'revenue' | 'leads';
const BRIEF_FIGURES: ReadonlyArray<BriefFigure> = ['revenue', 'leads'];

/** The engines the owner's brief covers. One the CRM does not report is shown as not connected — never silently left out. */
export const BRIEF_ENGINES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'car-flipper', label: 'Car Flipper' },
  { id: 'copy-trader', label: 'Copy Trader' },
  { id: 'ronin-store', label: 'the Ronin Store' },
  { id: 'dropshipping', label: 'Dropshipping' },
  { id: 'ebay', label: 'eBay' },
  { id: 'fiverr', label: 'Fiverr' },
  { id: 'wholesale', label: 'Wholesale deals' },
  { id: 'client-payments', label: 'Client payments' },
];

const slug = (value: unknown): string => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const secondsToIso = (value: unknown): string | null => {
  const n = finite(value);
  return n == null ? null : new Date(n * 1000).toISOString();
};

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not answer within ${Math.round(ms / 1000)} s`)), ms); });
  return Promise.race([work, deadline]).finally(() => { if (timer) clearTimeout(timer); });
}

async function settle<T>(source: string, work: () => Promise<T>): Promise<BriefRead<T>> {
  try { return { ok: true, value: await work() }; }
  catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error), source }; }
}

// ── The previous brief (Solomon's own audit chain) ─────────────────────────────────────────────

export interface StatusBriefAuditRow {
  eventId: string;
  mutationType: string;
  timestamp: string;
  prevHash: string;
  newHash: string;
  payload: Record<string, unknown>;
}

function readBriefAudit(tenantId: string, types: string[], limit: number): StatusBriefAuditRow[] {
  const tenant = normalizeTenantId(tenantId);
  return getGovernanceStorage().read('statusBrief.audit', (db) => {
    const rows = db.prepare(`
      SELECT eventId, mutationType, timestamp, prevHash, newHash, payloadJson
      FROM governed_mutation_events
      WHERE tenantId = ? AND entityType = ? AND mutationType IN (${types.map(() => '?').join(', ')})
      ORDER BY sequence DESC
      LIMIT ?
    `).all(tenant, STATUS_BRIEF_ENTITY, ...types, Math.max(1, Math.min(limit, 200))) as Array<{ eventId: string; mutationType: string; timestamp: string; prevHash: string; newHash: string; payloadJson: string }>;
    return rows.map((row) => {
      let payload: Record<string, unknown> = {};
      try { payload = JSON.parse(row.payloadJson) as Record<string, unknown>; } catch { payload = {}; }
      return { eventId: row.eventId, mutationType: row.mutationType, timestamp: row.timestamp, prevHash: row.prevHash, newHash: row.newHash, payload };
    });
  });
}

/** Where a figure's next window starts: the brief that last read it, and the CRM revenue total it recorded. */
export interface BriefBaseline { at: string; revenueTotalCents: number | null }

/** Did this delivered brief actually read the figure? Only with the CRM connected and that line not dropped. */
function briefReadFigure(payload: Record<string, unknown>, figure: BriefFigure): boolean {
  if (payload.crmConnected !== true) return false;
  const dropped = Array.isArray(payload.dropped) ? payload.dropped as Array<{ key?: unknown } | null> : [];
  return !dropped.some((d) => d?.key === figure);
}

/** Per figure, the newest brief this tenant was given that actually read it — null before the first such read. */
export function statusBriefBaselines(tenantId: string): Record<BriefFigure, BriefBaseline | null> {
  const found: Record<BriefFigure, BriefBaseline | null> = { revenue: null, leads: null };
  for (const row of readBriefAudit(tenantId, [STATUS_BRIEF_DELIVERED], BASELINE_SCAN)) {
    for (const figure of BRIEF_FIGURES) {
      if (!found[figure] && briefReadFigure(row.payload, figure)) {
        found[figure] = { at: row.timestamp, revenueTotalCents: finite(row.payload.revenueTotalCents) };
      }
    }
    if (found.revenue && found.leads) break;
  }
  return found;
}

/** The brief audit trail, newest first — what the operator asked to see after each brief. */
export function listStatusBriefAudit(tenantId: string, limit = 20): StatusBriefAuditRow[] {
  return readBriefAudit(tenantId, [STATUS_BRIEF_DELIVERED, STATUS_BRIEF_WITHHELD], limit);
}

// ── CRM reads ──────────────────────────────────────────────────────────────────────────────────

function engineState(value: unknown): BriefEngineState {
  const s = slug(value);
  if (s === 'running' || s === 'active' || s === 'on') return 'running';
  if (s === 'stopped' || s === 'paused' || s === 'off') return 'stopped';
  if (s === 'error' || s === 'failed') return 'error';
  return 'not_connected';
}

/** owner_brief's engines → the brief's, every covered engine present (missing ones as not connected). */
export function parseOwnerBriefEngines(raw: unknown, sourceLabel: string): BriefEngineRead[] {
  const list = Array.isArray(raw) ? raw as Array<Record<string, unknown>> : [];
  const read = new Map<string, BriefEngineRead>();
  for (const e of list) {
    const id = slug(e?.id ?? e?.label);
    if (!id) continue;
    const state = engineState(e.state);
    const revenue = finite(e.revenue_since_cents);
    read.set(id, {
      id,
      label: BRIEF_ENGINES.find((k) => k.id === id)?.label ?? (text(e.label) || id),
      state,
      // A not-connected engine has no figure, whatever the payload says.
      revenueSinceCents: state === 'not_connected' || state === 'error' ? null : revenue,
      ordersSince: state === 'not_connected' || state === 'error' ? null : finite(e.orders_since),
      source: text(e.source) || sourceLabel,
      ...(text(e.note) ? { note: text(e.note) } : {}),
    });
  }
  for (const known of BRIEF_ENGINES) {
    if (!read.has(known.id)) read.set(known.id, { id: known.id, label: known.label, state: 'not_connected', revenueSinceCents: null, ordersSince: null, source: sourceLabel, note: 'Not reported by the CRM' });
  }
  return [...read.values()];
}

function leadsFromContacts(contacts: RoninContact[], startMs: number, source: string, asOf: string): BriefLeadsRead {
  const fresh = contacts
    .filter((c) => Number.isFinite(c.created_at) && c.created_at * 1000 >= startMs)
    .sort((a, b) => b.created_at - a.created_at);
  const bySource = new Map<string, number>();
  for (const c of fresh) {
    const key = text(c.source) || 'unattributed';
    bySource.set(key, (bySource.get(key) ?? 0) + 1);
  }
  return {
    count: fresh.length,
    atLeast: contacts.length >= LEADS_PAGE && fresh.length === contacts.length,
    bySource: [...bySource.entries()].map(([s, n]) => ({ source: s, n })).sort((a, b) => b.n - a.n),
    newest: fresh.slice(0, 5).map((c) => ({ name: c.name, source: text(c.source) || null, createdAt: new Date(c.created_at * 1000).toISOString() })),
    source,
    asOf,
  };
}

function leadsFromOwnerBrief(raw: Record<string, unknown>, source: string, asOf: string): BriefLeadsRead {
  const count = finite(raw.since_count);
  if (count == null) throw new Error('owner_brief returned no lead count');
  const bySource = (Array.isArray(raw.by_source) ? raw.by_source as Array<Record<string, unknown>> : [])
    .map((s) => ({ source: text(s.source) || 'unattributed', n: finite(s.n) ?? 0 }))
    .filter((s) => s.n > 0)
    .sort((a, b) => b.n - a.n);
  const newest = (Array.isArray(raw.newest) ? raw.newest as Array<Record<string, unknown>> : [])
    .map((l) => ({ name: text(l.name), source: text(l.source) || null, createdAt: secondsToIso(l.created_at) ?? '' }))
    .filter((l) => l.name);
  return { count, atLeast: false, bySource, newest, source, asOf };
}

function contentFromOwnerBrief(raw: Record<string, unknown> | null, source: string, asOf: string): BriefContentRead {
  if (!raw) return { connected: false, latest: null, unavailable: 'not-supported', note: 'The CRM does not report content performance', source, asOf };
  const connected = raw.connected === true;
  const l = raw.latest && typeof raw.latest === 'object' ? raw.latest as Record<string, unknown> : null;
  return {
    connected,
    ...(connected ? {} : { unavailable: 'no-account' as const }),
    latest: connected && l ? {
      platform: text(l.platform) || 'social',
      kind: text(l.kind) || 'post',
      caption: text(l.caption),
      url: text(l.url) || null,
      postedAt: secondsToIso(l.posted_at),
      views: finite(l.views),
      engagement: finite(l.engagement),
      avgViews: finite(l.avg_views),
      avgEngagement: finite(l.avg_engagement),
      sampleSize: finite(l.sample_size),
    } : null,
    ...(text(raw.note) ? { note: text(raw.note) } : {}),
    source,
    asOf,
  };
}

export interface StatusBriefReads {
  revenue: BriefRead<BriefRevenueRead>;
  leads: BriefRead<BriefLeadsRead>;
  content: BriefRead<BriefContentRead>;
  /** The CRM's cumulative revenue at this brief — recorded in the audit as the next brief's baseline. */
  revenueTotalCents: number | null;
}

/**
 * Every figure for one brief, read live from the owner's CRM, each over its own window (`windows`). owner_brief
 * (per-engine) when the CRM has it — once per distinct window; otherwise situation_report (cumulative revenue vs
 * `previous`, the revenue baseline's recorded total) + list_leads.
 */
export async function readStatusBriefData(ronin: RoninCrm, windows: Record<BriefFigure, BriefWindow>, previous: BriefBaseline | null, timeoutMs = STATUS_BRIEF_READ_TIMEOUT_MS): Promise<StatusBriefReads> {
  const label = ronin.label;
  const ownerBriefSince = (window: BriefWindow) => {
    const sinceSeconds = Math.floor(window.startMs / 1000);
    return settle(`${label} · owner_brief`, () => withTimeout(ronin.ownerBrief(sinceSeconds), timeoutMs, `${label} owner_brief`));
  };
  // Leads read from where the last good leads read left off — a second owner_brief only when that differs.
  const leadsOwnWindow = Math.floor(windows.leads.startMs / 1000) !== Math.floor(windows.revenue.startMs / 1000);
  const [ownerBrief, leadsBrief] = await Promise.all([ownerBriefSince(windows.revenue), leadsOwnWindow ? ownerBriefSince(windows.leads) : Promise.resolve(null)]);
  if (ownerBrief.ok && ownerBrief.value) {
    const raw = ownerBrief.value;
    const asOf = secondsToIso(raw.as_of) ?? new Date().toISOString();
    const source = `${label} · owner_brief`;
    const engines = parseOwnerBriefEngines(raw.engines, source);
    const leadsFrom = leadsBrief ? (leadsBrief.ok ? leadsBrief.value : null) : raw;
    const leadsRaw = leadsFrom?.leads && typeof leadsFrom.leads === 'object' ? leadsFrom.leads as Record<string, unknown> : null;
    const leadsAsOf = leadsBrief && leadsFrom ? secondsToIso(leadsFrom.as_of) ?? asOf : asOf;
    const contentRaw = raw.content && typeof raw.content === 'object' ? raw.content as Record<string, unknown> : null;
    return {
      revenue: { ok: true, value: { engines, cumulative: null, source, asOf } },
      leads: leadsRaw
        ? await settle(source, async () => leadsFromOwnerBrief(leadsRaw, source, leadsAsOf))
        : { ok: false, reason: leadsBrief && !leadsBrief.ok ? leadsBrief.reason : 'owner_brief returned no leads block', source },
      content: { ok: true, value: contentFromOwnerBrief(contentRaw ?? { connected: false }, source, asOf) },
      revenueTotalCents: null,
    };
  }
  // The CRM predates owner_brief (null) — or the call failed; either way read through the older tools.
  const [situation, contacts] = await Promise.all([
    settle(`${label} · situation_report`, () => withTimeout(ronin.situationReport(), timeoutMs, `${label} situation_report`)),
    settle(`${label} · list_leads`, () => withTimeout(ronin.listLeads({ limit: LEADS_PAGE }), timeoutMs, `${label} list_leads`)),
  ]);
  const asOf = new Date().toISOString();
  let revenue: BriefRead<BriefRevenueRead>;
  let revenueTotalCents: number | null = null;
  if (situation.ok) {
    const now = finite(situation.value.revenue_received_cents);
    revenueTotalCents = now;
    revenue = now == null
      ? { ok: false, reason: 'situation_report carried no revenue_received_cents', source: `${label} · situation_report` }
      : { ok: true, value: {
        engines: [],
        cumulative: {
          nowCents: now,
          payments: finite(situation.value.payments_received) ?? 0,
          baselineCents: previous?.revenueTotalCents ?? null,
          baselineAt: previous?.revenueTotalCents != null ? previous.at : null,
        },
        source: `${label} · situation_report`,
        asOf,
      } };
  } else revenue = situation;
  return {
    revenue,
    leads: contacts.ok ? { ok: true, value: leadsFromContacts(contacts.value, windows.leads.startMs, `${label} · list_leads`, asOf) } : contacts,
    content: ownerBrief.ok
      ? { ok: true, value: contentFromOwnerBrief(null, `${label} · owner_brief`, asOf) }
      : { ok: false, reason: ownerBrief.reason, source: ownerBrief.source },
    revenueTotalCents,
  };
}

// ── One brief, end to end ───────────────────────────────────────────────────────────────────────

export interface RunStatusBriefInput {
  tenantId: string;
  userId?: string;
  /** How the owner asked — recorded on the audit. A voice brief only runs once the owner gate passed. */
  channel: 'voice' | 'typed';
  nowMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Injected for tests; production resolves the owner's CRM. */
  crm?: RoninCrm | null;
  timeoutMs?: number;
}

/** Read → compose → audit. Returns the brief with its audit receipt attached. */
export async function runStatusBrief(input: RunStatusBriefInput): Promise<StatusBrief> {
  const env = input.env ?? process.env;
  const nowMs = input.nowMs ?? Date.now();
  const tz = deviceTimezone(env);
  const identity = resolveAssistantIdentity(env);
  // Each figure measures from the last brief that actually read it; the brief opens on the most recent window.
  const baselines = statusBriefBaselines(input.tenantId);
  const windowFrom = (baseline: BriefBaseline | null) => resolveBriefWindow({ nowMs, tz, lastBriefAtMs: baseline ? Date.parse(baseline.at) : null });
  const windows: Record<BriefFigure, BriefWindow> = { revenue: windowFrom(baselines.revenue), leads: windowFrom(baselines.leads) };
  const window = windows.leads.startMs > windows.revenue.startMs ? windows.leads : windows.revenue;
  const ronin = input.crm === undefined ? resolveRoninCrm(input.tenantId, env) : input.crm;
  const briefId = `brief_${randomUUID()}`;
  const unread: BriefRead<never> = { ok: false, reason: 'CRM not connected', source: 'connector state' };
  const reads: StatusBriefReads = ronin
    ? await readStatusBriefData(ronin, windows, baselines.revenue, input.timeoutMs)
    : { revenue: unread, leads: unread, content: unread, revenueTotalCents: null };
  // New DMs by channel (read-only, the local ledger). Spoken when any came in, and always on Kingmaker ("what came in").
  let dmRead: DmBriefRead | null = null;
  try { dmRead = dmBriefSince(input.tenantId, new Date(window.startMs).toISOString()); } catch { dmRead = null; }
  const dms = !dmRead || (dmRead.total === 0 && env.SOLOMON_KINGMAKER_SEATS !== '1') ? undefined : { line: dmBriefLine(dmRead, window.spokenLabel), total: dmRead.total, rows: dmRead.byChannel.map((c) => ({ label: c.label, value: String(c.count) })) };
  const brief = composeStatusBrief({
    window,
    figureWindows: windows,
    crmConnected: Boolean(ronin),
    connectHint: RONIN_CRM_CONNECT_HINT,
    revenue: reads.revenue,
    leads: reads.leads,
    content: reads.content,
    dms,
    ownerName: String(env.SOLOMON_OWNER_NAME ?? '').trim() || null,
    assistantName: identity.name,
    nowMs,
    tz,
    briefId,
  });
  const proof = appendAuditEvent({
    tenantId: input.tenantId,
    userId: input.userId,
    mutationType: STATUS_BRIEF_DELIVERED,
    entityType: STATUS_BRIEF_ENTITY,
    entityId: briefId,
    operation: 'READ',
    payload: {
      briefId,
      channel: input.channel,
      machineKey: identity.machineKey,
      window: brief.window,
      // Where each figure was measured from (the next brief's baseline moves only for a figure read here).
      windows: Object.fromEntries(BRIEF_FIGURES.map((f) => [f, { startAt: new Date(windows[f].startMs).toISOString(), basis: windows[f].basis }])),
      segments: brief.segments.map((s) => ({ key: s.key, spoken: s.spoken, figure: s.card.figure, source: s.card.source, asOf: s.card.asOf })),
      dropped: brief.dropped,
      revenueTotalCents: reads.revenueTotalCents,
      crmConnected: Boolean(ronin),
      readOnly: true,
    },
  });
  return { ...brief, audit: { eventId: proof.eventId, hash: proof.newHash, at: proof.timestamp } };
}

/** A brief asked for by a voice the owner gate did not recognise, or by anyone but the owner's account:
 *  nothing is read; the refusal is audited with why. */
export function recordStatusBriefWithheld(input: { tenantId: string; userId?: string; transcript: string; reason?: 'unverified_voice' | 'not_owner' }): { eventId: string; hash: string } {
  const proof = appendAuditEvent({
    tenantId: input.tenantId,
    userId: input.userId,
    mutationType: STATUS_BRIEF_WITHHELD,
    entityType: STATUS_BRIEF_ENTITY,
    entityId: `withheld_${randomUUID()}`,
    operation: 'DENY',
    payload: { reason: input.reason ?? 'unverified_voice', transcriptChars: String(input.transcript ?? '').length, readOnly: true },
  });
  return { eventId: proof.eventId, hash: proof.newHash };
}
