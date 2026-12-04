// Local voice sidecar route — truthful readiness for the supervised local
// voice runtime (faster-whisper / whisper.cpp / Kokoro / pipecat).
//
// GET /readiness returns the truthful inventory (presence only — fast, no probe).
// POST /probe runs a REAL transcription to prove the STT lane. Nothing here
// persists raw audio or the raw transcript; the transcript is returned to the
// caller for governed review only. Loopback + authenticated session at mount.

import express, { Router } from 'express';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import {
  voiceComponentInventory,
  probeLocalVoiceReadiness,
  transcribeLocal,
} from '../runtime/voice/local-voice-sidecar.js';

export const voiceSidecarRouter = Router();
let browserTranscriptionBusy = false;

// Browser capture sends bounded PCM, never an arbitrary filesystem path. The
// temporary WAV is private and removed after transcription, including failures.
voiceSidecarRouter.post('/transcribe-audio', async (req, res) => {
  const encoded = req.body?.audioBase64;
  if (typeof encoded !== 'string' || encoded.length > 900_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return res.status(400).json({ ok: false, error: 'INVALID_AUDIO' });
  }
  const wav = Buffer.from(encoded, 'base64');
  if (wav.length < 45 || wav.length > 640_044 || wav.toString('ascii', 0, 4) !== 'RIFF'
    || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000
    || wav.readUInt32LE(28) !== 32000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16
    || wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44
    || wav.readUInt32LE(4) !== wav.length - 8 || (wav.length - 44) % 2) {
    return res.status(400).json({ ok: false, error: 'Expected mono 16 kHz PCM WAV, at most 20 seconds.' });
  }
  if (browserTranscriptionBusy) return res.status(429).json({ ok: false, error: 'Local voice is finishing another recording. Try again shortly.' });
  browserTranscriptionBusy = true;
  let directory: string | undefined;
  try {
    directory = mkdtempSync(path.join(os.tmpdir(), 'solomon-browser-voice-'));
    const file = path.join(directory, 'utterance.wav');
    writeFileSync(file, wav, { mode: 0o600 });
    const result = await transcribeLocal(file, { timeoutMs: 15_000 });
    return res.status(result.ok ? 200 : 503).json({ ok: result.ok, data: result, error: result.ok ? undefined : 'Local transcription is unavailable. Type your command while the voice runtime is checked.' });
  } catch {
    return res.status(503).json({ ok: false, error: 'Local transcription failed. Please try again or type your command.' });
  } finally {
    browserTranscriptionBusy = false;
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

const truth = {
  supervisedLocalSidecar: true,
  noCloudTranscription: true,
  noRawAudioPersistence: true,
  noFakeVoiceReadiness: true,
  typedInputFallback: true,
};

function defaultProbeWav(): string | null {
  const env = (process.env.SOLOMON_VOICE_PROBE_WAV ?? '').trim();
  if (env && existsSync(env)) return env;
  const sample = path.join(os.homedir(), 'Hermes', 'hermes-command.wav');
  return existsSync(sample) ? sample : null;
}

function safeAsync<T>(res: express.Response, fn: () => Promise<T>) {
  return fn()
    .then((data) => res.json({ ok: true, ...truth, data }))
    .catch((error) => res.status(400).json({ ok: false, ...truth, error: error instanceof Error ? error.message : 'VOICE_SIDECAR_FAILED' }));
}

voiceSidecarRouter.get('/readiness', (_req, res) =>
  safeAsync(res, async () => ({
    inventory: voiceComponentInventory(),
    probeWavAvailable: Boolean(defaultProbeWav()),
  })),
);

// Prove the STT lane with a REAL transcription (preferred faster-whisper, falling
// back to whisper.cpp). Uses the local intake sample unless a wav path is given.
voiceSidecarRouter.post('/probe', (req, res) =>
  safeAsync(res, async () => {
    const wav = (req.body?.wavPath && String(req.body.wavPath)) || defaultProbeWav();
    if (!wav) throw new Error('no probe wav available (set SOLOMON_VOICE_PROBE_WAV or pass wavPath)');
    return probeLocalVoiceReadiness({ probeWav: wav, timeoutMs: 60_000 });
  }),
);

// Direct transcription of an existing local wav (governed review only; not persisted).
voiceSidecarRouter.post('/transcribe', (req, res) =>
  safeAsync(res, async () => {
    const wav = String(req.body?.wavPath ?? '');
    if (!wav) throw new Error('wavPath is required');
    return transcribeLocal(wav, { timeoutMs: 60_000 });
  }),
);

export const VOICE_SIDECAR_ROUTE = '/api/voice-sidecar';
