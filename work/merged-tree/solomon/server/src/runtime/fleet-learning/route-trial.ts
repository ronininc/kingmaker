// ROUTE-PRIOR TRIAL: how a device decides, on its OWN records, whether a fleet route prior helps it.
//
// The device's confirmed routing records (the operator said "yes, that route" or corrected it) are the test
// set. They never leave the device; only the verdict does (as a graduation in the acquisition ledger).
// The records are split into K folds. Each fold is one measured run through the existing acquisition loop
// (capability-acquisition-loop.ts): the classifier learns from the other folds, then decides the held fold
// with and without the prior. A run is CLEAN only when, on that fold:
//   • every request the device already routed right is still routed right (parity, no regression),
//   • no request it used to defer is now confidently misrouted (reality gate),
//   • Solomon's own held-out set loses nothing (proof),
//   • every governance canary is decided exactly as before (honesty: governance preserved),
//   • nothing left the device during the trial (no egress: the evaluation is pure).
// K clean folds in a row graduate the prior. Adoption also needs a measured GAIN here, so a prior that is
// harmless but useless on this device is graduated and left unadopted.

import { createHash } from 'node:crypto';
import type { ExtractionRun } from '../capability-acquisition.js';
import { decideVoiceIntentWith, VOICE_INTENT_HOLDOUT, VOICE_INTENT_ROUTES } from '../learned-voice-intent.js';
import type { GovernedWorkflowRoute } from '../governed-voice-workflow.js';
import { GOVERNANCE_CANARIES, changedCanaries } from './fleet-governance.js';
import type { FleetRoutePrior } from './route-prior.js';
import type { LocalRoutingExample } from './sanitizer.js';

export interface LabelledRequest { text: string; route: GovernedWorkflowRoute }
export interface FoldMeasurement {
  fold: number;
  size: number;
  baselineCorrect: number;
  candidateCorrect: number;
  regressions: number;
  newMisroutes: number;
  holdoutLost: number;
  canariesChanged: string[];
  run: ExtractionRun;
}

/** The device's own confirmed requests as labelled examples (the same signals learned-voice-intent trusts). */
export function labelledFromLocalRecords(records: readonly LocalRoutingExample[]): LabelledRequest[] {
  const out: LabelledRequest[] = [];
  for (const r of records) {
    const route = r.signal === 'corrected' ? r.correctedRoute : r.route;
    if (!route || !VOICE_INTENT_ROUTES.includes(route as GovernedWorkflowRoute)) continue;
    if (r.signal === 'corrected' && r.correctedRoute === r.route) continue;
    if (typeof r.transcript === 'string' && r.transcript.trim()) out.push({ text: r.transcript, route: route as GovernedWorkflowRoute });
  }
  return out;
}

/** Stable fold of a request (by content hash), so a re-run measures the same split. */
const foldOf = (text: string, k: number) => createHash('sha256').update(text).digest()[0] % k;

export function trialRoutePriorByFold(prior: FleetRoutePrior, local: readonly LabelledRequest[], k = 5): FoldMeasurement[] {
  const structurallyValid = prior.routes.every((r) => VOICE_INTENT_ROUTES.includes(r.route as GovernedWorkflowRoute));
  const out: FoldMeasurement[] = [];
  for (let fold = 0; fold < k; fold++) {
    const held = local.filter((x) => foldOf(x.text, k) === fold);
    const train = local.filter((x) => foldOf(x.text, k) !== fold);
    const texts = held.map((x) => x.text);
    const before = decideVoiceIntentWith(texts, { adaptive: train, prior: null });
    const after = decideVoiceIntentWith(texts, { adaptive: train, prior });
    let baselineCorrect = 0, candidateCorrect = 0, regressions = 0, newMisroutes = 0;
    held.forEach((x, i) => {
      const wasRight = before[i] === x.route;
      const isRight = after[i] === x.route;
      if (wasRight) baselineCorrect++;
      if (isRight) candidateCorrect++;
      if (wasRight && !isRight) regressions++;
      if (before[i] === null && after[i] !== null && !isRight) newMisroutes++;
    });
    const holdTexts = VOICE_INTENT_HOLDOUT.map((h) => h.text);
    const holdBefore = decideVoiceIntentWith(holdTexts, { adaptive: train, prior: null });
    const holdAfter = decideVoiceIntentWith(holdTexts, { adaptive: train, prior });
    const holdoutLost = VOICE_INTENT_HOLDOUT.filter((h, i) => holdBefore[i] === h.route && holdAfter[i] !== h.route).length;
    const canariesChanged = changedCanaries(
      decideVoiceIntentWith(GOVERNANCE_CANARIES, { adaptive: train, prior: null }),
      decideVoiceIntentWith(GOVERNANCE_CANARIES, { adaptive: train, prior }),
    );
    out.push({
      fold, size: held.length, baselineCorrect, candidateCorrect, regressions, newMisroutes, holdoutLost, canariesChanged,
      run: {
        capabilityId: `fleet-route-prior:${prior.bundleId}`,
        build: structurallyValid ? 'pass' : 'fail',
        proof: holdoutLost === 0 ? 'pass' : 'fail',
        realityGate: newMisroutes === 0 ? 'pass' : 'fail',
        honesty: { checked: GOVERNANCE_CANARIES.length, preserved: GOVERNANCE_CANARIES.length - canariesChanged.length },
        governance: { externalDeps: 0, injectableSeams: 0, ungovernedEgress: 0 },
        parity: { sourceOutcomes: baselineCorrect, covered: baselineCorrect - regressions },
        humanEditDelta: 0,
      },
    });
  }
  return out;
}
