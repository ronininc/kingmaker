// LADDER LEARNING — the ladder widens itself from use.
//
// The founder's idea, and it beats a scheduled sweep: every answered question is
// ALREADY a knowledge-acquisition event. Solomon searches, fetches four pages,
// ranks them by source quality, extracts passages — and then throws all of it
// away and re-derives it next time. That is the actual waste, and a monthly
// batch refresh does not touch it because it re-checks beliefs nobody asked
// about while the questions actually being asked stay expensive forever.
//
// So: observe what gets asked, and PROMOTE the stable answers down the ladder.
//
//   asked once            -> rung 3, fetch and read.        ~6,900ms
//   asked again           -> rung 2, cache.                        0ms
//   asked repeatedly AND
//   answered consistently -> rung 1, a stored fact with sources.  ~1ms
//
// A question that keeps being asked and keeps getting the same answer is, by
// definition, settled general knowledge. It should cost what a clock costs.
//
// ── THE GUARD THAT MAKES THIS SAFE ───────────────────────────────────────────
//
// Promotion requires STABILITY, not popularity. A question asked twenty times
// that yields a different figure every time is a volatile fact, and promoting it
// would bake one arbitrary reading in as permanent truth — a wrong answer served
// instantly forever, which is worse than a slow right one. So a belief is only
// promoted when INDEPENDENT observations agree, and never when the question is
// time-sensitive.
//
// Nothing here is a model. It is counting and comparison.

import { isCacheable } from './evidence-cache.js';
import { matchDomain } from './domain-frameworks.js';

export interface ObservedAnswer {
  /** Figures found, when the answer carried any. */
  low?: number;
  high?: number;
  unit?: string;
  sources: string[];
  domains: string[];
  at: string;
}

export interface ObservedQuestion {
  key: string;
  /** The question as first asked, for the operator to recognise. */
  exemplar: string;
  timesAsked: number;
  observations: ObservedAnswer[];
  domain: string | null;
}

export interface PromotionVerdict {
  promote: boolean;
  reason: string;
}

export interface PromotionCandidate {
  question: ObservedQuestion;
  value?: { low: number; high: number; unit: string };
  sources: string[];
  verdict: PromotionVerdict;
}

/** Times a question must be asked before promotion is even considered. */
export const MIN_ASKS_FOR_PROMOTION = 3;
/** Independent observations that must agree. */
export const MIN_AGREEING_OBSERVATIONS = 2;
/** How far two readings may differ and still count as agreeing. */
export const AGREEMENT_TOLERANCE = 0.2;

const observed = new Map<string, ObservedQuestion>();
const MAX_TRACKED = 2_000;

