import { normalizeScanHost, looksLikeAttestation } from './security-scan-authorization.js';

// ── SECURITY-SCAN COMMAND CLASSIFIER — the operator's words → an intent ──────────
//
// Turns "scan ronininc.org", "I have written permission to test client-shop.com", or "stop
// authorizing that domain" into a typed intent the turn planner can act on. Pure and
// deterministic: it decides WHAT the operator asked, never runs anything, and mints no
// authorization — the planner and the authorization module do that, behind the gate.
//
// CONSERVATIVE BY CONSTRUCTION, because this is a pre-router interceptor and a false positive
// steals the turn. A scan command is an imperative that NAMES A HOST; ordinary talk about
// "security" or "scanning the shelf" carries no host and is not claimed. (This is the same
// lesson as the credential-login hijack fixed earlier this session — an unanchored interceptor
// that swallowed a whole sentence.)

export type SecurityScanIntent = 'SCAN' | 'ATTEST' | 'REVOKE' | 'NOT_A_SCAN_COMMAND';

export interface SecurityScanCommand {
  intent: SecurityScanIntent;
  /** The target host, normalised, when the command names one. */
  host: string | null;
  /** For ATTEST: the operator's own words of authorization, carried to the ledger. */
  attestationText?: string;
  /** The pattern that matched, for the audit line — never a bare boolean. */
  matched: string | null;
}

const NOT: SecurityScanCommand = { intent: 'NOT_A_SCAN_COMMAND', host: null, matched: null };

// A scan is asked for with an explicit verb AND (in the same breath) a target.
const SCAN_RE = /\b(?:security[ -]?scan|vuln(?:erability)?[ -]?scan|pen[ -]?test|pentest)\b|\b(?:scan|assess|audit|check)\b[^?!]{0,80}?\b(?:for (?:security|vuln\w*|flaws?|exposure)|security|vulnerabilit\w*|exposure)\b|\bwhat (?:security )?(?:flaws?|vulnerabilit\w*|holes?|exposure) (?:does|do)\b/i;

const REVOKE_RE = /\b(?:revoke|withdraw|cancel|stop authoriz\w*|de-?authoriz\w*|un-?authoriz\w*)\b/i;

// An attestation asserts permission AND names a target. Both are required — a bare "I have
// permission" with no host authorizes nothing, and a bare host with no assertion is not consent.
const ATTEST_INTENT_RE = /\b(?:i|we)\b[^.?!]*\b(?:own|operate|manage|have (?:written )?(?:permission|authori[sz]ation|consent)|am authori[sz]ed|are authori[sz]ed|contracted|engaged|client)\b/i;

/** Pull the first domain-looking token from the text, normalised, or null. */
export function extractScanHost(text: string): string | null {
  // Match a bare or schemed domain: labels + a TLD. Deliberately narrow — a word like
  // "scan.it" would qualify, but the planner re-validates against ownership/attestation, so a
  // spurious host simply resolves to "no authorization" rather than doing harm.
  const candidates = String(text ?? '').match(/\b(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}\b(?:\/[^\s]*)?/gi) ?? [];
  for (const c of candidates) {
    const host = normalizeScanHost(c);
    if (host) return host;
  }
  return null;
}

/**
 * Classify a transcript. Returns NOT_A_SCAN_COMMAND unless the utterance is unmistakably a scan,
 * attestation, or revocation that names a host — so the router keeps every other turn.
 */
export function classifySecurityScanCommand(transcript: string): SecurityScanCommand {
  const text = String(transcript ?? '').trim();
  if (text.length < 4) return NOT;
  const host = extractScanHost(text);

  // REVOKE and ATTEST both require a host; without one there is nothing to act on.
  if (REVOKE_RE.test(text) && host) {
    return { intent: 'REVOKE', host, matched: REVOKE_RE.source };
  }

  // ATTEST: an assertion of authorization that names a target. The attestation text is the whole
  // utterance — it is what gets recorded and re-checked by looksLikeAttestation downstream.
  if (host && ATTEST_INTENT_RE.test(text) && looksLikeAttestation(text) && !SCAN_RE.test(text)) {
    return { intent: 'ATTEST', host, attestationText: text.slice(0, 2_000), matched: ATTEST_INTENT_RE.source };
  }

  // SCAN: an explicit scan verb. A host is not strictly required to RECOGNISE the intent (so
  // "scan my site" can be answered with "which site?"), but the planner needs one to act.
  if (SCAN_RE.test(text)) {
    return { intent: 'SCAN', host, matched: SCAN_RE.source };
  }

  return NOT;
}

/** Convenience predicate for the turn seam. */
export function isSecurityScanCommand(transcript: string): boolean {
  return classifySecurityScanCommand(transcript).intent !== 'NOT_A_SCAN_COMMAND';
}
