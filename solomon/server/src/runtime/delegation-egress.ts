// DELEGATION EGRESS — the governed path that lets REAL business context reach a brain safely. The
// egress firewall fails closed on customer data over the external-llm lane, so a delegated business
// task would otherwise lose its context or be refused. This PSEUDONYMIZES: real names/emails/phones/
// handles become stable opaque tokens (PERSON_1, EMAIL_1…), so the business SHAPE survives, no raw PII
// leaves, and the brain's answer is rehydrated to real values only when it returns to the operator
// (the brain never saw them). Consent-gated: no consent → the task stays local. Conservative /
// fail-closed: it over-redacts rather than leak, and re-checks the result with scanForCustomerData.

import { scanForCustomerData } from './egress-firewall.js';
import { frontierEgressConsentStatus } from './frontier-egress-consent.js';

const EMAIL = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g;
const PHONE = /\b(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD = /\b(?:\d[ -]?){13,16}\b/g;
// A person/org name: 2-4 Capitalized words in a row (conservative). Not PII-regex-detectable, but
// pseudonymizing it keeps the operator's contacts out of the prompt. Applied AFTER the structured PII.
const NAME = /\b([A-Z][a-z]+(?:['’-][A-Z][a-z]+)?(?:\s+[A-Z][a-z]+(?:['’-][A-Za-z]+)?){1,3})\b/g;

interface Tokenizer { map: Record<string, string>; rev: Map<string, string>; counters: Record<string, number> }
function newTokenizer(): Tokenizer { return { map: {}, rev: new Map(), counters: {} }; }
function tokenFor(tk: Tokenizer, kind: string, raw: string): string {
  const key = `${kind}␟${raw}`;
  const existing = tk.rev.get(key);
  if (existing) return existing;
  tk.counters[kind] = (tk.counters[kind] ?? 0) + 1;
  const token = `${kind}_${tk.counters[kind]}`;
  tk.map[token] = raw;
  tk.rev.set(key, token);
  return token;
}

/** Replace PII + names with stable tokens. The SAME raw value → the SAME token within a call. Returns
 *  the tokened text + the map (token → real value) for rehydration. */
export function pseudonymize(text: string): { text: string; map: Record<string, string> } {
  const tk = newTokenizer();
  let out = String(text ?? '');
  out = out.replace(EMAIL, (m) => tokenFor(tk, 'EMAIL', m));
  out = out.replace(SSN, (m) => tokenFor(tk, 'SSN', m));
  out = out.replace(CARD, (m) => (/\d/.test(m) ? tokenFor(tk, 'CARD', m) : m));
  out = out.replace(PHONE, (m) => tokenFor(tk, 'PHONE', m));
  out = out.replace(NAME, (m) => tokenFor(tk, 'PERSON', m));
  return { text: out, map: tk.map };
}

/** Map tokens back to their real values — so the operator sees real names/emails in the brain's answer
 *  (the brain never did). Longest tokens first so PERSON_11 is not shadowed by PERSON_1. */
export function rehydrate(text: string, map: Record<string, string>): string {
  let out = String(text ?? '');
  for (const token of Object.keys(map).sort((a, b) => b.length - a.length)) {
    out = out.split(token).join(map[token]);
  }
  return out;
}

export interface BusinessContextResult {
  egressAllowed: boolean;
  context: string;             // pseudonymized context (empty when not allowed)
  map: Record<string, string>; // token → real value (empty when not allowed)
  reason: string;
  droppedLines: number;        // lines dropped because PII survived pseudonymization (fail-closed)
}

/** Prepare real business context for a brain: consent-gated + pseudonymized + re-scanned. When consent
 *  is granted, pseudonymize and VERIFY the result is clean (drop any line where PII survived); when not,
 *  refuse with an honest reason so the task stays local. The connectorId is the provider type. */
export function prepareBusinessContext(rawContext: string, opts: { tenantId: string; consentGranted?: boolean; connectorId?: string }): BusinessContextResult {
  const connectorId = opts.connectorId ?? 'anthropic';
  const consent = frontierEgressConsentStatus({ tenantId: opts.tenantId, connectorId });
  // Consent is granted when enforcement is off, OR the grant is approved, OR the caller explicitly
  // passed consentGranted (an operator opt-in this turn).
  const granted = !consent.enforced || consent.granted || opts.consentGranted === true;
  if (!granted) {
    return { egressAllowed: false, context: '', map: {}, reason: `external-llm egress not consented for "${connectorId}" (status: ${consent.status}). The task stays local, or approve the egress scope first.`, droppedLines: 0 };
  }
  const { text, map } = pseudonymize(rawContext);
  // Fail-closed backstop: if any PII survived (an unusual format the pseudonymizer missed), drop that
  // whole line rather than let it leave. The business shape degrades; nothing raw egresses.
  let dropped = 0;
  const cleanLines = text.split('\n').filter((line) => {
    if (scanForCustomerData(line).length === 0) return true;
    dropped += 1; return false;
  });
  const clean = cleanLines.join('\n');
  return {
    egressAllowed: true,
    context: clean,
    map,
    reason: dropped > 0 ? `pseudonymized; ${dropped} line(s) dropped where PII survived (fail-closed)` : 'pseudonymized and clean',
    droppedLines: dropped,
  };
}
