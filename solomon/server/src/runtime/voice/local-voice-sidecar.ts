// Local voice runtime — supervised sidecar over the pinned upstreams.
//
// North Star item 5: integrate Pipecat / WhisperLive-faster-whisper / whisper.cpp
// / Kokoro into ONE supervised local sidecar, with truthful states when a
// component or its model is unavailable, and a real fallback path implemented.
//
// The upstream intake ran REAL conformance for each component (see
// .solomon-upstreams/voice-conformance.json): faster-whisper 1.2.1 transcribed a
// real 7s sample in 482ms; whisper.cpp (Metal) in 407ms; Kokoro-82M synthesized
// real audio; pipecat-ai 1.5.0 (SileroVAD + LocalSmartTurn) imports verified.
//
// This module ADOPTS those as supervised local subprocesses. It never reaches
// the network at inference, never fabricates output, and reports NOT_INSTALLED /
// INSTALLED_UNVERIFIED / PROVEN / ERROR exactly. Component locations are
// env-overridable so a packaged host can point at its own installs.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDevAssetRoot } from './dev-asset-roots.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// server/src/runtime/voice -> repo root
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..');
const SIDECAR_DIR = path.join(REPO_ROOT, 'server', 'voice-sidecar');
const UPSTREAM_ROOT = resolveDevAssetRoot(REPO_ROOT, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const MODEL_ROOT = resolveDevAssetRoot(REPO_ROOT, '.solomon-models', 'SOLOMON_MODEL_ROOT');

export type VoiceComponentState = 'NOT_INSTALLED' | 'INSTALLED_UNVERIFIED' | 'PROVEN' | 'ERROR';
export type VoiceLane = 'faster-whisper' | 'whisper.cpp' | 'kokoro' | 'pipecat';

function firstExistingOr(candidates: string[]): string {
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function envPath(key: string, fallback: string): string {
  const v = (process.env[key] ?? '').trim();
  return v ? path.resolve(v) : fallback;
}

// Component locations produced by the upstream intake (all under gitignored
// paths). Overridable per host.
const LOCATIONS = {
  fasterWhisperPython: () => envPath('SOLOMON_FW_PYTHON', path.join(UPSTREAM_ROOT, 'venv-fasterwhisper', 'bin', 'python')),
  fasterWhisperEntry: () => path.join(SIDECAR_DIR, 'faster_whisper_stt.py'),
  fasterWhisperModelDir: () => envPath('SOLOMON_FW_MODEL_DIR', path.join(MODEL_ROOT, 'faster-whisper')),
  // whisper.cpp (M9): env, the staged voice runtime, the provisioned pinned build / model root, then a
  // Homebrew whisper-cli. No developer home-directory layout is searched. When none exists the first
  // candidate (the staged runtime) is reported, so NOT_INSTALLED names where the build puts it.
  whisperCppBin: () => envPath('SOLOMON_WHISPERCPP_BIN', firstExistingOr([
    path.join(REPO_ROOT, 'desktop', 'build', 'voice-runtime', 'stt', 'whisper-cli'),
    path.join(UPSTREAM_ROOT, 'whisper.cpp', 'build', 'bin', 'whisper-cli'),
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
  ])),
  whisperCppModel: () => envPath('SOLOMON_WHISPERCPP_MODEL', firstExistingOr([
    path.join(REPO_ROOT, 'desktop', 'build', 'voice-runtime', 'models', 'stt', 'ggml-base.bin'),
    path.join(MODEL_ROOT, 'whisper-cpp', 'ggml-base.bin'),
    path.join(MODEL_ROOT, 'whisper-cpp', 'ggml-base.en.bin'),
  ])),
  kokoroPython: () => envPath('SOLOMON_KOKORO_PYTHON', path.join(UPSTREAM_ROOT, 'venv-kokoro', 'bin', 'python')),
  kokoroEntry: () => path.join(SIDECAR_DIR, 'kokoro_tts.py'),
  pipecatPython: () => envPath('SOLOMON_PIPECAT_PYTHON', path.join(UPSTREAM_ROOT, 'venv-pipecat', 'bin', 'python')),
};

export interface VoiceComponentStatus {
  lane: VoiceLane;
  role: string;
  present: boolean;
  state: VoiceComponentState;
  path: string | null;
  detail: string;
}

/** Truthful inventory: presence only (no live probe). */
export function voiceComponentInventory(): VoiceComponentStatus[] {
  const fwPy = LOCATIONS.fasterWhisperPython();
  const wcBin = LOCATIONS.whisperCppBin();
  const wcModel = LOCATIONS.whisperCppModel();
  const koPy = LOCATIONS.kokoroPython();
  const ppPy = LOCATIONS.pipecatPython();

  return [
    {
      lane: 'faster-whisper',
      role: 'SECONDARY STT',
      present: existsSync(fwPy) && existsSync(LOCATIONS.fasterWhisperEntry()),
      state: existsSync(fwPy) ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
      path: existsSync(fwPy) ? fwPy : null,
      detail: existsSync(fwPy) ? 'faster-whisper venv present; run a probe to prove transcription' : 'faster-whisper venv not installed on this host',
    },
    {
      lane: 'whisper.cpp',
      role: 'PREFERRED STT',
      present: existsSync(wcBin) && existsSync(wcModel),
      state: existsSync(wcBin) && existsSync(wcModel) ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
      path: existsSync(wcBin) ? wcBin : null,
      detail: existsSync(wcBin) && existsSync(wcModel) ? 'whisper.cpp binary + ggml model present' : 'whisper.cpp binary or model missing — run npm run provision (pinned whisper.cpp + model) or brew install whisper-cpp',
    },
    {
      lane: 'kokoro',
      role: 'LOCAL TTS',
      present: existsSync(koPy) && existsSync(LOCATIONS.kokoroEntry()),
      state: existsSync(koPy) ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
      path: existsSync(koPy) ? koPy : null,
      detail: existsSync(koPy) ? 'kokoro venv present; run a probe to prove synthesis' : 'kokoro venv not installed on this host',
    },
    {
      lane: 'pipecat',
      role: 'TURN/VAD PIPELINE',
      present: existsSync(ppPy),
      state: existsSync(ppPy) ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
      path: existsSync(ppPy) ? ppPy : null,
      detail: existsSync(ppPy) ? 'pipecat venv present (SileroVAD + LocalSmartTurn)' : 'pipecat venv not installed on this host',
    },
  ];
}

interface SpawnResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }

function runProcess(cmd: string, args: string[], options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<SpawnResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...options.env } });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeoutMs)
      : null;
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    child.on('error', (err) => { if (timer) clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + String(err), timedOut }); });
  });
}

