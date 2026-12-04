// COMMS TRIAGE — a PURE, deterministic inbox-ranking engine. Given the day's raw
// inbox items (already fetched by a separate, gated ingestion lane — this module NEVER
// reaches out) it scores each message by how much it needs the operator, then returns a
// stably-ranked PrioritizedInbox. This is READ + PRIORITIZE only: it never sends, drafts,
// mutates, or calls a connector, and it NEVER fabricates a sender or a subject — every
// reason it gives points to text that is actually present on the item.
//
// The whole business (Orosolu restaurant enablement, merchant payments) runs
// through the operator's inbox, so "who is this from and does it matter to the business"
// is the core of the ranking: known-contact (CRM) weight, urgency wording, business
// wording, how fresh it is, and whether it is still unread.

/** One raw inbox item. Every field beyond id/from is optional — triage is fail-soft. */
export interface InboxItem {
  id: string;
  from: string;
  fromName?: string;
  subject?: string;
  snippet?: string;
  receivedAt?: string; // ISO 8601
  unread?: boolean;
  threadId?: string;
  hasAttachment?: boolean;
  // Opaque routing metadata for threading a reply (never shown to the operator, never
  // part of send-consent): the RFC 2822 Message-ID of this message and its References chain.
  messageIdHeader?: string;
  references?: string;
}

/** A contact Solomon already knows (from the CRM). `weight` is the caller's importance
 *  score for this contact — higher means "surface their mail sooner". */
export interface KnownContact {
  email: string;
  name?: string;
  weight: number;
}

export interface TriageContext {
  knownContacts?: KnownContact[];
  urgencyKeywords?: string[];
  businessKeywords?: string[];
  now?: string; // ISO 8601 — defaults to the process clock only as a last resort
}

export type Priority = 'high' | 'medium' | 'low';

export interface TriagedItem extends InboxItem {
  score: number;
  reasons: string[];
  priority: Priority;
}

export interface PrioritizedInbox {
  items: TriagedItem[];
  counts: { high: number; medium: number; low: number; total: number; unread: number };
}

// --- Signal defaults ---------------------------------------------------------------

/** Wording that means "a human is waiting on the operator". Lower-cased on compare. */
export const DEFAULT_URGENCY_KEYWORDS: readonly string[] = [
  'urgent', 'asap', 'overdue', 'deadline', 'invoice', 'payment',
  'past due', 'please reply', 'please respond', 'time sensitive',
  'final notice', 'action required', 'reminder',
];

/** Wording that means "this touches the operator's actual business". */
export const DEFAULT_BUSINESS_KEYWORDS: readonly string[] = [
  'menu', 'clover', 'payment', 'merchant', 'order', 'invoice',
  'chargeback', 'refund', 'listing', 'onboarding', 'terminal', 'payout',
];

// --- Scoring weights (kept as named constants so the ranking is auditable) ----------

const CRM_MAX = 100;          // a known contact contributes up to this many points
const URGENCY_PER_HIT = 12;   // each distinct urgency word
const URGENCY_CAP = 48;
const QUESTION_BONUS = 4;     // the message literally asks a question
const BUSINESS_PER_HIT = 8;   // each distinct business word
const BUSINESS_CAP = 32;
const UNREAD_BONUS = 6;
const ATTACHMENT_BONUS = 2;

const RECENCY_WITHIN_24H = 10;
const RECENCY_WITHIN_72H = 6;
const RECENCY_WITHIN_7D = 3;
const MS_24H = 24 * 60 * 60 * 1000;
const MS_72H = 3 * MS_24H;
const MS_7D = 7 * MS_24H;

const HIGH_THRESHOLD = 40;
const MEDIUM_THRESHOLD = 18;

// --- Helpers -----------------------------------------------------------------------

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function normalizeEmail(value: unknown): string {
  return safeString(value).trim().toLowerCase();
}

/** Parse an ISO timestamp fail-soft; returns null on anything unparseable. */
function parseTime(value: unknown): number | null {
  const raw = safeString(value).trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** The single lower-cased haystack we scan for wording — subject + snippet only. */
function searchText(item: InboxItem): string {
  return `${safeString(item.subject)} ${safeString(item.snippet)}`.toLowerCase();
}

/** A human, non-fabricated label for the sender: real name if we have one, else a plain
 *  "someone" — NEVER an invented name and NEVER the raw email spoken back. */
export function describeSender(item: InboxItem): string {
  const name = safeString(item.fromName).trim();
  if (name) return name;
  return 'someone';
}

interface ContactMatch { contact: KnownContact; }

/** Split a display name into comparable word tokens; drops punctuation and 1-char initials. */
function nameTokens(name: string): string[] {
  return safeString(name).toLowerCase().split(/[^a-z0-9]+/i).map((t) => t.trim()).filter((t) => t.length >= 2);
}

/**
 * Whole-token name overlap: every token of the shorter name must appear as a WHOLE token in
 * the longer one. Matches "Maria" ⟷ "Maria Lopez" and "Maria Lopez" ⟷ "Maria Lopez Jr", but
 * NOT a raw substring like "Al" inside "Michael Palmer". The old substring form let a
 * stranger's display name collide with a short CRM name and jump the operator's queue, since
 * a single known-contact match alone crosses the high-priority threshold.
 */
function namesOverlap(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.length === 0 || tb.length === 0) return false;
  const [shorter, longer] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const longerSet = new Set(longer);
  return shorter.every((token) => longerSet.has(token));
}

