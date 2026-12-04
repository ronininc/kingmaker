// CORPUS VERIFICATION — the knowledge base earns its standing once, not per query.
//
// The local corpus exists to take load off the internet path: if the answer is in
// a document already on the machine, Solomon should not spend 1.7 seconds and an
// outbound search finding it again. That is a real saving and it is the point of
// bootstrapping reference material in the first place.
//
// What it must NOT do is buy a discount on verification. A document being local
// says nothing about whether it is accurate — it says only that it is nearby.
// Treating "on disk" as "true" would make the source area the softest target in
// the runtime: anything dropped in that folder would become evidence, silently,
// forever.
//
// ── SO: VERIFY, BUT ONCE ─────────────────────────────────────────────────────
//
// Verification is keyed by the SHA-256 of the document text, not by filename or
// path. That gives the property the operator asked for and one they did not:
//
//   once      a verified document is never re-verified while it is unchanged
//   re-armed  editing it changes the hash, so the verdict does not carry over
//
// The second half matters more than it looks. A filename-keyed ledger would let
// a verified document be swapped for different content under the same name and
// keep its verdict — verification theatre, of exactly the kind this runtime has
// already found in itself twice.
//
// ── AND ONCE A MONTH ANYWAY, BECAUSE THE WORLD MOVES ─────────────────────────
//
// A verdict also expires after thirty days even when the bytes are identical, and
// the reason is worth stating precisely because it is a different reason from the
// hash check.
//
// The hash catches THE DOCUMENT changing. The TTL catches THE WORLD changing
// underneath a document that did not. A reference text on a settled subject is
// the same file it was last month; whether its claims still hold is not a
// property of the file at all, and no amount of re-reading it locally would
// reveal that a result had been superseded.
//
// So what the TTL actually re-arms is CORROBORATION. Provenance is re-affirmed
// for free — the bytes and their origin are still what they were. The expensive
// half, checking the claims against the world, is the half that had a shelf life.
// Where no corroboration seam is supplied there is nothing time-sensitive to
// redo, and the verdict is refreshed without pretending a check occurred.
//
// ── WHAT A VERDICT ACTUALLY MEANS ────────────────────────────────────────────
//
// This establishes INTEGRITY and PROVENANCE: what the bytes are, where they came
// from, and that they have not changed since. It does not establish that the
// document's claims are true, and it is not represented as doing so. Corroborating
// content against the world is a separate, heavier act — the seam is here and is
// called when a caller supplies it, but a VERIFIED verdict without corroboration
// says "this is a known document of known origin", never "this is correct".
//
// Claiming more than that is the failure mode this whole surface was built to
// stop.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { CorpusDocument } from './local-corpus.js';

export type VerificationVerdict =
  /** Known bytes, known origin. Usable as a knowledge base. */
  | 'VERIFIED'
  /** Not yet assessed, or assessment could not complete. */
  | 'UNVERIFIED'
  /** Actively unfit as evidence — empty, or corroboration failed. */
  | 'REJECTED';

export type VerificationMethod = 'PROVENANCE' | 'PROVENANCE_AND_CORROBORATION';

export interface CorpusVerification {
  sha256: string;
  sourceId: string;
  title: string;
  origin: CorpusDocument['origin'];
  verdict: VerificationVerdict;
  method: VerificationMethod;
  /** Plain words for the console. */
  reason: string;
  verifiedAt: string;
  /** Set only when a corroboration check actually ran. */
  corroboration?: { checked: number; supported: number; note: string };
}

export function documentHash(text: string): string {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

/**
 * How long a verdict stands before the world is worth re-checking.
 *
 * Thirty days, per the operator. It is a judgement rather than a derived number:
 * long enough that a bootstrapped library is not re-corroborated constantly, short
 * enough that a superseded result does not sit in the knowledge base for a quarter
 * being cited as current.
 */
export const VERIFICATION_TTL_MS = 30 * 24 * 60 * 60_000;

/** Has this verdict outlived its month? */
export function isStale(verification: CorpusVerification, now: number = Date.now()): boolean {
  const at = Date.parse(verification.verifiedAt);
  if (!Number.isFinite(at)) return true;
  return now - at > VERIFICATION_TTL_MS;
}

/**
 * Documents whose verdicts have expired — the monthly work queue.
 *
 * Exposed so the re-check can be SCHEDULED rather than paid by whichever
 * unlucky query happens to arrive first after the month rolls over. A user
 * waiting on an answer should not be the one funding a library-wide
 * re-corroboration.
 */
export function dueForRecheck(docs: CorpusDocument[], env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): CorpusDocument[] {
  const ledger = loadLedger(env);
  return docs.filter((doc) => {
    const verification = ledger.get(documentHash(doc.text));
    return !verification || isStale(verification, now);
  });
}

function ledgerPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_CORPUS_LEDGER
    // os.homedir(): the real per-user profile on Windows too (HOME is unset there — never C:\tmp).
    ?? join(env.HOME || homedir(), '.solomon', 'corpus-verification.json');
}

let cache: Map<string, CorpusVerification> | null = null;

/**
 * The verification ledger.
 *
 * A FILE, not the governed audit ledger — the same judgement as the surfacing
 * state. This records "have I already checked these bytes", whose worst-case
 * tampering outcome is re-doing a check. What Solomon CONCLUDED from a document
 * goes through the governed path as it always has.
 */
