// Personality → SPOKEN VERBOSITY. The personality slider already shapes DELIVERY
// (tone, asides, TTS pace). This maps the same profile to how MUCH Solomon says
// aloud, so a terse personality speaks in a couple of tight sentences and an
// expansive one is allowed to breathe. It is a PRESENTATION control only: it
// bounds the spoken rendering (fewer sentences, filler collapsed) and never
// changes facts, numbers, warnings, evidence, or action classification — those
// live in the composed answer and its critical warnings, which the synthesis
// controls (`tighten`, `capSpeechToSentences`) preserve.
//
// The two spoken-conciseness controls themselves live in voice-text-normalize
// (tightenForSpeech / capSpeechToSentences) and are consumed by synthesizeLocal
// via SynthRequest.{ tighten, maxSentences }. This module only DRIVES those two
// fields from the operator's personality — it does not reimplement them.

import {
  profileForLevel,
  type PersonalityProfile,
  type SolomonPersonalitySettings,
} from './solomon-personality.js';

export interface SpeechShaping {
  /** Collapse verbose preambles/filler into tight clauses before synthesis. */
  tighten: boolean;
  /** Hard sentence cap for the spoken answer; 0 means uncapped (let it breathe). */
  maxSentences: number;
}

// Per-profile spoken verbosity. Two invariants hold BY CONSTRUCTION so the
// slider behaves predictably end to end:
//   • maxSentences is MONOTONIC NON-DECREASING as the profile gets more
//     expansive, where 0 (uncapped) is treated as the largest value. A more
//     expansive personality therefore never speaks FEWER sentences than a
//     terser one.
//   • tighten is MONOTONIC NON-INCREASING: it is on wherever delivery is capped
//     hard (terse), and off once the profile is allowed to ramble.
// Terse end (Professional/Dry wit/Sharp) → a few tight sentences. Expansive end
// (Unfiltered/Maximum chaos) → uncapped, so callbacks and asides survive.
const PROFILE_SHAPING: Record<PersonalityProfile, SpeechShaping> = {
  PROFESSIONAL:      { tighten: true,  maxSentences: 2 },
  DRY_WIT:           { tighten: true,  maxSentences: 3 },
  SHARP:             { tighten: true,  maxSentences: 4 },
  PROFANITY_ENABLED: { tighten: false, maxSentences: 5 },
  IRREVERENT:        { tighten: false, maxSentences: 7 },
  UNFILTERED:        { tighten: false, maxSentences: 0 },
  MAXIMUM_CHAOS:     { tighten: false, maxSentences: 0 },
};

/** Spoken verbosity for an explicit profile. */
export function speechShapingForProfile(profile: PersonalityProfile): SpeechShaping {
  return { ...(PROFILE_SHAPING[profile] ?? PROFILE_SHAPING.PROFESSIONAL) };
}

/** Spoken verbosity for a raw 0..100 personality level. */
export function speechShapingForLevel(level: number): SpeechShaping {
  return speechShapingForProfile(profileForLevel(level));
}

/**
 * Pure mapper: the operator's personality settings → the spoken-verbosity fields
 * of a SynthRequest ({ tighten, maxSentences }). A disabled or absent personality
 * speaks in the plainest, tersest form (Professional) — the fail-safe default.
 *
 * Deliberately depends on the personality module only, so it can be imported by
 * any synth call site (the voice-tts route, mesh transport) without dragging in
 * runtime/orchestration state.
 */
export function personalityToSpeechShaping(settings: SolomonPersonalitySettings): SpeechShaping {
  const enabled = !!settings && settings.enabled === true;
  const level = enabled && Number.isFinite(settings.offensiveLevel) ? settings.offensiveLevel : 0;
  return speechShapingForLevel(level);
}