export interface TranscriptionResult {
  ok: boolean;
  lane: VoiceLane | null;
  fallbackUsed: boolean;
  transcript: string | null;
  latencyMs: number | null;
  error?: string;
}

/** Transcribe a wav with the packaged whisper.cpp lane, falling back to faster-whisper. */
export async function transcribeLocal(wavPath: string, options: { timeoutMs?: number } = {}): Promise<TranscriptionResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!existsSync(wavPath)) return { ok: false, lane: null, fallbackUsed: false, transcript: null, latencyMs: null, error: `wav not found: ${wavPath}` };

  // Preferred: the exact whisper.cpp runtime shipped in the desktop package.
  const wcBin = LOCATIONS.whisperCppBin();
  const wcModel = LOCATIONS.whisperCppModel();
  if (existsSync(wcBin) && existsSync(wcModel)) {
    const started = Date.now();
    const multilingual = !/\.en\.bin$/i.test(wcModel);
    const args = ['-m', wcModel, '-f', wavPath, '-nt', '-np', '-sns', '-nf', '-bo', '1', '-t', '8'];
    if (multilingual) args.push('-l', process.env.SOLOMON_STT_LANGUAGE || 'en');
    // The staged runtime keeps whisper's shared libraries (and, on Linux, its ggml backend modules) beside the binary.
    const r = await runProcess(wcBin, args, { timeoutMs, env: { DYLD_LIBRARY_PATH: path.dirname(wcBin), LD_LIBRARY_PATH: path.dirname(wcBin) } });
    if (r.code === 0) {
      const transcript = r.stdout.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ').trim();
      if (transcript) return { ok: true, lane: 'whisper.cpp', fallbackUsed: false, transcript, latencyMs: Date.now() - started };
    }
  }

  // Secondary: faster-whisper. It stays available, but is not allowed to outrank
  // the shipped lane merely because it returned non-empty text.
  const fwPy = LOCATIONS.fasterWhisperPython();
  if (existsSync(fwPy)) {
    const started = Date.now();
    const r = await runProcess(fwPy, [LOCATIONS.fasterWhisperEntry(), wavPath], {
      timeoutMs,
      env: { SOLOMON_FW_MODEL_DIR: LOCATIONS.fasterWhisperModelDir(), SOLOMON_FW_MODEL: process.env.SOLOMON_FW_MODEL || 'tiny.en' },
    });
    const parsed = parseJsonLine(r.stdout);
    if (r.code === 0 && parsed?.ok) {
      return { ok: true, lane: 'faster-whisper', fallbackUsed: true, transcript: String(parsed.transcript ?? ''), latencyMs: Date.now() - started };
    }
    return { ok: false, lane: 'faster-whisper', fallbackUsed: true, transcript: null, latencyMs: null, error: r.timedOut ? 'faster-whisper timed out' : r.stderr.slice(0, 300) };
  }

  return { ok: false, lane: null, fallbackUsed: false, transcript: null, latencyMs: null, error: 'no local STT lane installed (faster-whisper venv or whisper.cpp binary+model required)' };
}

