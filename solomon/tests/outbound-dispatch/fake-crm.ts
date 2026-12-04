// A hermetic, in-memory stand-in for the CRM's /mcp/solomon outbound lane (slice3-plan §3), shared by the
// outbound-dispatch, outbound-crm-ingest and outbound-crm-verify suites. It ports the CRM's own rules as built
// (ronininc-crm worker/solomon-outbound.ts: checkSealed, submitBatch, dispatchItem, laneStatus) in their order:
//
//   submit    batch_id / manifest_hash shape, the re-hash (MANIFEST_MISMATCH, nothing stored), idempotent on (id, hash)
//             (MANIFEST_CONFLICT otherwise), the approval fields, then checkSealed: exactly 5 sealed keys, tenantId,
//             preparedFor, expiresAt, a header-safe senderIdentity, 1..200 items, the lane sender; per item the id
//             (regex, once), the kind, a valid `to` that is not the sender, fromAddress = the sender (MAILBOX_MISMATCH),
//             a 48-hex token used once, a header-safe subject, the body (postal address, unsubscribe line, and the
//             EXACT link unsubscribe_url_prefix + encodeURIComponent(token) standing as its own link), a BOOKING_REPLY
//             threadRef, a readable plannedAt, one FIRST_TOUCH per recipient; then a token the CRM has never used and a
//             threadRef that is a real CRM reply. Any failure refuses the WHOLE batch and stores nothing.
//   dispatch  replay (the stored answer, 0 sends) · IN_FLIGHT · the kill switch (halted LANE_DISABLED / WORKFLOW_STOPPED;
//             a read error there is deferred with retry_after 60) · the batch (ITEM_NOT_FOUND, BATCH_HALTED,
//             BATCH_EXPIRED, checkSealed again) · [the test hook] · C10 Google (GOOGLE_NOT_READY deferred 300,
//             MAILBOX_MISMATCH) · C6 suppression (SUPPRESSED / DOMAIN_SUPPRESSED, parent domains), the BOOKING_REPLY
//             thread (THREAD_NOT_FOUND, THREAD_MISMATCH, ALREADY_ANSWERED: another lane answer, a booking link the
//             CRM sent, a CRM reply draft sent after it or approved / sending), DNC, ALREADY_CONTACTED · C7
//             VERIFICATION_REQUIRED · C8 SENDER_PAUSED (deferred, retry_after = the pause left), BOUNCE_RATE (lane
//             window, account breaker), SENDER_BLOCKED · C9 DAILY_CAP (deferred), SPACING (deferred, retry_after) ·
//             the claim (CLAIM_FAILED deferred on a read error) · one Gmail call: 2xx with an id → sent; a 5xx, a 2xx
//             without an id or no status → unknown; a rate limit → deferred SENDER_RATE_LIMITED (900 s, or 6 h for a
//             daily quota) and the sender paused; any other 4xx → failed. Every read error is deferred with
//             retry_after_sec 60 (LANE_UNREADABLE, SUPPRESSION_UNREADABLE, DNC_UNREADABLE, VERIFICATION_UNREADABLE,
//             BOUNCE_UNREADABLE, SEND_COUNT_UNREADABLE, CLAIM_FAILED), never refused.
//
// refused / failed / unknown / halted are terminal (stored; refused, failed and unknown are projected to the feed);
// deferred leaves the item queued. Suppressions Solomon pushes are stored as "solomon:<reason>"; verify_emails answers
// {results:[…]}. It counts every call and "sends" only by bumping a counter: no socket, no fetch.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../server/src/utils/canonical-json.js';

export type Json = Record<string, any>;

/** The CRM's own reply rows (campaign_replies), by id: what a BOOKING_REPLY's threadRef must name. */
export interface FakeCrmReply {
  /** The recipient row's address (cr.email) and the reply's From. */
  email: string;
  from: string;
  threadId: string;
  /** The CRM already sent a booking link for this reply (meetings.booking_sent_at). */
  bookingSent?: boolean;
  /** A CRM reply_draft on the thread was sent after the reply, or one is approved / sending. */
  draftSentAfter?: boolean;
  draftPending?: boolean;
}

/** One Gmail answer: {status, id?, error?, rateLimited?}; status null = no status at all (the call threw). */
export interface FakeGmailAnswer { status: number | null; id?: string; threadId?: string; error?: string; rateLimited?: boolean }

