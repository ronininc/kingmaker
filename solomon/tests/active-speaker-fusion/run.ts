// Proof of audio×visual active-speaker fusion: a binding requires BOTH a known voice and a
// single clearly-speaking face; otherwise it degrades honestly and never invents a speaker.
import { createResultsHarness } from '../meta-governance/setup.js';
import { fuseActiveSpeaker, pickClearVisualSpeaker } from '../../server/src/runtime/active-speaker-fusion.js';

const h = createResultsHarness('ACTIVE-SPEAKER FUSION');
h.start();

const known = (label: string, similarity: number) => ({ kind: 'known' as const, label, similarity });
const unknown = { kind: 'unknown' as const, label: null, similarity: 0.2 };
const unavailable = { kind: 'unavailable' as const, label: null, similarity: null };
const face = (id: string, likelihood: number, speaking = likelihood >= 0.35) => ({ id, likelihood, speaking });

// ASF-01 bound: known voice + one clearly-speaking face
const bound = fuseActiveSpeaker(known('Alice', 0.8), [face('face-2', 0.9), face('face-1', 0.1)]);
h.check('ASF-01 known voice + clear face → BOUND (name↔face)',
  bound.kind === 'bound' && bound.label === 'Alice' && bound.faceId === 'face-2' && bound.confidence > 0.8, JSON.stringify(bound));

// ASF-02 voice-only: known voice but no face moving
const voiceOnly = fuseActiveSpeaker(known('Alice', 0.8), [face('face-1', 0.05), face('face-2', 0.02)]);
h.check('ASF-02 known voice + no speaking face → VOICE-ONLY', voiceOnly.kind === 'voice-only' && voiceOnly.label === 'Alice' && voiceOnly.faceId === null, JSON.stringify(voiceOnly));

// ASF-03 voice-only when two faces co-speak (ambiguous visual, no clear lead)
const ambiguous = fuseActiveSpeaker(known('Alice', 0.7), [face('face-1', 0.82), face('face-2', 0.80)]);
h.check('ASF-03 two co-speaking faces → ambiguous → not bound (voice-only)', ambiguous.kind === 'voice-only' && ambiguous.faceId === null, JSON.stringify(ambiguous));

// ASF-04 face-only: a face speaks but the voice is not enrolled
const faceOnly = fuseActiveSpeaker(unknown, [face('face-3', 0.88), face('face-1', 0.1)]);
h.check('ASF-04 unenrolled voice + clear face → FACE-ONLY', faceOnly.kind === 'face-only' && faceOnly.label === null && faceOnly.faceId === 'face-3', JSON.stringify(faceOnly));

// ASF-05 none: neither channel confident
const none = fuseActiveSpeaker(unknown, [face('face-1', 0.05)]);
h.check('ASF-05 nothing confident → NONE', none.kind === 'none' && none.label === null && none.faceId === null && none.confidence === 0, JSON.stringify(none));

// ASF-06 unavailable audio is honest (never fabricates a binding from visual alone)
const unavail = fuseActiveSpeaker(unavailable, [face('face-2', 0.95)]);
h.check('ASF-06 audio unavailable → UNAVAILABLE (no fabricated bind)', unavail.kind === 'unavailable' && unavail.faceId === null, JSON.stringify(unavail));

// ASF-07 pickClearVisualSpeaker margin: a lead below the margin is not "clear"
h.check('ASF-07 co-speaking faces yield no clear visual speaker', pickClearVisualSpeaker([face('a', 0.8), face('b', 0.75)]) === null && pickClearVisualSpeaker([face('a', 0.9), face('b', 0.2)])?.id === 'a', '');

// ASF-08 confidence combines both channels when bound
h.check('ASF-08 bound confidence = mean(audio,visual)', Math.abs(fuseActiveSpeaker(known('Bob', 0.6), [face('f', 0.8)]).confidence - 0.7) < 1e-6, String(fuseActiveSpeaker(known('Bob', 0.6), [face('f', 0.8)]).confidence));

h.finish();
process.exit(0);
