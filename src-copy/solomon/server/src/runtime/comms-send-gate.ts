// COMMS SEND GATE — the one rule the vocal reply loop is not allowed to break.
//
// The operator's locked doctrine is a read → ask → format → confirm → send loop
// in which Solomon NEVER puts a message on the wire without an explicit, current
// operator approval. Sending is irreversible: a sent email cannot be unsent, a
// sent SMS cannot be recalled, and "sorry, ignore that" is not an undo. So the
// send path is gated exactly the way a destructive act is gated — on a deliberate,
// current confirmation, and it fails closed on every ambiguity.
//
// ── WHAT THIS MODULE IS, AND WHAT IT IS NOT ──────────────────────────────────
//
// This is the GATE and the state machine. It does NOT send anything. It holds no
// SMTP socket, no Gmail token, no SMS connector — those live behind an operator-
// approved transport wired separately, and that transport's obligation is to call
// assertSendAllowed() and refuse to move a byte if it throws. A gate that the
// transport can forget to consult is not a gate; it is a suggestion. So the check
// is a pure, single-use assertion the transport MUST pass through, and the reason
// it throws is always something a caller can act on.
//
// ── WHY A HASH, AND WHY IT IS OF THE EXACT TEXT ──────────────────────────────
//
// Consent given to a message is consent to THAT message. The approval carries a
// hash of the exact to + subject + body the operator was read back and said yes
// to. If the body is edited after confirmation — a word changed, a line added,
// the recipient swapped — the hash no longer matches and the approval is void, so
// a fresh confirmation is required. This is the same principle the retired-purge
// gate uses to bind consent to the exact file list: carrying a yes forward onto
// different content is how a confirmation becomes a rubber stamp.
//
// ── FAIL CLOSED ON EVERY AMBIGUITY ───────────────────────────────────────────
//
// Only an explicit affirmative confirms. An explicit negative cancels. Anything
// in between — a hedge, a half-answer, silence rendered as an empty transcript,
// "yes but change the date" — leaves the draft standing and sends nothing, because
// the microphone is open in a room and the cost of a wrong send is unbounded while
// the cost of asking again is a second sentence. An explicit "no" always wins over
// an affirmative in the same breath ("no, don't send it"), because on a send gate
// the safe reading of a mixed signal is: do not send.

import { createHash, randomBytes } from 'node:crypto';

/** How long a proposed draft stays confirmable before it goes stale. */
export const DRAFT_TTL_MS = 600_000; // 10 minutes
/** How long a confirmation stays "current" before the transport must re-ask. */
export const APPROVAL_TTL_MS = 600_000; // 10 minutes

/** A refusal the transport can surface verbatim. Never a bare "denied". */
export class CommsSendGateError extends Error {
  constructor(public readonly code: SendGateRefusalCode, message: string) {
    super(message);
    this.name = 'CommsSendGateError';
  }
}

export type SendGateRefusalCode =
  /** proposeReply was given an empty recipient or empty body. */
  | 'EMPTY_FIELD'
  /** assertSendAllowed was called with no approval id, or one that is not live. */
  | 'NO_LIVE_APPROVAL'
  /** The approval existed but its currency window elapsed. */
  | 'APPROVAL_EXPIRED'
  /** The text being sent is not the text that was confirmed. Re-confirm. */
  | 'BODY_CHANGED'
  /** The send names a different conversation than the one that was confirmed. */
  | 'CONVERSATION_MISMATCH';

export interface ReplyDraft {
  conversationId: string;
  to: string;
  /** May be empty — SMS has no subject. Only `to` and `body` are mandatory. */
  subject?: string;
  body: string;
  /** Message id this is a reply to, carried through for threading. */
  inReplyTo?: string;
}

export interface ProposeResult {
  status: 'PROPOSED';
  to: string;
  subject: string;
  /** A short, safe-to-log excerpt of the body for the confirmation surface. */
  preview: string;
  /** The read-back sentence for TTS — what the operator hears before deciding. */
  spoken: string;
}

export type ResolveResult =
  | { status: 'CONFIRMED'; to: string; subject: string; body: string; approvalId: string; bodyHash: string }
  | { status: 'CANCELLED' }
  | { status: 'EXPIRED' }
  | { status: 'NONE' };

export interface SendAuthorization {
  to: string;
  subject: string;
  body: string;
  approvalId: string;
  conversationId: string;
}

interface PendingDraft {
  conversationId: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  bodyHash: string;
  expiresAt: number;
}

interface LiveApproval {
  approvalId: string;
  conversationId: string;
  to: string;
  subject: string;
  body: string;
  bodyHash: string;
  expiresAt: number;
}