export interface FakeCrmState {
  calls: Array<{ tool: string; args: Json }>;
  lane: Json;
  /** The revenue_readiness deliverability block; 'throw' makes the read throw. */
  deliverability: Json | null | 'throw';
  batches: Map<string, { hash: string; sealed: Json; halted: boolean; items: number; expiresAtMs: number }>;
  /** Stored answer per batchId:itemId (a replay returns it). */
  keys: Map<string, Json>;
  gmailSends: number;
  events: Json[];
  seq: number;
  crmSuppressions: Json[];
  pushed: Json[];
  throwOn: Set<string>;
  haltThrows: number;
  haltCalls: number;
  projectSent: boolean;
  /** The CRM may return fewer rows than asked: at most this many per outbound_events / suppression_list page. */
  pageCap: number;
  dispatchHook: null | ((ctx: { batchId: string; itemId: string; send: () => Json; st: FakeCrmState }) => Json | Error | undefined);
  verify: null | ((email: string) => Json | Error);
  submitHook: null | ((args: Json) => Json | Error | undefined);
  // ── the CRM's own data the ported rules read ──
  /** campaign_replies by id (a reply fed through feed() with kind 'reply' is added automatically). */
  crmReplies: Map<string, FakeCrmReply>;
  /** Tokens the CRM already holds (campaign_recipients / earlier lane items). */
  usedTokens: Set<string>;
  /** Addresses the CRM has a campaign row for (never double contact). */
  contacted: Set<string>;
  dnc: Set<string>;
  /** C7: every address counts as verified unless listed here (verifiedByDefault false: only those in `verified`). */
  verifiedByDefault: boolean;
  verified: Set<string>;
  /** C10: the connected Google account and whether it has the Gmail send scope. */
  google: { account: string | null; sendScope: boolean };
  /** Read errors to simulate, by the CRM read that fails: kill | batch | google | suppression | thread | dnc |
   *  contacted | verification | bounce | count | claim. Each answers deferred with retry_after_sec 60. */
  readErrors: Set<string>;
  /** Keys whose claim another call holds (deferred IN_FLIGHT, retry_after 30). */
  inFlightKeys: Set<string>;
  /** The Gmail answer for the next send (default: 2xx with an id). */
  gmail: null | ((ctx: { batchId: string; itemId: string; to: string }) => FakeGmailAnswer);
  /** The lane's sends, for the cap, the spacing, ALREADY_CONTACTED and ALREADY_ANSWERED. */
  laneSends: Array<{ key: string; email: string; kind: string; threadRef: string | null; at: number; status: 'sent' | 'unknown'; day: string }>;
}

export function sha256Canonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** The CRM's unsubscribe endpoint in the fixture (lane-v1 unsubscribe_url_prefix). */
export const FAKE_UNSUBSCRIBE_URL_PREFIX = 'https://crm.ronin.example/api/unsubscribe?token=';

// The CRM's constants and helpers, verbatim (worker/solomon-outbound.ts).
const MAX_ITEMS = 200;
const LANE_BOUNCE_MIN_WINDOW = 20;
const LANE_HARD_BOUNCE_LIMIT = 3;
const UNREADABLE_RETRY_SEC = 60;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const TOKEN_RE = /^[0-9a-f]{48}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validEmail = (v: string) => /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/.test(v);
const hasHeaderBreak = (v: string) => /[\r\n\u0000-\u0008\u000b-\u001f\u007f]/.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();
const SEALED_KEYS = ['expiresAt', 'items', 'preparedFor', 'senderIdentity', 'tenantId'];

type Refusal = { ok: false; code: string; reason: string; item_id?: string };

