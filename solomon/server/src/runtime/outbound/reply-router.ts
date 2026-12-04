// REPLY ROUTER — every inbound reply gets exactly one disposition and one pre-declared action.
//
// Classification is rule-based (no model) and reads the NEW text only: quoted lines, "On … wrote:" blocks
// and our own footer are stripped first, so our unsubscribe line quoted back in "sounds good, Tuesday?"
// never opts anyone out. A subject is read only for a bare opt-out word (a mailto List-Unsubscribe arrives
// as an empty body with the subject "unsubscribe"), and never when it is our own subject quoted back, which
// carries the business name. Precedence (first match wins):
//
//   ARF feedback report (Feedback-Type:)  COMPLAINT about the ORIGINAL recipient (Original-Rcpt-To:, else
//                                          the embedded To:), never about the provider mailbox that sent it
//   DSN from mailer-daemon/postmaster     5.x.x → BOUNCE_HARD (suppress); 4.x.x and 5.7.x policy blocks →
//                                          BOUNCE_TEMPORARY (recorded, never suppressed, not counted by the stop)
//   COMPLAINT → UNSUBSCRIBE (beats INTERESTED in the same message) → OUT_OF_OFFICE → NOT_NOW
//   → NOT_INTERESTED → INTERESTED → REFERRAL → QUESTION → NEEDS_OWNER (nothing matched: the owner reads it)
//
// Actions: unsubscribe, complaint and hard bounce suppress automatically, whatever the control state
// (stopping outbound never stops an opt-out). Only a PROVIDER feedback report counts toward the tenant
// stop: a complaint classified from typed text suppresses that one address and is recorded as
// REPLIED/COMPLAINT, but never trips the tenant (a rule can misread one human sentence; provider reports
// are what hurt sender reputation). A report whose recipient is missing, redacted ("redacted@…") or not an
// address we staged or sent to suppresses nothing and trips outbound instead (≥1 provider complaint stops
// sending; the owner reads the reason back to re-arm). INTERESTED
// becomes a BOOKING_REPLY draft in ob_drafts, and only with a real booking link; without one it goes to the
// owner (a link is never invented). Nothing here sends: a draft waits for the next batch and the owner's
// Send All. A reply appends REPLIED, a readable DSN appends BOUNCED and a feedback report COMPLAINED, each
// with its disposition. A delivery notice we cannot read appends nothing (it is not a reply and would
// inflate the reply rate); it goes to the owner and is written to the ledger.
import { getDb } from '../../storage/db.js';
import { sha256 } from '../../utils/hashing.js';
import { appendOutboundEvent, type ReplyDisposition } from './attribution-ledger.js';
import { tripOutbound } from './control.js';
import type { OutreachItem, SenderIdentity } from './outreach-batch.js';
import { ensureOutboundTables, headerSafe, outboundLedger, outboundNow, outboundTransaction, parseJson, requireTenant, str, type Row } from './store.js';
import { NOT_NOW_HOLD_DAYS, normalizeAddress, recordSuppression, type SuppressionReason } from './suppression.js';

export type { ReplyDisposition } from './attribution-ledger.js';

export interface InboundReply {
  replyId: string;
  from: string;
  subject: string;
  body: string;
  receivedAt: string;
  touchId: string | null;
  providerEventId: string;
  /** Slice 3: the CRM's reply id (campaign_replies.id). A booking reply drafted from it threads under it in the CRM lane. */
  threadRef?: string | null;
}

export type ReplyAction =
  | { kind: 'AUTO_SUPPRESSED'; reason: SuppressionReason }
  | { kind: 'RECORDED_NO_SUPPRESS' }
  | { kind: 'SNOOZED'; until: string }
  | { kind: 'CLOSED_NO_FOLLOW_UP' }
  | { kind: 'DRAFTED'; draftId: string }
  | { kind: 'OWNER_REVIEW'; note: string };

/** D5 hold for a "not now" reply: no follow-up or first touch is proposed before this. */
export const NOT_NOW_SNOOZE_DAYS = NOT_NOW_HOLD_DAYS;

