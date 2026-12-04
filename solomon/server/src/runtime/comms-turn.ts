import { triageInbox, type InboxItem, type TriageContext, type KnownContact } from './comms-triage.js';
import { buildCrmKnownContacts, type KnownContactProvider } from './comms-crm-contacts.js';
import { createGmailInboxProvider } from './gmail-ingestion-adapter.js';
import { startMorningBriefing, readNextItem, draftReply, confirmReply, loopPhase, leaveReplyLoopForNewTask } from './comms-morning-loop.js';
import { explicitWorkRequest } from './explicit-work-request.js';
import type { SendAuthorization } from './comms-send-gate.js';
import type { ThreadingHint } from './gmail-send-transport.js';

// ── COMMS TURN GLUE ─────────────────────────────────────────────────────────────
// Decides what the comms lane does on a live turn and drives the morning loop across
// turns. It runs the loop; it does NOT send — a confirmed reply surfaces a single-use
// SendAuthorization the transport must pass back through the send-gate. Inbox items come
// from an INJECTABLE provider so this is testable now and the real Gmail connector plugs
// in later with no change here. Nothing egresses from this module.

const COMMS_TRIGGER = /\b(good morning|morning briefing|triage (my )?(inbox|email|messages)|what'?s in my (inbox|email)|read my (email|inbox|messages)|any (new )?(messages|emails|mail)|catch me up on (my )?(email|inbox))\b/i;
// A loop control is the whole utterance; "tell them the next update is ready"
// is reply content, not permission to skip the selected message.
const READ_NEXT = /^(?:solomon[, ]+)?(?:please\s+)?(?:next(?:\s+(?:one|item|message|email))?|read\s+(?:the\s+)?next(?:\s+(?:one|item|message|email))?|what['’]?s\s+next|move\s+on|skip(?:\s+(?:it|this|that)(?:\s+(?:one|item|message|email))?)?|go\s+on)(?:\s+please)?[.!?]*$/i;
const REPLY_LEADIN = /^(?:tell (?:them|him|her|,?\s*)|say(?:\s+that)?|let (?:them|him|her) know(?:\s+that)?|reply(?:\s+that|\s+with)?|respond(?:\s+that|\s+with)?|write(?:\s+back)?(?:\s+that)?)[\s:,-]+/i;

/** What the operator's connected inbox yields. `connected:false` = no mailbox wired yet. */
export type InboxProvider = (tenantId: string) => Promise<{ connected: boolean; items: InboxItem[] }>;

export interface CommsTurnPlan {
  handled: boolean;                 // did the comms lane claim this turn?
  spoken: string | null;
  phase?: string;
  dispatch?: SendAuthorization | null; // present ONLY when a reply was just confirmed
  threading?: ThreadingHint | null;    // rides with the dispatch; routing only, not consent
}

/** Split a dictated reply utterance into points (after stripping "tell them / say that …"). */
export function replyPointsFromUtterance(transcript: string): string[] {
  const cleaned = String(transcript ?? '').trim().replace(REPLY_LEADIN, '');
  return cleaned
    .split(/(?:[.!?]+|,|;|\band\b|\bthen\b|\balso\b)/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);
}

/** Resolve the triage context, folding the operator's CRM contacts in as known-contact
 *  weight. An explicit triageContext.knownContacts wins (tests); otherwise the CRM provider
 *  supplies them; a provider failure degrades to no CRM weighting, never a thrown turn. */
async function resolveTriageContext(input: { tenantId: string; triageContext?: TriageContext; contactProvider?: KnownContactProvider }): Promise<TriageContext> {
  const base = input.triageContext ?? {};
  if (Array.isArray(base.knownContacts) && base.knownContacts.length > 0) return base;
  if (!input.contactProvider) return base;
  const knownContacts = await Promise.resolve(input.contactProvider(input.tenantId)).catch(() => [] as KnownContact[]);
  return { ...base, knownContacts };
}

export async function planCommsTurn(input: {
  conversationId: string; transcript: string; tenantId: string;
  triageContext?: TriageContext; inboxProvider?: InboxProvider; contactProvider?: KnownContactProvider;
}): Promise<CommsTurnPlan> {
  const t = String(input.transcript ?? '').trim();
  if (explicitWorkRequest(t)) {
    leaveReplyLoopForNewTask(input.tenantId, input.conversationId);
    return { handled: false, spoken: null };
  }
  const phase = loopPhase(input.tenantId, input.conversationId);

  // 1. Mid-loop: Solomon asked "how do you want to reply?" — the utterance is the reply
  //    (or "next" to skip this one).
  if (phase === 'awaiting-intent') {
    if (READ_NEXT.test(t)) { const s = readNextItem(input.tenantId, input.conversationId); return { handled: true, spoken: s.spoken, phase: s.phase }; }
    const points = replyPointsFromUtterance(t);
    if (points.length === 0) return { handled: true, spoken: 'Tell me what to say and I will draft it.', phase };
    const s = draftReply(input.tenantId, input.conversationId, { points });
    return { handled: true, spoken: s.spoken, phase: s.phase };
  }

  // 2. Mid-loop: awaiting a yes/no on a drafted reply.
  if (phase === 'awaiting-confirm') {
    const s = confirmReply(input.tenantId, input.conversationId, t);
    if (!s.spoken) return { handled: true, spoken: 'Just say yes to send it, or no to cancel.', phase };
    return { handled: true, spoken: s.spoken, dispatch: s.dispatch ?? null, threading: s.threading ?? null, phase: s.phase };
  }

  // 3. Briefed already and the operator says "next" — read the next item.
  if (phase === 'briefed' && READ_NEXT.test(t)) { const s = readNextItem(input.tenantId, input.conversationId); return { handled: true, spoken: s.spoken, phase: s.phase }; }

  // 4. A fresh trigger: "good morning" / "triage my inbox".
  if (COMMS_TRIGGER.test(t)) {
    const inbox = input.inboxProvider ? await input.inboxProvider(input.tenantId).catch(() => ({ connected: false, items: [] as InboxItem[] })) : { connected: false, items: [] as InboxItem[] };
    if (!inbox.connected) return { handled: true, spoken: 'Your inbox is not connected yet — connect your email and I will give you the morning briefing.', phase: 'idle' };
    const triageContext = await resolveTriageContext(input);
    const s = startMorningBriefing(input.tenantId, input.conversationId, triageInbox(inbox.items, triageContext));
    return { handled: true, spoken: s.spoken, phase: s.phase };
  }

  return { handled: false, spoken: null };
}

/**
 * The production comms providers, resolved from the operator's own connected systems:
 *  - inbox  = the real Gmail INBOUND adapter. With no operator Gmail OAuth the token read
 *             throws (no network) and it yields { connected:false } — the honest "inbox not
 *             connected" the loop speaks. It NEVER sends, edits, deletes, or moves mail.
 *  - contacts = the operator's own CRM, mapped to triage weight (read-only, fail-soft to []).
 * This is the single place the route and tests share the live wiring; individual providers
 * remain overridable (deps/args) so tests never touch real Google or the real DB. Assembling
 * providers does NOT enable sending — nothing here is a send transport or a send gate.
 */
export function defaultCommsProviders(): { inboxProvider: InboxProvider; contactProvider: KnownContactProvider } {
  return {
    inboxProvider: createGmailInboxProvider(),
    contactProvider: (tenantId: string) => buildCrmKnownContacts(tenantId),
  };
}
