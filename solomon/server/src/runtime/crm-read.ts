// CRM READ — "who are my most recent leads?" is answered FROM THE CRM, never from the web.
//
// Measured 2026-09-23 (sbench crm run): that question missed the CRM route (the route regex only
// knew the singular "lead", so "leads" fell to the research lane on the word "recent"), and was
// answered from a Sanskrit corpus passage plus unrelated web text. Even the singular form reached a
// CRM lane that could only WRITE — "Who is the customer? Give me a name and I will add them." The
// CRM had no read path at all, so a question about the operator's own records could not be
// answered from those records.
//
// This module is the read path: a narrow recogniser for a question ABOUT the operator's own
// records, and a formatter over whatever the tenant's CRM returns. Pure — the stores are injected
// by the caller — so the recogniser and the wording are provable without a database.

export type CrmReadSubject = 'leads' | 'customers';

export interface CrmReadRequest {
  subject: CrmReadSubject;
  /** How many rows to read out — "my last 3 leads" → 3, otherwise a short default. */
  limit: number;
}

const LEAD_NOUN = /\b(?:leads?|prospects?)\b/i;
const CUSTOMER_NOUN = /\b(?:customers?|clients?|contacts?)\b/i;
const RECORD_NOUN = /\b(?:leads?|prospects?|customers?|clients?|contacts?)\b/i;
/** The records are the operator's OWN — "what are leads in sales?" is a definition, not a read. */
const OWNED = /\b(?:my|our)\b[^?.!]*\b(?:leads?|prospects?|customers?|clients?|contacts?)\b|\b(?:recent|new|newest|latest|last)\s+(?:\d+\s+|few\s+)?(?:leads?|prospects?|customers?|clients?|contacts?)\b|\b(?:do|did)\s+(?:i|we)\s+have\b|\bhow\s+many\s+(?:leads?|prospects?|customers?|clients?|contacts?)\b|\b(?:leads?|prospects?|customers?|clients?|contacts?)\s+(?:are|is)\s+(?:new|recent|latest)\b/i;
/** A read question or request. */
const READ_CUE = /\b(?:who|what|which|how\s+many|any|show|list|pull\s+up|give\s+me|tell\s+me|read\s+(?:me|out)|get\s+me|see)\b/i;
/** Anything that would CHANGE a record or contact someone stays with the write/propose lanes. */
const WRITE_CUE = /\b(?:add|create|save|capture|update|edit|change|delete|remove|merge|import|follow[- ]?up\s+with|text|email|call|message|send|assign|mark)\b/i;

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

/** A question about the operator's own leads/customers that the CRM itself answers, or null. */
export function parseCrmReadRequest(text: string): CrmReadRequest | null {
  const q = String(text || '');
  if (!RECORD_NOUN.test(q) || !OWNED.test(q) || !READ_CUE.test(q) || WRITE_CUE.test(q)) return null;
  const subject: CrmReadSubject = LEAD_NOUN.test(q) || !CUSTOMER_NOUN.test(q) ? 'leads' : 'customers';
  const n = /\b(?:last|latest|recent|newest|top|first)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(q)?.[1]?.toLowerCase();
  // "my most recent lead" asks for ONE; the plural or a bare "my leads" gets a short list.
  const singular = /\b(?:most\s+recent|latest|newest|last)\s+(?:lead|prospect|customer|client|contact)\b(?!s)/i.test(q);
  const parsed = n ? (WORD_NUMBERS[n] ?? Number(n)) : singular ? 1 : DEFAULT_LIMIT;
  return { subject, limit: Math.min(Math.max(1, parsed || DEFAULT_LIMIT), MAX_LIMIT) };
}

export function isCrmReadRequest(text: string): boolean {
  return parseCrmReadRequest(text) !== null;
}

/** One record as the CRM holds it, normalised across the lead store and crm-core customers. */
export interface CrmReadRow {
  name: string;
  business?: string;
  location?: string;
  source?: string;
  createdAt: string;
}

