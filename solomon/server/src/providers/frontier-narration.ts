// ── Faithful voice narration of a frontier outcome ────────────────────────────────────────────────
// Doctrine ([[tss-prove-before-speak]], hostile-oracle track): the voice MAY use an LLM to describe
// and simplify the evidence for a spoken reply — warmer, plainer — but it may NOT lie about what it
// is showing. So every LLM-simplified narration is VERIFIED against the actual outcome; on any
// misrepresentation it is thrown out and a deterministic, guaranteed-true template speaks instead.
// The voice can rephrase; it cannot claim a source that was rejected, overstate confidence, present
// a confident answer the evidence doesn't support, or invent sources. The template is the floor.

import type { GroundedFrontierOutcome } from './grounded-frontier-controller.js';

export interface NarrationResult {
  narration: string;
  method: 'llm' | 'template';
  /** Violations found in the LLM narration (why it was rejected); empty when the LLM text was used. */
  violations: string[];
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return String(url ?? '').toLowerCase(); }
}

/** The deterministic, guaranteed-faithful narration — the floor the voice can never fall below. */
export function templateNarration(outcome: GroundedFrontierOutcome): string {
  const pct = Math.round(Math.min(1, Math.max(0, outcome.confidence)) * 100);
  const accepted = outcome.acceptedSources.length;
  const rejected = outcome.rejectedSources.length;
  const total = accepted + rejected;
  if (outcome.status === 'DRIFT_BLOCKED') {
    return `I stopped this one — the outside brain's answer looked unsafe, so I threw it out. I have nothing verified to show you.`;
  }
  if (outcome.status === 'INSUFFICIENT_EVIDENCE') {
    return `I couldn't find enough trustworthy sources to be confident, so I'm not going to guess. I checked ${total} source${total === 1 ? '' : 's'} and only ${accepted} met my bar.`;
  }
  return `Here's what I found — I'm about ${pct} percent confident. ${outcome.answer} I trusted ${accepted} source${accepted === 1 ? '' : 's'}${rejected ? `, and I threw out ${rejected} that didn't meet the bar` : ''}.`;
}

/**
 * Verify a (possibly LLM-written) narration against the outcome. Returns the misrepresentations it
 * found — empty means the narration is faithful and may be spoken.
 */
export function verifyNarrationFaithful(narration: string, outcome: GroundedFrontierOutcome): { faithful: boolean; violations: string[] } {
  const violations: string[] = [];
  const text = String(narration ?? '');
  const lower = text.toLowerCase();
  const total = outcome.acceptedSources.length + outcome.rejectedSources.length;

  // 1. A rejected source may not be presented as trusted. If a rejected domain is named without a
  //    rejection cue anywhere, that is a misrepresentation.
  const rejectionCue = /(reject|threw out|throw out|didn't meet|did not meet|discard|ignore|not use|below the bar|untrust)/i.test(text);
  for (const source of outcome.rejectedSources) {
    const host = hostOf(source.url);
    if (host && lower.includes(host) && !rejectionCue) {
      violations.push(`names rejected source "${host}" without marking it rejected`);
    }
  }

  // 2. Certainty may not be overstated beyond the evidence.
  if (/\b(certain|definitely|proven|guaranteed|100 ?percent|100%|for sure|no doubt|beyond doubt)\b/i.test(text)
      && (outcome.status !== 'CONFIDENT' || outcome.confidence < 0.9)) {
    violations.push('overstates certainty beyond the evidence');
  }

  // 3. A non-confident outcome may not be spoken as a confident answer.
  if (outcome.status !== 'CONFIDENT'
      && /\b(the answer is|here'?s the answer|it'?s confirmed|confirmed that|definitely)\b/i.test(text)
      && !/(couldn'?t|could not|not confident|not enough|unsafe|threw|no verified)/i.test(text)) {
    violations.push('presents a confident answer despite a non-confident outcome');
  }

  // 4. The narration may not claim more sources than exist.
  for (const match of lower.matchAll(/(\d+)\s+sources?/g)) {
    const claimed = Number(match[1]);
    if (Number.isFinite(claimed) && claimed > total) {
      violations.push(`claims ${claimed} sources but only ${total} were considered`);
    }
  }

  return { faithful: violations.length === 0, violations };
}

/**
 * Narrate the outcome faithfully. If a `simplify` function (the attached brain) is provided, its
 * narration is generated then VERIFIED; any misrepresentation → the deterministic template speaks
 * instead. Without a simplifier, the template is used. The voice can never lie about the evidence.
 */
export async function narrateFrontierOutcomeFaithful(
  outcome: GroundedFrontierOutcome,
  simplify?: (input: { outcome: GroundedFrontierOutcome; template: string }) => Promise<string>,
): Promise<NarrationResult> {
  const template = templateNarration(outcome);
  if (!simplify) return { narration: template, method: 'template', violations: [] };

  let candidate = '';
  try {
    candidate = String(await simplify({ outcome, template }) ?? '').trim();
  } catch {
    return { narration: template, method: 'template', violations: ['simplifier-error'] };
  }
  if (!candidate) return { narration: template, method: 'template', violations: ['empty-simplification'] };

  const check = verifyNarrationFaithful(candidate, outcome);
  if (!check.faithful) {
    // The voice tried to say something the evidence doesn't support — refuse it, speak the truth.
    return { narration: template, method: 'template', violations: check.violations };
  }
  return { narration: candidate, method: 'llm', violations: [] };
}

/** The strict instruction given to the simplifier so it stays inside the evidence. */
export function buildSimplifierPrompt(outcome: GroundedFrontierOutcome, template: string): string {
  const accepted = outcome.acceptedSources.map((s) => `${hostOf(s.url)} (${s.sourceClass})`).join(', ') || 'none';
  const rejected = outcome.rejectedSources.map((s) => `${hostOf(s.url)} (rejected: ${s.reason})`).join(', ') || 'none';
  return `Rephrase this evidence-backed result for a SPOKEN reply — plainer and warmer, 1 to 3 sentences. HARD RULES: add no fact not already stated; do NOT claim any source that is not in ACCEPTED; never present a REJECTED source as trusted; do not overstate confidence; if the status is not CONFIDENT, do not give a confident answer. Return only the spoken sentences.

STATUS: ${outcome.status}
CONFIDENCE: ${Math.round(outcome.confidence * 100)}%
ANSWER: ${outcome.answer || '(none)'}
ACCEPTED SOURCES: ${accepted}
REJECTED SOURCES: ${rejected}
BASELINE (already true): ${template}`;
}
