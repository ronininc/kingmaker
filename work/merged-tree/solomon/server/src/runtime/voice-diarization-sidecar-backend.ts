import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  type DiarizationBackend, type RawSpeakerTurn,
  stagedSegmentationModelPath, stagedSpeakerModelPath, selectDiarizationModels, isBlockedDiarizationModel,
  DEFAULT_SEGMENTATION_MODEL, DEFAULT_EMBEDDING_MODEL,
} from './voice-speaker-diarization.js';

// ── OFFLINE diarization ("who spoke when") over a sherpa segmentation sidecar ───────
// The other half of the audio channel: sherpa-onnx OfflineSpeakerDiarization = pyannote-
// segmentation-3.0 (MIT) + CAM++ embeddings (Apache-2.0) + clustering, driven through
// server/voice-sidecar/diarization.py. Model selection routes through the SAME Reverb
// blocklist as the engine, so a non-commercial diarization model can never be wired here.
// Fail-closed: no staged models / sidecar ⇒ unavailable; error ⇒ []; never fabricates a turn.
// Injectable subprocess runner so the protocol is provable without Python or model files.

export interface DiarizeSidecarEvent {
  event: string;
  turns?: Array<{ startSec: number; endSec: number; speaker: number | string }>;
  reason?: string; detail?: string;
}
export type DiarizeSidecarRunner = (input: {
  requestLine: string; sidecarPath: string; pythonPath: string; segmentationModel: string; embeddingModel: string; timeoutMs: number;
}) => DiarizeSidecarEvent[];

const MIN_CLIP_SECONDS = 0.5;

function defaultPython(): string { return String(process.env.SOLOMON_PYTHON || 'python3'); }
function defaultSidecarPath(repoRoot: string): string { return join(repoRoot, 'server', 'voice-sidecar', 'diarization.py'); }
function toBase64Float32(pcm: Float32Array): string { return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64'); }

const defaultRunner: DiarizeSidecarRunner = ({ requestLine, sidecarPath, pythonPath, segmentationModel, embeddingModel, timeoutMs }) => {
  const res = spawnSync(pythonPath, [sidecarPath], {
    input: `${requestLine}\n{"op":"shutdown"}\n`,
    timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'utf8',
    env: { ...process.env, SOLOMON_SEGMENTATION_MODEL: segmentationModel, SOLOMON_SPEAKER_MODEL: embeddingModel },
  });
  const events: DiarizeSidecarEvent[] = [];
  for (const line of String(res.stdout || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { events.push(JSON.parse(t) as DiarizeSidecarEvent); } catch { /* not a JSON event line */ }
  }
  return events;
};

export function createSidecarDiarizer(opts: {
  repoRoot: string; segmentationModelPath?: string; embeddingModelPath?: string;
  sidecarPath?: string; pythonPath?: string; runner?: DiarizeSidecarRunner; timeoutMs?: number;
}): DiarizationBackend {
  const selection = selectDiarizationModels();
  const segmentationModel = selection.ok ? selection.segmentationModel : DEFAULT_SEGMENTATION_MODEL;
  const embeddingModel = selection.ok ? selection.embeddingModel : DEFAULT_EMBEDDING_MODEL;
  const segPath = opts.segmentationModelPath ?? stagedSegmentationModelPath(opts.repoRoot);
  const embPath = opts.embeddingModelPath ?? stagedSpeakerModelPath(opts.repoRoot);
  const sidecarPath = opts.sidecarPath ?? defaultSidecarPath(opts.repoRoot);
  const pythonPath = opts.pythonPath ?? defaultPython();
  const runner = opts.runner ?? defaultRunner;
  const timeoutMs = Math.max(5_000, Math.min(Number(opts.timeoutMs) || 60_000, 300_000));
  // Never wire a blocked (non-commercial Reverb) model; require both model files + the sidecar
  // (an injected runner is treated as ready so the protocol is exercised in tests).
  const modelsClean = !isBlockedDiarizationModel(segmentationModel) && !isBlockedDiarizationModel(embeddingModel);
  const available = modelsClean && (Boolean(opts.runner) || (existsSync(segPath) && existsSync(embPath) && existsSync(sidecarPath)));

  return {
    available,
    segmentationModel,
    embeddingModel,
    async diarize(pcm: Float32Array, sampleRate: number, dopts?: { numSpeakers?: number }): Promise<RawSpeakerTurn[]> {
      if (!available) return [];
      if (!pcm || pcm.length < Math.floor(sampleRate * MIN_CLIP_SECONDS)) return []; // nothing to diarize
      const requestLine = JSON.stringify({ op: 'diarize_pcm', pcm: toBase64Float32(pcm), sampleRate, numSpeakers: dopts?.numSpeakers ?? 0 });
      let events: DiarizeSidecarEvent[];
      try { events = runner({ requestLine, sidecarPath, pythonPath, segmentationModel: segPath, embeddingModel: embPath, timeoutMs }); }
      catch { return []; }
      const turnsEvent = events.find((e) => e.event === 'diarize.turns' && Array.isArray(e.turns));
      if (!turnsEvent || !turnsEvent.turns) return []; // an error event or none → fail closed
      return turnsEvent.turns
        .filter((t) => Number.isFinite(t.startSec) && Number.isFinite(t.endSec) && t.endSec > t.startSec)
        .map((t): RawSpeakerTurn => ({ startSec: t.startSec, endSec: t.endSec, cluster: t.speaker }));
    },
  };
}
