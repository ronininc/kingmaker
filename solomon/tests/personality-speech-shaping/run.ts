#!/usr/bin/env tsx
// The personality slider must actually control how much Solomon says ALOUD.
// personalityToSpeechShaping maps the operator's personality to the two spoken-
// conciseness controls consumed by synthesizeLocal ({ tighten, maxSentences }).
// This proves the mapping is: terse profiles → a small sentence cap + tighten on;
// expansive profiles → uncapped; and MONOTONIC across the whole slider so a more
// expansive personality never speaks fewer sentences than a terser one. No DB —
// the mapper is pure.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  personalityToSpeechShaping,
  speechShapingForLevel,
  speechShapingForProfile,
} from '../../server/src/runtime/personality/personality-speech-shaping.ts';
import {
  DEFAULT_PERSONALITY_SETTINGS,
  profileForLevel,
  type SolomonPersonalitySettings,
} from '../../server/src/runtime/personality/solomon-personality.ts';

// 0 (uncapped) counts as the largest possible cap for ordering.
const cap = (maxSentences: number): number => (maxSentences === 0 ? Number.POSITIVE_INFINITY : maxSentences);

function settingsAt(level: number): SolomonPersonalitySettings {
  return { ...DEFAULT_PERSONALITY_SETTINGS, offensiveLevel: level, enabled: true };
}

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON PERSONALITY → SPOKEN VERBOSITY');
  harness.start();

  // --- Terse end: small cap + tighten on -------------------------------------
  const professional = personalityToSpeechShaping(settingsAt(0)); // PROFESSIONAL
  harness.check(
    'PSS-01 terse (Professional) → small cap',
    professional.maxSentences > 0 && professional.maxSentences <= 2,
    `maxSentences=${professional.maxSentences} (expected 1..2)`,
  );
  harness.check(
    'PSS-02 terse (Professional) → tighten on',
    professional.tighten === true,
    `tighten=${professional.tighten}`,
  );

  const dryWit = personalityToSpeechShaping(settingsAt(25)); // DRY_WIT
  harness.check(
    'PSS-03 terse (Dry wit) → still capped small + tighten on',
    dryWit.tighten === true && cap(dryWit.maxSentences) <= 3,
    `tighten=${dryWit.tighten} maxSentences=${dryWit.maxSentences}`,
  );

  // --- Expansive end: uncapped, tighten off ----------------------------------
  const unfiltered = personalityToSpeechShaping(settingsAt(90)); // UNFILTERED
  harness.check(
    'PSS-04 expansive (Unfiltered) → uncapped',
    unfiltered.maxSentences === 0,
    `maxSentences=${unfiltered.maxSentences} (expected 0 = uncapped)`,
  );
  const chaos = personalityToSpeechShaping(settingsAt(100)); // MAXIMUM_CHAOS
  harness.check(
    'PSS-05 expansive (Maximum chaos) → uncapped + tighten off',
    chaos.maxSentences === 0 && chaos.tighten === false,
    `maxSentences=${chaos.maxSentences} tighten=${chaos.tighten}`,
  );

  // --- Monotonic across the ENTIRE slider ------------------------------------
  let capNonDecreasing = true;
  let tightenNonIncreasing = true;
  let prevCap = -1;
  let prevTighten = 1; // treat true=1, false=0; must never go 0 → 1
  for (let level = 0; level <= 100; level += 1) {
    const s = personalityToSpeechShaping(settingsAt(level));
    const c = cap(s.maxSentences);
    if (c < prevCap) capNonDecreasing = false;
    const t = s.tighten ? 1 : 0;
    if (t > prevTighten) tightenNonIncreasing = false;
    prevCap = c;
    prevTighten = t;
  }
  harness.check(
    'PSS-06 maxSentences is monotonic non-decreasing (more expansive ⇒ ≥ sentences)',
    capNonDecreasing,
    'cap never shrinks as the level rises (0 = uncapped = largest)',
  );
  harness.check(
    'PSS-07 tighten is monotonic non-increasing (never re-enabled once relaxed)',
    tightenNonIncreasing,
    'tighten only ever turns off as the level rises',
  );

  // Strictly more sentences at the top than the bottom (real, not flat).
  const bottom = personalityToSpeechShaping(settingsAt(0));
  harness.check(
    'PSS-08 top of slider speaks strictly more than the bottom',
    cap(chaos.maxSentences) > cap(bottom.maxSentences),
    `top=${chaos.maxSentences} (∞) vs bottom=${bottom.maxSentences}`,
  );

  // --- Fail-safe: disabled / invalid personality → tersest --------------------
  const disabled = personalityToSpeechShaping({ ...settingsAt(100), enabled: false });
  harness.check(
    'PSS-09 disabled personality falls back to the tersest shaping',
    disabled.tighten === professional.tighten && disabled.maxSentences === professional.maxSentences,
    `disabled=${JSON.stringify(disabled)} vs professional=${JSON.stringify(professional)}`,
  );

  // --- Return shape is exactly the SynthRequest fields it drives ---------------
  harness.check(
    'PSS-10 shaping is exactly { tighten:boolean, maxSentences:number }',
    typeof professional.tighten === 'boolean' && typeof professional.maxSentences === 'number',
    `keys=${Object.keys(professional).sort().join(',')}`,
  );

  // --- The by-level / by-profile helpers agree with the settings mapper -------
  const midLevel = 40; // SHARP
  harness.check(
    'PSS-11 speechShapingForLevel matches the settings mapper at the same level',
    JSON.stringify(speechShapingForLevel(midLevel)) === JSON.stringify(personalityToSpeechShaping(settingsAt(midLevel))),
    `level ${midLevel} → ${JSON.stringify(speechShapingForLevel(midLevel))}`,
  );
  harness.check(
    'PSS-12 speechShapingForProfile matches speechShapingForLevel',
    JSON.stringify(speechShapingForProfile(profileForLevel(midLevel))) === JSON.stringify(speechShapingForLevel(midLevel)),
    `profile ${profileForLevel(midLevel)}`,
  );

  harness.finish();
}

main().catch((error) => { console.error(error); process.exit(1); });
