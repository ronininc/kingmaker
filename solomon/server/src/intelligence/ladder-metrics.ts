// LADDER METRICS — the number that defines whether any of this is working.
//
// Solomon answers on a ladder, cheapest rung first:
//
//   1 DETERMINISTIC  a local tool settles it exactly (a clock, an arithmetic
//                    parser). Microseconds, no model, no network.
//   2 CACHE          this question was already answered. Zero cost.
//   3 RETRIEVAL      go and read real pages, quote them. Seconds, NO model.
//   4 SCAFFOLD       run retrieved evidence through the fixed method. No model.
//   5 MODEL          wake the model. Seconds AND gigabytes.
//
// Every answer that lands on rungs 1-4 costs no inference at all. So the single
// number that describes Solomon's efficiency is: WHAT FRACTION OF ANSWERS WOKE
// THE MODEL? Until that is measured, every efficiency claim — mine or anyone's —
// is a guess.
//
// ── WHAT THIS DELIBERATELY DOES NOT CLAIM ────────────────────────────────────
//
// It does not report joules. Nothing here can measure power draw, and inventing
// a "watts saved" figure would be exactly the confident fabrication the rest of
// this runtime exists to prevent. What it reports is countable: which rung
// answered, how long it took, and whether a model was invoked. Energy is
// discussed in terms of MODEL INVOCATIONS AVOIDED, which is a real count.
//
// ── RECORDED AT THE DECISION POINT ───────────────────────────────────────────
//
// The rung is recorded where the answer is actually produced, not inferred
// afterwards from its shape. A metric derived by guessing at its own inputs
// measures nothing.

export type LadderStep =
  | 'DETERMINISTIC'
  | 'CACHE'
  | 'RETRIEVAL'
  | 'SCAFFOLD'
  | 'MODEL'
  | 'UNANSWERED';

/** Rungs that cost no model inference. The whole point of the ladder. */
export const NO_MODEL_STEPS: readonly LadderStep[] = ['DETERMINISTIC', 'CACHE', 'RETRIEVAL', 'SCAFFOLD'];

export interface LadderEvent {
  step: LadderStep;
  durationMs: number;
  /** TRUE only when a model actually ran. Never inferred from the step name. */
  modelInvoked: boolean;
  /** Pages fetched, when the answer came from reading. */
  pagesFetched?: number;
  at: string;
}

export interface LadderReport {
  total: number;
  byStep: Record<LadderStep, number>;
  /** Answers produced with no model inference at all. */
  withoutModel: number;
  withoutModelPercent: number;
  /** Model invocations this system did NOT have to make. The honest energy story. */
  invocationsAvoided: number;
  medianMs: number;
  p95Ms: number;
  /** Median duration per rung, so the cost of each is visible. */
  medianByStep: Partial<Record<LadderStep, number>>;
  headline: string;
}

const events: LadderEvent[] = [];
const MAX_EVENTS = 5_000;

export function recordLadderStep(input: {
  step: LadderStep;
  durationMs: number;
  modelInvoked: boolean;
  pagesFetched?: number;
  now?: () => number;
}): LadderEvent {
  const event: LadderEvent = {
    step: input.step,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    modelInvoked: input.modelInvoked === true,
    pagesFetched: input.pagesFetched,
    at: new Date(input.now ? input.now() : Date.now()).toISOString(),
  };
  events.push(event);
  // Bounded: this runs on an 8GB machine and a metrics buffer that grows without
  // limit would be its own efficiency problem.
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  return event;
}

export function resetLadderMetrics(): void { events.length = 0; }
export function ladderEvents(): readonly LadderEvent[] { return events; }

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

export function buildLadderReport(): LadderReport {
  const byStep: Record<LadderStep, number> = {
    DETERMINISTIC: 0, CACHE: 0, RETRIEVAL: 0, SCAFFOLD: 0, MODEL: 0, UNANSWERED: 0,
  };
  for (const e of events) byStep[e.step] += 1;

  const total = events.length;
  // Counted from the RECORDED FACT of whether a model ran, not from the rung
  // label — a mislabelled rung must not be able to inflate this number.
  const withoutModel = events.filter((e) => !e.modelInvoked).length;
  const withoutModelPercent = total === 0 ? 0 : Number(((withoutModel / total) * 100).toFixed(1));

  const durations = events.map((e) => e.durationMs).sort((a, b) => a - b);
  const medianByStep: Partial<Record<LadderStep, number>> = {};
  for (const step of Object.keys(byStep) as LadderStep[]) {
    const forStep = events.filter((e) => e.step === step).map((e) => e.durationMs);
    if (forStep.length > 0) medianByStep[step] = median(forStep);
  }

  const headline = total === 0
    ? 'No answers recorded yet, so there is nothing to report. Any efficiency claim right now would be a guess.'
    : `${withoutModelPercent}% of ${total} answer(s) were produced without waking a model — ${withoutModel} model invocation(s) avoided.`;

  return {
    total,
    byStep,
    withoutModel,
    withoutModelPercent,
    invocationsAvoided: withoutModel,
    medianMs: median(durations),
    p95Ms: percentile(durations, 95),
    medianByStep,
    headline,
  };
}

/** The operator-facing view. Shows the cost of each rung so the ladder is visible. */
export function renderLadderReport(report: LadderReport): string {
  const lines: string[] = [report.headline];
  if (report.total === 0) return lines.join('\n');

  lines.push('');
  lines.push('Where answers landed:');
  const order: LadderStep[] = ['DETERMINISTIC', 'CACHE', 'RETRIEVAL', 'SCAFFOLD', 'MODEL', 'UNANSWERED'];
  const label: Record<LadderStep, string> = {
    DETERMINISTIC: '1 local tool  ',
    CACHE:         '2 cache       ',
    RETRIEVAL:     '3 read pages  ',
    SCAFFOLD:      '4 method      ',
    MODEL:         '5 MODEL       ',
    UNANSWERED:    '  no answer   ',
  };
  for (const step of order) {
    const count = report.byStep[step];
    if (count === 0) continue;
    const share = ((count / report.total) * 100).toFixed(0);
    const ms = report.medianByStep[step];
    lines.push(`  ${label[step]} ${String(count).padStart(4)}  ${share.padStart(3)}%   median ${ms}ms`);
  }
  lines.push('');
  lines.push(`Overall median ${report.medianMs}ms, 95th percentile ${report.p95Ms}ms.`);
  if (report.byStep.MODEL === 0 && report.total > 0) {
    lines.push('No answer in this window required a model.');
  }
  return lines.join('\n');
}
