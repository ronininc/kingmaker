import { systemSpeechWorker } from './resident-system-tts.js';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import { join } from 'node:path';
import { normalizeSpokenText, tightenForSpeech, capSpeechToSentences } from './voice-text-normalize.js';

// ── The node-local SYNTHESIS core. Any Solomon node can turn governed answer text
// into audio through the best engine it actually has — this is what makes a node a
// TTS HOST (for itself and, over the mesh, for weaker peers). Engines, worst→best:
//   system     — macOS `say`. Real, always present on Darwin. The baseline + proof.
//   chatterbox — the MIT human voice. Runs where it is installed (a 24 GB+ node).
//   kokoro     — the Kokoro-82M natural voice (Apache-2.0), LOCAL weights, no network
//                at inference. The most natural spoken output; preferred when present.
//                This is the Siri-style companion voice the operator hears.
// A node NEVER claims audio it did not produce: every path fails closed and returns
// ok:false with a reason rather than silence-dressed-as-success. Text is normalized
// so no engine stumbles on markdown/newlines.

export type SynthEngineId = 'system' | 'chatterbox' | 'kokoro' | 'nim';

// `tighten` / `maxSentences` are the spoken-conciseness controls consumed in
// synthesizeLocal (via voice-text-normalize). They are DRIVEN by the operator's
// personality — see personality/personality-speech-shaping.ts — so the slider
// controls how much Solomon says aloud. Absent = full text, unchanged behavior.
export interface SynthRequest { text: string; voice?: string; language?: string; speed?: number; engine?: SynthEngineId; tighten?: boolean; maxSentences?: number; containsSensitiveData?: boolean }
export interface SynthResult {
  ok: boolean;
  engine: SynthEngineId | null;
  audioBase64?: string;
  format?: 'wav';
  sampleRate?: number;
  bytes?: number;
  durationMs?: number;
  samples?: number;
  voice?: string;
  latencyMs?: number;
  rms?: number;
  reason?: string;
}

