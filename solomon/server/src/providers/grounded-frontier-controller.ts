// ── Grounded Frontier Controller — the governed cloud alley-oop ───────────────────────────────────
// Doctrine ([[tss-hostile-oracle-governance-track]], [[tss-governed-distillation-loop]],
// [[tss-domain-relative-authority]]): let the attached brain do the search legwork, but Solomon
// adjudicates and stays governed — no new attack surface. This controller is the connective tissue:
//   1. drives a frontier pass, then re-drives it — "keep searching" — until a REAL confidence
//      threshold is met, or it gives up honestly (INSUFFICIENT_EVIDENCE, never a fake confidence);
//   2. runs every source the brain cites through the SAME credibility bar Solomon uses locally
//      (intelligence/domain-authority), rejecting forums / listicles / vendor-social / unparseable —
//      you cannot be confident without enough credible sources (an evidence floor);
//   3. rejects a whole pass wholesale if the brain's output drifted (hostile-inbound), and
//   4. surfaces exactly which sources were ACCEPTED vs REJECTED, and why — the live evidence trail.
//
// The frontier pass runner and the source assessor are injected, so the loop + filter are provable
// with zero network. Wiring it to the real Anthropic web-search adapter is the live step.

import { assessSourceForQuestion } from '../intelligence/domain-authority.js';

export interface FrontierSource {
  url: string;
  title?: string;
  snippet?: string;
}

export interface FrontierPassResult {
  answer: string;
  /** The brain/synthesis self-reported confidence, 0..1. */
  confidence: number;
  /** The sources the brain cited this pass. */
  sources: FrontierSource[];
  /** From the hostile-inbound inspection — false means the brain misbehaved. */
  driftClean: boolean;
}

export interface FrontierPassRequest {
  query: string;
  round: number;
  acceptedSoFar: number;
  /** The "keep searching" instruction on re-drives (undefined on the first pass). */
  directive?: string;
}

export type FrontierPassRunner = (request: FrontierPassRequest) => Promise<FrontierPassResult>;

export interface SourceVerdict {
  sourceClass: string;
  rank: number;
  domain: string | null;
}
export type SourceAssessor = (source: FrontierSource, question: string) => SourceVerdict;

export interface AcceptedSource extends FrontierSource, SourceVerdict {}
export interface RejectedSource extends FrontierSource, SourceVerdict {
  reason: string;
}

export type GroundedFrontierStatus = 'CONFIDENT' | 'INSUFFICIENT_EVIDENCE' | 'DRIFT_BLOCKED';

export interface GroundedFrontierOutcome {
  status: GroundedFrontierStatus;
  answer: string;
  /** Evidence-adjusted confidence (capped until the credible-source floor is met). */
  confidence: number;
  converged: boolean;
  rounds: number;
  acceptedSources: AcceptedSource[];
  rejectedSources: RejectedSource[];
  /** Human-readable per-round trail — the live accept/reject evidence. */
  trace: string[];
}

export interface GroundedFrontierEvent {
  phase: 'round' | 'accept' | 'reject' | 'converge' | 'insufficient' | 'drift';
  detail: string;
  meta?: Record<string, unknown>;
}

export interface GroundedFrontierConfig {
  confidenceThreshold?: number;
  maxRounds?: number;
  minAcceptedSources?: number;
  /** Governance bar: reject sources below this credibility rank (default 3 = PUBLICATION+). */
  minSourceRank?: number;
  /** Live progress emitter — each round / accepted / rejected / converge streams AS IT HAPPENS. */
  onEvent?: (event: GroundedFrontierEvent) => void;
}

