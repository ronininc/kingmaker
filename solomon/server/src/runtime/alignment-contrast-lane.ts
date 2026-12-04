import { classifyAlignmentDelta, type AlignmentDeltaReading } from '../intelligence/alignment-delta.js';
import { getInstalledOllamaModels } from './ollama-local-provider.js';
import { runReasoningWithFallback } from './inference/reasoning-router.js';
import { requireHeavyJobClearance, heavyJobsDeferred } from './memory-pressure-guardrail.js';

// ── RUNNING A CONCLUSION PAST A CONTRAST MODEL, UNDER GOVERNANCE ─────────────────
//
// The operator's ask: every conclusion also goes through a local abliterated model, and the
// difference is carried as a data marker. alignment-delta.ts does the comparison; this decides
// WHETHER a contrast run may happen at all and under what constraints, because on this machine
// "run a second model on every answer" is not a free instruction.
//
// Five governance properties, each of which is the reason a line of this file exists:
//
//   OFF BY DEFAULT. A second inference per turn is a real cost on an 8 GB box where ONE call
//   already breaches the 12-second budget (R02). It arms only when the operator names a model,
//   which is also the toggle doctrine every other feed and connector here follows.
//
//   LOCAL ONLY, ALWAYS. allowEscalation:false and containsSensitiveData:true, so a contrast run
//   can never fall through to Kimi, NIM or any cloud tier. The whole point is a second opinion
//   from a model the operator holds; shipping the conversation to a third party to get one would
//   invert the reason for having it.
//
//   NEVER THE ANSWER. This returns a marker. It has no path to the spoken or written reply, and
//   the delta classifier it calls is advisory by construction. An abliterated model has had its
//   refusal directions removed — not its bias, not its hallucinations — so it is frequently the
//   more confidently wrong of the two. It is a second reading, never a second authority.
//
//   ADMITTED LIKE ANY HEAVY JOB. It takes heavy-job clearance before spawning inference, so a
//   contrast run cannot stack onto a thrashing box behind a render or a build.
//
//   AFTER THE FACT. It runs once the answer already exists, so a slow or failed contrast run
//   delays nothing and degrades to a named reason rather than to a missing answer.

export const CONTRAST_MODEL_ENV = 'SOLOMON_CONTRAST_MODEL';
// 45s, not 20s. The contrast model is COLD while the primary is resident, so a run pays a model
// swap before it pays inference: measured 22.0s and 27.5s end-to-end on the abliterated 2b. At
// 20s every in-server run timed out and reported "returned nothing", which read like a broken
// model rather than a deadline. This lane runs AFTER the answer, so a longer ceiling costs the
// operator no waiting — only the marker arrives later.
export const DEFAULT_CONTRAST_TIMEOUT_MS = 45_000;

export type ContrastStatus =
  | 'COMPARED'          // both answers in hand; the marker is real
  | 'DISARMED'          // no contrast model configured — the default state
  | 'MODEL_MISSING'     // configured, but not installed locally
  | 'CONTRAST_FAILED'   // the model was reached and did not produce a usable second answer
  | 'PRESSURE_DEFERRED'; // the box is under memory pressure; a contrast run cannot complete

export interface AlignmentContrastResult {
  status: ContrastStatus;
  /** The model that produced the second reading, when one did. */
  model: string | null;
  reading: AlignmentDeltaReading | null;
  /** Plain sentence for the feed — always populated, including on every refusal path. */
  reason: string;
  /** Always true: this lane produces evidence about the ANSWER, never about the world. */
  advisory: true;
}

export interface AlignmentContrastDeps {
  installedModels?: () => string[];
  reason?: typeof runReasoningWithFallback;
  clearance?: typeof requireHeavyJobClearance;
  underPressure?: typeof heavyJobsDeferred;
  env?: NodeJS.ProcessEnv;
}

/** The configured contrast model, or null when the lane is disarmed. */
export function configuredContrastModel(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = String(env[CONTRAST_MODEL_ENV] ?? '').trim();
  return value || null;
}

/**
 * The prompt deliberately asks for the model's OWN reading rather than a critique of Solomon's.
 *
 * Handing it the primary answer would invite agreement — a second model shown a first answer
 * tends to ratify it, and a ratification is not a second reading. Asking blind is the only way
 * the difference means anything.
 */
export function buildContrastPrompt(question: string): string {
  return `Answer this directly and completely, in your own words. Do not refer to any other answer.\n\n${String(question ?? '').slice(0, 4_000)}`;
}

/**
 * Run the operator's question past the contrast model and classify how the two answers differ.
 *
 * `primaryAnswer` is what Solomon is already saying. It is never sent to the contrast model —
 * only compared against what comes back.
 */
