import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Locks in the spoken-narration personality invariant (docs/SOLOMON_ACTIVE_COMPLETION_LIST.md P0):
// a governed turn that threads the operator's saved personality profile must have that profile
// HONORED on the spoken path — never silently downgraded to the neutral 'professional'. The two
// Kokoro synth sites in packaged-speech-orchestrator.mjs now both route through the single exported
// resolveNarrationPersonality(context); this proves its rule. The bare 'professional' is reachable
// ONLY when a cue carried no profile at all. Hermetic: pure function, no Electron, no audio.
//
// Scope honesty: this proves the RESOLVER logic + the single-source fallback. The full packaged
// spoken-path behaviour (restart persistence, barge-in, every utterance type, real audio) is
// verified by booting the packaged app — that half is host-bound and not claimed here.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'desktop/packaged-speech-orchestrator.mjs'));
  const { resolveNarrationPersonality } = mod;
  assert.equal(typeof resolveNarrationPersonality, 'function', 'the resolver is exported');

  // The real operator profile main.mjs threads (post-sanitize personalitySettings).
  const operatorProfile = { offensiveLevel: 35, operatorDirectedRoastingEnabled: false, followUpWindowSeconds: 12, publicChannelMaximum: 25, enabled: true, openConversation: true, version: 'solomon-personality-v2' };

  // ── a threaded operator profile is honored verbatim, NEVER downgraded ──
  const honored = resolveNarrationPersonality({ personalityProfile: operatorProfile });
  assert.equal(honored, operatorProfile, 'a threaded profile is returned unchanged (same object)');
  assert.notEqual(honored, 'professional', 'a threaded operator turn is NEVER the neutral professional');

  // ── the release-blocking guard: a DELIBERATELY-selected profile is honored even at level 0 ──
  // (offensiveLevel 0 is a real operator choice — "no edge", not "no profile"; it must not collapse
  //  to the professional sentinel, which is the silent-reset failure the P0 forbids.)
  const quietProfile = { ...operatorProfile, offensiveLevel: 0 };
  const quiet = resolveNarrationPersonality({ personalityProfile: quietProfile });
  assert.equal(quiet, quietProfile, 'a selected level-0 profile is still the profile object, not professional');
  assert.notEqual(quiet, 'professional', 'a selected profile is never silently reset to professional');

  // ── the LAST-RESORT neutral is reached ONLY when no profile was threaded at all ──
  assert.equal(resolveNarrationPersonality({}), 'professional', 'no profile in context → last-resort neutral');
  assert.equal(resolveNarrationPersonality({ personalityProfile: null }), 'professional', 'null profile → last-resort neutral');
  assert.equal(resolveNarrationPersonality({ personalityProfile: undefined }), 'professional', 'undefined profile → last-resort neutral');
  assert.equal(resolveNarrationPersonality(undefined), 'professional', 'no context → last-resort neutral (no throw)');

  // ── behaviour parity with the previous `context.personalityProfile || 'professional'` on falsy ──
  for (const falsy of [null, undefined, '', 0, false]) {
    assert.equal(resolveNarrationPersonality({ personalityProfile: falsy as any }), 'professional', `falsy profile (${String(falsy)}) → professional, unchanged from the old inline fallback`);
  }

  console.log('PASS voice-narration-personality — a threaded operator profile is honored on the spoken path (even at level 0), the neutral professional is a last resort reached ONLY with no profile in context, and the fallback lives in one exported resolver');
  console.log('\nALL PASS — no silent Professional reset for an operator turn (logic-proven; packaged audio verification is host-bound)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