export interface SynthesisResult {
  ok: boolean;
  lane: 'kokoro' | null;
  outPath: string | null;
  bytes: number | null;
  durationS: number | null;
  silent: boolean;
  latencyMs: number | null;
  error?: string;
}

/** Synthesize text to a wav with Kokoro (local). */
export async function synthesizeLocal(text: string, outPath: string, options: { timeoutMs?: number } = {}): Promise<SynthesisResult> {
  const koPy = LOCATIONS.kokoroPython();
  if (!existsSync(koPy)) return { ok: false, lane: null, outPath: null, bytes: null, durationS: null, silent: true, latencyMs: null, error: 'kokoro venv not installed' };
  const started = Date.now();
  const r = await runProcess(koPy, [LOCATIONS.kokoroEntry(), text, outPath], { timeoutMs: options.timeoutMs ?? 120_000 });
  const parsed = parseJsonLine(r.stdout);
  if (r.code === 0 && parsed?.ok) {
    return {
      ok: true,
      lane: 'kokoro',
      outPath,
      bytes: Number(parsed.bytes ?? 0),
      durationS: Number(parsed.durationS ?? 0),
      silent: Boolean(parsed.silent),
      latencyMs: Date.now() - started,
    };
  }
  return { ok: false, lane: 'kokoro', outPath: null, bytes: null, durationS: null, silent: true, latencyMs: null, error: parsed?.error ?? r.stderr.slice(0, 300) };
}

function parseJsonLine(stdout: string): any | null {
  const line = stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{') && l.endsWith('}')).pop();
  if (!line) return null;
  try { return JSON.parse(line); } catch { return null; }
}

export interface LocalVoiceReadiness {
  sttState: VoiceComponentState;
  sttLane: VoiceLane | null;
  ttsState: VoiceComponentState;
  turnState: VoiceComponentState;
  inventory: VoiceComponentStatus[];
  sttProbe?: TranscriptionResult;
  disclosure: string;
}

/**
 * Honest readiness. If a probe wav is given, runs a REAL transcription to prove
 * the STT lane; otherwise reports INSTALLED_UNVERIFIED/NOT_INSTALLED from presence
 * only (never fabricated PROVEN).
 */
export async function probeLocalVoiceReadiness(options: { probeWav?: string; timeoutMs?: number } = {}): Promise<LocalVoiceReadiness> {
  const inventory = voiceComponentInventory();
  const stt = inventory.find((c) => c.lane === 'faster-whisper')!;
  const fallback = inventory.find((c) => c.lane === 'whisper.cpp')!;
  const tts = inventory.find((c) => c.lane === 'kokoro')!;
  const turn = inventory.find((c) => c.lane === 'pipecat')!;

  let sttState: VoiceComponentState = stt.present ? 'INSTALLED_UNVERIFIED' : fallback.present ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED';
  let sttLane: VoiceLane | null = fallback.present ? 'whisper.cpp' : stt.present ? 'faster-whisper' : null;
  let sttProbe: TranscriptionResult | undefined;

  if (options.probeWav && (stt.present || fallback.present)) {
    sttProbe = await transcribeLocal(options.probeWav, { timeoutMs: options.timeoutMs });
    if (sttProbe.ok && sttProbe.transcript && sttProbe.transcript.length > 0) {
      sttState = 'PROVEN';
      sttLane = sttProbe.lane;
    } else {
      sttState = 'ERROR';
    }
  }

  return {
    sttState,
    sttLane,
    ttsState: tts.present ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
    turnState: turn.present ? 'INSTALLED_UNVERIFIED' : 'NOT_INSTALLED',
    inventory,
    sttProbe,
    disclosure:
      sttState === 'PROVEN'
        ? `Local STT proven live via ${sttLane}. No cloud transcription; audio never leaves the device.`
        : sttState === 'NOT_INSTALLED'
          ? 'No local STT lane is installed on this host. Solomon fails closed to typed input; no cloud fallback is silent.'
          : 'Local STT lane is installed but not yet proven by a live probe.',
  };
}
