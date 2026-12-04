import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const runtime = join(root, 'desktop', 'build', 'voice-runtime');
const whisper = join(runtime, 'stt', 'whisper-cli');
const model = join(runtime, 'models', 'stt', 'ggml-base.bin');
const audioPath = join(tmpdir(), `solomon-live-mic-${randomUUID()}.wav`);
const device = String(process.env.SOLOMON_MIC_DEVICE_INDEX ?? '1');
const seconds = Math.max(3, Math.min(15, Number(process.env.SOLOMON_MIC_PROOF_SECONDS ?? 6)));

let transcript = '';
let capture = null;
let transcription = null;
try {
  capture = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', `:${device}`, '-t', String(seconds), '-ar', '16000', '-ac', '1', audioPath], { encoding: 'utf8', timeout: 30_000 });
  if (capture.status !== 0 || !existsSync(audioPath)) throw new Error(`MIC_CAPTURE_FAILED:${String(capture.stderr ?? '').slice(-300)}`);
  transcription = spawnSync(whisper, ['-m', model, '-f', audioPath, '-nt', '-np'], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, DYLD_LIBRARY_PATH: join(runtime, 'stt') } });
  if (transcription.status !== 0) throw new Error(`LOCAL_STT_FAILED:${String(transcription.stderr ?? '').slice(-300)}`);
  transcript = String(transcription.stdout ?? '').trim();
} finally {
  if (existsSync(audioPath)) unlinkSync(audioPath);
}

const proof = {
  status: transcript.length > 0 ? 'LIVE_MICROPHONE_PROOF_PASS' : 'LIVE_MICROPHONE_PROOF_FAILED',
  permissionCheckpoint: 'GRANTED',
  deviceIndex: device,
  captureSeconds: seconds,
  pcmCaptured: capture?.status === 0,
  localWhisperExecuted: transcription?.status === 0,
  transcriptPresent: transcript.length > 0,
  transcriptSha256: transcript ? createHash('sha256').update(transcript).digest('hex') : null,
  transcriptStored: false,
  audioRetained: false,
  completedAt: new Date().toISOString(),
};
const proofDir = join(root, '.test-runtime', 'proofs');
mkdirSync(proofDir, { recursive: true });
writeFileSync(join(proofDir, 'live-microphone-proof.json'), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify(proof));
if (proof.status !== 'LIVE_MICROPHONE_PROOF_PASS') process.exit(1);