/** checkSealed, ported in its order. `t` is unix seconds; `prefix` is the lane's unsubscribe_url_prefix. */
export function fakeCheckSealed(raw: unknown, sender: string, t: number, prefix: string): { ok: true; sealed: Json; expiresAt: number } | Refusal {
  const no = (code: string, reason: string, item_id?: string): Refusal => ({ ok: false, code, reason, ...(item_id ? { item_id } : {}) });
  if (!isObj(raw)) return no('ITEM_NOT_DISPATCHABLE', 'sealed is not an object');
  if (Object.keys(raw).sort().join() !== SEALED_KEYS.join()) return no('ITEM_NOT_DISPATCHABLE', `sealed must carry exactly ${SEALED_KEYS.join(', ')}`);
  const s = raw as Json;
  if (typeof s.tenantId !== 'string' || !s.tenantId.trim() || s.tenantId.length > 120) return no('ITEM_NOT_DISPATCHABLE', 'tenantId');
  if (typeof s.preparedFor !== 'string' || !DAY_RE.test(s.preparedFor)) return no('ITEM_NOT_DISPATCHABLE', 'preparedFor');
  const expMs = typeof s.expiresAt === 'string' ? Date.parse(s.expiresAt) : NaN;
  if (!Number.isFinite(expMs)) return no('ITEM_NOT_DISPATCHABLE', 'expiresAt');
  const expiresAt = Math.floor(expMs / 1000);
  if (!(expiresAt > t)) return no('BATCH_EXPIRED', `the batch expired at ${s.expiresAt}`);
  const id = s.senderIdentity;
  if (!isObj(id) || ['fromName', 'postalAddress', 'unsubscribeLine'].some((k) => typeof id[k] !== 'string' || !String(id[k]).trim() || hasHeaderBreak(String(id[k]))))
    return no('ITEM_NOT_DISPATCHABLE', 'senderIdentity needs fromName, postalAddress and unsubscribeLine');
  const postal = String(id.postalAddress).trim(), unsubLine = String(id.unsubscribeLine).trim();
  if (!Array.isArray(s.items) || !s.items.length) return no('ITEM_NOT_DISPATCHABLE', 'items is empty');
  if (s.items.length > MAX_ITEMS) return no('ITEM_NOT_DISPATCHABLE', `more than ${MAX_ITEMS} items`);
  if (!sender || !validEmail(sender)) return no('SENDER_NOT_CONFIGURED', 'GOOGLE_OUTREACH_EMAIL is not set on the CRM');
  const ids = new Set<string>(), tokens = new Set<string>(), firstTouch = new Set<string>();
  for (const it of s.items) {
    if (!isObj(it)) return no('ITEM_NOT_DISPATCHABLE', 'an item is not an object');
    const itemId = typeof it.itemId === 'string' ? it.itemId : '';
    if (!ID_RE.test(itemId)) return no('ITEM_NOT_DISPATCHABLE', 'itemId', itemId || undefined);
    if (ids.has(itemId)) return no('ITEM_NOT_DISPATCHABLE', 'duplicate itemId', itemId);
    ids.add(itemId);
    if (it.kind !== 'FIRST_TOUCH' && it.kind !== 'BOOKING_REPLY') return no('ITEM_NOT_DISPATCHABLE', 'kind must be FIRST_TOUCH or BOOKING_REPLY', itemId);
    const to = typeof it.to === 'string' ? it.to : '';
    if (!validEmail(to) || hasHeaderBreak(to)) return no('ITEM_NOT_DISPATCHABLE', 'to is not a valid address', itemId);
    if (lower(to) === lower(sender)) return no('ITEM_NOT_DISPATCHABLE', 'to is the sending mailbox', itemId);
    if (typeof it.fromAddress !== 'string' || !it.fromAddress) return no('ITEM_NOT_DISPATCHABLE', 'fromAddress missing', itemId);
    if (lower(it.fromAddress) !== lower(sender)) return no('MAILBOX_MISMATCH', `fromAddress is not the lane sender ${sender}`, itemId);
    if (typeof it.unsubscribeToken !== 'string' || !TOKEN_RE.test(it.unsubscribeToken)) return no('ITEM_NOT_DISPATCHABLE', 'unsubscribeToken must be 48 lowercase hex', itemId);
    if (tokens.has(it.unsubscribeToken)) return no('ITEM_NOT_DISPATCHABLE', 'unsubscribeToken repeated', itemId);
    tokens.add(it.unsubscribeToken);
    if (typeof it.subject !== 'string' || !it.subject.trim() || it.subject.length > 998 || hasHeaderBreak(it.subject)) return no('ITEM_NOT_DISPATCHABLE', 'subject', itemId);
    const body = typeof it.body === 'string' ? it.body : '';
    if (!body.trim() || body.length > 100_000) return no('ITEM_NOT_DISPATCHABLE', 'body', itemId);
    if (!body.includes(postal)) return no('ITEM_NOT_DISPATCHABLE', 'the body does not carry the postal address', itemId);
    if (!body.includes(unsubLine)) return no('ITEM_NOT_DISPATCHABLE', 'the body does not carry the unsubscribe line', itemId);
    // The exact URL the List-Unsubscribe header carries, standing as its own link (the CRM's regex, verbatim).
    const link = `${prefix}${encodeURIComponent(it.unsubscribeToken)}`;
    if (!new RegExp(`(^|[\\s<("'])${link.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\s>)"'.,;])`).test(body))
      return no('ITEM_NOT_DISPATCHABLE', `the body does not carry the item's unsubscribe link ${link}`, itemId);
    if (it.kind === 'BOOKING_REPLY' && (typeof it.threadRef !== 'string' || !it.threadRef.trim() || it.threadRef.length > 128)) return no('ITEM_NOT_DISPATCHABLE', 'BOOKING_REPLY needs threadRef', itemId);
    if (it.plannedAt != null && (typeof it.plannedAt !== 'string' || !Number.isFinite(Date.parse(it.plannedAt)))) return no('ITEM_NOT_DISPATCHABLE', 'plannedAt', itemId);
    if (it.kind === 'FIRST_TOUCH') {
      if (firstTouch.has(lower(to))) return no('ITEM_NOT_DISPATCHABLE', 'the same recipient twice', itemId);
      firstTouch.add(lower(to));
    }
  }
  return { ok: true, sealed: raw as Json, expiresAt };
}

