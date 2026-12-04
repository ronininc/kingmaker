// CONTACT RESOLVER — turns a spoken/typed NAME ("Sarah", "Sarah Chen") into an addressable messaging
// handle (phone / email) for the Mac actuator, which requires a handle and fail-closes on a bare name.
//
// Because this feeds a COMMITTING send, it fails CLOSED on ambiguity: two DIFFERENT people who match the
// name → 'ambiguous: multiple_contacts' (the operator must pick), never a silent guess. Critically, two
// people are treated as the SAME person only on identity EVIDENCE (a shared contact id, or an overlapping
// handle) — never on name alone — so two distinct "Sarah Chen" with different numbers stay separate and
// trip the guard. Name matching is WHOLE-TOKEN (a query token must be a whole token of the contact name),
// enforced CENTRALLY so no source can sneak a substring/queue-jump match through ([[tss-comms-crm-triage]]).
// It is SOURCE-AGNOSTIC: macOS Contacts is built in; the CRM (crm-core customers) and any future source
// plug in as a ContactSource. Every handle it emits is validated through the SHARED handle-normalization
// module, so a resolved handle is one the Mac actuator accepts by construction. Read-only + governed.

import { canonicalHandle, handlesMatch, normHandle, serviceHintForKind, type HandleKind } from './handle-normalization.js';
import type { ExecRunner } from './mac-device-actuator.js';

export interface ContactHandle {
  kind: HandleKind;
  value: string;      // canonical (sendable) form
  raw: string;        // as stored, for display
  label: string | null; // 'mobile' | 'iphone' | 'work' | 'home' | ... (lowercased)
  serviceHint: 'imessage' | 'sms' | 'unknown';
}

export interface ContactCandidate {
  contactName: string;
  source: string;
  handles: ContactHandle[];
  /** A source-stable identity token (e.g. the macOS Contacts person id), when the source provides one. */
  contactId?: string;
}

export interface ContactSource {
  name: string;
  lookup(query: string): Promise<ContactCandidate[]>;
}

export type ContactResolution =
  | { status: 'passthrough'; handle: string; kind: HandleKind; serviceHint: ContactHandle['serviceHint']; reason: string }
  | { status: 'resolved'; contactName: string; handle: string; kind: HandleKind; label: string | null; serviceHint: ContactHandle['serviceHint']; source: string; alternates: ContactHandle[]; needsHandleConfirm: boolean; reason: string }
  | { status: 'ambiguous'; ambiguity: 'multiple_contacts' | 'multiple_handles'; contactName?: string; candidates: ContactCandidate[]; reason: string }
  | { status: 'not_found'; query: string; reason: string };

// ---- name matching (whole-token, anti-substring; diacritics folded in place, never fragmented) ----
function tokenize(s: string): string[] {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')             // DELETE combining marks in place (é→e), never split the base letter
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')   // punctuation → space
    .split(/\s+/)
    .filter(Boolean);
}
function nameMatchesWholeToken(query: string, name: string): boolean {
  const q = tokenize(query);
  const n = new Set(tokenize(name));
  return q.length > 0 && q.every((t) => n.has(t));
}

// ---- handle identity + ranking ----
/** Two handles are the SAME sendable endpoint: emails exact; phones equal, or a country-code-sized gap
 *  (≤3 leading digits) apart — stricter than the actuator's verify match so distinct numbers sharing a
 *  10-digit tail across country codes are NOT merged into one contact. */
function handlesLikelySame(a: string, b: string): boolean {
  if (!handlesMatch(a, b)) return false;
  const na = normHandle(a); const nb = normHandle(b);
  if (na.includes('@')) return true;
  return Math.abs(na.length - nb.length) <= 3;
}
/** EXACT sendable-endpoint equality for IDENTITY clustering: emails exact; phones exact canonical E.164
 *  (full digit string INCLUDING country code) — a shared 10-digit tail under DIFFERENT country codes is
 *  NOT the same person, and a number with no country code is not assumed equal to one that carries it.
 *  Stricter than handlesLikelySame (which is fine for within-contact de-dup / actuator verify) so
 *  cross-candidate clustering can never silently merge two different people and skip disambiguation. */
