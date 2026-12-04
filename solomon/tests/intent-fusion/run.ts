#!/usr/bin/env tsx
// INTENT FUSION — the advisory intent/urgency/wellbeing spine. The invariants that
// matter are not "does it score high" but: (1) it is ADVISORY — every reading
// carries advisoryOnly:true and it gates nothing; (2) the wellbeing nudge is a
// FACTUAL, lint-clean world-claim or it is SUPPRESSED (never a scold, never
// therapy-register, never manufactured urgency); (3) it is CHANNEL-AGNOSTIC and
// EXTENSIBLE — a registered interpreter contributes without touching the core; (4)
// it is robust — a throwing interpreter cannot break the turn.

import assert from 'node:assert/strict';
import {
  fuseIntent,
  advisorySpeechBias,
  registerIntentInterpreter,
  __resetIntentInterpreters,
  type IntentSignal,
} from '../../server/src/runtime/perception/intent-fusion.ts';
import { checkUtterance } from '../../server/src/intelligence/interaction-model.ts';
import type { CommunicationCues } from '../../server/src/runtime/mediapipe-task-context.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

const cues = (over: Partial<CommunicationCues>): CommunicationCues => ({
  faceDetected: true, poseDetected: true, handCount: 0, handsRaised: { left: false, right: false },
  speakerGeometry: {}, expressionCues: {}, identityInferred: false, rawLandmarksReturned: false, ...over,
});

// ── Advisory invariant ────────────────────────────────────────────────────────
const empty = fuseIntent({});
check('IF-01 empty context → zero urgency/load', empty.urgency === 0 && empty.load === 0);
check('IF-02 empty context → no nudge, no signals', empty.wellbeingNudge === null && empty.signals.length === 0);
check('IF-03 every reading is advisoryOnly:true', empty.advisoryOnly === true && fuseIntent({ text: 'do this NOW!!!' }).advisoryOnly === true);
check('IF-04 calm default personalization', empty.personalization.tonePriority === 'NORMAL' && empty.personalization.proactiveDepth === 'NORMAL');

// ── Text cadence → urgency ─────────────────────────────────────────────────────
const urgent = fuseIntent({ text: 'I need this ASAP, the deadline is today!!!' });
check('IF-05 urgent text raises urgency', urgent.urgency >= 0.6);
check('IF-06 urgent text → TERSE_FAST + MINIMAL', urgent.personalization.tonePriority === 'TERSE_FAST' && urgent.personalization.proactiveDepth === 'MINIMAL');
check('IF-07 urgent text infers speed need', urgent.needTags.includes('speed'));
check('IF-08 urgent signal carries an evidence-bound reason', urgent.signals.some((s) => s.channel === 'TEXT_CADENCE' && /urgency words|exclamation/.test(s.reason)));
check('IF-09 calm text stays calm', fuseIntent({ text: 'what were last month margins?' }).urgency === 0);

// ── Session load → wellbeing nudge (the governance-critical path) ───────────────
const heavy = fuseIntent({ sessionLoad: { turnsInWindow: 5, windowMinutes: 40, highStakesInWindow: 4, continuousMinutes: 95 } });
check('IF-10 heavy session raises load', heavy.load >= 0.6);
check('IF-11 heavy session emits a nudge', typeof heavy.wellbeingNudge === 'string' && heavy.wellbeingNudge!.length > 0);
check('IF-12 nudge cites a real number', /\d+/.test(heavy.wellbeingNudge ?? ''));
check('IF-13 nudge is LINT-CLEAN (no scold/therapy/urgency)', checkUtterance(heavy.wellbeingNudge ?? '').length === 0);
check('IF-14 nudge is not a second-person command', !/\byou\s+(?:must|need to|have to|should)\b/i.test(heavy.wellbeingNudge ?? ''));
check('IF-15 heavy session → STEADY tone (load, not urgency)', heavy.personalization.tonePriority === 'STEADY');

