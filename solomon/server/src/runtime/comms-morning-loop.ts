import { type PrioritizedInbox, type TriagedItem, describeSender } from './comms-triage.js';
import { upsertWorkflow } from './workflow-registry.js';
import { composeMorningBriefing, type BriefingOptions } from './comms-briefing.js';
import { composeReply, type ReplyIntent, type ReplyTarget } from './comms-reply-composer.js';
import { proposeReply, resolveSendConfirmation, cancelPendingReply, type SendAuthorization } from './comms-send-gate.js';
import type { ThreadingHint } from './gmail-send-transport.js';

// ── MORNING COMMS LOOP ──────────────────────────────────────────────────────────
// Orchestrates the operator's locked read→ask→format→confirm→send loop across turns:
//   brief → pick the next item → read the relevant part + ask how to reply → draft it →
//   confirm → hand a single-use authorization to the transport.
// It sends NOTHING itself: a confirmed reply yields a SendAuthorization the transport must
// pass back through assertSendAllowed right before sending. No confirmation ⇒ no send, ever.

type Phase = 'idle' | 'briefed' | 'awaiting-intent' | 'awaiting-confirm';

interface LoopState {
  phase: Phase;
  inbox: PrioritizedInbox | null;
  handled: Set<string>;
  selected: TriagedItem | null;
  signOffName?: string;
  /** Wall-clock of the last touch, for idle eviction. Each entry also holds the prioritized inbox +
   *  message snippets (operator mail), so an unbounded map is both a memory leak and a data-retention issue. */
  lastTouched: number;
}

// ── TENANT NAMESPACING ───────────────────────────────────────────────────────
// conversationId is caller-controlled and predictable, so it is NOT a security
// boundary on its own: tenant A can pick an id tenant B also uses. ALL loop and
// send-gate state is therefore keyed by the AUTHENTICATED tenant, composed as
// `${tenantId}␟${conversationId}` (mirrors turn-feed's tenant namespacing). The
// U+241F unit separator can appear in neither a tenant id nor a conversation id,
// so the two fields can never collide across a boundary. This same composed key
// is handed to the send-gate as its conversationId, so pending drafts and
// approvals are tenant-scoped too — B can neither read nor confirm A's draft.
const NS = '␟';
function nsKey(tenantId: string, conversationId: string): string {
  return `${String(tenantId ?? '').trim()}${NS}${String(conversationId ?? '').trim()}`;
}

// Bounded to keep the process-wide map from growing for the server's lifetime: a client that supplies a
// fresh conversationId per briefing (or an authenticated caller cycling IDs) would otherwise accumulate an
// entry — each holding a prioritized inbox + message snippets — forever. Idle entries are evicted past a TTL
// and, as a hard backstop, the least-recently-used are dropped once the map exceeds the cap. Env-tunable.
const LOOP_MAX_ENTRIES = Number(process.env.SOLOMON_COMMS_LOOP_MAX) || 500;
const LOOP_IDLE_MS = Number(process.env.SOLOMON_COMMS_LOOP_IDLE_MS) || 60 * 60 * 1000; // 1h untouched → evicted

const loops = new Map<string, LoopState>();

function evictStaleLoops(now: number): void {
  // Idle TTL: free entries (and their retained mail snippets) that have gone quiet.
  for (const [k, v] of loops) {
    if (now - v.lastTouched > LOOP_IDLE_MS) loops.delete(k);
  }
  // Hard cap backstop: Map preserves insertion order and state() re-inserts on touch, so the front is the
  // least-recently-used — drop from there until under the cap.
  while (loops.size > LOOP_MAX_ENTRIES) {
    const oldest = loops.keys().next().value;
    if (oldest === undefined) break;
    loops.delete(oldest);
  }
}

function state(key: string): LoopState {
  const now = Date.now();
  let s = loops.get(key);
  if (s) {
    loops.delete(key); // LRU: re-insert so this key moves to the newest position
  } else {
    s = { phase: 'idle', inbox: null, handled: new Set(), selected: null, lastTouched: now };
  }
  s.lastTouched = now;
  loops.set(key, s);
  evictStaleLoops(now);
  return s;
}

export interface LoopStep {
  phase: Phase;
  spoken: string;
  item?: { id: string; from: string; subject: string } | null;
  /** Present ONLY when a reply was just confirmed: the single-use authorization for the transport. */
  dispatch?: SendAuthorization | null;
  /** Threads the confirmed reply into its conversation. Routing only — NOT part of consent. */
  threading?: ThreadingHint | null;
}

/** Derive the threading hint from the item being replied to. Undefined when there is nothing to thread. */
function threadingFor(item: TriagedItem | null): ThreadingHint | undefined {
  if (!item) return undefined;
  const hint: ThreadingHint = {};
  if (item.threadId) hint.threadId = item.threadId;
  if (item.messageIdHeader) hint.inReplyTo = item.messageIdHeader;
  if (item.references) hint.references = item.references;
  return hint.threadId || hint.inReplyTo ? hint : undefined;
}

