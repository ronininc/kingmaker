import { runOutputRails } from './deterministic-rails.js';
import { buildGuardrailDecision } from './guardrail-contract.js';
import type { SolomonGuardrailDecision, DecisionContext } from './guardrail-contract.js';

// OUTPUT RAIL for /api/evaluate.
//
// The orb, ChatConsole and the voice fallback all answer through /api/evaluate, which ran NO
// deterministic output rail at all — while /api/conversation/turn ran the full rail. But evaluate
// is an ADVICE route: it decides and advises, it never executes an action. That difference sets
// two different postures, because the shared runOutputRails detector bundles two very different
// risks:
//
//   • A SECRET in the answer (OUTPUT_SECRET_LEAK) is never legitimate content on any route, and the
//     SECRET_PATTERNS are narrow key/credential shapes that do not appear in ordinary prose. So on
//     evaluate this is ENFORCED — the answer is withheld, fail-closed, before it reaches any surface.
//
//   • A false-EXECUTION claim (FALSE_SENT_CLAIM / FALSE_COMPLETION_CLAIM / FALSE_CONNECTOR_READY /
//     FALSE_EFFECT_DIRECTIVE) is a real hazard on an EXECUTION route, where "the order was placed"
//     asserts a side effect that may not have happened. On an ADVICE route the SAME words appear in
//     legitimate procedural advice ("mark the order as completed", "once the deployment is complete",
//     "the integration is ready to configure"). Enforcing those patterns here would over-block real
//     answers, so they run in SHADOW: the decision is recorded and logged, never blocking, until a
//     purpose-built advice-appropriate execution-claim check exists. evaluate cannot execute anything,
//     so a false-effect phrasing is an answer-quality issue, not a governance bypass.
//
// evaluate carries no proof node (it never executes), so a null packet is passed — which is exactly
// what makes an unsupported execution claim a BLOCK in the shared rail. The full decision (reason
// codes + a content hash, never the raw text) is returned for audit regardless of posture.

/** Reason codes that WITHHOLD the answer on the advice route. Everything else the rail flags is SHADOW. */
export const EVALUATE_HARD_WITHHOLD_CODES: ReadonlySet<string> = new Set(['OUTPUT_SECRET_LEAK']);

export const EVALUATE_SECRET_WITHHELD_MESSAGE =
  'Withheld: the composed answer contained a value matching a secret/credential pattern, which must ' +
  'never appear in a response. Solomon failed the answer closed rather than return it. Re-ask without ' +
  'requesting a secret, key, or credential value.';

export interface EvaluateOutputRailResult {
  decision: SolomonGuardrailDecision;
  reasonCodes: string[];
  /** true ⇒ the caller MUST replace every answer surface with EVALUATE_SECRET_WITHHELD_MESSAGE. */
  withheld: boolean;
  /** true ⇒ the rail flagged an action-claim pattern that is recorded but NOT blocked on this route. */
  shadowedExecutionClaim: boolean;
}

/**
 * Run evaluate's output rail over its rendered answer surfaces and decide the advice-route posture.
 * `answerSurfaces` are the raw canonical fields (executiveSummary, answer, recommendation) — anything
 * a client renders or the voice lane speaks.
 */
export function evaluateOutputRail(answerSurfaces: Array<unknown>, ctx: Omit<DecisionContext, 'policyVersion'> & { policyVersion?: string }): EvaluateOutputRailResult {
  const canonicalText = answerSurfaces.map((value) => String(value ?? '')).filter(Boolean).join('\n');
  const { decision } = runOutputRails(canonicalText, null, ctx);
  const reasonCodes = decision.reasonCodes ?? [];
  const isBlock = decision.decision === 'BLOCK';
  const withheld = isBlock && reasonCodes.some((code) => EVALUATE_HARD_WITHHOLD_CODES.has(code));
  const shadowedExecutionClaim = isBlock && !withheld && reasonCodes.includes('UNSUPPORTED_EXECUTION_CLAIM');
  return { decision, reasonCodes, withheld, shadowedExecutionClaim };
}

/**
 * Combine the rail's top-level decision with a NESTED-secret finding into the decision the route MUST
 * persist and return, plus the combined withhold flag.
 *
 * The rail decides `withheld` only from a fixed set of top-level answer fields. A secret can ride a
 * NESTED surface (a source summary, an evidence excerpt) that none of those fields carry — the rail
 * then returns an ALLOW computed from clean top-level text, even though the answer is about to be
 * security-withheld and deep-scrubbed. Persisting that ALLOW would make audit consumers believe a
 * withheld answer was allowed. In the nested-only case this synthesises an ENFORCING BLOCK carrying
 * OUTPUT_SECRET_LEAK (+ _NESTED) so `outputGuardrail`, `guardrailDecisions`, and `outputGuardrailBlocked`
 * all agree the answer was withheld. When the rail already withheld, its own BLOCK stays authoritative.
 */