const SOURCE_WORDS: Record<string, string> = { map: 'from the map', import: 'imported', inbound: 'inbound' };

function fmtDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'date unknown' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d);
}

function describe(row: CrmReadRow): string {
  const label = row.business && row.business !== row.name ? `${row.name} (${row.business})` : row.name;
  const bits = [row.location, row.source ? (SOURCE_WORDS[row.source] ?? `via ${row.source}`) : undefined, `added ${fmtDay(row.createdAt)}`].filter(Boolean);
  return `${label} — ${bits.join(', ')}`;
}

/**
 * The spoken answer for a read. Newest first by when the record was ADDED (a "recent lead" is one
 * that recently became a lead, not one whose row was last touched). Names the CRM it read from, so
 * the answer's provenance is its own evidence.
 */
export function formatCrmReadAnswer(req: CrmReadRequest, rows: CrmReadRow[], crmLabel: string): string {
  const noun = req.subject === 'leads' ? 'lead' : 'customer';
  if (rows.length === 0) return `Your ${crmLabel} has no ${noun}s yet.`;
  const newest = [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, req.limit);
  const head = newest.length === 1
    ? `Your most recent ${noun}, from ${crmLabel}:`
    : `Your ${newest.length} most recent ${noun}s, from ${crmLabel}${rows.length > newest.length ? ` (of ${rows.length})` : ''}:`;
  return `${head} ${newest.map((r, i) => `${i + 1}. ${describe(r)}`).join('; ')}.`;
}

// ── WHICH CRM ─────────────────────────────────────────────────────────────────────────────────────
// The CRM the operator NAMES is the only one answered from. "how many warm leads do I have in the Orosolu CRM"
// was answered with Ronin Inc CRM's newest leads at confidence 1 (sbench 2026-10-05): every CRM question went to
// the one bound CRM, so a second business's question came back with the first business's records.
//
// The name is the words right before "CRM" ("the Orosolu CRM", "Orosolu's CRM", "my Ronin Inc CRM"). Words that
// name no particular system ("my CRM", "the sales CRM", "our local CRM") are not a name — no list of CRMs is kept.
const GENERIC_CRM_WORDS = new Set([
  'a', 'an', 'the', 'my', 'our', 'your', 'his', 'her', 'their', 'this', 'that', 'in', 'from', 'on', 'of', 'to', 'at',
  'for', 'with', 'into', 'and', 'or', 'sales', 'local', 'main', 'own', 'whole', 'entire', 'new', 'old', 'current',
  'connected', 'shared', 'business', 'company', 'team', 'work', 'personal', 'client', 'clients', 'customer',
  'customers', 'lead', 'leads', 'real', 'estate', 'whats', 'what', 'is', 'check', 'open', 'show', 'me',
]);

/** The CRM the operator named, in their words ("Orosolu", "Ronin Inc"), or null for an unnamed "my CRM". */
export function namedCrm(text: string): string | null {
  const re = /((?:[\w&'’.-]+\s+){1,3})crm\b/gi;
  for (let m = re.exec(String(text || '')); m; m = re.exec(String(text || ''))) {
    const words = m[1].trim().split(/\s+/);
    const name: string[] = [];
    for (let i = words.length - 1; i >= 0; i -= 1) {
      const word = words[i].replace(/['’]s$/i, '').replace(/^[^\w]+|[^\w]+$/g, '');
      if (!word || GENERIC_CRM_WORDS.has(word.toLowerCase())) break;
      name.unshift(word);
    }
    if (name.length) return name.join(' ');
  }
  return null;
}

/** Does the named CRM refer to the bound one? Every word of the name must appear in the bound CRM's own label. */
export function crmNameMatches(named: string, boundLabel: string): boolean {
  const bound = boundLabel.toLowerCase();
  return named.toLowerCase().split(/\s+/).filter(Boolean).every((word) => bound.includes(word));
}