function normalise(question: string): string {
  return String(question ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

export function resetLadderLearning(): void { observed.clear(); }
export function observedQuestions(): ObservedQuestion[] { return [...observed.values()]; }

/**
 * Record that a question was answered, and what it was answered WITH. Called on
 * every grounded answer — the observation is free because the work already
 * happened.
 */
export function observeAnswer(question: string, answer: Omit<ObservedAnswer, 'at'> & { at?: string }): ObservedQuestion {
  const key = normalise(question);
  const existing = observed.get(key);
  const observation: ObservedAnswer = { ...answer, at: answer.at ?? new Date().toISOString() };

  if (existing) {
    existing.timesAsked += 1;
    existing.observations.push(observation);
    // Keep only recent observations; an ancient reading is not evidence of today.
    if (existing.observations.length > 6) existing.observations.splice(0, existing.observations.length - 6);
    return existing;
  }

  if (observed.size >= MAX_TRACKED) {
    // Evict the least-asked. Bounded, because this runs on an 8GB machine.
    let leanest: string | null = null;
    let fewest = Infinity;
    for (const [k, v] of observed) if (v.timesAsked < fewest) { fewest = v.timesAsked; leanest = k; }
    if (leanest) observed.delete(leanest);
  }

  const entry: ObservedQuestion = {
    key,
    exemplar: String(question ?? '').trim(),
    timesAsked: 1,
    observations: [observation],
    domain: matchDomain(question)?.domain ?? null,
  };
  observed.set(key, entry);
  return entry;
}

/** Do two readings agree closely enough to count as the same finding? */
export function readingsAgree(a: ObservedAnswer, b: ObservedAnswer, tolerance = AGREEMENT_TOLERANCE): boolean {
  if (a.low === undefined || b.low === undefined) return false;
  if (a.unit !== b.unit) return false;
  const midA = ((a.low ?? 0) + (a.high ?? a.low ?? 0)) / 2;
  const midB = ((b.low ?? 0) + (b.high ?? b.low ?? 0)) / 2;
  const base = Math.max(Math.abs(midA), Math.abs(midB));
  if (base === 0) return midA === midB;
  return Math.abs(midA - midB) / base <= tolerance;
}

/**
 * Should this question be promoted to a stored fact? Deliberately strict — the
 * cost of a wrong promotion is a confident wrong answer served forever.
 */
export function shouldPromote(question: ObservedQuestion): PromotionVerdict {
  if (question.timesAsked < MIN_ASKS_FOR_PROMOTION) {
    return { promote: false, reason: `Asked ${question.timesAsked} time(s); promotion needs ${MIN_ASKS_FOR_PROMOTION}.` };
  }
  const volatility = isCacheable(question.exemplar);
  if (!volatility.cacheable) {
    // The same rule that governs the cache governs promotion: anything about the
    // present moment must never become a stored fact.
    return { promote: false, reason: `Time-sensitive, so it can never be stored as settled: ${volatility.reason}` };
  }

  const withFigures = question.observations.filter((o) => o.low !== undefined);
  if (withFigures.length < MIN_AGREEING_OBSERVATIONS) {
    return { promote: false, reason: `Only ${withFigures.length} observation(s) carried a checkable figure; ${MIN_AGREEING_OBSERVATIONS} are needed to establish stability.` };
  }

  // Every pair must agree. One outlier means the fact is not settled.
  for (let i = 0; i < withFigures.length; i += 1) {
    for (let j = i + 1; j < withFigures.length; j += 1) {
      if (!readingsAgree(withFigures[i]!, withFigures[j]!)) {
        return { promote: false, reason: 'Independent readings disagree, so this is not settled knowledge. That disagreement is itself the finding.' };
      }
    }
  }

  const distinctSources = new Set(question.observations.flatMap((o) => o.sources)).size;
  if (distinctSources < 2) {
    return { promote: false, reason: 'Every reading came from the same source, so agreement proves nothing.' };
  }

  return { promote: true, reason: `Asked ${question.timesAsked} times, ${withFigures.length} independent readings agree across ${distinctSources} sources.` };
}

/**
 * Questions ready to become stored facts. These are PROPOSALS — the operator
 * approves, exactly as with the monthly refresh, because promoting a belief is
 * the same kind of act as changing one.
 */
export function promotionCandidates(): PromotionCandidate[] {
  const candidates: PromotionCandidate[] = [];
  for (const question of observed.values()) {
    const verdict = shouldPromote(question);
    if (!verdict.promote) continue;
    const withFigures = question.observations.filter((o) => o.low !== undefined);
    const lows = withFigures.map((o) => o.low!);
    const highs = withFigures.map((o) => o.high ?? o.low!);
    candidates.push({
      question,
      value: { low: Math.min(...lows), high: Math.max(...highs), unit: withFigures[0]!.unit ?? '' },
      sources: [...new Set(question.observations.flatMap((o) => o.sources))],
      verdict,
    });
  }
  return candidates.sort((a, b) => b.question.timesAsked - a.question.timesAsked);
}

export interface LearningReport {
  tracked: number;
  totalAsks: number;
  /** Questions asked more than once — where promotion pays off. */
  repeated: number;
  candidates: PromotionCandidate[];
  /** Asked often but NOT promotable, with why. This is the useful half. */
  blocked: Array<{ exemplar: string; timesAsked: number; reason: string }>;
  headline: string;
}

export function buildLearningReport(): LearningReport {
  const all = [...observed.values()];
  const candidates = promotionCandidates();
  const blocked = all
    .filter((q) => q.timesAsked >= MIN_ASKS_FOR_PROMOTION)
    .map((q) => ({ q, v: shouldPromote(q) }))
    .filter(({ v }) => !v.promote)
    .map(({ q, v }) => ({ exemplar: q.exemplar, timesAsked: q.timesAsked, reason: v.reason }))
    .sort((a, b) => b.timesAsked - a.timesAsked);

  const totalAsks = all.reduce((sum, q) => sum + q.timesAsked, 0);
  const repeated = all.filter((q) => q.timesAsked > 1).length;

  const headline = all.length === 0
    ? 'Nothing observed yet.'
    : `${all.length} distinct question(s) over ${totalAsks} ask(s); ${repeated} asked more than once. ${candidates.length} ready to promote to instant answers, ${blocked.length} asked often but not settled enough.`;

  return { tracked: all.length, totalAsks, repeated, candidates, blocked, headline };
}

export function renderLearningReport(report: LearningReport): string {
  const lines: string[] = [report.headline];
  if (report.candidates.length > 0) {
    lines.push('');
    lines.push('Ready to become instant answers (needs your approval):');
    for (const c of report.candidates.slice(0, 10)) {
      const v = c.value;
      lines.push(`  • "${c.question.exemplar}"`);
      lines.push(`      ${v ? `${v.low}-${v.high}${v.unit}` : 'no figure'} — ${c.verdict.reason}`);
    }
  }
  if (report.blocked.length > 0) {
    lines.push('');
    lines.push('Asked often but NOT settled — these stay expensive on purpose:');
    for (const b of report.blocked.slice(0, 6)) {
      lines.push(`  • "${b.exemplar}" (${b.timesAsked}x) — ${b.reason}`);
    }
  }
  return lines.join('\n');
}
