// Proof of the offline diarization backend ("who spoke when") over the sherpa segmentation
// sidecar, with an injected subprocess runner (no Python, no models). Proves the protocol,
// turn mapping/filtering, Reverb-model safety, and fail-closed behavior.
import { createResultsHarness } from '../meta-governance/setup.js';
import { createSidecarDiarizer, type DiarizeSidecarRunner } from '../../server/src/runtime/voice-diarization-sidecar-backend.js';
import { isBlockedDiarizationModel } from '../../server/src/runtime/voice-speaker-diarization.js';

const h = createResultsHarness('VOICE DIARIZATION SIDECAR BACKEND');
h.start();

const pcm = (seconds: number, sr = 16000) => new Float32Array(Math.floor(sr * seconds)).fill(0.02);
const okRunner: DiarizeSidecarRunner = () => [
  { event: 'diarize.turns', turns: [
    { startSec: 0.0, endSec: 1.2, speaker: 0 },
    { startSec: 1.5, endSec: 2.0, speaker: 1 },
    { startSec: 2.0, endSec: 2.0, speaker: 1 }, // zero-length → must be filtered
  ] },
];
const errorRunner: DiarizeSidecarRunner = () => [{ event: 'diarize.error', reason: 'segmentation_model_missing' }];

async function main(): Promise<void> {
  // DSD-01 injected runner ⇒ available, and the wired models are the clean pyannote/CAM++ (never Reverb)
  const d = createSidecarDiarizer({ repoRoot: '/nonexistent', runner: okRunner });
  h.check('DSD-01 available with clean (non-Reverb) models',
    d.available === true && !isBlockedDiarizationModel(d.segmentationModel) && !isBlockedDiarizationModel(d.embeddingModel) && /pyannote/i.test(d.segmentationModel), `${d.segmentationModel} / ${d.embeddingModel}`);

  // DSD-02 diarize returns mapped turns; DSD-03 zero-length turn filtered out
  const turns = await d.diarize(pcm(2), 16000);
  h.check('DSD-02 returns time-ordered speaker turns', turns.length === 2 && turns[0].startSec === 0 && turns[0].endSec === 1.2 && turns[0].cluster === 0, JSON.stringify(turns));
  h.check('DSD-03 zero/negative-length turns are dropped (never fabricated)', turns.every((t) => t.endSec > t.startSec), JSON.stringify(turns));

  // DSD-04 request shape
  let captured: any = null;
  const captureRunner: DiarizeSidecarRunner = (i) => { captured = JSON.parse(i.requestLine); return okRunner(i); };
  await createSidecarDiarizer({ repoRoot: '/x', runner: captureRunner }).diarize(pcm(2), 16000, { numSpeakers: 2 });
  h.check('DSD-04 sends op=diarize_pcm with base64 PCM, sampleRate, numSpeakers', captured?.op === 'diarize_pcm' && typeof captured?.pcm === 'string' && captured?.sampleRate === 16000 && captured?.numSpeakers === 2, JSON.stringify({ op: captured?.op, sr: captured?.sampleRate, n: captured?.numSpeakers }));

  // DSD-05 error event ⇒ [] (fail-closed)
  const errTurns = await createSidecarDiarizer({ repoRoot: '/x', runner: errorRunner }).diarize(pcm(2), 16000);
  h.check('DSD-05 sidecar error → [] (fail-closed)', Array.isArray(errTurns) && errTurns.length === 0, JSON.stringify(errTurns));

  // DSD-06 too-short clip ⇒ [] without invoking the sidecar
  let calls = 0;
  const counting: DiarizeSidecarRunner = (i) => { calls += 1; return okRunner(i); };
  const shortTurns = await createSidecarDiarizer({ repoRoot: '/x', runner: counting }).diarize(pcm(0.2), 16000);
  h.check('DSD-06 too-short clip → [] without invoking the sidecar', shortTurns.length === 0 && calls === 0, `len=${shortTurns.length} calls=${calls}`);

  // DSD-07 no runner + no staged models ⇒ unavailable, [] (honest)
  const unwired = createSidecarDiarizer({ repoRoot: '/definitely/not/here' });
  h.check('DSD-07 no models/sidecar → unavailable + []', unwired.available === false && (await unwired.diarize(pcm(2), 16000)).length === 0, `${unwired.available}`);

  h.finish();
  process.exit(0);
}

void main();