/** Match an item to a known contact by exact email, else by a real (whole-token) name overlap. */
function matchContact(item: InboxItem, contacts: KnownContact[]): ContactMatch | null {
  const fromEmail = normalizeEmail(item.from);
  const fromName = safeString(item.fromName).trim();

  // Email is the strongest, unambiguous key.
  if (fromEmail) {
    for (const contact of contacts) {
      if (normalizeEmail(contact.email) === fromEmail) return { contact };
    }
  }
  // Fall back to a whole-token name overlap, only when a name is present.
  if (fromName) {
    for (const contact of contacts) {
      const contactName = safeString(contact.name).trim();
      if (contactName && namesOverlap(fromName, contactName)) return { contact };
    }
  }
  return null;
}

function clampWeight(weight: unknown): number {
  const n = typeof weight === 'number' && Number.isFinite(weight) ? weight : 0;
  if (n < 0) return 0;
  if (n > CRM_MAX) return CRM_MAX;
  return Math.round(n);
}

interface Scored { score: number; reasons: string[]; }

function scoreItem(item: InboxItem, context: Required<Pick<TriageContext, 'knownContacts' | 'urgencyKeywords' | 'businessKeywords'>>, nowMs: number | null): Scored {
  let score = 0;
  const reasons: string[] = [];

  // 1) CRM relevance — is this someone we know matters?
  const match = matchContact(item, context.knownContacts);
  if (match) {
    const points = clampWeight(match.contact.weight);
    if (points > 0) {
      score += points;
      const label = safeString(match.contact.name).trim() || describeSender(item);
      reasons.push(`from a known contact (${label})`);
    }
  }

  const haystack = searchText(item);

  // 2) Urgency wording (deduped, capped).
  let urgencyPoints = 0;
  const urgencyHits: string[] = [];
  for (const keyword of context.urgencyKeywords) {
    const needle = keyword.trim().toLowerCase();
    if (needle && haystack.includes(needle) && !urgencyHits.includes(needle)) {
      urgencyHits.push(needle);
      urgencyPoints = Math.min(URGENCY_CAP, urgencyPoints + URGENCY_PER_HIT);
    }
  }
  if (urgencyPoints > 0) {
    score += urgencyPoints;
    reasons.push(`sounds urgent (${urgencyHits.join(', ')})`);
  }
  if (haystack.includes('?')) {
    score += QUESTION_BONUS;
    reasons.push('asks a question');
  }

  // 3) Business relevance (deduped, capped).
  let businessPoints = 0;
  const businessHits: string[] = [];
  for (const keyword of context.businessKeywords) {
    const needle = keyword.trim().toLowerCase();
    if (needle && haystack.includes(needle) && !businessHits.includes(needle)) {
      businessHits.push(needle);
      businessPoints = Math.min(BUSINESS_CAP, businessPoints + BUSINESS_PER_HIT);
    }
  }
  if (businessPoints > 0) {
    score += businessPoints;
    reasons.push(`about the business (${businessHits.join(', ')})`);
  }

  // 4) Recency.
  const itemMs = parseTime(item.receivedAt);
  if (nowMs != null && itemMs != null) {
    const age = nowMs - itemMs;
    if (age >= 0 && age <= MS_24H) { score += RECENCY_WITHIN_24H; reasons.push('just arrived'); }
    else if (age > MS_24H && age <= MS_72H) { score += RECENCY_WITHIN_72H; reasons.push('from the last few days'); }
    else if (age > MS_72H && age <= MS_7D) { score += RECENCY_WITHIN_7D; reasons.push('from this week'); }
  }

  // 5) Still unread / has an attachment.
  if (item.unread === true) { score += UNREAD_BONUS; reasons.push('unread'); }
  if (item.hasAttachment === true) { score += ATTACHMENT_BONUS; reasons.push('has an attachment'); }

  return { score, reasons };
}

function priorityFor(score: number): Priority {
  if (score >= HIGH_THRESHOLD) return 'high';
  if (score >= MEDIUM_THRESHOLD) return 'medium';
  return 'low';
}

/**
 * Rank an inbox. Pure and deterministic: same input → identical output, every run.
 * Ties break by receivedAt (newer first) then id (ascending), so ordering is total and
 * stable. Missing/oddly-typed fields never throw. Never invents a sender or subject.
 */
export function triageInbox(items: readonly InboxItem[], context: TriageContext = {}): PrioritizedInbox {
  const list = Array.isArray(items) ? items : [];
  const resolved = {
    knownContacts: Array.isArray(context.knownContacts) ? context.knownContacts : [],
    urgencyKeywords: Array.isArray(context.urgencyKeywords) && context.urgencyKeywords.length > 0
      ? context.urgencyKeywords
      : [...DEFAULT_URGENCY_KEYWORDS],
    businessKeywords: Array.isArray(context.businessKeywords) && context.businessKeywords.length > 0
      ? context.businessKeywords
      : [...DEFAULT_BUSINESS_KEYWORDS],
  };
  const nowMs = parseTime(context.now) ?? Date.now();

  const triaged: TriagedItem[] = list.map((item) => {
    const safeItem: InboxItem = {
      ...item,
      id: safeString(item?.id),
      from: safeString(item?.from),
    };
    const { score, reasons } = scoreItem(safeItem, resolved, nowMs);
    return { ...safeItem, score, reasons, priority: priorityFor(score) };
  });

  triaged.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const bt = parseTime(b.receivedAt);
    const at = parseTime(a.receivedAt);
    if (at != null && bt != null && bt !== at) return bt - at; // newer first
    if (at == null && bt != null) return 1;  // dated before undated
    if (at != null && bt == null) return -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; // stable, total tiebreak on id
  });

  const counts = { high: 0, medium: 0, low: 0, total: triaged.length, unread: 0 };
  for (const item of triaged) {
    counts[item.priority] += 1;
    if (item.unread === true) counts.unread += 1;
  }

  return { items: triaged, counts };
}