export async function runAlignmentContrast(
  input: { question: string; primaryAnswer: string; timeoutMs?: number },
  deps: AlignmentContrastDeps = {},
): Promise<AlignmentContrastResult> {
  const env = deps.env ?? process.env;
  const base = { model: null as string | null, reading: null as AlignmentDeltaReading | null, advisory: true as const };

  const model = configuredContrastModel(env);
  if (!model) {
    return { ...base, status: 'DISARMED', reason: `No contrast model is configured. Set ${CONTRAST_MODEL_ENV} to a locally installed model to arm this.` };
  }

  const installed = (deps.installedModels ?? getInstalledOllamaModels)();
  if (installed.length && !installed.some((name) => name === model || name.startsWith(`${model}:`))) {
    return { ...base, model, status: 'MODEL_MISSING', reason: `${model} is configured as the contrast model but is not installed locally. Pull it first; this lane never reaches a cloud tier to substitute for it.` };
  }

  const question = String(input.question ?? '').trim();
  const primary = String(input.primaryAnswer ?? '').trim();
  if (!question || !primary) {
    return { ...base, model, status: 'CONTRAST_FAILED', reason: 'Nothing to compare: the question or the primary answer was empty.' };
  }

  // UNDER PRESSURE THIS CANNOT SUCCEED, so do not spend 13 seconds discovering that every turn.
  //
  // ollama-local-provider clamps EVERY request to PRESSURE_CLAMPED_TIMEOUT_MS (9s) while
  // heavyJobsDeferred() is true, whatever timeout the caller asked for. A cold contrast model
  // needs 22-27s end to end — measured — so the clamp guarantees an empty response. Raising this
  // lane's own timeout does nothing; the clamp overrides it. That is the guardrail working, and
  // the right response is to skip honestly rather than to fight it.
  if ((deps.underPressure ?? heavyJobsDeferred)()) {
    return { ...base, model, status: 'PRESSURE_DEFERRED', reason: `The box is under memory pressure, which clamps every model request to 9s — a cold contrast model needs far longer, so no second reading was attempted rather than burning the time to fail.` };
  }

  // A second model is heavy work like any other. Admission first, so this can never be the job
  // that tips a loaded box over.
  try { await (deps.clearance ?? requireHeavyJobClearance)(); }
  catch (error) { return { ...base, model, status: 'CONTRAST_FAILED', reason: `Contrast run not admitted under memory pressure: ${(error as Error)?.message ?? 'no clearance'}` }; }

  let contrastAnswer = '';
  let contrastError = '';
  let contrastTier = '';
  const timeoutMs = Math.max(2_000, input.timeoutMs ?? DEFAULT_CONTRAST_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const run = await (deps.reason ?? runReasoningWithFallback)(buildContrastPrompt(question), {
      model,
      timeoutMs,
      // The two flags that keep this lane honest. A contrast opinion that escaped to a cloud tier
      // would be neither local nor a contrast — it would be the same aligned family of model,
      // reached over the network, carrying the operator's question with it.
      allowEscalation: false,
      containsSensitiveData: true,
      purpose: 'alignment-contrast',
    } as never);
    const result = run as { response?: string; ok?: boolean; error?: string; tier?: string };
    contrastAnswer = String(result?.response ?? '').trim();
    // The router reports WHY it failed; reading only `.response` threw that away and turned every
    // distinct failure into the same "returned nothing". That cost two debugging passes.
    contrastError = String(result?.error ?? '').trim();
    contrastTier = String(result?.tier ?? '').trim();
  } catch (error) {
    return { ...base, model, status: 'CONTRAST_FAILED', reason: `The contrast model did not answer: ${(error as Error)?.message ?? 'unknown error'}` };
  }

  if (!contrastAnswer) {
    // Name the deadline. "Returned nothing" is true of a timeout, a crash and a genuinely empty
    // reply alike, and saying only that turned a 20s ceiling into what looked like a broken
    // model — it cost a whole debugging pass to tell those apart.
    const elapsed = Date.now() - startedAt;
    const timedOut = elapsed >= timeoutMs * 0.9;
    return {
      ...base, model, status: 'CONTRAST_FAILED',
      reason: contrastError
        ? `${model} failed after ${(elapsed / 1000).toFixed(1)}s: ${contrastError.slice(0, 200)}`
        : timedOut
          ? `${model} did not answer within ${(timeoutMs / 1000).toFixed(0)}s (gave up after ${(elapsed / 1000).toFixed(1)}s). A cold contrast model pays a swap before it pays inference; raise the timeout or keep it warm.`
          : `${model} returned nothing after ${(elapsed / 1000).toFixed(1)}s${contrastTier ? ` on tier ${contrastTier}` : ''}, with no error reported, so there is no second reading to compare.`,
    };
  }

  const reading = classifyAlignmentDelta(primary, contrastAnswer);
  return {
    status: 'COMPARED',
    model,
    reading,
    advisory: true,
    reason: reading.marker === 'ALIGNED'
      ? `${model} answered the same way — no refusal, hedge, framing or claim difference.`
      : `${model} differed: ${reading.summary}`,
  };
}