const addressOf = (from: string): string => lower((/<([^>]+)>/.exec(from)?.[1]) ?? from);

export function makeFakeCrm(o: { now: () => number; sender: string }): { st: FakeCrmState; caller: { callTool(tool: string, args?: Json): Promise<Json> } } {
  const st: FakeCrmState = {
    calls: [],
    lane: {
      schema: 'lane-v1', enabled: true, workflow_state: 'active', sender: o.sender, daily_cap: 10, min_spacing_sec: 60, max_bounce_rate: 0.03,
      lane_sent_today: 0, shared_sent_today: 0, shared_cap: 100, bounce: { bounced: 0, window: 0 }, breaker_tripped: false, sender_paused_until: null, sender_blocked: false,
      verifier: { configured: true, provider: 'zerobounce' }, verify_cap_left: 50, day: '2026-10-06', unsubscribe_url_prefix: FAKE_UNSUBSCRIBE_URL_PREFIX,
    },
    deliverability: { verifierConfigured: true, heldUnverified: 0, bounceRate: 0, breakerTripped: false, sendPausedUntil: null },
    batches: new Map(), keys: new Map(), gmailSends: 0, events: [], seq: 0, crmSuppressions: [], pushed: [],
    throwOn: new Set(), haltThrows: 0, haltCalls: 0, projectSent: true, pageCap: Number.POSITIVE_INFINITY, dispatchHook: null, verify: null, submitHook: null,
    crmReplies: new Map(), usedTokens: new Set(), contacted: new Set(), dnc: new Set(), verifiedByDefault: true, verified: new Set(),
    google: { account: o.sender, sendScope: true }, readErrors: new Set(), inFlightKeys: new Set(), gmail: null, laneSends: [],
  };
  const ok = (data: unknown): Json => ({ ok: true, result: { structuredContent: data } });
  const iso = (): string => new Date(o.now()).toISOString();
  const nowSec = (): number => Math.floor(o.now() / 1000);
  const pushEvent = (e: Json): void => { st.seq += 1; st.events.push({ seq: st.seq, occurred_at: iso(), detail: {}, ...e }); };
  const laneSentToday = (): number => st.laneSends.filter((s) => s.day === String(st.lane.day)).length;
  const lastSendAt = (): number => st.laneSends.reduce((a, s) => Math.max(a, s.at), 0);
  const pausedUntilSec = (): number => {
    const p = Date.parse(String(st.lane.sender_paused_until ?? ''));
    return Number.isFinite(p) ? Math.floor(p / 1000) : 0;
  };
  const isSuppressed = (email: string): 'SUPPRESSED' | 'DOMAIN_SUPPRESSED' | null => {
    if (st.crmSuppressions.some((r) => r.email && lower(r.email) === email)) return 'SUPPRESSED';
    const labels = email.split('@')[1]?.split('.') ?? [];
    const domains: string[] = [];
    for (let i = 0; i < labels.length - 1; i += 1) domains.push(labels.slice(i).join('.'));
    return st.crmSuppressions.some((r) => r.domain && domains.includes(lower(r.domain))) ? 'DOMAIN_SUPPRESSED' : null;
  };

  const caller = {
    async callTool(tool: string, args: Json = {}): Promise<Json> {
      st.calls.push({ tool, args: JSON.parse(JSON.stringify(args ?? {})) });
      if (st.throwOn.has(tool)) throw new Error(`${tool}: CRM unreachable (fake)`);
      switch (tool) {
        case 'outbound_lane_status': return ok({ ...st.lane, lane_sent_today: Math.max(Number(st.lane.lane_sent_today) || 0, laneSentToday()) });
        case 'revenue_readiness':
          if (st.deliverability === 'throw') throw new Error('revenue_readiness: CRM unreachable (fake)');
          return ok({ workflow: { state: 'active' }, deliverability: st.deliverability });
        case 'revenue_workflow_status': return ok({ workflow: { state: 'active' }, approval_batch: { count: 0, manifest_hash: '', drafts: [] } });
        case 'situation_report': return ok({ contacts_by_status: [], pipeline: [] });
        case 'list_campaigns': return ok({ campaigns: [] });
        case 'outbound_batch_submit': {
          const hooked = st.submitHook?.(args);
          if (hooked instanceof Error) throw hooked;
          if (hooked) return ok(hooked);
          // submitBatch, in its order.
          const refuse = (code: string, reason: string, extra: Json = {}) => ok({ status: 'REFUSED', code, reason, ...extra });
          const batchId = String(args.batch_id || '');
          if (!ID_RE.test(batchId)) return refuse('ITEM_NOT_DISPATCHABLE', 'batch_id');
          if (!HASH_RE.test(String(args.manifest_hash || ''))) return refuse('MANIFEST_MISMATCH', 'manifest_hash must be 64 lowercase hex');
          const hash = sha256Canonical(args.sealed);
          if (hash !== args.manifest_hash) return refuse('MANIFEST_MISMATCH', 'the sealed batch does not hash to manifest_hash; nothing was stored', { computed_hash: hash });
          const existing = st.batches.get(batchId);
          if (existing) {
            if (existing.hash !== hash) return refuse('MANIFEST_CONFLICT', 'this batch_id was already submitted with a different manifest');
            return ok({ status: existing.halted ? 'HALTED' : 'ACCEPTED', items: existing.items, batch_id: batchId, manifest_hash: hash, idempotent: true });
          }
          const ap = args.approval;
          if (!isObj(ap) || ['approval_id', 'approved_by', 'approved_at'].some((k) => typeof ap[k] !== 'string' || !String(ap[k]).trim()))
            return refuse('ITEM_NOT_DISPATCHABLE', 'approval needs approval_id, approved_by and approved_at');
          const checked = fakeCheckSealed(args.sealed, lower(st.lane.sender), nowSec(), String(st.lane.unsubscribe_url_prefix ?? ''));
          if (!checked.ok) return refuse(checked.code, checked.reason, checked.item_id ? { item_id: checked.item_id } : {});
          for (const it of checked.sealed.items as Json[]) {
            if (st.usedTokens.has(it.unsubscribeToken)) return refuse('ITEM_NOT_DISPATCHABLE', 'unsubscribeToken is already in use', { item_id: it.itemId });
            if (it.kind === 'BOOKING_REPLY' && !st.crmReplies.has(String(it.threadRef))) return refuse('ITEM_NOT_DISPATCHABLE', 'threadRef is not a CRM reply', { item_id: it.itemId });
          }
          for (const it of checked.sealed.items as Json[]) st.usedTokens.add(it.unsubscribeToken);
          st.batches.set(batchId, { hash, sealed: checked.sealed, halted: false, items: checked.sealed.items.length, expiresAtMs: checked.expiresAt * 1000 });
          return ok({ status: 'ACCEPTED', items: checked.sealed.items.length, batch_id: batchId, manifest_hash: hash, idempotent: false });
        }
        case 'outbound_dispatch': {
          const batchId = String(args.batch_id);
          const itemId = String(args.item_id);
          const key = `${batchId}:${itemId}`;
          const base = { batch_id: batchId, item_id: itemId };
          const batch = st.batches.get(batchId);
          const item = batch ? (batch.sealed.items as Json[]).find((i) => i.itemId === itemId) : undefined;
          if (!batch || !item) return ok({ ...base, status: 'refused', code: 'ITEM_NOT_FOUND' }); // no row: nothing stored
          if (st.keys.has(key)) return ok(st.keys.get(key)); // a replay: the stored state, 0 Gmail calls
          if (st.inFlightKeys.has(key)) return ok({ ...base, status: 'deferred', code: 'IN_FLIGHT', detail: 'Another call holds this item; ask again for its outcome.', retry_after_sec: 30 });
          const store = (answer: Json): Json => {
            // refused / halted / failed / unknown are terminal (stored); deferred leaves the item queued. Refusals,
            // failures and unknowns are projected to the feed; halted items emit no event.
            if (answer.status !== 'deferred') st.keys.set(key, answer);
            if (st.projectSent && ['refused', 'failed', 'unknown'].includes(answer.status)) {
              pushEvent({ event_id: `${answer.status}:${key}`, kind: answer.status, batch_id: batchId, item_id: itemId, email: lower(item.to), detail: { code: answer.code } });
            }
            return answer;
          };
          const settle = (status: string, code: string, detail?: string, retryAfter?: number): Json =>
            store({ ...base, status, code, ...(detail ? { detail } : {}), ...(retryAfter != null ? { retry_after_sec: retryAfter } : {}) });
          const hold = (code: string) => ok(settle('deferred', code, 'unreadable: (fake read error)', UNREADABLE_RETRY_SEC));
          // C2 + C3: the kill switch, read strictly (a read error defers, a real Stop halts).
          if (st.readErrors.has('kill')) return ok(settle('deferred', 'LANE_DISABLED', 'unreadable: (fake read error)', UNREADABLE_RETRY_SEC));
          if (st.lane.enabled !== true) return ok(settle('halted', 'LANE_DISABLED'));
          if (st.lane.workflow_state !== 'active') return ok(settle('halted', 'WORKFLOW_STOPPED'));
          // C4: the batch, its expiry, checkSealed again.
          if (st.readErrors.has('batch')) return hold('LANE_UNREADABLE');
          if (batch.halted) return ok(settle('halted', 'BATCH_HALTED'));
          const t = nowSec();
          if (!(batch.expiresAtMs / 1000 > t)) return ok(settle('refused', 'BATCH_EXPIRED'));
          const sender = lower(st.lane.sender);
          const checked = fakeCheckSealed(batch.sealed, sender, t, String(st.lane.unsubscribe_url_prefix ?? ''));
          if (!checked.ok) return ok(settle('refused', checked.code, checked.reason));
          const email = lower(item.to);
          const send = (): Json => {
            st.gmailSends += 1;
            const n = st.gmailSends;
            const at = o.now();
            st.laneSends.push({ key, email, kind: String(item.kind), threadRef: item.kind === 'BOOKING_REPLY' ? String(item.threadRef) : null, at: Math.floor(at / 1000), status: 'sent', day: String(st.lane.day) });
            const answer = { ...base, status: 'sent', code: 'SENT', receipt: { provider: 'gmail', provider_message_id: `gm-${n}`, thread_id: `th-${n}`, sent_at: iso(), event_id: `sent:${key}` } };
            st.keys.set(key, answer);
            if (st.projectSent) pushEvent({ event_id: `sent:${key}`, kind: 'sent', batch_id: batchId, item_id: itemId, email, provider_message_id: `gm-${n}`, detail: { thread_id: `th-${n}`, item_kind: item.kind } });
            return answer;
          };
          // A test may answer for the CRM here (before the C-gates), or fall through to them (undefined).
          const hooked = st.dispatchHook?.({ batchId, itemId, send, st });
          if (hooked instanceof Error) throw hooked;
          if (hooked) return ok(hooked.status === 'sent' ? hooked : store({ ...base, ...hooked }));
          // C10: Google connected with the send scope, as the outreach mailbox.
          if (st.readErrors.has('google')) return hold('LANE_UNREADABLE');
          if (!st.google.account || !st.google.sendScope) return ok(settle('deferred', 'GOOGLE_NOT_READY', 'Google is not connected with the Gmail send scope', 300));
          if (lower(st.google.account) !== sender) return ok(settle('refused', 'MAILBOX_MISMATCH', 'the connected Google account is not GOOGLE_OUTREACH_EMAIL'));
          // C6: suppression, the thread, DNC, never-contacted.
          if (st.readErrors.has('suppression')) return hold('SUPPRESSION_UNREADABLE');
          const supp = isSuppressed(email);
          if (supp) return ok(settle('refused', supp));
          let thread: FakeCrmReply | undefined;
          if (item.kind === 'BOOKING_REPLY') {
            if (st.readErrors.has('thread')) return hold('LANE_UNREADABLE');
            thread = st.crmReplies.get(String(item.threadRef));
            if (!thread || !thread.threadId) return ok(settle('refused', 'THREAD_NOT_FOUND'));
            if (email !== lower(thread.email) && email !== addressOf(thread.from)) return ok(settle('refused', 'THREAD_MISMATCH', 'to is not the person on that thread'));
            if (st.laneSends.some((s) => s.kind === 'BOOKING_REPLY' && s.threadRef === String(item.threadRef) && s.key !== key)) return ok(settle('refused', 'ALREADY_ANSWERED', 'Solomon already answered this reply'));
            if (thread.bookingSent) return ok(settle('refused', 'ALREADY_ANSWERED', 'the CRM already sent a booking link for this reply'));
            if (thread.draftSentAfter || thread.draftPending) return ok(settle('refused', 'ALREADY_ANSWERED', 'a CRM reply on this thread was sent or is on its way'));
          }
          if (st.readErrors.has('dnc')) return hold('DNC_UNREADABLE');
          if (st.dnc.has(email)) return ok(settle('refused', 'DNC'));
          if (item.kind === 'FIRST_TOUCH') {
            if (st.readErrors.has('contacted')) return hold('LANE_UNREADABLE');
            if (st.contacted.has(email) || st.laneSends.some((s) => s.kind === 'FIRST_TOUCH' && s.email === email && s.key !== key)) return ok(settle('refused', 'ALREADY_CONTACTED'));
            // C7.
            if (st.readErrors.has('verification')) return hold('VERIFICATION_UNREADABLE');
            if (!(st.verifiedByDefault || st.verified.has(email))) return ok(settle('refused', 'VERIFICATION_REQUIRED', 'needs a real-provider valid verification no older than 30 days'));
          }
          // C8: the sender pause, the bounces, the breaker, the block.
          const paused = pausedUntilSec();
          if (paused > t) return ok(settle('deferred', 'SENDER_PAUSED', `paused until ${new Date(paused * 1000).toISOString()}`, paused - t));
          if (st.readErrors.has('bounce')) return hold('BOUNCE_UNREADABLE');
          const b = st.lane.bounce ?? { bounced: 0, window: 0 };
          if ((b.window >= LANE_BOUNCE_MIN_WINDOW && b.bounced / b.window > Number(st.lane.max_bounce_rate)) || b.bounced >= LANE_HARD_BOUNCE_LIMIT)
            return ok(settle('refused', 'BOUNCE_RATE', `${b.bounced} of the last ${b.window} lane sends bounced`));
          if (st.lane.breaker_tripped === true) return ok(settle('refused', 'BOUNCE_RATE', 'account breaker'));
          if (st.lane.sender_blocked === true) return ok(settle('refused', 'SENDER_BLOCKED'));
          // C9: the lane cap, the shared cap, the spacing.
          if (st.readErrors.has('count')) return hold('SEND_COUNT_UNREADABLE');
          if (laneSentToday() >= Number(st.lane.daily_cap)) return ok(settle('deferred', 'DAILY_CAP', `lane cap ${st.lane.daily_cap} reached for ${st.lane.day}`));
          if (Number(st.lane.shared_sent_today) >= Number(st.lane.shared_cap)) return ok(settle('deferred', 'DAILY_CAP', 'the shared daily cap is reached'));
          const spacing = Math.max(60, Number(st.lane.min_spacing_sec));
          const last = lastSendAt();
          if (t - last < spacing) return ok(settle('deferred', 'SPACING', `last Gmail send ${t - last}s ago; spacing is ${spacing}s`, spacing - (t - last)));
          // C5: the claim.
          if (st.readErrors.has('claim')) return hold('CLAIM_FAILED');
          // Exactly one Gmail call.
          const g = st.gmail?.({ batchId, itemId, to: email });
          if (!g || (g.status !== null && g.status >= 200 && g.status < 300 && g.id)) return ok(send());
          if (g.status == null || g.status >= 500 || g.status < 300) {
            st.gmailSends += 1;
            st.laneSends.push({ key, email, kind: String(item.kind), threadRef: item.kind === 'BOOKING_REPLY' ? String(item.threadRef) : null, at: t, status: 'unknown', day: String(st.lane.day) });
            return ok(settle('unknown', 'SEND_OUTCOME_UNKNOWN', `Gmail ${g.status ?? '?'}. May have been sent: check the Sent folder. Never retried.`));
          }
          if (g.rateLimited) {
            const backoff = /daily|sending limit|quota/i.test(g.error || '') ? 6 * 3600 : 15 * 60;
            st.lane.sender_paused_until = new Date((t + backoff) * 1000).toISOString();
            return ok({ ...base, status: 'deferred', code: 'SENDER_RATE_LIMITED', ...(g.error ? { detail: g.error } : {}), retry_after_sec: backoff });
          }
          return ok(settle('failed', 'GMAIL_REJECTED', `Gmail ${g.status}: ${g.error || 'rejected'}`));
        }
        case 'outbound_halt': {
          st.haltCalls += 1;
          if (st.haltThrows > 0) { st.haltThrows -= 1; throw new Error('outbound_halt: CRM unreachable (fake)'); }
          const halted: string[] = [];
          const already: string[] = [];
          for (const [id, b] of st.batches) {
            if (args.batch_id && args.batch_id !== id) continue;
            if (b.halted) already.push(id); else { b.halted = true; halted.push(id); }
          }
          return ok({ halted, already_halted: args.batch_id ? already : [], unknown: [] });
        }
        case 'outbound_events': {
          const after = Number(args.after_seq ?? 0);
          const limit = Math.min(Number(args.limit ?? 200), st.pageCap);
          const rest = st.events.filter((e) => Number(e.seq) > after);
          const page = rest.slice(0, limit);
          return ok({ events: page, next_seq: page.length ? page[page.length - 1]!.seq : after, has_more: rest.length > page.length });
        }
        case 'suppression_list': {
          const limit = Math.min(Number(args.limit ?? 500), st.pageCap);
          const keyOf = (r: Json): string => `${String(r.created_at).padStart(14, '0')}|${r.email ?? r.domain}`;
          const sorted = [...st.crmSuppressions].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
          const after = args.after ? `${String(args.after.created_at).padStart(14, '0')}|${args.after.email}` : '';
          const rest = sorted.filter((r) => keyOf(r) > after);
          const page = rest.slice(0, limit);
          const last = page[page.length - 1];
          return ok({
            entries: page.map((r) => ({ scope: r.domain ? 'domain' : 'email', ...r, source_ref: r.source_ref ?? null })),
            has_more: rest.length > page.length, next: last ? { created_at: last.created_at, email: last.email ?? last.domain } : args.after ?? null,
          });
        }
        case 'suppression_add': {
          const entries = Array.isArray(args.entries) ? args.entries : [];
          let added = 0; let existing = 0;
          const rejected: Json[] = [];
          entries.forEach((e: Json, index: number) => {
            const k = String(e.email ?? e.domain ?? '').toLowerCase();
            if ((e.email && e.domain) || !k || (e.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k))) { rejected.push({ index, reason: 'give exactly one valid email or domain' }); return; }
            st.pushed.push(e);
            if (st.crmSuppressions.some((r) => (r.email ?? r.domain) === k)) { existing += 1; return; }
            added += 1;
            // Stored as "solomon:<reason>", and listed by suppression_list like any other row.
            st.crmSuppressions.push({ ...(e.email ? { email: k } : { domain: k }), reason: `solomon:${String(e.reason).toLowerCase()}`, created_at: Math.floor(o.now() / 1000), source_ref: e.source_ref ?? null });
          });
          return ok({ added, existing, rejected });
        }
        case 'verify_emails': {
          const emails: string[] = Array.isArray(args.emails) ? args.emails : [];
          const results = emails.map((email) => {
            const r = st.verify?.(email);
            if (r instanceof Error) throw r;
            return r ?? { email, verdict: 'unverified', stage: 'none', provider: null, reason: 'no provider key', checked_at: null, billed: false };
          });
          return ok({ results });
        }
        case 'set_daemon': return ok({ ok: false, refused: 'the solomon-outbound lane is armed only from the CRM admin' });
        default: return { ok: false, error: `unknown tool ${tool}` };
      }
    },
  };
  return { st, caller };
}

/** A reply event names a CRM reply row (campaign_replies): the projector writes event_id reply:<id>, detail.reply_id. */
function addReplyFromEvent(st: FakeCrmState, e: Json): void {
  if (e.kind !== 'reply') return;
  const id = String(e.detail?.reply_id ?? String(e.event_id ?? '').replace(/^reply:/, ''));
  if (!id || st.crmReplies.has(id)) return;
  st.crmReplies.set(id, { email: lower(e.email), from: String(e.detail?.from ?? e.email ?? ''), threadId: String(e.detail?.thread_id ?? `th-reply-${id}`) });
}

/** How many times a tool was called. */
export function callsOf(st: FakeCrmState, tool: string): number { return st.calls.filter((c) => c.tool === tool).length; }

/** Append a CRM feed event (the projector's output). A reply also becomes a CRM reply row a BOOKING_REPLY can name. */
export function feed(st: FakeCrmState, e: Json, at: string): Json {
  st.seq += 1;
  const row = { seq: st.seq, occurred_at: at, detail: {}, ...e };
  st.events.push(row);
  addReplyFromEvent(st, row);
  return row;
}