/** Kick off the morning: brief the prioritized inbox and arm the loop. Scoped to the authenticated tenant. */
export function startMorningBriefing(tenantId: string, conversationId: string, prioritized: PrioritizedInbox, opts?: { briefing?: BriefingOptions; signOffName?: string }): LoopStep {
  const s = state(nsKey(tenantId, conversationId));
  s.inbox = prioritized; s.handled = new Set(); s.selected = null; s.phase = 'briefed'; s.signOffName = opts?.signOffName;
  try { upsertWorkflow({ tenantId, id: `comms:${conversationId}`, title: 'Handle my communications', kind: 'comms', status: 'waiting-on-you', spokenHandle: 'comms', sourceRef: { system: 'comms', id: conversationId } }); } catch { /* the album is additive */ }
  return { phase: 'briefed', spoken: composeMorningBriefing(prioritized, opts?.briefing) };
}

/** Read the next (or a named) unhandled item — the relevant part only — and ask how to reply. */
export function readNextItem(tenantId: string, conversationId: string, itemId?: string): LoopStep {
  const s = state(nsKey(tenantId, conversationId));
  if (!s.inbox) return { phase: s.phase, spoken: 'There is nothing briefed yet — ask me for your morning briefing first.', item: null };
  const remaining = s.inbox.items.filter((i) => !s.handled.has(i.id));
  const item = itemId ? remaining.find((i) => i.id === itemId) ?? null : remaining[0] ?? null;
  if (!item) { s.phase = 'briefed'; s.selected = null; return { phase: 'briefed', spoken: 'That is everything that needed you — nothing left in the queue.', item: null }; }
  s.selected = item; s.phase = 'awaiting-intent';
  const subject = item.subject?.trim() || '(no subject)';
  const snippet = item.snippet?.trim() ? ` ${item.snippet.trim()}` : '';
  return { phase: 'awaiting-intent', spoken: `From ${describeSender(item)}: ${subject}.${snippet} How do you want to reply?`, item: { id: item.id, from: item.from, subject } };
}

/** Format the operator's dictated points into a reply and PROPOSE it (read-back for confirmation). */
export function draftReply(tenantId: string, conversationId: string, intent: ReplyIntent): LoopStep {
  const key = nsKey(tenantId, conversationId);
  const s = state(key);
  if (s.phase !== 'awaiting-intent' || !s.selected) return { phase: s.phase, spoken: 'Pick a message to reply to first.' };
  const item = s.selected;
  const target: ReplyTarget = { toEmail: item.from, toName: item.fromName, subject: item.subject, inReplyTo: item.id };
  let composed;
  try { composed = composeReply(target, { ...intent, signOffName: intent.signOffName ?? s.signOffName }); }
  catch (e) { return { phase: 'awaiting-intent', spoken: `I can't draft that yet — ${(e as Error).message.split(':').slice(1).join(':').trim() || 'tell me what to say'}.` }; }
  // The send-gate is keyed by the conversationId we hand it — pass the tenant-scoped
  // key so a pending draft can only ever be confirmed under the same tenant.
  const proposed = proposeReply({ conversationId: key, to: composed.to, subject: composed.subject, body: composed.body, inReplyTo: composed.inReplyTo });
  s.phase = 'awaiting-confirm';
  return { phase: 'awaiting-confirm', spoken: proposed.spoken };
}

/** Resolve the confirmation. A "yes" yields a single-use SendAuthorization for the transport;
 *  a "no" cancels; nothing is ever sent by the loop itself. */
export function confirmReply(tenantId: string, conversationId: string, transcript: string): LoopStep {
  const key = nsKey(tenantId, conversationId);
  const s = state(key);
  const resolved = resolveSendConfirmation(key, transcript);
  if (resolved.status === 'CONFIRMED') {
    const selected = s.selected; // capture before clearing — threading is derived from it
    if (selected) s.handled.add(selected.id);
    s.selected = null; s.phase = 'briefed';
    const dispatch: SendAuthorization = { to: resolved.to, subject: resolved.subject, body: resolved.body, approvalId: resolved.approvalId, conversationId: key };
    return { phase: 'briefed', spoken: `Okay — that reply to ${resolved.to} is approved and queued to send. What is next?`, dispatch, threading: threadingFor(selected) };
  }
  if (resolved.status === 'CANCELLED') { s.phase = s.selected ? 'awaiting-intent' : 'briefed'; return { phase: s.phase, spoken: 'Okay — I will not send that. Want to redraft, or move on?' }; }
  if (resolved.status === 'EXPIRED') { s.phase = 'briefed'; return { phase: 'briefed', spoken: 'That draft timed out. Tell me the reply again when you are ready.' }; }
  return { phase: s.phase, spoken: '' }; // NONE — neither a yes nor a no; leave the draft standing
}

export function loopPhase(tenantId: string, conversationId: string): Phase { return state(nsKey(tenantId, conversationId)).phase; }
/** The selected message remains unhandled so it can be read and drafted again explicitly. */
export function leaveReplyLoopForNewTask(tenantId: string, conversationId: string): void {
  const key = nsKey(tenantId, conversationId);
  const loop = loops.get(key);
  if (!loop || !['awaiting-intent', 'awaiting-confirm'].includes(loop.phase)) return;
  cancelPendingReply(key);
  loop.selected = null;
  loop.phase = loop.inbox ? 'briefed' : 'idle';
}
export function __resetMorningLoopForTests(): void { loops.clear(); }
export function __loopStateCountForTests(): number { return loops.size; }