// ── new text only ────────────────────────────────────────────────────────────────────────────────
/** Strips `>` quotes, the quoted-original block ("On … wrote:", "-----Original Message-----", Outlook
 *  headers) and our own footer block. What is left is what the person actually wrote.
 *  Only the exact footer BLOCK is ours (postal line immediately followed by the unsubscribe line): a lone
 *  "unsubscribe" the person typed is never stripped, however short the configured unsubscribe line is. */
export function newTextOnly(body: string, footer: SenderIdentity): string {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const t = lines[idx].trim();
    if (t.startsWith('>')) continue;
    if (/^On\b.*\bwrote:$/i.test(t)) break;
    if (/^On\b/i.test(t) && /\bwrote:$/i.test(String(lines[idx + 1] ?? '').trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(t) || /^_{8,}$/.test(t)) break;
    if (/^From:\s/i.test(t) && lines.slice(idx + 1, idx + 4).some((l) => /^(Sent|Date|To|Subject):\s/i.test(l.trim()))) break;
    kept.push(lines[idx]);
  }
  // The freeze writes the footer through headerSafe (control characters and newlines collapsed), so a
  // multi-line configured postal address is ONE line in what we sent. Compare the same way here.
  const postal = headerSafe(footer?.postalAddress);
  const unsub = headerSafe(footer?.unsubscribeLine);
  const name = headerSafe(footer?.fromName);
  const line = (k: number): string => headerSafe(kept[k]);
  // Slice 3: the footer's last line may carry the item's unsubscribe link after the configured line.
  const isUnsubLine = (l: string): boolean => l === unsub || (l.startsWith(`${unsub} `) && /^https:\/\/\S+$/.test(l.slice(unsub.length + 1)));
  for (let k = kept.length - 1; k >= 1 && postal && unsub; k -= 1) {
    if (!isUnsubLine(line(k)) || line(k - 1) !== postal) continue;
    let start = k - 1;
    if (name && start >= 1 && line(start - 1) === name) start -= 1;
    if (start >= 1 && line(start - 1) === '--') start -= 1;
    kept.splice(start, k - start + 1);
    k = start;
  }
  return kept.join('\n').trim();
}

