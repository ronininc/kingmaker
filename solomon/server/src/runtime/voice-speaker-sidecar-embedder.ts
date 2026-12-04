import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  VoiceSpeakerDiarization,
  stagedSpeakerModelPath,
  type SpeakerEmbedder,
} from './voice-speaker-diarization.js';
import { createSidecarDiarizer, type DiarizeSidecarRunner } from './voice-diarization-sidecar-backend.js';

// ── LIVE SpeakerEmbedder over the speaker_id.py sidecar ─────────────────────────────
// The audio half of "who is this voice", wired for real: it drives the existing
// server/voice-sidecar/speaker_id.py — a supervised local subprocess owning ONE sherpa-onnx
// SpeakerEmbeddingExtractor over the pinned bilingual CAM++ model (Apache-2.0). No network,
// no cloud, no STT. The embedding it returns is IRREVOCABLE BIOMETRIC data: local-only,
// sealed, never egressed; identity is PERSONALIZE-only and never gates an action.
//
// Fail-closed: when the model isn't staged (or the sidecar/python is absent), `available`
// is false and `embed()` returns null — never a fabricated vector. The subprocess runner is
// injectable so the protocol is provable without Python or model files.

export interface SpeakerSidecarEvent { event: string; embedding?: number[]; dim?: number; reason?: string; detail?: string }

/** Runs one embed request against the sidecar and returns its parsed stdout events. */
export type SpeakerSidecarRunner = (input: {
  requestLine: string; sidecarPath: string; pythonPath: string; modelPath: string; timeoutMs: number;
}) => SpeakerSidecarEvent[];

export const SIDECAR_SPEAKER_MODEL_ID = '3dspeaker-campplus-sv-zh-en';
export const SIDECAR_EMBED_DIM = 192;
const MIN_UTTERANCE_SECONDS = 0.25;

function defaultPython(): string { return String(process.env.SOLOMON_PYTHON || 'python3'); }
function defaultSidecarPath(repoRoot: string): string { return join(repoRoot, 'server', 'voice-sidecar', 'speaker_id.py'); }

function toBase64Float32(pcm: Float32Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
}

// One-shot: send the embed request + shutdown, parse JSON-line events off stdout.
const defaultRunner: SpeakerSidecarRunner = ({ requestLine, sidecarPath, pythonPath, modelPath, timeoutMs }) => {
  const res = spawnSync(pythonPath, [sidecarPath], {
    input: `${requestLine}\n{"op":"shutdown"}\n`,
    timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'utf8',
    env: { ...process.env, SOLOMON_SPEAKER_MODEL: modelPath, SOLOMON_SPEAKER_MODEL_ID: SIDECAR_SPEAKER_MODEL_ID },
  });
  const events: SpeakerSidecarEvent[] = [];
  for (const line of String(res.stdout || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { events.push(JSON.parse(t) as SpeakerSidecarEvent); } catch { /* not a JSON event line */ }
  }
  return events;
};

export function createSidecarSpeakerEmbedder(opts: {
  repoRoot: string; modelPath?: string; sidecarPath?: string; pythonPath?: string;
  runner?: SpeakerSidecarRunner; timeoutMs?: number;
}): SpeakerEmbedder {
  const modelPath = opts.modelPath ?? stagedSpeakerModelPath(opts.repoRoot);
  const sidecarPath = opts.sidecarPath ?? defaultSidecarPath(opts.repoRoot);
  const pythonPath = opts.pythonPath ?? defaultPython();
  const runner = opts.runner ?? defaultRunner;
  const timeoutMs = Math.max(2_000, Math.min(Number(opts.timeoutMs) || 20_000, 120_000));
  // An injected runner (tests) is treated as available so the protocol is exercised; otherwise
  // availability = the CAM++ model file AND the sidecar script are both present on disk.
  const available = Boolean(opts.runner) || (existsSync(modelPath) && existsSync(sidecarPath));

  return {
    available,
    dim: SIDECAR_EMBED_DIM,
    modelId: SIDECAR_SPEAKER_MODEL_ID,
    async embed(pcm: Float32Array, sampleRate: number): Promise<number[] | null> {
      if (!available) return null;
      if (!pcm || pcm.length < Math.max(1, Math.floor(sampleRate * MIN_UTTERANCE_SECONDS))) return null; // too short → honest null
      const requestLine = JSON.stringify({ op: 'embed_pcm', pcm: toBase64Float32(pcm), sampleRate, utteranceId: 'embed' });
      let events: SpeakerSidecarEvent[];
      try { events = runner({ requestLine, sidecarPath, pythonPath, modelPath, timeoutMs }); }
      catch { return null; }
      const emb = events.find((e) => e.event === 'speaker.embedding' && Array.isArray(e.embedding) && e.embedding.length > 0);
      if (!emb || !emb.embedding) return null; // an error event or no embedding → fail closed, never fabricate
      if (emb.embedding.some((n) => !Number.isFinite(n))) return null;
      return emb.embedding; // the sidecar L2-normalizes; the parent matches by dot product
    },
  };
}

/** A diarization engine whose LIVE speaker-ID (identifyUtterance) runs through the sidecar
 * embedder AND whose offline "who spoke when" runs through the sherpa segmentation sidecar —
 * both when the models are staged, both honest-unavailable otherwise. */
export function createLiveVoiceSpeakerDiarization(repoRoot: string, opts?: { runner?: SpeakerSidecarRunner; diarizeRunner?: DiarizeSidecarRunner }): VoiceSpeakerDiarization {
  return new VoiceSpeakerDiarization({
    embedder: createSidecarSpeakerEmbedder({ repoRoot, runner: opts?.runner }),
    diarizer: createSidecarDiarizer({ repoRoot, runner: opts?.diarizeRunner }),
  });
}