const highStakes = fuseIntent({ sessionLoad: { turnsInWindow: 3, windowMinutes: 25, highStakesInWindow: 5, continuousMinutes: 20 } });
check('IF-16 high-stakes run emits its own lint-clean nudge', typeof highStakes.wellbeingNudge === 'string' && checkUtterance(highStakes.wellbeingNudge!).length === 0);

// ── Suppression: high load with NO citable number → NO nudge ────────────────────
const noAnchor = fuseIntent({
  cues: cues({ expressionCues: { a: 0.9, b: 0.95, c: 0.9 } }),
  interactionSummaries: ['prior session: operator was under heavy pressure and frustrated and overwhelmed'],
});
check('IF-17 load is high from non-session channels', noAnchor.load >= 0.6);
check('IF-18 but no session number to cite → nudge SUPPRESSED', noAnchor.wellbeingNudge === null);

const moderate = fuseIntent({ sessionLoad: { turnsInWindow: 2, windowMinutes: 30, highStakesInWindow: 1, continuousMinutes: 55 } });
check('IF-19 a moderate stretch does NOT nag', moderate.wellbeingNudge === null);

// ── Nonverbal cues (geometry only) ─────────────────────────────────────────────
const gesture = fuseIntent({ cues: cues({ handCount: 2, handsRaised: { left: true, right: false } }) });
check('IF-20 raised/multiple hands → nonverbal urgency signal', gesture.signals.some((s) => s.channel === 'NONVERBAL_CUE' && (s.urgency ?? 0) > 0));
check('IF-21 nonverbal reason never claims identity', gesture.signals.every((s) => !/identity|who|name/i.test(s.reason)));
check('IF-22 no person visible → no nonverbal signals', fuseIntent({ cues: cues({ faceDetected: false, poseDetected: false }) }).signals.length === 0);

// ── Agreement bonus: two channels agreeing beat one ────────────────────────────
const oneChannel = fuseIntent({ text: 'urgent urgent' });
const twoChannels = fuseIntent({ text: 'urgent urgent', sessionLoad: { turnsInWindow: 8, windowMinutes: 4, highStakesInWindow: 0, continuousMinutes: 10 } });
check('IF-23 two agreeing urgency channels ≥ one alone', twoChannels.urgency >= oneChannel.urgency);

// ── Buildability: register a custom interpreter ────────────────────────────────
__resetIntentInterpreters();
const customInterpreter = (): IntentSignal[] => [{ channel: 'GAIT_MODEL', urgency: 0.8, needs: ['decision'], confidence: 0.9, reason: 'custom gait channel' }];
registerIntentInterpreter(customInterpreter);
const withCustom = fuseIntent({});
check('IF-24 a registered interpreter contributes to fusion', withCustom.signals.some((s) => s.channel === 'GAIT_MODEL') && withCustom.urgency > 0);
check('IF-25 custom need tag flows through', withCustom.needTags.includes('decision'));

// A throwing interpreter must never break the turn.
registerIntentInterpreter(() => { throw new Error('boom'); });
const survives = fuseIntent({ text: 'quick question' });
check('IF-26 a throwing interpreter is swallowed (turn survives)', survives.advisoryOnly === true);
__resetIntentInterpreters();

// ── advisorySpeechBias never widens verbosity ──────────────────────────────────
check('IF-27 urgent → tighten (never truncates the answer)', (() => { const b = advisorySpeechBias(urgent); return b.tighten === true && !('maxSentences' in b); })());
check('IF-28 calm → no speech bias imposed', Object.keys(advisorySpeechBias(empty)).length === 0);

// ── Determinism ────────────────────────────────────────────────────────────────
const d1 = fuseIntent({ text: 'ASAP!!', sessionLoad: { turnsInWindow: 3, windowMinutes: 10, highStakesInWindow: 4, continuousMinutes: 95 } });
const d2 = fuseIntent({ text: 'ASAP!!', sessionLoad: { turnsInWindow: 3, windowMinutes: 10, highStakesInWindow: 4, continuousMinutes: 95 } });
check('IF-29 deterministic', JSON.stringify(d1) === JSON.stringify(d2));

console.log(`\nintent-fusion ${passed}/${passed}`);