// ── classification ───────────────────────────────────────────────────────────────────────────────
// Every rule below can permanently suppress an address, so each is written for the sentence a person
// types when they mean it, and the false positives seen in review are named next to it.
//
// COMPLAINT from typed text: only explicit forms. A typed complaint suppresses that one address and is
// recorded as REPLIED/COMPLAINT, but it never counts toward the tenant stop (a regex can misread one human
// sentence; only a provider ARF report trips the tenant). Not complaints: "your email went to spam",
// "almost deleted this as spam", "thought this was spam", "Not spam!", "Gmail flagged you as spam",
// "we sell Spam musubi", "in my spam folder", "I'll report this to my manager".
/** The whole message is the complaint: "Spam.", "SPAM!!", "Reported as spam." */
const BARE_SPAM = /^\W*(?:(?:reported|marked|flagged)\s+(?:as\s+)?)?spam\W*$/i;
/** "this is spam", "your email is spam", "that's spam": not negated nearby, not a folder or filter. */
const IS_SPAM = /(?<!(?:\bnot\b|\bnever\b|\bno\b|n't\b)[^.!?\n]{0,25})\b(?:this|that|it|your (?:e-?mail|message))(?: is|'s) spam\b(?!\s*(?:folder|filter|box|bin|trap))/i;
/** "I reported you", "we've marked this as spam", "reporting this to the FTC". The reporter is the
 *  writer (i/we), never a mail provider ("Gmail flagged you as spam" is the provider's filter). */
const REPORTED_SPAM = /(?<!(?:\bnot\b|\bnever\b|n't\b)[^.!?\n]{0,15})(?:\b(?:i|we)(?:'ve| have)? (?:reported|marked|flagged) (?:this|you|it|your (?:e-?mail|message)) as spam\b|\breported you\b|\breport(?:ed|ing)? (?:you|this|it) (?:as|for) spam\b|\breport(?:ed|ing)? (?:you|this|it) to (?:the )?(?:ftc|authorities|abuse)\b)/i;
const SPAMMING = /\b(?:stop spamming|spamming (?:me|us))\b/i;

// UNSUBSCRIBE: an opt-out from OUR email. Not opt-outs: "don't send me the proposal until Friday", "don't
// send any paperwork yet", "we just unsubscribed from Yelp ads", "I'll take it from the email you sent",
// "can you remove the contact for Bob?", "stop sending me texts", "quit mailing us flyers".
const UNSUBSCRIBE = new RegExp([
  // "unsubscribe me", "I have unsubscribed", "unsubscribed from your list" — but not "… from Yelp ads".
  String.raw`\bunsubscrib\w*\b(?!\s+from\s+(?!(?:you|your|this|these|that|it|them|us|all)\b))`,
  String.raw`\bno longer (?:wish|want) to (?:receive|hear)\b`,
  String.raw`\b(?:quit|stop) e-?mailing\b`,
  String.raw`\b(?:quit|stop) mailing\b(?!\s+(?:me\s+|us\s+)?(?:flyers?|letters?|postcards?|catalogs?|brochures?)\b)`,
  // don't-send needs an email object: "don't send me any more emails", "do not send us further messages".
  String.raw`\b(?:don't|dont|do not) send (?:me|us) (?:(?:any ?more|any|further|another|more) )?(?:e-?mails?|messages?)\b`,
  String.raw`\bremove (?:me|us)\b`,
  String.raw`\btake (?:me|us) off\b`,
  // a verb form ("opt out", "opt-out", "opt me out"), never a run-together name such as "OptOut Pest Control".
  String.raw`\bopt(?:[- ]| me | us )out\b`,
  String.raw`\bstop (?:emailing|e-mailing|contacting|messaging)\b`,
  String.raw`\bstop sending\b(?!\s+(?:me\s+|us\s+)?(?:texts?|sms|flyers?|letters?|postcards?|faxes|catalogs?|invoices?|samples?)\b)`,
  String.raw`\b(?:do not|don't|dont) (?:contact|email|e-mail)\b`,
  String.raw`\bno more e-?mails?\b`,
  String.raw`\bleave me alone\b`,
  String.raw`\bremove (?:my|our) (?:e-?mail )?(?:address|e-?mail|contact)\b`,
  String.raw`\bremove (?:this|that) (?:e-?mail )?address\b[^.\n]{0,20}\b(?:off|from) (?:your|the|this|all)\b[^.\n]{0,20}\b(?:list|lists|database|mailing)\b`,
  String.raw`\b(?:remove|take) (?:me|us|my|our)\b[^.\n]{0,30}\b(?:off|from) (?:your|the|this|all)\b[^.\n]{0,20}\b(?:list|lists|database|mailing|e-?mails?|sequence)\b`,
].join('|'), 'i');
/** A reply that is nothing but the word ("STOP", "Remove.", "unsubscribe!", "Please stop.") is an opt-out. */
const BARE_OPT_OUT = /^\W*(please\s+)?(stop|remove|unsubscribe|opt[- ]?out)(\s+please)?\W*$/i;
/** From a subject only the bare word counts, and only when the subject is not our own (see isOurSubject). */
const BARE_SUBJECT_OPT_OUT = /^\W*(unsubscribe|stop|remove|opt[- ]?out)\W*$/i;
const REPLY_PREFIX = /^\s*(?:(?:re|fwd?|fw|aw|sv|antw|wg)\s*:\s*)+/i;
/** The no-model composer's subject ("A question for {business}"). */
const OUR_SUBJECT_TEMPLATE = /^a question for\b/i;
/** "not really interested", "no longer interested": a negated interest is a decline, never a lead.
 *  Kept to a short list of fillers so "not sure if we'd be interested" stays out of it. */
const NEGATED_INTEREST = /\b((not|no longer|never)\s+(really\s+|at all\s+|that\s+|very\s+|too\s+|currently\s+|yet\s+)?interested|(wouldn'?t|would not|can'?t|cannot) say (we'?re|we are|i'?m|i am) interested)\b/i;
const OOO_SUBJECT = /^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office)\b/i;
const OOO = /\b(out of (the )?office|on (vacation|holiday|annual leave|leave|pto)|away from (the |my )?(office|desk)|limited access to (my )?e-?mail|auto(matic)?[- ]?reply|i('| a)m (away|out) (until|through|till))\b/i;
// Kept narrow on purpose: NOT_INTERESTED outranks INTERESTED, so "let's talk next month" and "why not
// now? let's do it" must not land here.
const NOT_NOW = /(?<!\bwhy\s)\b(not (right )?now|maybe later|not at (this|the) (time|moment)|bad timing|too busy (right now|at the moment))\b/i;
// "we're all set" declines, but "we're all set for Tuesday at 10" / "all set with the times" is a yes.
const NOT_INTERESTED = /\b(not interested|no thanks|no,? thank you|not a (good )?fit|not for us|we('| a)re (all )?set(?!\s+(?:for|with)\b)|we('| a)re not looking|already have (someone|a provider|a vendor|an agency)|(we'?ll|i'?ll|we will|i will) pass|pass on this)\b/i;
const DAY = String.raw`(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?`;
/** Scheduling language: "all set for Tuesday", "see you on Friday", "for Tuesday at 10". */
const SCHEDULING = new RegExp(String.raw`\b(?:all set|see you|booked|confirmed)\s+(?:for|on)\s+${DAY}\b|\b(?:for|on)\s+${DAY}\s+at\s+\d{1,2}(?::\d{2})?\b`, 'i');
const INTERESTED = /\b(interested|sounds (good|great|interesting)|let'?s (talk|chat|meet|connect|do it)|tell me more|(set|book|schedule) (up )?(a )?(call|time|meeting|chat|demo)|happy to (talk|chat|meet|connect)|(would )?love to (learn|hear|chat|talk|see)|what times? works?|when are you (free|available)|send (me|over) (more|some) (info|information|details)|count me in|yes,? please)\b/i;
const REFERRAL = /\b(not the right person|wrong person|the right person (is|would be|to)|best person (is|to)|you should (talk|speak|reach out) (to|with)|reach out to|talk to (my|our)|speak (to|with) (my|our)|looping in|cc'?(ing|d)|forward(ed|ing)? (this|your (email|note|message)) to|in charge of)\b/i;
const QUESTION = /\?|\b(how much|what does|what do you|how does|how do you|pricing|price|cost|can you|could you|do you)\b/i;

/**
 * True when a reply's subject is our own subject quoted back: the composer's template, or the subject of
 * the touch we actually sent. Such a subject carries the BUSINESS name ("OptOut Pest Control", "Take Us
 * Off-Road Tours", "Elder Abuse Report Line") and is never read for intent.
 */
export function isOurSubject(subject: string, sentSubject?: string | null): boolean {
  const fresh = headerSafe(subject).replace(REPLY_PREFIX, '').toLowerCase();
  if (OUR_SUBJECT_TEMPLATE.test(fresh)) return true;
  const sent = headerSafe(sentSubject).replace(REPLY_PREFIX, '').toLowerCase();
  return Boolean(sent) && (fresh === sent || fresh.includes(sent));
}

/** The bare address inside "Name <addr>", or the input when it already is one. */
export function extractAddress(from: string): string | null {
  const s = String(from ?? '');
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(s);
  const raw = angle ? angle[1] : (/[^\s<>"']+@[^\s<>"']+/.exec(s)?.[0] ?? null);
  return raw ? raw.trim().toLowerCase() : null;
}

function isDeliveryNotice(from: string): boolean {
  const addr = extractAddress(from) ?? '';
  return /^(mailer-daemon|postmaster)@/i.test(addr) || /\bmailer-daemon\b/i.test(String(from ?? ''));
}

/** An ARF feedback report (RFC 5965): a provider forwarding a recipient's "this is spam". */
function feedbackType(r: InboundReply): string | null {
  const m = /^Feedback-Type:\s*([\w-]+)/im.exec(String(r.body ?? ''));
  return m ? m[1].toLowerCase() : null;
}

/**
 * The person who complained: Original-Rcpt-To:, else the To: of the original message embedded after the
 * report fields. Never the report's sender (the provider's feedback-loop mailbox). Null when the provider
 * redacted it.
 */
function feedbackComplainer(r: InboundReply): string | null {
  const body = String(r.body ?? '');
  const rcpt = /^Original-Rcpt-To:\s*<?([^\s<>;]+@[^\s<>;]+)>?/im.exec(body);
  if (rcpt) return normalizeAddress(rcpt[1]);
  const after = body.slice(Math.max(0, body.search(/^Feedback-Type:/im)));
  const to = /^To:\s*(.+)$/im.exec(after);
  return to ? normalizeAddress(extractAddress(to[1])) : null;
}

/**
 * The DSN's status: the machine-readable Status: field first, then an enhanced code in the text, but only
 * one that follows a 3-digit SMTP reply code ("550 5.1.1"), so an IP such as "[mx. 5.9.120.44: timed out]"
 * is never read as a status.
 */
function dsnDisposition(text: string): { disposition: ReplyDisposition; matched: string | null } {
  const codes: string[] = [];
  for (const m of text.matchAll(/^Status:\s*([245]\.\d{1,3}\.\d{1,3})\b(?!\.\d)/gim)) codes.push(m[1]);
  if (!codes.length) for (const m of text.matchAll(/\b[245]\d\d[ -]([245]\.\d{1,3}\.\d{1,3})\b(?!\.\d)/g)) codes.push(m[1]);
  const hard = codes.find((c) => c.startsWith('5.') && !c.startsWith('5.7.'));
  if (hard) return { disposition: 'BOUNCE_HARD', matched: hard };
  const temporary = codes.find((c) => c.startsWith('4.') || c.startsWith('5.7.'));
  if (temporary) return { disposition: 'BOUNCE_TEMPORARY', matched: temporary };
  // A notice we cannot read is not guessed at either way: the owner looks at it.
  return { disposition: 'NEEDS_OWNER', matched: 'delivery notice without a readable status code' };
}

/**
 * Pure. Rules only, new text only. The subject is read for a bare opt-out word only, and never when it is
 * our own subject quoted back (`sentSubject`: the subject of the touch we sent, when the caller knows it).
 */
export function classifyReply(r: InboundReply, footer: SenderIdentity, opts: { sentSubject?: string | null } = {}): { disposition: ReplyDisposition; matched: string | null } {
  const type = feedbackType(r);
  if (type) {
    // "not-spam" is a recipient rescuing our mail from the spam folder: the opposite of a complaint.
    return type === 'not-spam' ? { disposition: 'NEEDS_OWNER', matched: 'feedback report: not-spam' } : { disposition: 'COMPLAINT', matched: `feedback-type: ${type}` };
  }
  if (isDeliveryNotice(r.from)) return dsnDisposition(`${r.subject ?? ''}\n${r.body ?? ''}`);
  // Phones type curly apostrophes ("don’t email me"); the rules are written with straight ones.
  const text = newTextOnly(r.body, footer).replace(/[‘’ʼ]/g, "'");
  const subject = String(r.subject ?? '').replace(/[‘’ʼ]/g, "'");
  // Our own subject quoted back is never scanned; any other subject counts only as a bare opt-out word
  // (a mailto List-Unsubscribe arrives as an empty body with the subject "unsubscribe").
  const freshSubject = isOurSubject(subject, opts.sentSubject) ? '' : headerSafe(subject).replace(REPLY_PREFIX, '');
  const hit = (rx: RegExp, s: string = text): string | null => { const m = rx.exec(s); return m ? m[0].toLowerCase() : null; };
  let m: string | null;
  if ((m = hit(BARE_SPAM) ?? hit(IS_SPAM) ?? hit(REPORTED_SPAM) ?? hit(SPAMMING))) return { disposition: 'COMPLAINT', matched: m };
  if ((m = hit(UNSUBSCRIBE) ?? hit(BARE_OPT_OUT) ?? (freshSubject ? hit(BARE_SUBJECT_OPT_OUT, freshSubject) : null))) return { disposition: 'UNSUBSCRIBE', matched: m };
  if ((m = hit(OOO_SUBJECT, subject) ?? hit(OOO))) return { disposition: 'OUT_OF_OFFICE', matched: m };
  if ((m = hit(NOT_NOW))) return { disposition: 'NOT_NOW', matched: m };
  if ((m = hit(NOT_INTERESTED) ?? hit(NEGATED_INTEREST))) return { disposition: 'NOT_INTERESTED', matched: m };
  if ((m = hit(INTERESTED) ?? hit(SCHEDULING))) return { disposition: 'INTERESTED', matched: m };
  if ((m = hit(REFERRAL))) return { disposition: 'REFERRAL', matched: m };
  if ((m = hit(QUESTION))) return { disposition: 'QUESTION', matched: m };
  return { disposition: 'NEEDS_OWNER', matched: null };
}

// ── routing ──────────────────────────────────────────────────────────────────────────────────────
/** The bounced recipient named by a DSN (Final-/Original-Recipient, or Postfix's "<addr>: … said:"). */
function dsnRecipient(r: InboundReply): string | null {
  const body = String(r.body ?? '');
  const field = /^(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/im.exec(body);
  if (field) return normalizeAddress(field[1]);
  const postfix = /^<([^\s<>]+@[^\s<>]+)>:\s/m.exec(body);
  return postfix ? normalizeAddress(postfix[1]) : null;
}

interface TouchRef { touchId: string; contactKey: string | null; address: string | null; segmentId: string | null; campaignId: string | null }

/** The touch a reply answers: the one it names, else the latest send to that address, else the latest
 *  staged touch (a complaint about mail we cannot see as sent still lands on its touch). */
function resolveTouch(tenantId: string, touchId: string | null, address: string | null): TouchRef | null {
  ensureOutboundTables();
  const db = getDb();
  let id = String(touchId ?? '').trim() || null;
  if (!id && address) {
    for (const kind of ['SENT', 'STAGED']) {
      const row = db.prepare('SELECT touch_id FROM ob_events WHERE tenant_id = ? AND kind = ? AND address = ? AND touch_id IS NOT NULL ORDER BY occurred_at DESC, rowid DESC LIMIT 1').get(tenantId, kind, address) as Row | undefined;
      id = str(row?.touch_id);
      if (id) break;
    }
  }
  if (!id) return null;
  const staged = db.prepare("SELECT contact_key, address, segment_id, campaign_id FROM ob_events WHERE tenant_id = ? AND touch_id = ? AND kind = 'STAGED' ORDER BY created_at ASC, rowid ASC LIMIT 1").get(tenantId, id) as Row | undefined;
  return { touchId: id, contactKey: str(staged?.contact_key), address: str(staged?.address), segmentId: str(staged?.segment_id), campaignId: str(staged?.campaign_id) };
}

/** The subject of the touch we sent, read from the frozen batch that staged it (null when unknown). */
function sentSubjectOf(tenantId: string, touchId: string | null | undefined): string | null {
  if (!touchId) return null;
  const db = getDb();
  const staged = db.prepare("SELECT batch_id FROM ob_events WHERE tenant_id = ? AND touch_id = ? AND kind = 'STAGED' AND batch_id IS NOT NULL ORDER BY created_at ASC, rowid ASC LIMIT 1").get(tenantId, touchId) as Row | undefined;
  if (!staged) return null;
  const batch = db.prepare('SELECT batch_json FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get(tenantId, String(staged.batch_id)) as Row | undefined;
  const items = parseJson<{ items?: Array<{ itemId?: unknown; subject?: unknown }> }>(batch?.batch_json, {}).items ?? [];
  const item = items.find((it) => String(it.itemId) === touchId);
  return item ? String(item.subject ?? '') : null;
}

/** A placeholder some providers put in place of the real recipient ("redacted@aol.example"). */
const REDACTED_LOCAL = /^(?:redacted|unknown|anonymous|anon|hidden|removed|undisclosed|null|none|x{3,}|\*+)$/i;
function looksRedacted(address: string): boolean { return REDACTED_LOCAL.test(address.slice(0, address.lastIndexOf('@'))); }

function hasTouchFor(tenantId: string, address: string): boolean {
  return Boolean(getDb().prepare("SELECT 1 FROM ob_events WHERE tenant_id = ? AND kind IN ('SENT', 'STAGED') AND address = ? LIMIT 1").get(tenantId, address));
}

function bookingReplyBody(bookingLink: string): string {
  return [
    'Hi,',
    '',
    `Glad to hear it. You can pick a time that works for you here: ${bookingLink}`,
    '',
    'If none of those times suit you, reply with one that does and I will make it work.',
  ].join('\n');
}

export function routeReply(tenantId: string, r: InboundReply, deps: { bookingLink: string | null; senderIdentity: SenderIdentity; now?: string; source?: 'crm' | 'gmail' }): { disposition: ReplyDisposition; action: ReplyAction } {
  requireTenant(tenantId);
  if (!String(r?.providerEventId ?? '').trim()) throw new Error('REPLY_NEEDS_PROVIDER_EVENT_ID');
  const source = deps.source ?? 'gmail';
  const now = deps.now ?? outboundNow();
  const receivedMs = Date.parse(String(r.receivedAt ?? ''));
  const occurredAt = Number.isFinite(receivedMs) ? new Date(receivedMs).toISOString() : now;
  const isReport = feedbackType(r) !== null;
  const isDsn = !isReport && isDeliveryNotice(r.from);
  const sender = normalizeAddress(extractAddress(r.from));
  // Who this message is about: the complainer for a feedback report (never the provider mailbox that
  // forwarded it), the bounced recipient for a DSN, otherwise the person who wrote.
  let touch: TouchRef | null;
  let about: string | null;
  if (isReport) {
    // A report's recipient counts only if it is real and ours: a placeholder ("redacted@…") or an address
    // we never staged or sent to is not suppressed. Such a report is UNMATCHED and trips the tenant below.
    const parsed = feedbackComplainer(r);
    const usable = parsed && !looksRedacted(parsed) ? parsed : null;
    touch = resolveTouch(tenantId, r.touchId, usable);
    about = touch?.address ?? (usable && hasTouchFor(tenantId, usable) ? usable : null);
  } else {
    const subjectAddress = isDsn ? dsnRecipient(r) : sender;
    touch = resolveTouch(tenantId, r.touchId, subjectAddress);
    about = subjectAddress ?? (isDsn ? touch?.address ?? null : null);
  }
  const { disposition, matched } = classifyReply(r, deps.senderIdentity, { sentSubject: sentSubjectOf(tenantId, touch?.touchId) });
  const evidenceRef = `reply:${r.replyId || r.providerEventId}`;

  const suppress = (reason: SuppressionReason): boolean => {
    // The touch's own address is added only for a person's reply (they may write from another inbox).
    const keys = [...new Set([about, isReport || isDsn ? null : touch?.address].filter((k): k is string => Boolean(k)))];
    for (const key of keys) recordSuppression({ tenantId, scope: 'address', key, reason, source: `reply-router:${source}`, evidenceRef });
    return keys.length > 0;
  };

  let action: ReplyAction;
  let tripUnmatchedComplaint = false;
  switch (disposition) {
    case 'BOUNCE_HARD':
      action = suppress('BOUNCE_HARD') ? { kind: 'AUTO_SUPPRESSED', reason: 'BOUNCE_HARD' } : { kind: 'OWNER_REVIEW', note: 'hard bounce, but the bounced recipient could not be read from the notice' };
      break;
    case 'COMPLAINT':
      if (suppress('COMPLAINT')) action = { kind: 'AUTO_SUPPRESSED', reason: 'COMPLAINT' };
      else if (isReport) {
        // A provider report nobody can be matched to still counts: one complaint stops sending (TRAILING_STOP).
        tripUnmatchedComplaint = true;
        action = { kind: 'OWNER_REVIEW', note: 'spam complaint report without a recipient we mailed: outbound tripped until you read the reason back' };
      } else {
        // Typed text never trips the tenant (a rule can misread one sentence): the owner reads it.
        action = { kind: 'OWNER_REVIEW', note: 'complaint from an unreadable sender address; suppress it by hand' };
      }
      break;
    case 'UNSUBSCRIBE':
      action = suppress('UNSUBSCRIBE') ? { kind: 'AUTO_SUPPRESSED', reason: 'UNSUBSCRIBE' } : { kind: 'OWNER_REVIEW', note: 'unsubscribe from an unreadable sender address; suppress it by hand' };
      break;
    case 'BOUNCE_TEMPORARY':
    case 'OUT_OF_OFFICE':
      action = { kind: 'RECORDED_NO_SUPPRESS' };
      break;
    case 'NOT_NOW':
      action = { kind: 'SNOOZED', until: new Date(Date.parse(now) + NOT_NOW_SNOOZE_DAYS * 86_400_000).toISOString() };
      break;
    case 'NOT_INTERESTED':
      action = { kind: 'CLOSED_NO_FOLLOW_UP' };
      break;
    case 'INTERESTED':
      if (!String(deps.bookingLink ?? '').trim()) action = { kind: 'OWNER_REVIEW', note: 'interested, but no booking link configured' };
      else if (!sender) action = { kind: 'OWNER_REVIEW', note: 'interested, but the sender address could not be read' };
      else action = { kind: 'DRAFTED', draftId: `obd_${sha256({ tenantId, source, providerEventId: r.providerEventId }).slice(0, 20)}` };
      break;
    case 'REFERRAL':
      action = { kind: 'OWNER_REVIEW', note: 'referral: the owner decides whether, and whom, to contact' };
      break;
    case 'QUESTION':
      action = { kind: 'OWNER_REVIEW', note: 'question: it needs the owner\'s answer' };
      break;
    default:
      action = { kind: 'OWNER_REVIEW', note: matched ? `needs the owner: ${matched}` : 'no rule matched; the owner reads it' };
  }

  if ((isDsn || isReport) && disposition === 'NEEDS_OWNER') {
    // An unreadable delivery notice (or a not-spam report) is not a reply: no REPLIED row, so it never
    // inflates the reply rate. The ledger keeps it for the owner.
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.reply.owner-review',
      detail: { providerEventId: r.providerEventId, source, notice: isDsn ? 'delivery-status' : 'feedback-report', matched, touchId: touch?.touchId ?? null }, status: 'OWNER_REVIEW' });
    return { disposition, action };
  }

  const kind = isReport ? 'COMPLAINED' : isDsn ? 'BOUNCED' : 'REPLIED';
  const appended = appendOutboundEvent({
    tenantId, kind, touchId: touch?.touchId ?? null, source, occurredAt, providerEventId: r.providerEventId, replyDisposition: disposition,
    ...(about ? { address: about } : {}), ...(touch?.contactKey ? { contactKey: touch.contactKey } : {}),
  });
  // Only a new provider event trips: re-routing the same report after the owner re-armed changes nothing.
  if (tripUnmatchedComplaint && !appended.duplicate) tripOutbound(tenantId, 'a spam complaint arrived that cannot be matched to a recipient');

  if (action.kind === 'DRAFTED' && sender) {
    const subject = String(r.subject ?? '').trim();
    const link = String(deps.bookingLink).trim();
    const item: OutreachItem = {
      itemId: action.draftId,
      kind: 'BOOKING_REPLY',
      segmentId: touch?.segmentId ?? 'unattributed',
      campaignId: touch?.campaignId ?? 'unattributed',
      contactKey: touch?.contactKey ?? `reply:${sender}`,
      to: sender,
      mailboxId: null,
      plannedAt: null,
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject || 'your reply'}`,
      body: bookingReplyBody(link),
      inReplyToTouchId: touch?.touchId ?? null,
      evidence: [`reply ${r.replyId} from ${sender} classified INTERESTED (matched "${matched ?? ''}")`, `booking link: ${link}`],
      receipt: { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null },
      // Slice 3: only a CRM reply can be answered in the CRM lane (its thread); a draft without one is not dispatchable.
      ...(String(r.threadRef ?? '').trim() ? { threadRef: headerSafe(r.threadRef) } : {}),
    };
    outboundTransaction('outbound.draft', () => {
      getDb().prepare(`INSERT INTO ob_drafts (tenant_id, draft_id, item_json, status, source_reply_id, created_at) VALUES (?, ?, ?, 'PENDING', ?, ?)
        ON CONFLICT(tenant_id, draft_id) DO NOTHING`).run(tenantId, item.itemId, JSON.stringify(item), r.replyId || null, now);
    });
  }
  return { disposition, action };
}

/** Reply drafts waiting for a batch, oldest first. */
export function listPendingReplyDrafts(tenantId: string): OutreachItem[] {
  requireTenant(tenantId);
  ensureOutboundTables();
  const rows = getDb().prepare("SELECT item_json FROM ob_drafts WHERE tenant_id = ? AND status = 'PENDING' ORDER BY created_at ASC, rowid ASC").all(tenantId) as Row[];
  const out: OutreachItem[] = [];
  for (const row of rows) {
    try { out.push(JSON.parse(String(row.item_json)) as OutreachItem); } catch { /* an unreadable draft is never sent */ }
  }
  return out;
}
