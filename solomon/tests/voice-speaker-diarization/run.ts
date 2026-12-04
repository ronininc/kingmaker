#!/usr/bin/env tsx
/**
 * VOICE SPEAKER DIARIZATION + LIVE SPEAKER-ID — logic proof.
 *
 * Proves the enroll → identify → list logic, the fail-closed "unknown"/"unavailable"
 * behavior, the offline "who spoke when" turn labeling, and the HARD REJECT of the
 * non-commercial Reverb diarization model — all with a FAKE embedder + fake diarizer,
 * so no real sherpa models or binaries are needed. Mirrors the fake-seam pattern used
 * by the credential-lifecycle / portal proofs: inject the backend, assert the logic.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/voice-speaker-diarization/run.ts
 */
import assert from 'node:assert';
import {
  createVoiceSpeakerDiarization,
  selectDiarizationModels,
  isBlockedDiarizationModel,
  createDefaultVoiceSpeakerDiarization,
  BLOCKED_DIARIZATION_MODELS,
  DEFAULT_SEGMENTATION_MODEL,
  type SpeakerEmbedder,
  type DiarizationBackend,
  type RawSpeakerTurn,
} from '../../server/src/runtime/voice-speaker-diarization.ts';

let passed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ok  ${name}`);
}

// ── Fake embedder ────────────────────────────────────────────────────────────
// Deterministic voiceprints keyed off the FIRST PCM sample, so different "voices"
// map to well-separated unit vectors and same-voice utterances map identically.
// This exercises the cosine/threshold logic with zero model files.
function unit(vec: number[]): number[] {
  const n = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
  return vec.map((x) => x / n);
}
const VOICES: Record<string, number[]> = {
  alice: unit([1, 0, 0, 0]),
  bob: unit([0, 1, 0, 0]),
  carol: unit([0, 0, 1, 0]),
};
// Slightly perturbed second sample for Alice — still clearly closest to Alice.
const ALICE_2 = unit([0.95, 0.05, 0.05, 0.0]);

function pcmFor(tag: number, seconds = 1, sampleRate = 16000): Float32Array {
  const p = new Float32Array(Math.floor(seconds * sampleRate));
  p[0] = tag; // the fake embedder reads only this marker
  return p;
}
// Map a marker to a voice vector.
const MARKERS: Record<number, number[]> = {
  1: VOICES.alice,
  2: VOICES.bob,
  3: VOICES.carol,
  4: ALICE_2,
  9: unit([0.4, 0.4, 0.4, 0.7]), // a stranger, far from all enrolled
};

function makeFakeEmbedder(available = true): SpeakerEmbedder {
  return {
    available,
    dim: 4,
    modelId: '3dspeaker-campplus-sv-zh-en',
    async embed(pcm: Float32Array): Promise<number[] | null> {
      const marker = pcm.length > 0 ? Math.round(pcm[0]) : 0;
      const v = MARKERS[marker];
      return v ? v.slice() : null;
    },
  };
}

function makeFakeDiarizer(turns: RawSpeakerTurn[], available = true): DiarizationBackend {
  return {
    available,
    segmentationModel: DEFAULT_SEGMENTATION_MODEL,
    embeddingModel: '3dspeaker-campplus-sv-zh-en',
    async diarize(): Promise<RawSpeakerTurn[]> { return turns; },
  };
}

async function main(): Promise<void> {
  console.log('VOICE SPEAKER DIARIZATION + LIVE SPEAKER-ID');

  // ── 1. Reverb model HARD REJECT ────────────────────────────────────────────
  for (const blocked of BLOCKED_DIARIZATION_MODELS) {
    check(`blocklist flags ${blocked}`, isBlockedDiarizationModel(blocked));
    const sel = selectDiarizationModels({ segmentationModel: blocked });
    check(`selectDiarizationModels rejects ${blocked}`, sel.ok === false && !sel.ok && sel.rejectedModel === blocked);
  }
  // Renamed variant still caught by the reverb+diariz signature.
  check('renamed reverb variant caught', isBlockedDiarizationModel('Rev-Reverb-Diarization-XL'));
  // Permissive defaults are accepted, with the MIT segmentation model.
  const good = selectDiarizationModels();
  check('defaults accepted', good.ok === true);
  check('default segmentation is pyannote (MIT)', good.ok && good.segmentationModel === DEFAULT_SEGMENTATION_MODEL);
  // A non-reverb custom model is allowed through.
  check('non-reverb model allowed', selectDiarizationModels({ embeddingModel: 'eres2net-sv-zh-en' }).ok === true);

  // ── 2. enroll → identify (known) ───────────────────────────────────────────
  const engine = createVoiceSpeakerDiarization({
    embedder: makeFakeEmbedder(true),
    diarizer: makeFakeDiarizer([]),
    matchThreshold: 0.5,
  });
  const eA = engine.enroll('Alice', [VOICES.alice, ALICE_2]);
  const eB = engine.enroll('Bob', [VOICES.bob]);
  check('enroll Alice ok', eA.ok && eA.profile?.label === 'Alice' && eA.profile?.samples === 2);
  check('enroll Bob ok', eB.ok && eB.profile?.samples === 1);

  const idA = engine.identify(VOICES.alice);
  check('identify Alice → known', idA.kind === 'known' && idA.label === 'Alice', JSON.stringify(idA));
  check('identify Alice similarity >= threshold', (idA.similarity ?? 0) >= 0.5);
  const idA2 = engine.identify(ALICE_2);
  check('identify Alice(2nd utterance) → Alice', idA2.kind === 'known' && idA2.label === 'Alice');
  const idB = engine.identify(VOICES.bob);
  check('identify Bob → known Bob', idB.kind === 'known' && idB.label === 'Bob');

  // ── 3. unknown BELOW threshold — never fabricated ──────────────────────────
  const stranger = MARKERS[9];
  const idU = engine.identify(stranger);
  check('stranger → unknown (not fabricated)', idU.kind === 'unknown' && idU.label === null, JSON.stringify(idU));
  check('unknown carries best-score but no label', idU.similarity !== null && idU.label === null);

  // Invalid embedding → unavailable (fail-closed), never a guess.
  const idBad = engine.identify([Number.NaN, 1, 2, 3]);
  check('invalid embedding → unavailable', idBad.kind === 'unavailable' && idBad.label === null);
  const idNull = engine.identify(null);
  check('null embedding → unavailable', idNull.kind === 'unavailable');

  // Identify with nobody enrolled → unknown, not error.
  const emptyEngine = createVoiceSpeakerDiarization({ embedder: makeFakeEmbedder(true), diarizer: makeFakeDiarizer([]) });
  check('no enrolled speakers → unknown', emptyEngine.identify(VOICES.alice).kind === 'unknown');

  // ── 4. live identifyUtterance (VAD-gated) ──────────────────────────────────
  const liveKnown = await engine.identifyUtterance(pcmFor(1), 16000);
  check('live utterance Alice → known', liveKnown.kind === 'known' && liveKnown.label === 'Alice');
  const liveUnknown = await engine.identifyUtterance(pcmFor(9), 16000);
  check('live utterance stranger → unknown', liveUnknown.kind === 'unknown');
  const tooShort = await engine.identifyUtterance(pcmFor(1, 0.05), 16000);
  check('too-short utterance → unavailable', tooShort.kind === 'unavailable' && tooShort.reason === 'utterance_too_short');

  // Embedder unavailable → honest unavailable (no fabrication).
  const noEmbedEngine = createVoiceSpeakerDiarization({ embedder: makeFakeEmbedder(false), diarizer: makeFakeDiarizer([]) });
  const liveNA = await noEmbedEngine.identifyUtterance(pcmFor(1), 16000);
  check('embedder unavailable → unavailable', liveNA.kind === 'unavailable' && /unavailable/i.test(liveNA.reason));

  // ── 5. offline diarization — "who spoke when" ──────────────────────────────
  // Build a clip long enough that each turn's audio slice carries the right marker.
  const clip = new Float32Array(16000 * 4); // 4s @ 16k
  clip[0] = 1;            // 0.0–1.0s → Alice marker (slice starts at 0)
  clip[16000 * 1] = 2;    // 1.0–2.0s → Bob
  clip[16000 * 2] = 9;    // 2.0–3.0s → stranger
  clip[16000 * 3] = 4;    // 3.0–4.0s → Alice again
  const dTurns: RawSpeakerTurn[] = [
    { startSec: 0, endSec: 1, cluster: 0 },
    { startSec: 1, endSec: 2, cluster: 1 },
    { startSec: 2, endSec: 3, cluster: 2 },
    { startSec: 3, endSec: 4, cluster: 0 },
  ];
  const diarEngine = createVoiceSpeakerDiarization({ embedder: makeFakeEmbedder(true), diarizer: makeFakeDiarizer(dTurns) });
  diarEngine.enroll('Alice', [VOICES.alice, ALICE_2]);
  diarEngine.enroll('Bob', [VOICES.bob]);
  const diar = await diarEngine.diarizeClip(clip, 16000);
  check('diarization ok', diar.ok && diar.turns.length === 4, diar.reason);
  check('turn0 → Alice', diar.turns[0].identity.kind === 'known' && diar.turns[0].identity.label === 'Alice');
  check('turn1 → Bob', diar.turns[1].identity.kind === 'known' && diar.turns[1].identity.label === 'Bob');
  check('turn2 → unknown (stranger)', diar.turns[2].identity.kind === 'unknown' && diar.turns[2].identity.label === null);
  check('turn3 → Alice again', diar.turns[3].identity.kind === 'known' && diar.turns[3].identity.label === 'Alice');
  check('turns carry cluster + time span', diar.turns[0].cluster === 0 && diar.turns[0].endSec === 1);

  // Diarizer unavailable → honest "diarization runtime unavailable".
  const naDiarEngine = createVoiceSpeakerDiarization({ embedder: makeFakeEmbedder(true), diarizer: makeFakeDiarizer([], false) });
  const naDiar = await naDiarEngine.diarizeClip(clip, 16000);
  check('diarizer unavailable → fail closed', naDiar.ok === false && naDiar.reason === 'diarization runtime unavailable');

  // ── 6. list() exposes metadata only (no raw voiceprint) ────────────────────
  const list = diarEngine.list();
  check('list has 2 profiles', list.length === 2);
  check('list is metadata-only (no centroid)', list.every((p) => !('centroid' in (p as object)) && typeof p.samples === 'number'));

  // ── 7. default engine degrades honestly with no staged runtime ─────────────
  const def = createDefaultVoiceSpeakerDiarization(process.cwd());
  const defStatus = def.status();
  check('default engine reports embedding unavailable', defStatus.embeddingAvailable === false);
  check('default engine reports diarization unavailable', defStatus.diarizationAvailable === false);
  const defDiar = await def.diarizeClip(new Float32Array(16000), 16000);
  check('default diarize fails closed', defDiar.ok === false && /unavailable/.test(defDiar.reason));
  const defLive = await def.identifyUtterance(new Float32Array(16000), 16000);
  check('default live id → unavailable', defLive.kind === 'unavailable');

  console.log(`\nPASS — ${passed} checks green. Speaker-ID never fabricates; Reverb model hard-rejected.`);
}

main().catch((err) => {
  console.error(String(err?.stack ?? err));
  process.exit(1);
});