// Resolve the runner robustly: an explicit env, then common roots (the server dev
// process runs with cwd=server/, packaged/other runs from the repo root).
function resolveChatterboxRunner(): string {
  const env = String(process.env.SOLOMON_CHATTERBOX_RUNNER || '').trim();
  if (env) return env;
  const cwd = process.cwd();
  const candidates = [
    join(cwd, 'server', 'tools', 'chatterbox-tts-runner.py'),
    join(cwd, 'tools', 'chatterbox-tts-runner.py'),
    join(cwd, '..', 'server', 'tools', 'chatterbox-tts-runner.py'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}
const CHATTERBOX_RUNNER = resolveChatterboxRunner();
const PYTHON = process.env.SOLOMON_PYTHON || 'python3';
const SAY_RATE_DEFAULT_WPM = 180;

// ── Kokoro-82M — the natural companion voice. Resolve the venv python + the
// sidecar entry the same way local-voice-sidecar does, so a host that has staged
// Kokoro through the upstream intake speaks with it here too. The heavy weights
// live under a gitignored cache; nothing model-related is committed.
function resolveKokoroPython(): string {
  const env = String(process.env.SOLOMON_KOKORO_PYTHON || '').trim();
  if (env) return env;
  const cwd = process.cwd();
  const candidates = [
    join(cwd, '.solomon-upstreams', 'venv-kokoro', 'bin', 'python'),
    join(cwd, '..', '.solomon-upstreams', 'venv-kokoro', 'bin', 'python'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}
function resolveKokoroEntry(): string {
  const env = String(process.env.SOLOMON_KOKORO_ENTRY || '').trim();
  if (env) return env;
  const cwd = process.cwd();
  const candidates = [
    join(cwd, 'server', 'voice-sidecar', 'kokoro_tts.py'),
    join(cwd, 'voice-sidecar', 'kokoro_tts.py'),
    join(cwd, '..', 'server', 'voice-sidecar', 'kokoro_tts.py'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

function boundedSay(args: string[], timeoutMs: number) {
  return spawnSync('/usr/bin/say', args, { timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'buffer' });
}

/** The browser recovery lane must not block all HTTP requests while synthesizing. */
export async function synthesizeSystemAsync(request: SynthRequest, signal?: AbortSignal): Promise<SynthResult> {
  const text = normalizeSpokenText(request.text);
  if (!text || text.length > 6000) return { ok: false, engine: 'system', reason: 'Speech text must contain 1–6000 characters.' };
  if (!systemEngineAvailable()) return { ok: false, engine: 'system', reason: 'Local system speech is unavailable on this host.' };
  const resident = systemSpeechWorker();
  if (resident) return resident.synthesize({ ...request, text }, signal);
  const dir = mkdtempSync(join(tmpdir(), 'solomon-say-'));
  const input = join(dir, 'in.txt');
  const wav = join(dir, 'out.wav');
  try {
    writeFileSync(input, text, { mode: 0o600 });
    const wpm = Math.round(Math.min(320, Math.max(90, SAY_RATE_DEFAULT_WPM * (Number(request.speed) || 1))));
    const args = ['-f', input, '--file-format=WAVE', '--data-format=LEI16@22050', '-r', String(wpm), '-o', wav];
    if (request.voice) args.unshift('-v', request.voice);
    await promisify(execFile)('/usr/bin/say', args, { timeout: 20_000, killSignal: 'SIGKILL', signal, maxBuffer: 64 * 1024 });
    const audio = readFileSync(wav);
    if (audio.length <= 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') {
      return { ok: false, engine: 'system', reason: 'System speech did not produce a valid WAV.' };
    }
    return { ok: true, engine: 'system', format: 'wav', sampleRate: 22050, bytes: audio.length, audioBase64: audio.toString('base64') };
  } catch {
    return { ok: false, engine: 'system', reason: signal?.aborted ? 'Speech request cancelled.' : 'Local system speech failed or timed out.' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ── availability (cached; probes are bounded so nothing hangs) ────────────────
let systemAvail: boolean | null = null;
export function systemEngineAvailable(): boolean {
  if (systemAvail !== null) return systemAvail;
  systemAvail = platform() === 'darwin' && existsSync('/usr/bin/say');
  return systemAvail;
}

let chatterboxAvail: { ok: boolean; reason: string } | null = null;
export function chatterboxEngineAvailable(): { ok: boolean; reason: string } {
  if (chatterboxAvail !== null) return chatterboxAvail;
  if (!existsSync(CHATTERBOX_RUNNER)) { chatterboxAvail = { ok: false, reason: `Chatterbox runner not found at ${CHATTERBOX_RUNNER} (set SOLOMON_CHATTERBOX_RUNNER).` }; return chatterboxAvail; }
  // The runner's `probe` op imports chatterbox and reports device; bounded so an
  // uninstalled host fails fast instead of importing torch forever.
  const res = spawnSync(PYTHON, [CHATTERBOX_RUNNER, 'probe'], { timeout: 30_000, killSignal: 'SIGKILL', encoding: 'utf8' });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  let ready = false; let device = 'cpu';
  try { const line = (res.stdout || '').trim().split('\n').filter(Boolean).pop(); const j = line ? JSON.parse(line) : null; ready = j?.ready === true; device = j?.device || 'cpu'; } catch { /* not ready */ }
  chatterboxAvail = ready
    ? { ok: true, reason: `Chatterbox available (device ${device}).` }
    : { ok: false, reason: `Chatterbox is not installed on this host (pip install chatterbox-tts). ${out.slice(0, 160).replace(/\s+/g, ' ')}`.trim() };
  return chatterboxAvail;
}

// Kokoro readiness is presence-based (the venv python + the sidecar entry both
// exist): a real synthesis still fails closed with a reason if the weights or the
// kokoro import are missing, so a present-but-unproven host never returns fake
// audio — it just falls through to the next engine. Cached like the others.
let kokoroAvail: { ok: boolean; reason: string } | null = null;
export function kokoroEngineAvailable(): { ok: boolean; reason: string } {
  if (kokoroAvail !== null) return kokoroAvail;
  const entry = resolveKokoroEntry();
  const python = resolveKokoroPython();
  if (!existsSync(entry)) { kokoroAvail = { ok: false, reason: `Kokoro sidecar entry not found at ${entry} (set SOLOMON_KOKORO_ENTRY).` }; return kokoroAvail; }
  if (!existsSync(python)) { kokoroAvail = { ok: false, reason: `Kokoro venv python not found at ${python} (stage it via the upstream intake or set SOLOMON_KOKORO_PYTHON).` }; return kokoroAvail; }
  kokoroAvail = { ok: true, reason: 'Kokoro-82M natural voice present (local weights, no network at inference).' };
  return kokoroAvail;
}

/** Reset the cached engine probes. Tests flip env/presence between cases and must
 *  not be pinned to the first probe of the process. */
export function resetSynthEngineProbes(): void {
  systemAvail = null;
  chatterboxAvail = null;
  kokoroAvail = null;
}

export function availableSynthEngines(): Array<{ id: SynthEngineId; available: boolean; reason: string }> {
  const cb = chatterboxEngineAvailable();
  const ko = kokoroEngineAvailable();
  return [
    { id: 'system', available: systemEngineAvailable(), reason: systemEngineAvailable() ? 'macOS say available.' : 'macOS say not available on this host.' },
    { id: 'chatterbox', available: cb.ok, reason: cb.reason },
    { id: 'kokoro', available: ko.ok, reason: ko.reason },
  ];
}

function synthesizeSystem(text: string, voice: string | undefined, speed: number): SynthResult {
  if (!systemEngineAvailable()) return { ok: false, engine: null, reason: 'System speech (macOS say) is not available on this host.' };
  const dir = mkdtempSync(join(tmpdir(), 'solomon-say-'));
  const txt = join(dir, 'in.txt'); const wav = join(dir, 'out.wav');
  try {
    writeFileSync(txt, text, 'utf8');
    const wpm = Math.round(Math.min(320, Math.max(90, SAY_RATE_DEFAULT_WPM * (Number.isFinite(speed) ? speed : 1))));
    const args = ['-f', txt, '--file-format=WAVE', '--data-format=LEI16@22050', '-r', String(wpm), '-o', wav];
    if (voice) args.unshift('-v', voice);
    const res = boundedSay(args, 30_000);
    if (res.status !== 0 || !existsSync(wav)) return { ok: false, engine: null, reason: `macOS say failed (status ${res.status}${res.signal ? `/${res.signal}` : ''}).` };
    const buf = readFileSync(wav);
    if (!buf.length) return { ok: false, engine: null, reason: 'macOS say produced no audio.' };
    return { ok: true, engine: 'system', audioBase64: buf.toString('base64'), format: 'wav', sampleRate: 22050, bytes: buf.length };
  } catch (e) {
    return { ok: false, engine: null, reason: `System synthesis error: ${(e as Error).message}` };
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

function synthesizeChatterbox(text: string, voice: string | undefined, speed: number): SynthResult {
  const avail = chatterboxEngineAvailable();
  if (!avail.ok) return { ok: false, engine: null, reason: avail.reason };
  const dir = mkdtempSync(join(tmpdir(), 'solomon-chatterbox-'));
  const wav = join(dir, 'out.wav');
  try {
    const req = JSON.stringify({ op: 'synthesize', text, out: wav, voice: voice || null, speed: Number.isFinite(speed) ? speed : 1 });
    const res = spawnSync(PYTHON, [CHATTERBOX_RUNNER, 'synthesize'], { input: req, timeout: 120_000, killSignal: 'SIGKILL', encoding: 'utf8' });
    let meta: { ok?: boolean; sampleRate?: number; reason?: string } = {};
    try { const line = (res.stdout || '').trim().split('\n').filter(Boolean).pop(); meta = line ? JSON.parse(line) : {}; } catch { /* */ }
    if (meta.ok !== true || !existsSync(wav)) return { ok: false, engine: null, reason: meta.reason || `Chatterbox synthesis failed (status ${res.status}).` };
    const buf = readFileSync(wav);
    if (!buf.length) return { ok: false, engine: null, reason: 'Chatterbox produced no audio.' };
    return { ok: true, engine: 'chatterbox', audioBase64: buf.toString('base64'), format: 'wav', sampleRate: Number(meta.sampleRate) || 24000, bytes: buf.length };
  } catch (e) {
    return { ok: false, engine: null, reason: `Chatterbox synthesis error: ${(e as Error).message}` };
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

// Kokoro synthesizes a whole utterance to a wav on disk (its CLI takes
// `<text> <out-wav>` and prints one JSON line). We read the wav back and return
// base64, exactly like the other engines. Voice/lang are chosen by the sidecar's
// own env (SOLOMON_KOKORO_VOICE / _LANG); Kokoro has no speed knob here.
function synthesizeKokoro(text: string): SynthResult {
  const avail = kokoroEngineAvailable();
  if (!avail.ok) return { ok: false, engine: null, reason: avail.reason };
  const dir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-'));
  const wav = join(dir, 'out.wav');
  try {
    const res = spawnSync(resolveKokoroPython(), [resolveKokoroEntry(), text, wav], { timeout: 120_000, killSignal: 'SIGKILL', encoding: 'utf8' });
    let meta: { ok?: boolean; error?: string; sampleRate?: number } = {};
    try { const line = (res.stdout || '').trim().split('\n').filter(Boolean).pop(); meta = line ? JSON.parse(line) : {}; } catch { /* not ready */ }
    if (meta.ok !== true || !existsSync(wav)) return { ok: false, engine: null, reason: meta.error || `Kokoro synthesis failed (status ${res.status}${res.signal ? `/${res.signal}` : ''}).` };
    const buf = readFileSync(wav);
    if (!buf.length) return { ok: false, engine: null, reason: 'Kokoro produced no audio.' };
    // kokoro_tts.py writes a 24 kHz mono 16-bit wav.
    return { ok: true, engine: 'kokoro', audioBase64: buf.toString('base64'), format: 'wav', sampleRate: Number(meta.sampleRate) || 24000, bytes: buf.length };
  } catch (e) {
    return { ok: false, engine: null, reason: `Kokoro synthesis error: ${(e as Error).message}` };
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

// The default best→worst order: the natural Kokoro voice leads when present, then
// the Chatterbox human voice, then the always-there system baseline. Only engines
// that are actually available are attempted for the default (auto) pick, so a node
// without Kokoro still speaks — it just does not lead with an engine it lacks.
function defaultEngineOrder(): SynthEngineId[] {
  const order: SynthEngineId[] = [];
  if (kokoroEngineAvailable().ok) order.push('kokoro');
  if (chatterboxEngineAvailable().ok) order.push('chatterbox');
  order.push('system');
  return order;
}

function synthesizeWith(engine: SynthEngineId, text: string, voice: string | undefined, speed: number): SynthResult {
  if (engine === 'kokoro') return synthesizeKokoro(text);
  if (engine === 'chatterbox') return synthesizeChatterbox(text, voice, speed);
  return synthesizeSystem(text, voice, speed);
}

/**
 * Synthesize on THIS node. Honors a requested engine when available; otherwise
 * picks the best available (kokoro > chatterbox > system). Fails closed with a
 * reason if nothing can synthesize — never returns fake success.
 */
export function synthesizeLocal(request: SynthRequest): SynthResult {
  if (request.engine === 'nim') return { ok: false, engine: 'nim', reason: 'nim_requires_async_speech_route' };
  const normalized = normalizeSpokenText(request.tighten === false ? request.text : tightenForSpeech(request.text));
  const text = Number(request.maxSentences) > 0 ? capSpeechToSentences(normalized, Number(request.maxSentences)) : normalized;
  if (!text) return { ok: false, engine: null, reason: 'Empty text — nothing to speak.' };
  const speed = Number(request.speed) || 1;
  // An explicit engine is tried first, then the remaining engines best→worst as a
  // fallback, so a requested-but-unavailable engine never silences the node.
  const auto = defaultEngineOrder();
  const order: SynthEngineId[] = request.engine
    ? [request.engine, ...(['kokoro', 'chatterbox', 'system'] as SynthEngineId[]).filter((e) => e !== request.engine)]
    : auto;
  let lastReason = 'No synthesis engine is available on this host.';
  for (const engine of order) {
    const out = synthesizeWith(engine, text, request.voice, speed);
    if (out.ok) return out;
    lastReason = out.reason ?? lastReason;
  }
  return { ok: false, engine: null, reason: lastReason };
}