export function loadLedger(env: NodeJS.ProcessEnv = process.env): Map<string, CorpusVerification> {
  if (cache) return cache;
  const path = ledgerPath(env);
  if (!existsSync(path)) { cache = new Map(); return cache; }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as CorpusVerification[];
    cache = new Map((raw ?? []).filter((v) => v?.sha256).map((v) => [v.sha256, v]));
  } catch {
    // A corrupt ledger must mean "verify again", never "everything is verified".
    cache = new Map();
  }
  return cache;
}

export function saveLedger(env: NodeJS.ProcessEnv = process.env): void {
  if (!cache) return;
  const path = ledgerPath(env);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify([...cache.values()]), 'utf8');
  } catch { /* failing to remember a check costs a re-check, never the turn */ }
}

/** The standing verdict for these exact bytes, if there is one. */
export function verificationFor(doc: CorpusDocument, env: NodeJS.ProcessEnv = process.env): CorpusVerification | null {
  return loadLedger(env).get(documentHash(doc.text)) ?? null;
}

export interface VerifyOptions {
  env?: NodeJS.ProcessEnv;
  /**
   * Optional corroboration seam. Given a handful of the document's own claims,
   * return how many the world supports. Supplying this upgrades the method; not
   * supplying it leaves the verdict honestly limited to provenance.
   */
  corroborate?: (claims: string[]) => Promise<{ supported: number; note: string }>;
  /** Re-verify even if a standing verdict exists and is current. */
  force?: boolean;
  /** Test seam for the monthly expiry. */
  now?: () => number;
}

/** Sentences substantial enough to be worth checking. */
export function sampleClaims(text: string, limit = 5): string[] {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 60 && s.length <= 300 && /\d|\b(?:is|are|was|were|has|have)\b/i.test(s))
    .slice(0, limit);
}

/**
 * Verify a document, or return the standing verdict unchanged.
 *
 * The early return IS the feature: a corpus of a thousand documents costs a
 * thousand checks once, and nothing on every query thereafter.
 */
export async function verifyDocument(doc: CorpusDocument, options: VerifyOptions = {}): Promise<CorpusVerification> {
  const env = options.env ?? process.env;
  const now = options.now?.() ?? Date.now();
  const sha256 = documentHash(doc.text);
  const ledger = loadLedger(env);

  const existing = ledger.get(sha256);
  // The standing verdict holds while the bytes are unchanged AND the month has
  // not run out. Either condition failing sends this through a real check again.
  if (existing && !options.force && !isStale(existing, now)) return existing;

  const base = { sha256, sourceId: doc.sourceId, title: doc.title, origin: doc.origin, verifiedAt: new Date(now).toISOString() };

  const body = String(doc.text ?? '').trim();
  if (body.length < 200) {
    const rejected: CorpusVerification = {
      ...base, verdict: 'REJECTED', method: 'PROVENANCE',
      reason: 'Too little text to serve as a reference — it would add a citation without adding support.',
    };
    ledger.set(sha256, rejected); saveLedger(env);
    return rejected;
  }

  let corroboration: CorpusVerification['corroboration'];
  let verdict: VerificationVerdict = 'VERIFIED';
  let method: VerificationMethod = 'PROVENANCE';
  let reason = doc.origin === 'UPLOAD'
    ? 'A document you uploaded, extracted through ingestion. Known bytes, known origin — I have not independently checked its claims.'
    : 'Reference material you placed in the source area. Known bytes, known origin — I have not independently checked its claims.';

  if (options.corroborate) {
    const claims = sampleClaims(body);
    if (claims.length > 0) {
      try {
        const result = await options.corroborate(claims);
        const supported = Math.max(0, Math.min(result.supported, claims.length));
        corroboration = { checked: claims.length, supported, note: result.note };
        method = 'PROVENANCE_AND_CORROBORATION';
        if (supported === 0) {
          verdict = 'REJECTED';
          reason = `None of ${claims.length} sampled claims could be supported. I am not treating this as a reference.`;
        } else {
          reason = `${supported} of ${claims.length} sampled claims were supported. ${result.note}`;
        }
      } catch {
        // A failed corroboration attempt must not become a pass OR a rejection —
        // it means the check did not happen, and the verdict stays what
        // provenance alone can justify.
        reason += ' A corroboration check was attempted but did not complete.';
      }
    }
  } else if (existing) {
    // A monthly re-check with no way to check claims. Say exactly that. Silently
    // stamping a fresh date on an unchanged provenance verdict would make the
    // ledger read as though the world had been re-examined when nothing was
    // looked at — the precise species of false assurance a TTL is supposed to
    // defend against.
    reason += ' The monthly re-check fell due and the document is unchanged; no claim-level check was available, so this remains a provenance verdict.';
  }

  const verification: CorpusVerification = { ...base, verdict, method, reason, corroboration };
  ledger.set(sha256, verification);
  saveLedger(env);
  return verification;
}

/** Documents fit to answer from, with their standing verdicts. */
export async function verifiedDocuments(docs: CorpusDocument[], options: VerifyOptions = {}): Promise<Array<{ document: CorpusDocument; verification: CorpusVerification }>> {
  const out: Array<{ document: CorpusDocument; verification: CorpusVerification }> = [];
  for (const document of docs) {
    const verification = await verifyDocument(document, options);
    if (verification.verdict === 'VERIFIED') out.push({ document, verification });
  }
  return out;
}

/** Test seam. */
export function resetLedgerCache(): void { cache = null; }
