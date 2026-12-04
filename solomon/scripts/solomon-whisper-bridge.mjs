#!/usr/bin/env node
/**
 * Solomon Sovereign Local ASR Bridge (whisper.cpp)
 * ------------------------------------------------
 * Proprietary Solomon runtime that satisfies the SOLOMON_LOCAL_ASR_COMMAND seam
 * in server/src/runtime/voice-adapter-runtime.ts. It turns on-device speech into
 * a transcript using a local whisper.cpp build — no cloud, no provider token.
 *
 * Contract (enforced by the seam):
 *   stdin  : one JSON line { action, wakePhrase, activation, tenantId, userId,
 *                            rawAudioRetention, audioPath?, captureSeconds? }
 *   env    : SOLOMON_WAKE_PHRASE, SOLOMON_LOCAL_ASR_MODEL (set by the seam),
 *            plus SOLOMON_WHISPER_CLI / SOLOMON_WHISPER_MODEL / SOLOMON_CAPTURE_SECONDS
 *   stdout : one JSON object { transcript, wakePhraseDetected, provider,
 *                             rawAudioRetention:'none', model, mode }
 *   exit   : 0 on success; non-zero + stderr diagnostic on failure (fail-closed).
 *
 * Governance invariants:
 *   - Raw audio is NEVER retained. Every audio artifact this bridge creates is
 *     deleted — in the finally block, on process 'exit', AND on SIGTERM/SIGINT/
 *     SIGHUP (the seam kills this child on timeout, so signal-safe cleanup is
 *     mandatory). Child processes run via async spawn so the event loop stays
 *     free to service those signals. Caller-owned input files are never deleted.
 *   - No external provider token is required or read.
 *   - No network egress. No direct LLM browsing. The bridge only runs local
 *     binaries (whisper.cpp, sox/rec) on local files.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';

// Discovery (M9): an explicit env path, the provisioned asset root (the pinned whisper.cpp build and the
// model files `npm run provision` writes, found the same way the voice build finds them), then a
// Homebrew `brew install whisper-cpp`. No developer home-directory layout is searched.
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const upstreamRoot = () => resolveSolomonDevAssetRoot(REPO_ROOT, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const modelRoot = () => resolveSolomonDevAssetRoot(REPO_ROOT, '.solomon-models', 'SOLOMON_MODEL_ROOT');

const PROVIDER = 'local_asr';

// GOVERNANCE: the single working directory holding every audio artifact this
// bridge creates, plus the currently-running child (rec/sox/whisper). Both are
// tracked at module scope so signal handlers can discard the audio AND kill the
// capture process even when the parent kills this bridge mid-capture — otherwise
// an orphaned `rec` would keep the microphone hot after we exit.
let activeWorkDir = null;
let activeChild = null;
function discardActiveWork() {
  if (activeChild) {
    try { activeChild.kill('SIGKILL'); } catch { /* best effort */ }
    activeChild = null;
  }
  if (activeWorkDir) {
    try { rmSync(activeWorkDir, { recursive: true, force: true }); } catch { /* best effort */ }
    activeWorkDir = null;
  }
}
process.on('exit', discardActiveWork);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => { discardActiveWork(); process.exit(130); });
}

/**
 * Run a child process asynchronously (keeps the event loop free so SIGTERM from
 * the parent is serviced and cleanup runs). Kills the child on an internal
 * watchdog timeout so no capture process is left dangling.
 */
function runProcess(cmd, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    activeChild = child;
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* noop */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); if (activeChild === child) activeChild = null; resolve({ status: -1, stdout, stderr: stderr || String(e), timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); if (activeChild === child) activeChild = null; resolve({ status: timedOut ? -1 : code, stdout, stderr, timedOut }); });
  });
}

class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Signal a fail-closed condition. Throws instead of calling process.exit so the
 * caller's finally block always runs and discards any captured audio. (Calling
 * process.exit inside a try SKIPS finally — a raw-audio-retention hazard.)
 */
