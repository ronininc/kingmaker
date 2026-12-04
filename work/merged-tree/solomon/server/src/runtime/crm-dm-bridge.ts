// THE INBOUND DM BRIDGE — every inbound DM the comms watchers put in the ledger (iMessage/SMS via chat.db, WhatsApp
// and Instagram via their signed-in portals) is forwarded to the owner's CRM. Robbie (relayed 2026-10-09): forward
// EVERYTHING, tag each thread, and keep replies as drafts that only an explicit owner command releases.
//
//   TAG       'prospect'         an unknown number/handle, or a contact/lead the CRM already knows
//             'likely_personal'  a saved macOS Contacts entry with no history in the CRM
//   SCOPE     SOLOMON_DM_FORWARD_SCOPE=all (default) | business — the one-line switch: business forwards prospects only
//   TOOL      inbound_message {channel, from_handle, from_name, text, received_at, thread_ref, tag} when the CRM lists
//             it; otherwise capture_contact (create-or-match, never overwrites) + add_note (the tag in the body)
//   ONCE      each ledger event has a row in crm_dm_forwards (its id is the primary key): a restart never forwards it
//             again; a failed send retries with backoff (30 s doubling to 1 h, 8 tries), then alerts once
//   NEVER     sends a reply. This file calls only the CRM's inbound_message / capture_contact / add_note / list_leads
//             and never touches a ledger row's ack state: the watchers' ack drafts stay ACK_QUEUED until the owner says
//             "send the acks".
//   SWITCH    off until the owner turns it on once at the console (:dms on); "stop forwarding" / "pause forwarding"
//             (any speaker, voice or typed) pauses it at once and it stays paused until :dms on. Starts from the moment
//             it is first turned on (no backfill of older ledger history).

import { decide, releaseDecider } from './decide/decide.js';
import { auditDecisions, OWNER_URGENCY } from './decide/governance.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getGovernanceStorage } from '../storage/db.js';
import { normalizeTenantId } from './tenant-context.js';
import { normHandle } from './handle-normalization.js';
import { execFileRunner, type ExecRunner } from './mac-device-actuator.js';
import { resolveRoninCrm, roninCrmOwnerTenant, type RoninCrm, type RoninContact } from './ronin-crm-mcp.js';
import { raiseApproverAlert } from './kingmaker-approver.js';
import type { CommsChannel } from './comms-ledger.js';
import { logger } from '../utils/logging.js';

export const DM_CHANNELS: readonly CommsChannel[] = Object.freeze(['imessage', 'sms', 'whatsapp', 'instagram']);
export type DmTag = 'prospect' | 'likely_personal';
export type DmScope = 'all' | 'business';
export const dmForwardScope = (env: NodeJS.ProcessEnv = process.env): DmScope => (String(env.SOLOMON_DM_FORWARD_SCOPE ?? '').trim().toLowerCase() === 'business' ? 'business' : 'all');

const CHANNEL_NAME: Record<string, string> = { imessage: 'iMessage', sms: 'SMS', whatsapp: 'WhatsApp', instagram: 'Instagram' };
export const RETRY_BASE_MS = 30_000;
export const RETRY_MAX_MS = 3_600_000;
export const MAX_ATTEMPTS = 8;
const STALE_SENDING_MS = 5 * 60_000;

// ── Storage (one row per ledger event; the event id is the key, so nothing is forwarded twice) ───────────────────────

