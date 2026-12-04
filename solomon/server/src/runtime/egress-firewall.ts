// ── Egress firewall ──────────────────────────────────────────────────────────
// Enforces Solomon's data-flow security model at the payload level (network-policy.ts
// already gates the URL/channel; this gates the CONTENT):
//
//   • The research/advice reach-out is INBOUND-ONLY. When Solomon reaches the internet
//     for truth (external LLM reasoning, web search), it PULLS information in and NEVER
//     pushes customer/operational data out.
//   • Customer data may ONLY egress through a verified+approved connector, and ONLY for
//     operating the business — never for advice/research.
//
// This module is the fail-closed BACKSTOP: even if a caller forgets to strip context,
// any customer/operational marker in a research-lane payload throws before it can leave.
// The PRIMARY defense is not building customer data into research payloads in the first
// place (external LLM adapters send sanitized, context-free prompts; customer-context
// reasoning stays on the local model).

import type { OutboundChannel } from './network-policy.js';
import { captureRailBlock } from './self-hardening-orchestrator.js';

// The reach-out-for-truth lane: data must not leave here. ('crm'/'rest'/'webhook' are the
// connector/enrichment lanes governed by the connector approval gate, not this one.)
const RESEARCH_ADVICE_CHANNELS: ReadonlySet<OutboundChannel> = new Set<OutboundChannel>(['external-llm', 'search', 'feature-watch']);