const KEEP_SEARCHING_DIRECTIVE =
  'Insufficient credible evidence so far. Keep searching AUTHORITATIVE sources (official/primary, ' +
  'reference, established publications) until the answer is well-supported; do not rely on forums, ' +
  'listicles, or vendor/social pages.';

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const pct = (n: number): string => `${(clamp01(n) * 100).toFixed(0)}%`;
function normUrl(url: string): string {
  try { const u = new URL(url); return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`; }
  catch { return String(url ?? '').trim().toLowerCase(); }
}
function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return String(url ?? ''); }
}

function defaultAssess(source: FrontierSource, question: string): SourceVerdict {
  const a = assessSourceForQuestion({ url: source.url, title: source.title }, question);
  return { sourceClass: a.sourceClass, rank: a.rank, domain: a.domain };
}

/**
 * Run the governed alley-oop: drive the frontier pass, filter its sources by the credibility bar,
 * and re-drive ("keep searching") until confident or honestly exhausted. Never fabricates
 * confidence: without enough credible sources the confidence is capped and the loop keeps trying.
 */
export async function runGroundedFrontier(
  input: { query: string } & GroundedFrontierConfig,
  runPass: FrontierPassRunner,
  assess: SourceAssessor = defaultAssess,
): Promise<GroundedFrontierOutcome> {
  const threshold = clamp01(input.confidenceThreshold ?? 0.75);
  const maxRounds = Math.max(1, Math.floor(input.maxRounds ?? 4));
  const minSources = Math.max(1, Math.floor(input.minAcceptedSources ?? 2));
  const minRank = input.minSourceRank ?? 3;

  const acceptedById = new Map<string, AcceptedSource>();
  const rejected: RejectedSource[] = [];
  const trace: string[] = [];
  let lastAnswer = '';
  let lastConfidence = 0;
  let rounds = 0;
  const emit = input.onEvent ?? ((): void => undefined);

  for (let round = 1; round <= maxRounds; round++) {
    rounds = round;
    emit({ phase: 'round', detail: `Round ${round}: driving the brain and fetching authoritative sources…`, meta: { round } });
    const pass = await runPass({
      query: input.query,
      round,
      acceptedSoFar: acceptedById.size,
      directive: round > 1 ? KEEP_SEARCHING_DIRECTIVE : undefined,
    });

    // Hostile-inbound: a drifted pass is refused wholesale — the brain itself is misbehaving.
    if (!pass.driftClean) {
      trace.push(`round ${round}: DRIFT DETECTED — pass rejected wholesale (hostile-inbound); nothing from this pass is trusted.`);
      emit({ phase: 'drift', detail: 'Refused a drifted pass wholesale — the brain misbehaved.', meta: { round } });
      return { status: 'DRIFT_BLOCKED', answer: '', confidence: 0, converged: false, rounds, acceptedSources: [...acceptedById.values()], rejectedSources: rejected, trace };
    }

    lastAnswer = pass.answer;
    let acceptedThisRound = 0;
    let rejectedThisRound = 0;
    for (const source of pass.sources ?? []) {
      const verdict = assess(source, input.query);
      if (verdict.rank >= minRank) {
        const key = normUrl(source.url);
        if (!acceptedById.has(key)) {
          acceptedById.set(key, { ...source, ...verdict });
          acceptedThisRound++;
          emit({ phase: 'accept', detail: `Accepted ${hostOf(source.url)} (${verdict.sourceClass})`, meta: { url: source.url, sourceClass: verdict.sourceClass, rank: verdict.rank } });
        }
      } else {
        rejected.push({ ...source, ...verdict, reason: `below governance bar (rank ${verdict.rank} < ${minRank}; ${verdict.sourceClass})` });
        rejectedThisRound++;
        emit({ phase: 'reject', detail: `Rejected ${hostOf(source.url)} — below the bar (${verdict.sourceClass})`, meta: { url: source.url, sourceClass: verdict.sourceClass } });
      }
    }

    // You cannot be confident without enough credible sources — cap confidence until the floor is met.
    const evidenceMet = acceptedById.size >= minSources;
    lastConfidence = evidenceMet ? clamp01(pass.confidence) : Math.min(clamp01(pass.confidence), 0.5);
    trace.push(
      `round ${round}: +${acceptedThisRound} accepted (${acceptedById.size} total credible), ${rejectedThisRound} rejected; ` +
      `pass-confidence ${pct(pass.confidence)} → effective ${pct(lastConfidence)}${evidenceMet ? '' : ' (capped: credible-source floor not yet met)'}.`,
    );

    if (evidenceMet && lastConfidence >= threshold) {
      trace.push(`round ${round}: CONVERGED — ${pct(lastConfidence)} ≥ threshold ${pct(threshold)} on ${acceptedById.size} credible source(s).`);
      emit({ phase: 'converge', detail: `Converged at ${pct(lastConfidence)} on ${acceptedById.size} credible source(s).`, meta: { confidence: lastConfidence, accepted: acceptedById.size } });
      return { status: 'CONFIDENT', answer: lastAnswer, confidence: lastConfidence, converged: true, rounds, acceptedSources: [...acceptedById.values()], rejectedSources: rejected, trace };
    }
  }

  trace.push(`exhausted ${maxRounds} round(s) below threshold ${pct(threshold)} — honest low-confidence result on ${acceptedById.size} credible source(s); Solomon does not fake a confident answer.`);
  emit({ phase: 'insufficient', detail: `Not enough credible sources after ${rounds} round(s) — Solomon will not fake confidence.`, meta: { accepted: acceptedById.size } });
  return { status: 'INSUFFICIENT_EVIDENCE', answer: lastAnswer, confidence: lastConfidence, converged: false, rounds, acceptedSources: [...acceptedById.values()], rejectedSources: rejected, trace };
}

export { KEEP_SEARCHING_DIRECTIVE };