let tableReady = false;
function ensureTable(): void {
  if (tableReady) return;
  getGovernanceStorage().write('dmBridge.ensure', (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS crm_dm_forwards (
      eventId TEXT PRIMARY KEY, tenantId TEXT NOT NULL, channel TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('SENDING','FORWARDED','RETRY','GAVE_UP','SKIPPED_PERSONAL')),
      tag TEXT, via TEXT, attempts INTEGER NOT NULL DEFAULT 0, nextAttemptAt TEXT, lastError TEXT,
      crmContactId TEXT, forwardedAt TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`);
    db.exec('CREATE INDEX IF NOT EXISTS crm_dm_forwards_state ON crm_dm_forwards (tenantId, state, nextAttemptAt)');
  });
  tableReady = true;
}
export function __resetDmBridgeTableForTests(): void { tableReady = false; }

export interface DmEvent { id: string; tenantId: string; channel: CommsChannel; contactHandle: string; contactLabel: string | null; threadKey: string; summary: string; receivedAt: string; createdAt: string }
export interface DmForwardRow { eventId: string; state: string; tag: string | null; via: string | null; attempts: number; nextAttemptAt: string | null; lastError: string | null; crmContactId: string | null }

/** New inbound DMs since the baseline with no forward row, plus rows due for a retry (or a SENDING left by a crash). */
export function dueDmEvents(tenantId: string, sinceIso: string, nowIso: string, limit = 25): Array<DmEvent & { prior: DmForwardRow | null }> {
  ensureTable();
  const staleIso = new Date(Date.parse(nowIso) - STALE_SENDING_MS).toISOString();
  return getGovernanceStorage().read('dmBridge.due', (db) => {
    const rows = db.prepare(`SELECT e.id, e.tenantId, e.channel, e.contactHandle, e.contactLabel, e.threadKey, e.summary, e.receivedAt, e.createdAt,
        f.eventId AS fEventId, f.state AS fState, f.tag AS fTag, f.via AS fVia, f.attempts AS fAttempts, f.nextAttemptAt AS fNext, f.lastError AS fErr, f.crmContactId AS fContact
      FROM comms_events e LEFT JOIN crm_dm_forwards f ON f.eventId = e.id
      WHERE e.tenantId = ? AND e.direction = 'IN' AND e.channel IN (${DM_CHANNELS.map(() => '?').join(',')}) AND e.createdAt >= ?
        AND (f.eventId IS NULL OR (f.state = 'RETRY' AND f.nextAttemptAt <= ?) OR (f.state = 'SENDING' AND f.updatedAt <= ?))
      ORDER BY e.receivedAt ASC, e.id ASC LIMIT ?`).all(tenantId, ...DM_CHANNELS, sinceIso, nowIso, staleIso, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id), tenantId: String(r.tenantId), channel: r.channel as CommsChannel, contactHandle: String(r.contactHandle), contactLabel: (r.contactLabel as string | null) ?? null,
      threadKey: String(r.threadKey), summary: String(r.summary), receivedAt: String(r.receivedAt), createdAt: String(r.createdAt),
      prior: r.fEventId ? { eventId: String(r.fEventId), state: String(r.fState), tag: (r.fTag as string | null) ?? null, via: (r.fVia as string | null) ?? null, attempts: Number(r.fAttempts) || 0, nextAttemptAt: (r.fNext as string | null) ?? null, lastError: (r.fErr as string | null) ?? null, crmContactId: (r.fContact as string | null) ?? null } : null,
    }));
  });
}

function putRow(tenantId: string, ev: DmEvent, patch: Partial<DmForwardRow> & { state: DmForwardRow['state'] }, nowIso: string): void {
  ensureTable();
  getGovernanceStorage().write('dmBridge.put', (db) => {
    db.prepare(`INSERT INTO crm_dm_forwards (eventId, tenantId, channel, state, tag, via, attempts, nextAttemptAt, lastError, crmContactId, forwardedAt, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(eventId) DO UPDATE SET state=excluded.state, tag=COALESCE(excluded.tag, crm_dm_forwards.tag), via=COALESCE(excluded.via, crm_dm_forwards.via),
        attempts=excluded.attempts, nextAttemptAt=excluded.nextAttemptAt, lastError=excluded.lastError,
        crmContactId=COALESCE(excluded.crmContactId, crm_dm_forwards.crmContactId), forwardedAt=COALESCE(excluded.forwardedAt, crm_dm_forwards.forwardedAt), updatedAt=excluded.updatedAt`)
      .run(ev.id, tenantId, ev.channel, patch.state, patch.tag ?? null, patch.via ?? null, patch.attempts ?? 0, patch.nextAttemptAt ?? null, patch.lastError ?? null,
        patch.crmContactId ?? null, patch.state === 'FORWARDED' ? nowIso : null, nowIso, nowIso);
  });
}

export function dmForwardRows(tenantIdValue: string): DmForwardRow[] {
  ensureTable();
  const tenantId = normalizeTenantId(tenantIdValue);
  return getGovernanceStorage().read('dmBridge.rows', (db) => db.prepare('SELECT eventId, state, tag, via, attempts, nextAttemptAt, lastError, crmContactId FROM crm_dm_forwards WHERE tenantId = ? ORDER BY createdAt ASC').all(tenantId) as unknown as DmForwardRow[]);
}

/** 30 s, 60 s, 2 min … capped at 1 h. */
export function retryDelayMs(attempts: number): number { return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS); }

// ── Tagging ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The owner's saved contacts (macOS Contacts), by handle or name. */
export interface ContactBook { has(handle: string, name: string | null): Promise<boolean> }
const normName = (s: string | null | undefined) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const phoneKey = (h: string) => { const d = normHandle(h); return d.includes('@') ? d : d.slice(-10); };

/** Every person in Contacts (id, name, phones, emails), read once and refreshed every 30 min. Mac only; needs Contacts access. */
export function macContactBook(runner: ExecRunner = execFileRunner, platform = process.platform): ContactBook {
  let cache: { at: number; names: Set<string>; handles: Set<string> } | null = null;
  const load = async () => {
    if (cache && Date.now() - cache.at < 30 * 60_000) return cache;
    const names = new Set<string>(); const handles = new Set<string>();
    if (platform === 'darwin') {
      const r = await runner.run('osascript', ['-e', 'set sep to (character id 31)', '-e', 'set out to ""', '-e', 'tell application "Contacts"',
        '-e', 'repeat with p in every person', '-e', 'set ln to (name of p)',
        '-e', 'repeat with ph in phones of p', '-e', 'set ln to ln & sep & (value of ph)', '-e', 'end repeat',
        '-e', 'repeat with em in emails of p', '-e', 'set ln to ln & sep & (value of em)', '-e', 'end repeat',
        '-e', 'set out to out & ln & linefeed', '-e', 'end repeat', '-e', 'end tell', '-e', 'return out'], { timeoutMs: 30_000 }).catch(() => ({ code: 1, stdout: '', stderr: '' }));
      if (r.code === 0) for (const line of String(r.stdout).split('\n')) {
        const [name, ...hs] = line.split(String.fromCharCode(31));
        if (normName(name)) names.add(normName(name));
        for (const h of hs) { const k = phoneKey(h); if (k.length >= 7 || k.includes('@')) handles.add(k); }
      }
    }
    cache = { at: Date.now(), names, handles };
    return cache;
  };
  return {
    async has(handle, name) {
      const c = await load();
      const k = phoneKey(handle);
      return ((k.length >= 7 || k.includes('@')) && c.handles.has(k)) || (!!normName(name) && c.names.has(normName(name)));
    },
  };
}

/** Does the CRM already know this person (any contact or lead)? Unknown (CRM unreachable) counts as no. */
export async function crmKnows(crm: RoninCrm | null, handle: string, name: string | null): Promise<boolean> {
  if (!crm) return false;
  const k = phoneKey(handle);
  const matches = (c: RoninContact) => {
    const x = c as unknown as Record<string, unknown>;
    const hs = [x.phone, x.email].filter((v): v is string => typeof v === 'string').map(phoneKey);
    return (k && hs.includes(k)) || (!!normName(name) && normName(c.name) === normName(name));
  };
  try {
    const queries = [k.includes('@') ? k : k.length >= 7 ? k : '', name ?? ''].filter(Boolean);
    for (const q of queries) if ((await crm.listLeads({ q, limit: 10 })).some(matches)) return true;
  } catch { /* unknown → not known */ }
  return false;
}

/** prospect: unknown, or the CRM knows them. likely_personal: in Contacts and unknown to the CRM. */
export async function tagFor(ev: Pick<DmEvent, 'contactHandle' | 'contactLabel'>, deps: { book: ContactBook; crm: RoninCrm | null }): Promise<DmTag> {
  if (await crmKnows(deps.crm, ev.contactHandle, ev.contactLabel)) return 'prospect';
  return (await deps.book.has(ev.contactHandle, ev.contactLabel)) ? 'likely_personal' : 'prospect';
}

// ── Forwarding ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A typed urgency (runtime/decide OWNER_URGENCY): level 1–5 and its confidence. Absent when no decision was made. */
export interface DmUrgency { level: number; confidence: number }

/** urgency rides along only when this CRM's inbound_message declares it, so a strict schema never refuses the call. */
export function inboundMessagePayload(ev: DmEvent, tag: DmTag, urgency: DmUrgency | null = null, urgencyAccepted = false) {
  return { channel: ev.channel, from_handle: ev.contactHandle, from_name: ev.contactLabel ?? ev.contactHandle, text: ev.summary, received_at: ev.receivedAt, thread_ref: ev.threadKey, tag, ...(urgency && urgencyAccepted ? { urgency: urgency.level } : {}) };
}
export function noteBody(ev: DmEvent, tag: DmTag, urgency: DmUrgency | null = null): string {
  const u = urgency ? `[urgency ${urgency.level}/5 · ${urgency.confidence.toFixed(2)}] ` : '';
  return `[${tag}] ${u}Inbound ${CHANNEL_NAME[ev.channel] ?? ev.channel} DM from ${ev.contactLabel ?? ev.contactHandle} (${ev.contactHandle}) at ${ev.receivedAt}, thread ${ev.threadKey}, ref ${ev.id}:\n${ev.summary}`.slice(0, 2_000);
}

/** Score each DM's urgency for the owner with decide(): one burst per pass, unloaded after. Never throws; a DM the
 *  primitive cannot score gets no urgency and is forwarded exactly as before. SOLOMON_DECIDE_DM_URGENCY=off skips it. */
export async function scoreDmUrgency(tenantId: string, events: DmEvent[], deps: { env?: NodeJS.ProcessEnv; decideImpl?: typeof decide; release?: () => Promise<void> } = {}): Promise<Map<string, DmUrgency>> {
  const out = new Map<string, DmUrgency>();
  if (!events.length || /^(0|off|false|no)$/i.test(String((deps.env ?? process.env).SOLOMON_DECIDE_DM_URGENCY ?? '').trim())) return out;
  try {
    for (const ev of events) {
      const state = `${CHANNEL_NAME[ev.channel] ?? ev.channel} DM from ${ev.contactLabel ?? ev.contactHandle}: ${ev.summary}`.slice(0, 1_500);
      const [r] = await (deps.decideImpl ?? decide)(state, [OWNER_URGENCY], { lane: 'background' });
      auditDecisions({ tenantId, purpose: 'dm-urgency' }, state, [OWNER_URGENCY], [r]);
      if (r.escalate || typeof r.answer !== 'number') break; // the model can't load now (voice window, pressure): stop asking this pass
      out.set(ev.id, { level: r.answer, confidence: r.confidence });
    }
  } catch { /* scoring is advisory; forwarding never waits on it */ }
  finally { await (deps.release ?? (() => releaseDecider()))().catch(() => undefined); }
  return out;
}
function captureRecord(ev: DmEvent, tag: DmTag) {
  const h = ev.contactHandle.trim();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(h) ? h.toLowerCase() : undefined;
  const digits = h.replace(/[^\d+]/g, '');
  const phone = !email && /^\+?\d{7,15}$/.test(digits) ? digits : undefined;
  return { name: (ev.contactLabel ?? h).slice(0, 120), ...(email ? { email } : {}), ...(phone ? { phone } : {}), source: `kingmaker-inbound-${ev.channel}`, tags: tag };
}

const toolCache = new WeakMap<RoninCrm, { at: number; has: boolean; urgency: boolean }>();
async function inboundMessageTool(crm: RoninCrm): Promise<{ has: boolean; urgency: boolean }> {
  const hit = toolCache.get(crm);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  let has = false; let urgency = false;
  try {
    const tool = (await crm.tools()).find((t) => t.name === 'inbound_message') as { inputSchema?: { properties?: Record<string, unknown> } } | undefined;
    has = !!tool; urgency = !!tool?.inputSchema?.properties && 'urgency' in tool.inputSchema.properties;
  } catch { has = false; }
  const entry = { at: Date.now(), has, urgency };
  toolCache.set(crm, entry);
  return entry;
}

/** One event to the CRM. Only inbound_message, or capture_contact + add_note. Throws on failure. */
export async function forwardDm(crm: RoninCrm, ev: DmEvent, tag: DmTag, knownContactId: string | null = null, urgency: DmUrgency | null = null): Promise<{ via: 'inbound_message' | 'capture+note'; contactId: string | null }> {
  const tool = await inboundMessageTool(crm);
  if (tool.has) { await crm.callTool('inbound_message', inboundMessagePayload(ev, tag, urgency, tool.urgency)); return { via: 'inbound_message', contactId: null }; }
  const contactId = knownContactId ?? (await crm.captureContact(captureRecord(ev, tag))).contact_id;
  if (!contactId) throw new Error('capture_contact returned no contact id');
  await crm.addNote(contactId, noteBody(ev, tag, urgency));
  return { via: 'capture+note', contactId };
}

// ── On / off ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DmBridgeState { enabledAt: string | null; baselineAt: string | null; paused: boolean; pausedAt: string | null; pausedVia: string | null }
const OFF: DmBridgeState = { enabledAt: null, baselineAt: null, paused: false, pausedAt: null, pausedVia: null };
export function dmBridgeStatePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SOLOMON_DM_BRIDGE_STATE_PATH) return resolve(env.SOLOMON_DM_BRIDGE_STATE_PATH);
  return join(env.SOLOMON_DATA_DIR ? resolve(env.SOLOMON_DATA_DIR) : resolve(process.cwd(), 'data'), 'crm-dm-bridge.json');
}
export function readDmBridgeState(): DmBridgeState {
  try {
    const j = JSON.parse(readFileSync(dmBridgeStatePath(), 'utf8')) as Partial<DmBridgeState>;
    const s = (v: unknown) => (typeof v === 'string' ? v : null);
    return { enabledAt: s(j.enabledAt), baselineAt: s(j.baselineAt), paused: j.paused !== false, pausedAt: s(j.pausedAt), pausedVia: s(j.pausedVia) };
  } catch { return { ...OFF }; }
}
function writeDmBridgeState(state: DmBridgeState): void {
  const p = dmBridgeStatePath(); mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 }); renameSync(tmp, p);
}
let pausedNow = false;
/** OWNER CONSOLE ONLY (the route checks). The first enable sets the baseline: DMs from now on are forwarded. */
export function enableDmForwarding(nowIso = new Date().toISOString()): DmBridgeState {
  const prev = readDmBridgeState();
  const state: DmBridgeState = { enabledAt: nowIso, baselineAt: prev.baselineAt ?? nowIso, paused: false, pausedAt: null, pausedVia: null };
  writeDmBridgeState(state); pausedNow = false;
  logger.audit('crm-dm-bridge', 'DM forwarding turned on at the owner console', { baselineAt: state.baselineAt });
  return state;
}
/** The pause switch: any speaker, immediate, persisted. */
export function pauseDmForwarding(via: string): DmBridgeState {
  pausedNow = true;
  const state: DmBridgeState = { ...readDmBridgeState(), paused: true, pausedAt: new Date().toISOString(), pausedVia: via.slice(0, 40) };
  try { writeDmBridgeState(state); } catch { /* holds in memory */ }
  logger.audit('crm-dm-bridge', 'DM forwarding paused', { via: state.pausedVia });
  return state;
}
export type DmBridgeRunState = 'running' | 'never-enabled' | 'paused' | 'no-crm';
export function dmBridgeRunState(tenantId: string = roninCrmOwnerTenant(), crm: RoninCrm | null | undefined = undefined): DmBridgeRunState {
  const s = readDmBridgeState();
  if (!s.enabledAt) return 'never-enabled';
  if (pausedNow || s.paused) return 'paused';
  if ((crm === undefined ? resolveRoninCrm(tenantId) : crm) === null) return 'no-crm';
  return 'running';
}

/** "stop forwarding", "pause forwarding", "stop forwarding my DMs", "pause message forwarding", "stop sending my DMs to the CRM". */
export const STOP_FORWARDING = /^\s*(?:(?:hey|ok|okay)\s+\w+[,\s]+)?(?:please\s+)?(?:(?:stop|pause|halt|disable|suspend)\s+(?:the\s+)?(?:(?:dm|message|messages|inbox)\s+)?forwarding(?:\s+(?:my\s+|the\s+)?(?:dms|messages|texts))?(?:\s+to\s+the\s+crm)?|(?:stop|pause)\s+(?:sending|forwarding)\s+(?:my\s+|the\s+)?(?:dms|messages|texts)\s+to\s+the\s+crm|turn\s+off\s+(?:dm\s+|message\s+)?forwarding)(?:\s+(?:now|right\s+now))?(?:\s+please)?[.!]*\s*$/i;
export const isStopForwarding = (text: string) => STOP_FORWARDING.test(String(text ?? ''));
export const FORWARDING_PAUSED_LINE = 'DM forwarding to the CRM is paused. Nothing more goes to the CRM until you turn it back on at the console (:dms on). Replies were never sent and still are not.';

// ── One pass ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DmPassResult { ran: boolean; state: DmBridgeRunState; forwarded: string[]; skipped: string[]; retrying: string[]; gaveUp: string[] }
let passing = false;
let defaultBook: ContactBook | null = null;

export async function runDmBridgePass(deps: { tenantId?: string; crm?: RoninCrm | null; book?: ContactBook; env?: NodeJS.ProcessEnv; nowMs?: number } = {}): Promise<DmPassResult> {
  const tenantId = normalizeTenantId(deps.tenantId ?? roninCrmOwnerTenant());
  const crm = deps.crm === undefined ? resolveRoninCrm(tenantId) : deps.crm;
  const result: DmPassResult = { ran: false, state: dmBridgeRunState(tenantId, crm), forwarded: [], skipped: [], retrying: [], gaveUp: [] };
  if (result.state !== 'running' || !crm || passing) return result;
  passing = true; result.ran = true;
  const book = deps.book ?? (defaultBook ??= macContactBook());
  const scope = dmForwardScope(deps.env);
  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  try {
    const baseline = readDmBridgeState().baselineAt ?? nowIso;
    const due = dueDmEvents(tenantId, baseline, nowIso);
    const urgencies = await scoreDmUrgency(tenantId, due.filter((ev) => !ev.prior?.attempts), { env: deps.env });
    for (const ev of due) {
      if (dmBridgeRunState(tenantId, crm) !== 'running') break; // the pause switch, mid-pass
      const attempts = (ev.prior?.attempts ?? 0) + 1;
      const tag = (ev.prior?.tag as DmTag | null) ?? await tagFor(ev, { book, crm });
      if (scope === 'business' && tag === 'likely_personal') { putRow(tenantId, ev, { state: 'SKIPPED_PERSONAL', tag, attempts: 0 }, nowIso); result.skipped.push(ev.id); continue; }
      putRow(tenantId, ev, { state: 'SENDING', tag, attempts: attempts - 1, crmContactId: ev.prior?.crmContactId ?? null }, nowIso); // claimed before the call
      try {
        const sent = await forwardDm(crm, ev, tag, ev.prior?.crmContactId ?? null, urgencies.get(ev.id) ?? null);
        putRow(tenantId, ev, { state: 'FORWARDED', tag, via: sent.via, attempts, crmContactId: sent.contactId }, nowIso);
        result.forwarded.push(ev.id);
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 200);
        if (attempts >= MAX_ATTEMPTS) {
          putRow(tenantId, ev, { state: 'GAVE_UP', tag, attempts, lastError: message }, nowIso);
          result.gaveUp.push(ev.id);
          raiseApproverAlert('dm_forward_failed', ev.id, `A ${CHANNEL_NAME[ev.channel] ?? ev.channel} message from ${ev.contactLabel ?? ev.contactHandle} could not be forwarded to the CRM after ${attempts} tries: ${message}`);
        } else {
          putRow(tenantId, ev, { state: 'RETRY', tag, attempts, lastError: message, nextAttemptAt: new Date(nowMs + retryDelayMs(attempts)).toISOString() }, nowIso);
          result.retrying.push(ev.id);
        }
      }
    }
  } finally { passing = false; }
  if (result.forwarded.length) logger.info('crm-dm-bridge', `forwarded ${result.forwarded.length} inbound DM(s) to the CRM`, {});
  return result;
}

// ── The briefing: new DMs by channel ─────────────────────────────────────────────────────────────────────────────────

export interface DmBriefRead { total: number; byChannel: Array<{ channel: string; label: string; count: number; people: string[] }>; prospects: number; personal: number }

export function dmBriefSince(tenantIdValue: string, sinceIso: string): DmBriefRead {
  const tenantId = normalizeTenantId(tenantIdValue);
  ensureTable();
  const rows = getGovernanceStorage().read('dmBridge.brief', (db) => db.prepare(`SELECT e.channel, e.contactHandle, e.contactLabel, f.tag FROM comms_events e LEFT JOIN crm_dm_forwards f ON f.eventId = e.id
    WHERE e.tenantId = ? AND e.direction = 'IN' AND e.channel IN (${DM_CHANNELS.map(() => '?').join(',')}) AND e.receivedAt >= ? ORDER BY e.receivedAt ASC`).all(tenantId, ...DM_CHANNELS, sinceIso) as Array<{ channel: string; contactHandle: string; contactLabel: string | null; tag: string | null }>);
  const by = new Map<string, { count: number; people: string[] }>();
  let prospects = 0; let personal = 0;
  for (const r of rows) {
    const b = by.get(r.channel) ?? { count: 0, people: [] };
    b.count += 1;
    const who = r.contactLabel ?? r.contactHandle;
    if (!b.people.includes(who)) b.people.push(who);
    by.set(r.channel, b);
    if (r.tag === 'prospect') prospects += 1; else if (r.tag === 'likely_personal') personal += 1;
  }
  return { total: rows.length, prospects, personal, byChannel: [...by.entries()].sort((a, b) => b[1].count - a[1].count).map(([channel, b]) => ({ channel, label: CHANNEL_NAME[channel] ?? channel, count: b.count, people: b.people })) };
}

const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const words = (n: number) => (n >= 0 && n < NUM.length ? NUM[n]! : String(n));
const people = (list: string[]) => list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${words(list.length - 2)} other${list.length - 2 === 1 ? '' : 's'}`;

/** The spoken line, by channel. Pure. */
export function dmBriefLine(read: DmBriefRead, windowLabel: string): string {
  if (read.total === 0) return `No new messages came in ${windowLabel}.`;
  const parts = read.byChannel.map((c) => `${words(c.count)} on ${c.label} from ${people(c.people)}`);
  const cap = (w: string) => `${w[0]!.toUpperCase()}${w.slice(1)}`;
  const tags = read.prospects || read.personal ? ` ${cap(words(read.prospects))} look${read.prospects === 1 ? 's' : ''} like business, ${words(read.personal)} likely personal.` : '';
  return `${cap(words(read.total))} new message${read.total === 1 ? '' : 's'} came in ${windowLabel}: ${parts.join('; ')}.${tags} No reply has been sent.`;
}

// ── Lifecycle ────────────────────────────────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;
/** Kingmaker only (SOLOMON_KINGMAKER_SEATS=1); a pass every minute by default (SOLOMON_DM_FORWARD_INTERVAL_MS). */
export function startDmBridge(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || env.SOLOMON_KINGMAKER_SEATS !== '1') return false;
  const n = Number(env.SOLOMON_DM_FORWARD_INTERVAL_MS);
  const every = Number.isFinite(n) && n >= 15_000 ? Math.min(n, 900_000) : 60_000;
  timer = setInterval(() => { void runDmBridgePass({ env }).catch(() => null); }, every);
  timer.unref?.();
  return true;
}
export function stopDmBridge(): void { if (timer) clearInterval(timer); timer = null; }

export function dmBridgeStatus() {
  const s = readDmBridgeState();
  return { state: dmBridgeRunState(), scope: dmForwardScope(), enabledAt: s.enabledAt, baselineAt: s.baselineAt, pausedAt: s.pausedAt, pausedVia: s.pausedVia };
}
export function __resetDmBridgeForTests(): void { pausedNow = false; passing = false; defaultBook = null; if (existsSync(dmBridgeStatePath())) writeFileSync(dmBridgeStatePath(), JSON.stringify(OFF)); }
