// Proof of the LIVE speaker-embedder wired over the speaker_id.py sidecar, with an injected
// subprocess runner (no Python, no model files). Proves the protocol (embed_pcm → embedding),
// end-to-end enroll→identify through the real diarization engine, and fail-closed behavior.
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  createSidecarSpeakerEmbedder,
  createLiveVoiceSpeakerDiarization,
  SIDECAR_EMBED_DIM,
  type SpeakerSidecarRunner,
} from '../../server/src/runtime/voice-speaker-sidecar-embedder.js';

const h = createResultsHarness('VOICE SPEAKER SIDECAR EMBEDDER');
h.start();

// A 192-dim unit voiceprint the fake sidecar "returns".
const E: number[] = Array.from({ length: SIDECAR_EMBED_DIM }, (_, i) => (i === 0 ? 1 : 0));
const pcm = (seconds: number, sr = 16000) => new Float32Array(Math.floor(sr * seconds)).fill(0.02);

const okRunner: SpeakerSidecarRunner = () => [
  { event: 'speaker.model_loaded', dim: SIDECAR_EMBED_DIM },
  { event: 'speaker.embedding', embedding: E, dim: SIDECAR_EMBED_DIM },
];
const errorRunner: SpeakerSidecarRunner = () => [{ event: 'speaker.error', reason: 'model_not_loaded', detail: 'no model' }];

async function main(): Promise<void> {
  // SSE-01 injected runner ⇒ available, correct dim/model id
  const emb = createSidecarSpeakerEmbedder({ repoRoot: '/nonexistent-root', runner: okRunner });
  h.check('SSE-01 injected runner → available, dim 192', emb.available === true && emb.dim === 192 && emb.modelId.includes('campplus'), `${emb.available} ${emb.dim} ${emb.modelId}`);

  // SSE-02 embed returns the sidecar's L2-normalized vector
  const vec = await emb.embed(pcm(0.5), 16000);
  h.check('SSE-02 embed returns the 192-dim voiceprint', Array.isArray(vec) && vec!.length === 192 && vec![0] === 1, `len=${vec?.length}`);

  // SSE-03 the request sent to the sidecar is a well-formed embed_pcm with base64 PCM
  let captured: any = null;
  const captureRunner: SpeakerSidecarRunner = (input) => { captured = JSON.parse(input.requestLine); return okRunner(input); };
  await createSidecarSpeakerEmbedder({ repoRoot: '/x', runner: captureRunner }).embed(pcm(0.5), 16000);
  h.check('SSE-03 sends op=embed_pcm with base64 PCM + sampleRate', captured?.op === 'embed_pcm' && typeof captured?.pcm === 'string' && captured.pcm.length > 0 && captured?.sampleRate === 16000, JSON.stringify({ op: captured?.op, sr: captured?.sampleRate }));

  // SSE-04 a sidecar error ⇒ null (never a fabricated vector)
  const errEmb = await createSidecarSpeakerEmbedder({ repoRoot: '/x', runner: errorRunner }).embed(pcm(0.5), 16000);
  h.check('SSE-04 sidecar error → null (fail-closed)', errEmb === null, JSON.stringify(errEmb));

  // SSE-05 too-short utterance ⇒ null, and the sidecar is NOT invoked
  let calls = 0;
  const countingRunner: SpeakerSidecarRunner = (i) => { calls += 1; return okRunner(i); };
  const shortEmb = createSidecarSpeakerEmbedder({ repoRoot: '/x', runner: countingRunner });
  const short = await shortEmb.embed(pcm(0.1), 16000); // 0.1s < 0.25s floor
  h.check('SSE-05 too-short PCM → null without invoking the sidecar', short === null && calls === 0, `short=${short} calls=${calls}`);

  // SSE-06 no runner + no staged model ⇒ unavailable, embed null (honest)
  const unwired = createSidecarSpeakerEmbedder({ repoRoot: '/definitely/not/here' });
  h.check('SSE-06 no model/sidecar → unavailable + null', unwired.available === false && (await unwired.embed(pcm(0.5), 16000)) === null, `${unwired.available}`);

  // SSE-07 END-TO-END through the real diarization engine: enroll then identify the same voice
  const engine = createLiveVoiceSpeakerDiarization('/x', { runner: okRunner });
  const embedded = await createSidecarSpeakerEmbedder({ repoRoot: '/x', runner: okRunner }).embed(pcm(0.5), 16000);
  engine.enroll('Alice', [embedded!]);
  const id = await engine.identifyUtterance(pcm(0.5), 16000);
  h.check('SSE-07 enroll→identify binds the voice to the enrolled name', id.kind === 'known' && id.label === 'Alice' && (id.similarity ?? 0) > 0.99, JSON.stringify({ kind: id.kind, label: id.label, sim: id.similarity }));

  // SSE-08 an unenrolled voice is honestly "unknown", never guessed
  const engine2 = createLiveVoiceSpeakerDiarization('/x', { runner: okRunner });
  const id2 = await engine2.identifyUtterance(pcm(0.5), 16000);
  h.check('SSE-08 unenrolled voice → unknown (never a guess)', id2.kind === 'unknown' && id2.label === null, JSON.stringify({ kind: id2.kind, label: id2.label }));

  h.finish();
  process.exit(0);
}

void main();