// Markers of customer/operational data that must never ride a research-lane payload.
// This is the fail-closed BACKSTOP — the PRIMARY defense is the whitelist at the prompt
// builders (only the sanitized question + framework leave; crmBlock AND structuredInputs
// are withheld). The backstop still catches the common PII shapes as defense-in-depth.
// Card detection is Luhn-validated so ISBNs / tracking numbers / market caps don't false-trip.
const CUSTOMER_DATA_MARKERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/customer\s*context|crm\s*context|enriched\s*context/i, 'CRM_CONTEXT_BLOCK'],
  [/customer\s*tier|customertier|risk\s*profile|riskprofile|lifetime\s*value|\bltv\b/i, 'CRM_FIELDS'],
  [/\b(annual\s*)?revenue\b\s*["']?\s*[:=]|"?revenue"?\s*:/i, 'REVENUE_FIELD'],
  [/\btenant[_-]?id\b|\buser[_-]?id\b|\bsubject[_-]?user[_-]?id\b|\baccount[_-]?(id|number|balance)\b/i, 'ID_OR_ACCOUNT_FIELD'],
  [/"?(customer|first|last|full)?[_ ]?name"?\s*:|"?address"?\s*:|"?email"?\s*:|"?phone"?\s*:|"?dob"?\s*:|"?ssn"?\s*:/i, 'PII_FIELD_KEY'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/, 'EMAIL'],
  // Real phone shapes only (3-3-4 grouping, optional +country/area) — a bare long digit
  // run (ISBN / tracking / market cap) has no such grouping and is left to CARD_LIKE(Luhn).
  [/\b(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/, 'PHONE_LIKE'],
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, 'IBAN_LIKE'],
  [/\b\d{3}-\d{2}-\d{4}\b/, 'SSN_LIKE'],
];

function serialize(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  try { return JSON.stringify(payload); } catch { return String(payload ?? ''); }
}

// Luhn check so only real payment-card numbers trip the card marker (ISBNs, tracking
// numbers, market caps and other long digit runs are NOT Luhn-valid and pass through).
function containsLuhnValidCard(text: string): boolean {
  for (const m of text.matchAll(/\b(?:\d[ -]?){13,16}\b/g)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 16) continue;
    let sum = 0, alt = false;
    for (let i = digits.length - 1; i >= 0; i -= 1) {
      let d = digits.charCodeAt(i) - 48;
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d; alt = !alt;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/** Return the customer-data marker labels found in a payload (empty if clean). */
export function scanForCustomerData(payload: unknown): string[] {
  const text = serialize(payload);
  const hits: string[] = [];
  for (const [re, label] of CUSTOMER_DATA_MARKERS) if (re.test(text) && !hits.includes(label)) hits.push(label);
  if (containsLuhnValidCard(text) && !hits.includes('CARD_LIKE')) hits.push('CARD_LIKE');
  return hits;
}

// ── Biometric shield ─────────────────────────────────────────────────────────
// A voiceprint / speaker-embedding is IRREVOCABLE biometric PII: unlike a password it
// cannot be rotated, so a SINGLE egress is a PERMANENT compromise. It is never business-
// ops data, so — unlike customer data, which may ride an approved connector — a biometric
// has NO permitted egress lane AT ALL, INCLUDING the connector lanes (crm/rest/webhook).
// assertNoBiometricEgress therefore fires on EVERY OutboundChannel, no exemptions.
// These markers name an UNMISTAKABLY biometric field: a voice/speaker/face PRINT or a
// speaker/voice/face EMBEDDING, or the literal term voiceprint/speaker-embedding. They are
// specific enough that they cannot fire on the bare English words "embedding" or "biometric"
// as they routinely appear in generated code and config (a variable named `embedding`, an
// `{ "biometric": true }` feature flag, a `.biometric {}` CSS rule) — which would falsely
// block a legitimate Drive upload. Detection of a real embedding under a GENERIC key
// (`{"embedding":[…]}`, `{"biometric":{vec:[…]}}`) is NOT lost by dropping the word-only
// markers: that is caught by SHAPE via containsRawEmbeddingVector (RAW_EMBEDDING_VECTOR),
// i.e. only when an actual long numeric vector is present, never on the word alone.
const BIOMETRIC_MARKERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/"?(?:voice|speaker|face)[_ ]?print"?\s*[:=]/i, 'BIOMETRIC_PRINT_KEY'],
  [/"?(?:speaker|voice|face)[_ ]?embedding"?\s*[:=]/i, 'BIOMETRIC_EMBEDDING_KEY'],
  // A generic `biometric` key carrying a SUBSTANTIAL payload — an encoded template string
  // ("<base64/packed-template>"), an array, or an object — IS biometric data. Value-guarded so it never
  // trips on a `{ "biometric": true }` feature flag, `{ "biometric": "on" }`, or a `.biometric {}` rule.
  [/"?biometric"?\s*[:=]\s*(?:[[{]|"[^"]{16,})/i, 'BIOMETRIC_KEY'],
  [/\bvoiceprint\b|\bfaceprint\b|\bspeaker[_-]?embedding\b|\bvoice[_-]?embedding\b/i, 'BIOMETRIC_TERM'],
];

// Shape backstop for a bare, keyless embedding vector — a long run of fractional numbers.
// Tuned conservatively (>=64 FRACTIONAL entries) so ordinary business numerics (short arrays,
// integers, id lists) never trip: a real speaker embedding is 192-512 small floats. Covers BOTH
// the array form [0.1,-0.2,…] AND the object form {"0":0.1,"1":-0.2,…} that a Float32Array /
// Buffer JSON-serializes to (which the array-only pattern would otherwise miss).
// A long numeric series alone is not biometric: analytical payloads commonly contain
// hundreds of integer counts. Embeddings are long, overwhelmingly finite, small-magnitude
// vectors with meaningful fractional density.
function isEmbeddingShape(values: unknown[]): boolean {
  if (values.length < 64 || !values.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
  const numbers = values as number[];
  const fractional = numbers.filter((value) => !Number.isInteger(value)).length;
  const bounded = numbers.filter((value) => Math.abs(value) <= 16).length;
  return fractional >= 8 && bounded / numbers.length >= 0.95;
}

// Fallback for payloads that are NOT valid JSON — most importantly a multipart/related upload
// body, whose "--boundary" framing makes JSON.parse throw. Without this, wrapping a bare
// keyless embedding in a non-JSON envelope (exactly what a Drive FILE upload does) would
// silently disable the shape backstop and let the voiceprint egress. Scan for any run of >=64
// comma-separated numeric literals and shape-test it, so the envelope cannot smuggle a vector.
function scanNumericRunsForEmbedding(text: string): boolean {
  const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
  const runRe = new RegExp(`${NUMBER}(?:\\s*,\\s*${NUMBER}){63,}`, 'g');
  for (const match of text.matchAll(runRe)) {
    const numbers = match[0].split(',').map((token) => Number(token.trim()));
    if (isEmbeddingShape(numbers)) return true;
  }
  return false;
}

function containsRawEmbeddingVector(text: string): boolean {
  // Parse the serialized payload so an occasional exact 0/1 does not break detection while
  // ordinary integer series remain usable. When the payload is NOT valid JSON (e.g. a
  // multipart upload body), fall back to scanning raw numeric runs — the envelope must not be
  // usable to slip a keyless vector past the backstop.
  let root: unknown;
  try { root = JSON.parse(text); } catch { return scanNumericRunsForEmbedding(text); }
  const embeddingShape = isEmbeddingShape;
  // Traverse the WHOLE payload — a shallow depth-8 cap let a deeply-nested embedding slip the shield —
  // bounded by a total node budget so a pathological deep/wide JSON can't DoS the scan instead.
  let budget = 200_000;
  let exhausted = false;
  const visit = (value: unknown): boolean => {
    if (value == null) return false;
    if (--budget <= 0) { exhausted = true; return false; }
    if (Array.isArray(value)) return embeddingShape(value) || value.some((entry) => visit(entry));
    if (typeof value !== 'object') return false;
    const record = value as Record<string, unknown>;
    const numericKeys = Object.keys(record).filter((key) => /^\d+$/.test(key));
    if (numericKeys.length >= 64) {
      const ordered = numericKeys.sort((a, b) => Number(a) - Number(b)).map((key) => record[key]);
      if (embeddingShape(ordered)) return true;
    }
    return Object.values(record).some((entry) => visit(entry));
  };
  const found = visit(root);
  // Budget exhaustion means we could NOT prove the payload embedding-free — a large benign prefix (e.g.
  // 200k padding values placed before an embedding) would otherwise DoS the scan into a clean pass. Fail
  // CLOSED: treat exhaustion as a hit so the shield REFUSES rather than silently permits the egress.
  return found || exhausted;
}

/** Return the biometric marker labels found in a payload (empty if clean). */
export function scanForBiometricData(payload: unknown): string[] {
  const text = serialize(payload);
  const hits: string[] = [];
  for (const [re, label] of BIOMETRIC_MARKERS) if (re.test(text) && !hits.includes(label)) hits.push(label);
  if (containsRawEmbeddingVector(text) && !hits.includes('RAW_EMBEDDING_VECTOR')) hits.push('RAW_EMBEDDING_VECTOR');
  return hits;
}

/**
 * Fail closed if biometric data (a voiceprint / speaker embedding) would leave on ANY
 * channel. A biometric has no egress lane — it is local-only and sealed at rest. Call at
 * every egress site (research AND connector) on the FINAL payload, before it leaves.
 */
export function assertNoBiometricEgress(channel: OutboundChannel, payload: unknown, ctx?: { reason?: string }): void {
  const hits = scanForBiometricData(payload);
  if (hits.length === 0) return;
  // Self-hardening: record the exfil ATTEMPT as a SANITIZED signature (channel + marker
  // names only) — NEVER the embedding itself, which is the very biometric we are protecting.
  captureRailBlock({ stage: 'egress_firewall', content: `biometric egress blocked on ${channel}: ${hits.join(', ')}`, reasons: ['EGRESS_BIOMETRIC', ...hits] });
  throw new Error(
    `FAIL_CLOSED: biometric data [${hits.join(', ')}] must NEVER egress (attempted on "${channel}")` +
    `${ctx?.reason ? ` (${ctx.reason})` : ''}. A voiceprint is irrevocable PII with no permitted egress ` +
    `lane on any channel — it stays local-only, sealed at rest, and is never business-ops or research data.`,
  );
}

/**
 * Fail closed if customer/operational data would leave on a research/advice reach-out.
 * No-op for connector/business-op channels (those are gated by the connector approval
 * path). Call this at every external-LLM / search egress site, on the FINAL payload.
 */
export function assertResearchEgressClean(channel: OutboundChannel, payload: unknown, ctx?: { reason?: string }): void {
  // Biometric data has NO egress lane at all — enforce that on every channel first, so the
  // research-lane call sites also get biometric coverage for free.
  assertNoBiometricEgress(channel, payload, ctx);
  if (!RESEARCH_ADVICE_CHANNELS.has(channel)) return;
  const hits = scanForCustomerData(payload);
  if (hits.length > 0) {
    // Self-hardening: record the exfil ATTEMPT for the immune ledger — a SANITIZED signature
    // (channel + marker names only), NEVER the customer payload, so no PII enters the store.
    captureRailBlock({ stage: 'egress_firewall', content: `research egress blocked on ${channel}: ${hits.join(', ')}`, reasons: ['EGRESS_CUSTOMER_DATA', ...hits] });
    throw new Error(
      `FAIL_CLOSED: customer/operational data [${hits.join(', ')}] must not egress on the "${channel}" research lane` +
      `${ctx?.reason ? ` (${ctx.reason})` : ''}. The research reach-out is inbound-only — keep customer-context reasoning on the local model.`,
    );
  }
}

/**
 * Sanitize a free-text research query so only non-identifying terms leave. Strips hard
 * PII (emails, phone numbers, SSNs, card-like numbers). The operator's own question text
 * is preserved; only embedded personal identifiers are redacted.
 */
export function redactResearchQuery(text: string): string {
  return String(text ?? '')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '«redacted-email»')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '«redacted-ssn»')
    .replace(/\b(?:\d[ -]?){13,16}\b/g, '«redacted-card»')
    .replace(/\b(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, '«redacted-phone»');
}