function handlesSameEndpoint(a: string, b: string): boolean {
  const na = normHandle(a); const nb = normHandle(b);
  return na.length > 0 && na === nb;
}
function handleRank(h: ContactHandle): number {
  const label = (h.label ?? '').toLowerCase();
  if (h.kind === 'phone') {
    if (/mobile|iphone|cell/.test(label)) return 0;
    if (/work|office/.test(label)) return 2;
    return 1; // home / main / other / unlabeled phone
  }
  return 3; // email is last for a "text"
}

/** Validate/canonicalize a candidate's handles, dropping any that aren't a real phone/email + de-duping. */
function normalizeHandles(handles: ContactHandle[]): ContactHandle[] {
  const out: ContactHandle[] = [];
  for (const h of handles) {
    const canon = canonicalHandle(h.raw || h.value);
    if (!canon) continue;
    const existing = out.find((k) => handlesLikelySame(k.value, canon.handle));
    if (existing) { if (!existing.label && h.label) existing.label = h.label.toLowerCase(); continue; }
    out.push({ kind: canon.kind, value: canon.handle, raw: h.raw || h.value, label: h.label ? h.label.toLowerCase() : null, serviceHint: serviceHintForKind(canon.kind) });
  }
  return out;
}

/** Two candidates are the SAME person ONLY on identity evidence: equal contact ids (when both present), or
 *  an overlapping handle. Same name with disjoint handles + differing/absent ids ⇒ DISTINCT people. */
function sameIdentity(a: ContactCandidate, b: ContactCandidate): boolean {
  // Equal contact ids ⇒ definitively the same person. Otherwise (ids DIFFER or are absent — e.g. the same
  // person from macOS Contacts AND the CRM carrying source-specific ids) fall through to EXACT
  // sendable-endpoint equality: a shared exact handle merges them, a country-code variant / shared
  // 10-digit tail does NOT. (Previously a plain id-inequality early-return both split a real cross-source
  // person AND — via fuzzy handle matching — risked merging two different people.)
  if (a.contactId && b.contactId && a.contactId === b.contactId) return true;
  return a.handles.some((ha) => b.handles.some((hb) => handlesSameEndpoint(ha.value, hb.value)));
}

/** Cluster candidates into distinct people by identity evidence (connected components), then merge each. */
function clusterByIdentity(cands: ContactCandidate[]): ContactCandidate[] {
  const parent = cands.map((_, i) => i);
  const find = (x: number): number => { let r = x; while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; } return r; };
  const union = (a: number, b: number) => { parent[find(a)] = find(b); };
  for (let i = 0; i < cands.length; i += 1) {
    for (let j = i + 1; j < cands.length; j += 1) {
      if (sameIdentity(cands[i], cands[j])) union(i, j);
    }
  }
  const groups = new Map<number, ContactCandidate[]>();
  cands.forEach((c, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(c); });
  return [...groups.values()].map((group) => ({
    contactName: group[0].contactName,
    source: [...new Set(group.map((g) => g.source))].join('+'),
    handles: normalizeHandles(group.flatMap((g) => g.handles)),
    contactId: group.find((g) => g.contactId)?.contactId,
  }));
}

/**
 * Resolve a name (or an already-explicit handle) to a sendable handle. Fail-closed on ambiguity.
 */
