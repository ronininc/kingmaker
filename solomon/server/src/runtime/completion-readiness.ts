// COMPLETION READINESS — Solomon's honest self-assessment of the two keystones for a standalone,
// "stands on its own two feet" Solomon: (A) it can EXTEND itself with a competent coding model, and
// (B) its VOICE is live-mature. Both gates are FAIL-CLOSED: they never report "done" without the
// real proof (a competent model producing a change that passes the target repo's own tests; real
// completed turns on actual hardware). This is the definition of done made checkable, so the system
// can tell the operator the truth about how far it is — and so Kingmaker's closed loop is only
// unlocked when self-extension is genuinely proven, not assumed.

// ── Keystone A: self-extend competence ──────────────────────────────────────

export type CodingModelCompetence = 'NONE' | 'STRUCTURE_ONLY' | 'COMPETENT';

/**
 * Classify the configured coding model. Conservative by design: a <=3B tier or a coder of unknown
 * size produces correct STRUCTURE, not correct LOGIC (the local-model provider says as much); only a
 * 7B+ code-specialised model (or a >=13B general model) is treated as COMPETENT for real edits. It
 * never over-claims — an unknown model is STRUCTURE_ONLY, not competent.
 */
export function classifyCodingModelCompetence(modelName: string | null | undefined): CodingModelCompetence {
  const m = String(modelName ?? '').trim().toLowerCase();
  if (!m) return 'NONE';
  const sizeMatch = m.match(/(\d+(?:\.\d+)?)\s*b\b/);
  const sizeB = sizeMatch ? Number(sizeMatch[1]) : NaN;
  const isCoder = /(?:coder|granite-code|deepseek-coder|codellama|starcoder|codegemma)/.test(m);
  if ((isCoder && Number.isFinite(sizeB) && sizeB >= 7) || (Number.isFinite(sizeB) && sizeB >= 13)) return 'COMPETENT';
  return 'STRUCTURE_ONLY';
}

export function currentCodingModelCompetence(env: NodeJS.ProcessEnv = process.env): CodingModelCompetence {
  return classifyCodingModelCompetence(env.SOLOMON_LOCAL_CODING_MODEL);
}

export interface SelfExtendReadiness {
  ready: boolean;
  competence: CodingModelCompetence;
  reason: string;
}

/**
 * The Kingmaker-readiness bar: a COMPETENT model AND a produced change that passes the target
 * repository's OWN tests. Anything less is not ready — and stays not ready by default.
 */
export function assessSelfExtendReadiness(input: { modelName: string | null | undefined; changeProduced: boolean; repoTestsPassed: boolean }): SelfExtendReadiness {
  const competence = classifyCodingModelCompetence(input.modelName);
  if (competence !== 'COMPETENT') {
    return { ready: false, competence, reason: `The configured coding model is ${competence}; a competent (7B+ code) model is required to self-extend.` };
  }
  if (!input.changeProduced) return { ready: false, competence, reason: 'No change was produced to evaluate.' };
  if (!input.repoTestsPassed) return { ready: false, competence, reason: "The produced change did not pass the target repository's own tests." };
  return { ready: true, competence, reason: "A competent model produced a change that passes the repo's own tests — self-extension is proven for this change." };
}

// ── Keystone B: voice live-maturity ─────────────────────────────────────────

export interface VoiceMaturity {
  mature: boolean;
  liveCompleted: number;
  liveFailed: number;
  reason: string;
}

/**
 * Voice is live-mature only when enough REAL turns (from voice-turns.jsonl on actual hardware) have
 * completed at a low failure rate. Zero live turns => not mature. Code recovery/observability being
 * done is necessary but NOT sufficient; this gate refuses to call voice done without live evidence.
 */
export function assessVoiceMaturity(input: { liveCompletedTurns: number; liveFailedTurns: number; minCompleted?: number; maxFailureRate?: number }): VoiceMaturity {
  const completed = Math.max(0, Math.trunc(input.liveCompletedTurns || 0));
  const failed = Math.max(0, Math.trunc(input.liveFailedTurns || 0));
  const total = completed + failed;
  const minCompleted = input.minCompleted ?? 20;
  const maxFailureRate = input.maxFailureRate ?? 0.05;
  if (total === 0) {
    return { mature: false, liveCompleted: completed, liveFailed: failed, reason: 'No live voice turn recorded yet — maturity requires real-hardware turns.' };
  }
  if (completed < minCompleted) {
    return { mature: false, liveCompleted: completed, liveFailed: failed, reason: `Only ${completed} live turns completed; ${minCompleted} required.` };
  }
  const failureRate = failed / total;
  if (failureRate > maxFailureRate) {
    return { mature: false, liveCompleted: completed, liveFailed: failed, reason: `Live failure rate ${(failureRate * 100).toFixed(1)}% exceeds the ${(maxFailureRate * 100).toFixed(0)}% bar.` };
  }
  return { mature: true, liveCompleted: completed, liveFailed: failed, reason: `${completed} live turns completed at ${(failureRate * 100).toFixed(1)}% failure — voice is live-mature.` };
}

// ── Composed: standalone-complete when BOTH keystones are proven ─────────────

export interface StandaloneCompletion {
  standaloneReady: boolean;
  keystoneA: SelfExtendReadiness;
  keystoneB: VoiceMaturity;
  reason: string;
}

export function assessStandaloneCompletion(input: {
  selfExtend: { modelName: string | null | undefined; changeProduced: boolean; repoTestsPassed: boolean };
  voice: { liveCompletedTurns: number; liveFailedTurns: number; minCompleted?: number; maxFailureRate?: number };
}): StandaloneCompletion {
  const keystoneA = assessSelfExtendReadiness(input.selfExtend);
  const keystoneB = assessVoiceMaturity(input.voice);
  const standaloneReady = keystoneA.ready && keystoneB.mature;
  const missing = [!keystoneA.ready ? 'self-extend' : null, !keystoneB.mature ? 'voice' : null].filter(Boolean);
  return {
    standaloneReady,
    keystoneA,
    keystoneB,
    reason: standaloneReady
      ? 'Both keystones proven — standalone I am self-extend-capable and voice-mature; Kingmaker\'s closed loop may be opened.'
      : `Not standalone-complete: ${missing.join(' + ')} not yet proven.`,
  };
}