function fail(code, message) {
  throw new BridgeError(code, message);
}

function which(cmd) {
  if (cmd.includes('/')) return existsSync(cmd) ? cmd : null;
  const res = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  return String(res.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
}

/** Resolve the whisper.cpp CLI: env, the provisioned pinned build, then Homebrew (PATH or its prefix). */
function resolveWhisperCli() {
  const explicit = String(process.env.SOLOMON_WHISPER_CLI ?? '').trim();
  if (explicit) return existsSync(explicit) ? explicit : which(explicit);
  const provisioned = join(upstreamRoot(), 'whisper.cpp', 'build', 'bin', 'whisper-cli');
  if (existsSync(provisioned)) return provisioned;
  for (const cand of ['whisper-cli', 'whisper-cpp']) {
    const found = which(cand);
    if (found) return found;
  }
  return ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find((p) => existsSync(p)) ?? null;
}

/** Resolve the ggml model from input, env, then known local model locations. */
function resolveModel(inputModel) {
  const candidates = [
    inputModel,
    process.env.SOLOMON_LOCAL_ASR_MODEL,
    process.env.SOLOMON_WHISPER_MODEL,
  ].map((v) => String(v ?? '').trim()).filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const provisioned = join(modelRoot(), 'whisper-cpp');
  const localModels = [
    join(provisioned, 'ggml-base.bin'),
    join(provisioned, 'ggml-base.en.bin'),
    join(provisioned, 'ggml-tiny.en.bin'),
    '/opt/homebrew/share/whisper-cpp/ggml-base.en.bin',
  ];
  return localModels.find((p) => existsSync(p)) ?? null;
}

function resolveSox() {
  return which('sox');
}
function resolveRec() {
  return which('rec');
}

async function readStdin() {
  return await new Promise((resolve) => {
    let data = '';
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(data); } };
    if (process.stdin.isTTY) { done(); return; }
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
    // Safety: never block forever waiting on stdin.
    setTimeout(done, 2000).unref?.();
  });
}

// NON-AUTHORITATIVE wake hint. This is a fast substring/last-word signal for the
// caller's UI only. Governance uses its own detector (detectWakeSentinel in
// sovereign-voice-foundation.ts); this boolean never gates execution.
function normalizeWakePhraseDetected(transcript, wakePhrase) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const t = norm(transcript);
  const w = norm(wakePhrase);
  if (!t || !w) return false;
  if (t.includes(w)) return true;
  // also match the final token of a multi-word phrase (e.g. "solomon")
  const lastWord = w.split(' ').pop();
  return Boolean(lastWord && lastWord.length >= 4 && t.split(' ').includes(lastWord));
}