export async function resolveRecipient(query: string, sources: ContactSource[]): Promise<ContactResolution> {
  const q = String(query ?? '').trim();
  if (!q) return { status: 'not_found', query: q, reason: 'Empty query.' };

  // 1) The operator gave an explicit handle — use it directly, no lookup.
  const direct = canonicalHandle(q);
  if (direct) return { status: 'passthrough', handle: direct.handle, kind: direct.kind, serviceHint: serviceHintForKind(direct.kind), reason: 'The recipient is already a phone/email handle.' };

  // 2) Gather from every source. Promise.resolve wraps a SYNCHRONOUS throw into a rejection the catch swallows.
  const gathered = (await Promise.all(sources.map((s) => Promise.resolve().then(() => s.lookup(q)).catch(() => [] as ContactCandidate[])))).flat();

  // 3) Enforce whole-token name matching centrally + validate handles; drop names with no sendable handle.
  const matched = gathered
    .filter((c) => nameMatchesWholeToken(q, c.contactName))
    .map((c) => ({ ...c, handles: normalizeHandles(c.handles) }))
    .filter((c) => c.handles.length > 0);
  if (matched.length === 0) return { status: 'not_found', query: q, reason: `No contact with a sendable handle matched "${q}".` };

  // 4) Cluster into DISTINCT PEOPLE by identity evidence (NOT by name) — this is the fail-closed guard.
  const people = clusterByIdentity(matched);

  // 5) >1 distinct person → fail closed (must disambiguate the PERSON).
  if (people.length > 1) {
    return { status: 'ambiguous', ambiguity: 'multiple_contacts', candidates: people, reason: `"${q}" matches ${people.length} different contacts (${people.map((p) => p.contactName).join(', ')}) — pick one before I send.` };
  }

  // 6) One person — choose the handle.
  const person = people[0];
  const handles = person.handles.slice().sort((a, b) => handleRank(a) - handleRank(b));
  if (handles.length === 1) {
    const h = handles[0];
    return { status: 'resolved', contactName: person.contactName, handle: h.value, kind: h.kind, label: h.label, serviceHint: h.serviceHint, source: person.source, alternates: [], needsHandleConfirm: false, reason: `Resolved ${person.contactName} → ${h.value}${h.label ? ` (${h.label})` : ''}.` };
  }
  const topRank = handleRank(handles[0]);
  const tiedAtTop = handles.filter((h) => handleRank(h) === topRank);
  if (tiedAtTop.length > 1) {
    return { status: 'ambiguous', ambiguity: 'multiple_handles', contactName: person.contactName, candidates: [person], reason: `${person.contactName} has ${tiedAtTop.length} equally-preferred handles (${tiedAtTop.map((h) => h.value).join(', ')}) — pick which one.` };
  }
  const chosen = handles[0];
  return {
    status: 'resolved', contactName: person.contactName, handle: chosen.value, kind: chosen.kind, label: chosen.label, serviceHint: chosen.serviceHint,
    source: person.source, alternates: handles.slice(1), needsHandleConfirm: true,
    reason: `Resolved ${person.contactName} → ${chosen.value}${chosen.label ? ` (${chosen.label})` : ''}; they also have ${handles.length - 1} other handle(s) — confirm this is the right one.`,
  };
}

// ---- macOS Contacts source (osascript; name travels as ARGV — injection-safe) ----

/** Strip Apple's internal label wrapper: `_$!<Mobile>!$_` → `Mobile`. */
function cleanAppleLabel(label: string): string | null {
  const s = String(label ?? '').trim();
  if (!s || s === 'missing value') return null;
  const m = s.match(/^_\$!<(.+)>!\$_$/);
  return (m ? m[1] : s).trim() || null;
}

const FIELD_SEP = String.fromCharCode(31); // ASCII Unit Separator — cannot appear in a contact name/handle, unlike a tab

/** A ContactSource backed by the macOS Contacts app via osascript. Read-only; needs Contacts access (TCC).
 *  Contacts' `whose name contains` is a substring match, but the resolver re-applies whole-token matching,
 *  so an over-broad source result cannot produce a substring/queue-jump resolution. */
