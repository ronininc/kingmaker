import { cpus, totalmem } from 'node:os';
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { kokoroEngineAvailable } from './voice-synthesis.js';

// ── ONE capability-gated decision point for which voice engine speaks. Solomon
// runs the best voice the current machine can carry WITHOUT starving the local
// model it shares memory with, and auto-upgrades the moment stronger hardware is
// what it runs on. This mirrors apple-silicon-capacity.ts: under 24 GB the host is
// memory-serialized (a heavy TTS would fight the LLM), so the floor engines win; at
// 24 GB+ the human engines fit. Device-keyed: only THIS device's engines ever speak.
//
// Truthful by construction: an engine is only ACTIVE if it is actually installed
// and fits. The human tiers are declared with the exact
// condition that turns them on, never claimed as running when they are not.

export const VOICE_ENGINE_TIER_VERSION = 'solomon-voice-engine-tier-v1' as const;

export type VoiceEngineId = 'speechsynthesis' | 'piper' | 'kokoro' | 'styletts2' | 'chatterbox';

export interface VoiceEngineSpec {
  id: VoiceEngineId;
  label: string;
  quality: 'system' | 'lightweight' | 'natural' | 'human';
  // Approx resident memory the engine needs, ON TOP of the local model it coexists
  // with. 0 = provided by the OS / another host.
  residentBytes: number;
  license: string; // permissive only — sovereign doctrine
}

// Ordered worst→best. speechsynthesis is the universal floor (OS voices, no RAM);
// piper is the ultra-light ONNX floor (VITS→ONNX, ~80 MB, no PyTorch — runs on a Pi 4),
// so a memory-starved host still gets a real neural voice; kokoro is the packaged
// natural-ish floor; styletts2/chatterbox are the human tiers. Choosing the engine to
// the headroom is the whole point — the lightest that clears the bar for the task.
export const VOICE_ENGINES: VoiceEngineSpec[] = [
  { id: 'speechsynthesis', label: 'OS speech synthesis', quality: 'system', residentBytes: 0, license: 'OS' },
  { id: 'piper', label: 'Piper (VITS→ONNX)', quality: 'lightweight', residentBytes: 80 * 1024 ** 2, license: 'MIT' },
  { id: 'kokoro', label: 'Kokoro (packaged)', quality: 'lightweight', residentBytes: 400 * 1024 ** 2, license: 'Apache-2.0' },
  { id: 'styletts2', label: 'StyleTTS2', quality: 'natural', residentBytes: 1_200 * 1024 ** 2, license: 'MIT' },
  { id: 'chatterbox', label: 'Chatterbox', quality: 'human', residentBytes: 2_500 * 1024 ** 2, license: 'MIT' },
];
const RANK: Record<VoiceEngineId, number> = { speechsynthesis: 0, piper: 1, kokoro: 2, styletts2: 3, chatterbox: 4 };

export interface VoiceEngineTierInput {
  totalMemoryBytes: number;
  performanceCores: number;
  // Which local engines are actually installed on THIS host. speechsynthesis (the OS voice) counts
  // as installed unless it is explicitly `false` — the host resolver passes the detected truth.
  installed: Partial<Record<VoiceEngineId, boolean>>;
}

export interface VoiceEngineTierDecision {
  schemaVersion: typeof VOICE_ENGINE_TIER_VERSION;
  totalMemoryBytes: number;
  performanceCores: number;
  memorySerialized: boolean;      // < 24 GB → a heavy TTS would fight the local model
  voiceResidencyCeilingBytes: number;
  active: VoiceEngineId;          // what speaks NOW
  activeReason: string;
  bestLocalCapable: VoiceEngineId; // best the hardware COULD run if installed
  tiers: Array<{ id: VoiceEngineId; label: string; quality: string; license: string; available: boolean; fitsLocally: boolean; reason: string }>;
  upgradeHint: string;
}