async function main() {
  const raw = await readStdin();
  let input = {};
  try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { input = {}; }

  const wakePhrase = String(input.wakePhrase ?? process.env.SOLOMON_WAKE_PHRASE ?? 'Hey Solomon');

  // Working directory for all bridge-created audio artifacts. Removed in finally.
  let work = null;
  let exitCode = 0;
  try {
    const whisperCli = resolveWhisperCli();
    const model = resolveModel(input.model);
    if (!whisperCli) fail(3, 'WHISPER_UNAVAILABLE: whisper.cpp CLI not found (set SOLOMON_WHISPER_CLI).');
    if (!model) fail(3, 'WHISPER_MODEL_UNAVAILABLE: no ggml model found (set SOLOMON_LOCAL_ASR_MODEL).');

    work = mkdtempSync(join(tmpdir(), 'solomon-asr-'));
    activeWorkDir = work;
    const wav = join(work, 'capture-16k-mono.wav');
    const outBase = join(work, 'transcript');

    const sox = resolveSox();
    const providedPath = typeof input.audioPath === 'string' && input.audioPath.trim() ? input.audioPath.trim() : null;

    if (providedPath) {
      // File mode — caller supplies an audio file. We never delete their file.
      const abs = isAbsolute(providedPath) ? providedPath : join(process.cwd(), providedPath);
      if (!existsSync(abs) || !statSync(abs).isFile()) fail(4, `AUDIO_INPUT_MISSING: ${providedPath}`);
      if (!sox) fail(5, 'AUDIO_NORMALIZE_UNAVAILABLE: sox not found to normalize input to 16kHz mono.');
      const norm = await runProcess(sox, [abs, '-r', '16000', '-c', '1', '-b', '16', wav, 'gain', '-n'], { timeoutMs: 30000 });
      if (norm.status !== 0) fail(5, `AUDIO_NORMALIZE_FAILED: ${String(norm.stderr ?? '').trim()}`);
    } else {
      // Capture mode — record a bounded window from the default input device.
      const rec = resolveRec();
      if (!rec) fail(6, 'AUDIO_CAPTURE_UNAVAILABLE: rec/sox not found for on-device capture.');
      const secondsRaw = Number(input.captureSeconds ?? process.env.SOLOMON_CAPTURE_SECONDS ?? 7);
      const seconds = Number.isFinite(secondsRaw) ? Math.min(30, Math.max(1, Math.round(secondsRaw))) : 7;
      const ownedRawAudio = join(work, 'raw-capture.wav');
      const cap = await runProcess(rec, ['-q', ownedRawAudio, 'trim', '0', String(seconds)], { timeoutMs: (seconds + 10) * 1000 });
      if (cap.status !== 0) fail(6, `AUDIO_CAPTURE_FAILED: ${String(cap.stderr ?? '').trim()}`);
      const norm = await runProcess(sox ?? 'sox', [ownedRawAudio, '-r', '16000', '-c', '1', '-b', '16', wav, 'gain', '-n'], { timeoutMs: 30000 });
      if (norm.status !== 0) fail(5, `AUDIO_NORMALIZE_FAILED: ${String(norm.stderr ?? '').trim()}`);
    }

    const run = await runProcess(whisperCli, [
      '-m', model,
      '-f', wav,
      '-l', 'en',
      '--no-timestamps',
      '--no-prints',
      '--output-txt',
      '--output-file', outBase,
    ], { timeoutMs: 120000 });
    if (run.status !== 0) fail(7, `WHISPER_FAILED: ${String(run.stderr ?? '').trim() || `exit ${run.status}`}`);

    const txtPath = `${outBase}.txt`;
    const transcript = (existsSync(txtPath) ? readFileSync(txtPath, 'utf8') : String(run.stdout ?? ''))
      .replace(/\r/g, '')
      .split('\n').map((l) => l.trim()).filter(Boolean).join(' ')
      .replace(/\s+/g, ' ').trim();

    if (!transcript) fail(8, 'WHISPER_EMPTY_TRANSCRIPT: no speech recognized.');

    process.stdout.write(JSON.stringify({
      transcript,
      wakePhraseDetected: normalizeWakePhraseDetected(transcript, wakePhrase),
      provider: PROVIDER,
      rawAudioRetention: 'none',
      providerTokenRequired: false,
      model,
      mode: providedPath ? 'file' : 'capture',
    }));
  } catch (err) {
    const code = err instanceof BridgeError ? err.code : 9;
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    exitCode = code;
  } finally {
    // GOVERNANCE: discard every audio artifact this bridge created. Raw audio,
    // the normalized wav, and the transcript scratch file never persist. This
    // runs on every path — success, fail-closed, exception — because we never
    // call process.exit inside the try; the 'exit' and signal handlers cover
    // the parent-kill path where a bare finally would not run.
    void work;
    discardActiveWork();
  }
  // Exit only AFTER cleanup has run.
  process.exit(exitCode);
}

main().catch((err) => {
  process.stderr.write(`WHISPER_BRIDGE_ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(9);
});