/** One pending draft per conversation. A new proposal replaces the old one. */
const pending = new Map<string, PendingDraft>();
/** Confirmed-but-not-yet-sent approvals, keyed by their single-use id. */
const approvals = new Map<string, LiveApproval>();

/** A new independent task ends the old confirmation context; it grants no authority. */
export function cancelPendingReply(conversationId: string): void { pending.delete(conversationId); }

/**
 * Bind consent to the exact message. Fixed key order makes the hash stable and
 * unambiguous, so no crafted recipient or subject can collide with another body.
 */
export function hashMessage(to: string, subject: string, body: string): string {
  const canonical = JSON.stringify({
    to: normalizeAddr(to),
    subject: normalizeAddr(subject),
    body: String(body ?? ''),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** `to` and `subject` are compared trimmed; the body is hashed EXACTLY. */
function normalizeAddr(value: string): string {
  return String(value ?? '').trim();
}

/**
 * Ask for confirmation of a reply. Stores a pending draft keyed by conversation
 * (consumed once, 10-minute expiry) and returns what will be sent plus the
 * read-back to voice. Refuses an empty recipient or empty body — a message with
 * nobody to send it to, or nothing to say, is not a draft to confirm.
 */
export function proposeReply(draft: ReplyDraft, now: number = Date.now()): ProposeResult {
  const conversationId = normalizeAddr(draft?.conversationId);
  const to = normalizeAddr(draft?.to);
  const subject = normalizeAddr(draft?.subject ?? '');
  const body = String(draft?.body ?? '');

  if (!conversationId) {
    throw new CommsSendGateError('EMPTY_FIELD', 'A reply must name the conversation it belongs to.');
  }
  if (!to) {
    throw new CommsSendGateError('EMPTY_FIELD', 'A reply needs a recipient. I will not propose a message with an empty "to".');
  }
  if (!body.trim()) {
    throw new CommsSendGateError('EMPTY_FIELD', 'A reply needs a body. I will not propose an empty message for you to confirm.');
  }

  sweepExpired(now);

  const bodyHash = hashMessage(to, subject, body);
  pending.set(conversationId, { conversationId, to, subject, body, inReplyTo: draft.inReplyTo, bodyHash, expiresAt: now + DRAFT_TTL_MS });

  const preview = buildPreview(body);
  const spoken = subject
    ? `Ready to send to ${to}, subject "${subject}": ${preview} Say yes to send it, or no to cancel.`
    : `Ready to send to ${to}: ${preview} Say yes to send it, or no to cancel.`;

  return { status: 'PROPOSED', to, subject, preview, spoken };
}

/**
 * Resolve a spoken response into a decision.
 *
 *   CONFIRMED  an explicit affirmative — mints a single-use approval bound to the
 *              exact confirmed text and consumes the draft.
 *   CANCELLED  an explicit negative — drops the draft.
 *   EXPIRED    a draft existed but its 10-minute window elapsed.
 *   NONE       nothing pending, OR the response was neither a clean yes nor a
 *              clean no — the draft is LEFT STANDING and nothing is sent.
 */
export function resolveSendConfirmation(conversationId: string, transcript: string, now: number = Date.now()): ResolveResult {
  const key = normalizeAddr(conversationId);
  const draft = pending.get(key);
  if (!draft) return { status: 'NONE' };

  if (draft.expiresAt < now) {
    pending.delete(key);
    return { status: 'EXPIRED' };
  }

  const intent = classifyConfirmation(transcript);

  if (intent === 'NEGATIVE') {
    pending.delete(key);
    return { status: 'CANCELLED' };
  }

  // AMBIGUOUS is deliberately NOT a confirmation. Leave the draft standing so the
  // operator can answer again; sending on a hedge is the exact failure this gate
  // exists to prevent.
  if (intent !== 'AFFIRMATIVE') {
    return { status: 'NONE' };
  }

  pending.delete(key);
  const approvalId = randomBytes(12).toString('hex');
  approvals.set(approvalId, {
    approvalId,
    conversationId: draft.conversationId,
    to: draft.to,
    subject: draft.subject,
    body: draft.body,
    bodyHash: draft.bodyHash,
    expiresAt: now + APPROVAL_TTL_MS,
  });

  return { status: 'CONFIRMED', to: draft.to, subject: draft.subject, body: draft.body, approvalId, bodyHash: draft.bodyHash };
}

/**
 * The assertion the transport MUST pass before sending. THROWS unless there is a
 * live confirmed approval whose hash matches the EXACT to + subject + body being
 * sent. Consumes the approval on success, so an approval sends exactly one message
 * — a second attempt with the same id is refused.
 *
 * Because the hash is of the exact text, editing the body (or subject, or
 * recipient) after confirmation invalidates the approval and forces a re-confirm.
 */
export function assertSendAllowed(
  input: { conversationId?: string; to: string; subject?: string; body: string; approvalId: string },
  now: number = Date.now(),
): SendAuthorization {
  const approvalId = normalizeAddr(input?.approvalId);
  if (!approvalId) {
    throw new CommsSendGateError('NO_LIVE_APPROVAL', 'No approval id was presented. A message may only be sent after an explicit, current confirmation.');
  }

  // Look this approval up BEFORE sweeping, so an expired approval is reported as
  // expired ("re-confirm") rather than as never-existing — a distinction the
  // transport surfaces to the operator. Both still refuse the send.
  const approval = approvals.get(approvalId);
  if (!approval) {
    throw new CommsSendGateError('NO_LIVE_APPROVAL', 'No live confirmed approval for this send. Propose the reply and get an explicit confirmation first.');
  }
  if (approval.expiresAt < now) {
    approvals.delete(approvalId);
    throw new CommsSendGateError('APPROVAL_EXPIRED', 'That confirmation is no longer current. Read the message back and confirm it again before sending.');
  }

  const to = normalizeAddr(input?.to);
  const subject = normalizeAddr(input?.subject ?? '');
  const body = String(input?.body ?? '');
  if (!to || !body.trim()) {
    throw new CommsSendGateError('EMPTY_FIELD', 'A send needs a recipient and a body.');
  }

  const declaredConversation = normalizeAddr(input?.conversationId ?? '');
  if (declaredConversation && declaredConversation !== approval.conversationId) {
    throw new CommsSendGateError('CONVERSATION_MISMATCH', 'This approval was confirmed for a different conversation. It cannot authorise a send in another one.');
  }

  const hash = hashMessage(to, subject, body);
  if (hash !== approval.bodyHash) {
    throw new CommsSendGateError('BODY_CHANGED', 'The message changed after it was confirmed. Read the new text back and confirm it before sending.');
  }

  // SINGLE USE. Consumed on success so one confirmation authorises exactly one
  // send; a replayed approval id cannot send the same message twice.
  approvals.delete(approvalId);
  sweepExpired(now);

  return { to, subject, body, approvalId, conversationId: approval.conversationId };
}

type ConfirmationIntent = 'AFFIRMATIVE' | 'NEGATIVE' | 'AMBIGUOUS';

/** Explicit negatives. Checked first: a mixed signal on a send gate means DO NOT SEND. */
const NEGATIVE_CUES = [
  'no', 'nope', 'nah', 'cancel', 'stop', 'dont', 'do not', 'negative', 'abort',
  'scrap', 'discard', 'never mind', 'nevermind', 'forget it', 'not yet', 'hold off',
];
/** Hedges and edit-requests that must NOT be read as a yes. */
const AMBIGUITY_CUES = [
  'but', 'actually', 'change', 'edit', 'wait', 'hold on', 'hmm', 'maybe',
  'not sure', 'let me', 'instead', 'except', 'rather',
];
/** Explicit affirmatives. */
const AFFIRMATIVE_CUES = [
  'yes', 'yeah', 'yep', 'yup', 'sure', 'confirm', 'confirmed', 'send it', 'send',
  'go ahead', 'do it', 'approved', 'approve', 'sounds good', 'ship it', 'thats right',
  'correct', 'okay send', 'ok send', 'please send',
];

/**
 * Classify a spoken response. Fail-closed: a negative cue, or a hedge, prevents a
 * confirmation. Only a clean affirmative with no negative and no hedge confirms.
 */
export function classifyConfirmation(transcript: string): ConfirmationIntent {
  const text = String(transcript ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return 'AMBIGUOUS';

  const hasCue = (cue: string): boolean => {
    if (cue.includes(' ')) return text.includes(cue);
    return new RegExp(`(^|\\s)${cue}(\\s|$)`).test(text);
  };

  if (NEGATIVE_CUES.some(hasCue)) return 'NEGATIVE';
  if (AMBIGUITY_CUES.some(hasCue)) return 'AMBIGUOUS';
  if (AFFIRMATIVE_CUES.some(hasCue)) return 'AFFIRMATIVE';
  return 'AMBIGUOUS';
}

function buildPreview(body: string, limit = 160): string {
  const flat = String(body ?? '').replace(/\s+/g, ' ').trim();
  const excerpt = flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
  return `"${excerpt}".`;
}

/** Drop stale drafts and approvals as they are noticed, rather than on a timer. */
function sweepExpired(now: number): void {
  for (const [id, draft] of pending) {
    if (draft.expiresAt < now) pending.delete(id);
  }
  for (const [id, approval] of approvals) {
    if (approval.expiresAt < now) approvals.delete(id);
  }
}

/** Test seam — clears all pending drafts and live approvals. */
export function __resetSendGateForTests(): void {
  pending.clear();
  approvals.clear();
}
