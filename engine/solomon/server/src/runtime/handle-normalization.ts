// HANDLE NORMALIZATION — the ONE place a messaging handle (phone / email) is validated, canonicalized,
// and compared. Shared by the contact resolver (which PRODUCES handles) and the Mac actuator (which
// CONSUMES them), so the resolver can never hand the actuator a handle the actuator would reject — the
// two agree by construction.

export type HandleKind = 'phone' | 'email';
export interface CanonicalHandle { handle: string; kind: HandleKind }

const PHONE_RE = /^\+?[0-9]{4,15}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/** Reduce a handle for comparison: emails lowercased; phones to their digits only. */
export function normHandle(h: string): string {
  const s = String(h ?? '').trim().toLowerCase();
  return s.includes('@') ? s : s.replace(/[^\d]/g, '');
}

/** Match two handles: emails exact (lowercased); phones equal, or one a suffix of the other with ≥10
 *  significant digits (tolerates a missing country code without colliding on short numbers). */
export function handlesMatch(a: string, b: string): boolean {
  const na = normHandle(a); const nb = normHandle(b);
  if (!na || !nb) return false;
  if (na.includes('@') || nb.includes('@')) return na === nb;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  return short.length >= 10 && long.endsWith(short);
}

/** Validate + canonicalize a raw recipient into a sendable handle, or null if it is neither a phone nor
 *  an email. Phones become `+`?digits (punctuation stripped); emails become lowercased. */
export function canonicalHandle(recipient: string): CanonicalHandle | null {
  const raw = String(recipient ?? '').trim();
  if (!raw) return null;
  if (raw.includes('@')) { const email = raw.toLowerCase(); return EMAIL_RE.test(email) ? { handle: email, kind: 'email' } : null; }
  const compact = raw.replace(/[\s()\-.]/g, '');
  return PHONE_RE.test(compact) ? { handle: compact, kind: 'phone' } : null;
}

/** The service a handle can reach WITHOUT a live probe: an email is iMessage-only; a phone could be
 *  either, so it is honestly 'unknown' until chat.db / account state says otherwise. */
export function serviceHintForKind(kind: HandleKind): 'imessage' | 'sms' | 'unknown' {
  return kind === 'email' ? 'imessage' : 'unknown';
}