export function macContactsSource(runner: ExecRunner, opts: { timeoutMs?: number } = {}): ContactSource {
  return {
    name: 'macos-contacts',
    async lookup(query: string): Promise<ContactCandidate[]> {
      const r = await runner.run('osascript', [
        '-e', 'on run argv',
        '-e', 'set q to item 1 of argv',
        '-e', 'set sep to (character id 31)',
        '-e', 'set out to ""',
        '-e', 'tell application "Contacts"',
        '-e', 'repeat with p in (every person whose name contains q)',
        '-e', 'set ln to (id of p) & sep & (name of p)',
        '-e', 'repeat with ph in phones of p',
        '-e', 'set lb to (label of ph)', '-e', 'if lb is missing value then set lb to ""',
        '-e', 'set vv to (value of ph)', '-e', 'if vv is missing value then set vv to ""',
        '-e', 'set ln to ln & sep & "phone:" & lb & ":" & vv',
        '-e', 'end repeat',
        '-e', 'repeat with em in emails of p',
        '-e', 'set lb to (label of em)', '-e', 'if lb is missing value then set lb to ""',
        '-e', 'set vv to (value of em)', '-e', 'if vv is missing value then set vv to ""',
        '-e', 'set ln to ln & sep & "email:" & lb & ":" & vv',
        '-e', 'end repeat',
        '-e', 'set out to out & ln & linefeed',
        '-e', 'end repeat',
        '-e', 'end tell',
        '-e', 'return out',
        '-e', 'end run', '--', query,
      ], { timeoutMs: opts.timeoutMs ?? 15_000 });
      if (r.code !== 0) return [];
      return parseMacContacts(r.stdout);
    },
  };
}

/** Parse the unit-separator-delimited osascript output into candidates. Exported for deterministic testing.
 *  Record: `id ⟨US⟩ name ⟨US⟩ kind:label:value ⟨US⟩ …`. The value is taken after the LAST colon (phone/email
 *  values never contain ':'), so a custom label containing a colon parses correctly. */
export function parseMacContacts(stdout: string): ContactCandidate[] {
  const out: ContactCandidate[] = [];
  for (const line of String(stdout ?? '').replace(/\r/g, '').split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(FIELD_SEP);
    const contactId = (parts.shift() ?? '').trim() || undefined;
    const contactName = (parts.shift() ?? '').trim();
    if (!contactName) continue;
    const handles: ContactHandle[] = [];
    for (const field of parts) {
      const first = field.indexOf(':');
      const last = field.lastIndexOf(':');
      if (first === -1 || last === first) continue; // need kind:...:value (≥2 colons)
      const kind = field.slice(0, first);
      const label = field.slice(first + 1, last);
      const value = field.slice(last + 1).trim();
      if (kind !== 'phone' && kind !== 'email') continue;
      handles.push({ kind: kind as HandleKind, value, raw: value, label: cleanAppleLabel(label)?.toLowerCase() ?? null, serviceHint: serviceHintForKind(kind as HandleKind) });
    }
    out.push({ contactName, source: 'macos-contacts', handles, contactId });
  }
  return out;
}

// ---- CRM source (crm-core customers), decoupled via an injected name search ----

/** A ContactSource over the CRM's known customers. `search` is injected (a thin crm_customers name query),
 *  keeping this module decoupled from crm-core's storage. Rows carry a phone (and optionally email + id). */
export function crmContactsSource(
  search: (query: string) => Promise<Array<{ fullName: string; phone?: string; email?: string; id?: string }>> | Array<{ fullName: string; phone?: string; email?: string; id?: string }>,
): ContactSource {
  return {
    name: 'crm',
    async lookup(query: string): Promise<ContactCandidate[]> {
      const rows = await search(query);
      return (rows ?? []).map((row) => {
        const handles: ContactHandle[] = [];
        if (row.phone) handles.push({ kind: 'phone', value: row.phone, raw: row.phone, label: 'crm', serviceHint: 'unknown' });
        if (row.email) handles.push({ kind: 'email', value: row.email, raw: row.email, label: 'crm', serviceHint: 'imessage' });
        return { contactName: row.fullName, source: 'crm', handles, contactId: row.id ? `crm:${row.id}` : undefined };
      });
    },
  };
}
