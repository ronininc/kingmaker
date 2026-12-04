/**
 * Solomon Sovereign Local ASR — whisper.cpp bridge resolver.
 *
 * Locates the on-device pieces required for local speech-to-text — the Solomon
 * whisper bridge script, a whisper.cpp CLI, and a ggml model — and, when all
 * three resolve, produces the default SOLOMON_LOCAL_ASR_COMMAND so the voice
 * adapter reports LOCAL_READY without any manual configuration.
 *
 * This is honest by construction: `available` is true only when every piece
 * resolves on this device. Otherwise the reason explains exactly what is missing
 * and the adapter stays CONFIG_HOLD. No provider token, no network, no cloud.
 */

import { existsSync, openSync, readSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resolveDevAssetRoot } from '../voice/dev-asset-roots.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface WhisperBridgeResolution {
  available: boolean;
  /** Effective command for the SOLOMON_LOCAL_ASR_COMMAND seam, e.g. `node "<bridge>"`. */
  command: string | null;
  bridgePath: string | null;
  whisperCli: string | null;
  model: string | null;
  reason: string;
  providerTokenRequired: false;
  rawAudioRetention: 'none';
}

function which(cmd: string): string | null {
  if (cmd.includes('/')) return existsSync(cmd) ? cmd : null;
  const res = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) return null;
  return String(res.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
}

function firstExisting(candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    const value = String(candidate ?? '').trim();
    if (value && existsSync(value)) return value;
  }
  return null;
}

const BRIDGE_REL = 'scripts/solomon-whisper-bridge.mjs';

/**
 * Locate the Solomon whisper bridge script across ANY layout. Walks up from the
 * module location looking for scripts/solomon-whisper-bridge.mjs, which resolves
 * correctly whether running from src (server/src/runtime/native-control) or from
 * any tsc dist depth (this repo emits server/dist/server/src/runtime/... so the
 * bridge is 6 levels up — a fixed-depth candidate would silently miss it and
 * report a false CONFIG_HOLD). Falls back to cwd and an explicit env override.
 */
export function resolveBridgeScriptPath(fromDir: string = HERE): string | null {
  const override = String(process.env.SOLOMON_WHISPER_BRIDGE ?? '').trim();
  if (override && existsSync(override)) return override;

  let dir = fromDir;
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = join(dir, BRIDGE_REL);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return firstExisting([
    join(process.cwd(), BRIDGE_REL),
    join(process.cwd(), '..', BRIDGE_REL),
  ]);
}

/**
 * Cheap sniff that a resolved model file is a real whisper.cpp model — ggml
 * (magic 0x67676d6c, bytes 'ggml') or GGUF ('GGUF'). Prevents an existing but
 * wrong file (e.g. SOLOMON_LOCAL_ASR_MODEL pointed at /etc/hosts) from flipping
 * readiness to LOCAL_READY. Reads only the first 4 bytes.
 */
export function looksLikeWhisperModel(path: string): boolean {
  try {
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(4);
      const read = readSync(fd, buf, 0, 4, 0);
      if (read < 4) return false;
      return buf.readUInt32LE(0) === 0x67676d6c || buf.toString('ascii') === 'GGUF';
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

// Discovery (M9): an explicit env path, the provisioned asset root (the pinned whisper.cpp build and the
// model files `npm run provision` writes, found the same way the voice build finds them), then a
// Homebrew `brew install whisper-cpp`. No developer home-directory layout is searched.
function provisionedRoots(): { upstream: string; models: string } | null {
  // The checkout that holds scripts/solomon-whisper-bridge.mjs is the repo whose assets were provisioned.
  const bridge = resolveBridgeScriptPath();
  if (!bridge) return null;
  const repoRoot = dirname(dirname(bridge));
  return {
    upstream: resolveDevAssetRoot(repoRoot, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT'),
    models: resolveDevAssetRoot(repoRoot, '.solomon-models', 'SOLOMON_MODEL_ROOT'),
  };
}

/** Locate a whisper.cpp CLI: env, the provisioned pinned build, then Homebrew (PATH or its prefix). */
export function resolveWhisperCliPath(): string | null {
  const explicit = String(process.env.SOLOMON_WHISPER_CLI ?? '').trim();
  if (explicit) return existsSync(explicit) ? explicit : which(explicit);
  const roots = provisionedRoots();
  const provisioned = roots ? firstExisting([join(roots.upstream, 'whisper.cpp', 'build', 'bin', 'whisper-cli')]) : null;
  if (provisioned) return provisioned;
  for (const cand of ['whisper-cli', 'whisper-cpp']) {
    const found = which(cand);
    if (found) return found;
  }
  return firstExisting(['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']);
}

/** Locate a ggml model: env, the provisioned model root, then Homebrew's share dir. */
export function resolveWhisperModelPath(): string | null {
  const roots = provisionedRoots();
  const provisioned = roots ? join(roots.models, 'whisper-cpp') : null;
  return firstExisting([
    process.env.SOLOMON_LOCAL_ASR_MODEL,
    process.env.SOLOMON_WHISPER_MODEL,
    provisioned ? join(provisioned, 'ggml-base.bin') : null,
    provisioned ? join(provisioned, 'ggml-base.en.bin') : null,
    provisioned ? join(provisioned, 'ggml-tiny.en.bin') : null,
    '/opt/homebrew/share/whisper-cpp/ggml-base.en.bin',
  ]);
}

/**
 * Resolve the full local-ASR bridge picture. `available` is true only when the
 * bridge script, a whisper CLI, and a model all resolve on this device.
 */
export function resolveWhisperBridge(): WhisperBridgeResolution {
  const bridgePath = resolveBridgeScriptPath();
  const whisperCli = resolveWhisperCliPath();
  const modelPath = resolveWhisperModelPath();
  // A model path that exists but is not a real ggml/gguf model must not flip
  // readiness — that would be fake readiness.
  const modelValid = modelPath ? looksLikeWhisperModel(modelPath) : false;
  const model = modelValid ? modelPath : null;
  const available = Boolean(bridgePath && whisperCli && model);

  const missing: string[] = [];
  if (!bridgePath) missing.push('bridge script');
  if (!whisperCli) missing.push('whisper.cpp CLI');
  if (!modelPath) missing.push('ggml model');
  else if (!modelValid) missing.push('a valid ggml/gguf model (resolved file is not a whisper model)');

  const reason = available
    ? 'Local whisper.cpp bridge, CLI, and model all resolved on-device. STT runs locally with no provider token and no raw audio retained.'
    : `Local whisper STT is not yet active: missing ${missing.join(', ')}. Install whisper.cpp and a ggml model — 'npm run provision' builds the pinned whisper.cpp and fetches its model, or 'brew install whisper-cpp' — (or set SOLOMON_WHISPER_CLI / SOLOMON_LOCAL_ASR_MODEL) to activate.`;

  return {
    available,
    command: available && bridgePath ? `node ${JSON.stringify(bridgePath)}` : null,
    bridgePath,
    whisperCli,
    model,
    reason,
    providerTokenRequired: false,
    rawAudioRetention: 'none',
  };
}