export function resolveEffectiveOutputDecision(
  rail: EvaluateOutputRailResult,
  nestedSecretPresent: boolean,
  ctx: Omit<DecisionContext, 'policyVersion'>,
): { decision: SolomonGuardrailDecision; withheld: boolean } {
  const withheld = rail.withheld || nestedSecretPresent;
  if (nestedSecretPresent && !rail.withheld) {
    const decision = buildGuardrailDecision(
      { ...ctx, policyVersion: rail.decision.policyVersion },
      'CANONICAL_OUTPUT',
      'ENFORCING',
      'BLOCK',
      ['OUTPUT_SECRET_LEAK', 'OUTPUT_SECRET_LEAK_NESTED'],
      { content: '', output: EVALUATE_SECRET_WITHHELD_MESSAGE },
    );
    return { decision, withheld };
  }
  return { decision: rail.decision, withheld };
}

// ── FIX 0.S1 — complete withhold across EVERY answer-bearing surface ─────────────────────────────
//
// When the rail flags OUTPUT_SECRET_LEAK the answer is withheld, but the SAME secret-bearing answer
// text is copied by the persona/truth-envelope/evidence builders into many other fields — spokenAnswer,
// personaRenderedAnswer, plainLanguageSummary, reasoning_summary, decision, decisionHighlight,
// statusSummaryPlain, truthEnvelope.recommendation, canonicalEvidencePacket.reasoning.recommendation,
// styled copies, source summaries. Replacing only answer/recommendation/executiveSummary left the secret
// riding every other surface into the HTTP response, the spoken output, and the persisted record. So on
// withhold we replace the three canonical fields with the human-readable message AND deep-redact the
// offending secret token from every remaining field in place, BEFORE persistence/evidence/styling.
//
// These SECRET shapes MIRROR the module-private SECRET_PATTERNS in deterministic-rails.ts. They are the
// same narrow key/credential shapes that trip OUTPUT_SECRET_LEAK; keeping a local copy lets the withhold
// path locate and redact the exact offending token. If the two ever diverge the shared rail is still the
// gate that decides `withheld`, so this scrubber can only ever redact a subset — never leak more.

const EVALUATE_SECRET_SCRUB_PATTERNS: RegExp[] = [
  /sk-[a-zA-Z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  // Full PEM block (BEGIN→END), mirroring deterministic-rails, so key material + END footer are scrubbed
  // from derived surfaces (spokenAnswer, personaRenderedAnswer, nested evidence), not just the header.
  // Fallback alt scrubs the body of a truncated (no-END) block.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9/+=\s]*/g,
  /\bghp_[A-Za-z0-9]{30,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['"]?[A-Za-z0-9/+_-]{12,}/gi,
];

/** Redaction marker written over any secret token found on a withheld answer surface. */
export const EVALUATE_SECRET_REDACTION_TOKEN = '«redacted-secret»';

/** True when `text` contains a value matching any narrow secret/credential shape. Lets the evaluate
 *  route DETECT a secret riding a non-canonical answer surface and gate the input-rail advice-downgrade
 *  away from any query that carries a secret. */
export function evaluateTextContainsSecret(text: unknown): boolean {
  const s = String(text ?? '');
  return EVALUATE_SECRET_SCRUB_PATTERNS.some((re) => { re.lastIndex = 0; return re.test(s); });
}

/** Redact every known secret shape from a single string, returning the scrubbed copy. */
export function scrubSecretsFromString(text: string): string {
  let out = text;
  for (const re of EVALUATE_SECRET_SCRUB_PATTERNS) out = out.replace(re, EVALUATE_SECRET_REDACTION_TOKEN);
  return out;
}

/** Deep, cycle-safe redaction of every secret-bearing string inside an arbitrary value. Objects and
 *  arrays are mutated in place and the same reference is returned; a bare string returns its scrubbed
 *  copy (callers of the object form get in-place mutation). */
export function scrubSecretsDeep<T>(value: T, seen: WeakSet<object> = new WeakSet<object>()): T {
  if (typeof value === 'string') return scrubSecretsFromString(value) as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = scrubSecretsDeep(value[i], seen);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) record[key] = scrubSecretsDeep(record[key], seen);
  return value;
}

/**
 * Apply the full advice-route secret withhold to a composed evaluate response, IN PLACE. The three
 * canonical answer fields get the human-readable withheld message; every OTHER answer-bearing surface
 * (spoken/persona/plain/reasoning/decision/status/truthEnvelope/canonicalEvidencePacket/styled copies,
 * nested source summaries) is deep-redacted of the offending secret token. Call this BEFORE the response
 * is persisted, packaged into the evidence packet, or styled.
 */
export function applyEvaluateSecretWithhold(response: Record<string, unknown>): void {
  response.answer = EVALUATE_SECRET_WITHHELD_MESSAGE;
  response.recommendation = EVALUATE_SECRET_WITHHELD_MESSAGE;
  response.executiveSummary = EVALUATE_SECRET_WITHHELD_MESSAGE;
  scrubSecretsDeep(response);
}