/** Pure, deterministic tier resolution. */
export function resolveVoiceEngineTier(input: VoiceEngineTierInput): VoiceEngineTierDecision {
  const mem = Math.max(0, Number(input.totalMemoryBytes) || 0);
  const cores = Math.max(1, Math.floor(Number(input.performanceCores) || 1));
  const memorySerialized = mem < 24 * 1024 ** 3;
  // Under 24 GB the local model + engines already contend, so the voice engine gets
  // a tight budget (only the floor fits). At 24 GB+ there is headroom for a human one.
  const voiceResidencyCeilingBytes = memorySerialized ? 512 * 1024 ** 2 : Math.max(1_500 * 1024 ** 2, mem - 20 * 1024 ** 3);
  const installed = input.installed ?? {};

  const tiers = VOICE_ENGINES.map((e) => {
    const fitsLocally = e.residentBytes <= voiceResidencyCeilingBytes;
    const isInstalled = e.id === 'speechsynthesis' ? installed.speechsynthesis !== false : installed[e.id] === true;
    const available = isInstalled && fitsLocally;
    const reason = !isInstalled ? `${e.label} is not installed on this host.`
      : !fitsLocally ? `${e.label} needs more headroom than this host has beside the local model (needs ~${Math.round(e.residentBytes / 1024 ** 2)} MB; ceiling ~${Math.round(voiceResidencyCeilingBytes / 1024 ** 2)} MB — a 24 GB+ machine unlocks it).`
      : `${e.label} is installed and fits.`;
    return { id: e.id, label: e.label, quality: e.quality, license: e.license, available, fitsLocally, reason };
  });

  // Best local ENGINE the hardware could run if installed (ignores install state).
  const bestLocalCapable = [...VOICE_ENGINES].filter((e) => e.residentBytes <= voiceResidencyCeilingBytes).sort((a, b) => RANK[b.id] - RANK[a.id])[0]?.id ?? 'speechsynthesis';

  // Choose ACTIVE: the best AVAILABLE engine on THIS device (installed + fits) → speechsynthesis floor.
  // Device-keyed: no other device ever speaks for this one (mesh voice offload removed 2026-09-25).
  const availableLocal = tiers.filter((t) => t.available).sort((a, b) => RANK[b.id] - RANK[a.id]);
  const active: VoiceEngineId = availableLocal[0]?.id ?? 'speechsynthesis';
  const osSpeech = tiers.find((t) => t.id === 'speechsynthesis');
  const activeReason = availableLocal[0]?.reason
    ?? (osSpeech && !osSpeech.available
      ? 'No local voice engine is available on this host — OS speech synthesis is not installed either, so there is no local voice until one is staged (Kokoro via the voice runtime, or an OS speech engine).'
      : 'Falling back to OS speech synthesis.');

  const upgradeHint = active === 'chatterbox' || active === 'styletts2'
    ? 'A human voice is active.'
    : memorySerialized
      ? 'This host (< 24 GB) shares memory with the local model, so the human voices (Chatterbox/StyleTTS2, MIT) stay off locally. A 24 GB+ machine (the home-base tower) auto-engages them.'
      : 'This host has headroom for a human voice — install Chatterbox (MIT) or StyleTTS2 (MIT) and it auto-engages.';

  return {
    schemaVersion: VOICE_ENGINE_TIER_VERSION,
    totalMemoryBytes: mem, performanceCores: cores, memorySerialized, voiceResidencyCeilingBytes,
    active, activeReason, bestLocalCapable, tiers, upgradeHint,
  };
}

/** How the host resolver detects what is ACTUALLY installed. Injectable so every OS is provable anywhere. */
export interface VoiceHostProbes {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Kokoro: the same presence check /api/voice-tts/engines uses (sidecar entry + venv python). */
  kokoroAvailable?: () => boolean;
  fileExists?: (path: string) => boolean;
}

/**
 * Is there an OS text-to-speech on this host? macOS: /usr/bin/say. Windows: SAPI ships with every
 * supported Windows. Linux/other: a speech-dispatcher or eSpeak binary on PATH (what Chromium's Web
 * Speech and the OS use there) — a bare Linux box has none.
 */
export function detectOsSpeechSynthesis(probes: VoiceHostProbes = {}): { installed: boolean; reason: string } {
  const plat = probes.platform ?? process.platform;
  const env = probes.env ?? process.env;
  const exists = probes.fileExists ?? existsSync;
  if (plat === 'darwin') {
    return exists('/usr/bin/say')
      ? { installed: true, reason: 'macOS speech synthesis (say) is present.' }
      : { installed: false, reason: 'macOS say was not found at /usr/bin/say.' };
  }
  if (plat === 'win32') return { installed: true, reason: 'Windows speech synthesis (SAPI) ships with Windows.' };
  const dirs = String(env.PATH ?? '').split(':').filter(Boolean);
  for (const bin of ['spd-say', 'espeak-ng', 'espeak']) {
    const hit = dirs.find((dir) => exists(posix.join(dir, bin)));
    if (hit) return { installed: true, reason: `OS speech synthesis found (${posix.join(hit, bin)}).` };
  }
  return { installed: false, reason: 'No OS speech synthesis on this host (no spd-say/espeak-ng/espeak on PATH).' };
}

/** Resolve from the actual host (RAM/cores) + detected installs + supplied install signals. */
export function resolveVoiceEngineTierFromHost(
  signals?: { installed?: Partial<Record<VoiceEngineId, boolean>> },
  probes: VoiceHostProbes = {},
): VoiceEngineTierDecision {
  const perfCores = cpus().filter((c) => !/efficiency|icestorm|blizzard/i.test(c.model || '')).length || Math.max(1, Math.floor(cpus().length / 2));
  // Detected, never assumed: Kokoro only when its staged sidecar + venv are present (the same check
  // /api/voice-tts/engines reports), the OS voice only where the OS has one. It used to be
  // `kokoro: true` and an always-installed OS voice on every host, so a bare Linux install reported
  // "Kokoro (packaged) is installed and fits" while the engines route said Kokoro was missing.
  const kokoro = (probes.kokoroAvailable ?? (() => kokoroEngineAvailable().ok))();
  const osSpeech = detectOsSpeechSynthesis(probes);
  return resolveVoiceEngineTier({
    totalMemoryBytes: totalmem(),
    performanceCores: perfCores,
    installed: { kokoro, speechsynthesis: osSpeech.installed, ...(signals?.installed ?? {}) },
  });
}
