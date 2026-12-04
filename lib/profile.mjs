// The backend environment for a windowless Solomon on this Mac. Pure.
//
// The bundled desktop/headless-server.mjs already builds everything that does not need a window. This
// adds what the desktop shell (desktop/main.mjs startBackend) hands its backend on a Mac and the Linux
// launcher cannot know: the macOS profile paths, ghost-os as the hands, and the per-launch authority
// secrets. Those secrets are what make this "same rules": their presence turns principal enforcement on,
// exactly as in the window, so a local program or an MCP client can only PROPOSE, never approve.

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const DESKTOP_NONCE_HEADER = 'x-solomon-desktop-nonce';
/** The solvox2 owner-voice attestation header (desktop/owner-voice/voice-attestation.mjs, contract cs-v2 B5). */
export const VOICE_ATTESTATION_HEADER = 'x-solomon-voice-attestation';

/** Two 64-hex secrets, minted once per launch and held only in memory and the backend's env. */
export function mintLaunchSecrets(rand = randomBytes) {
  return { nonce: rand(32).toString('hex'), voiceKey: rand(32).toString('hex') };
}

export function ghostBackendEnv({ env = process.env, paths, port, secrets, ghostBin }) {
  const path = [...new Set(['/opt/homebrew/bin', '/usr/local/bin', ...String(env.PATH || '').split(':').filter(Boolean)])].join(':');
  const defaults = {
    // Native app control through ghost-os (MCP over stdio). Every committing step still stops for the
    // owner's yes; perception (reading an app's accessibility tree) is the only thing that runs unasked.
    ...(ghostBin ? { SOLOMON_GHOST_MCP_CMD: JSON.stringify([ghostBin, 'mcp']), SOLOMON_DEVICE_MAC_CONTROL_ENABLED: 'true' } : {}),
    // God's Eye stays: it is driven in the browser. Only its boot prewarm is skipped (~670 MB held ~20 min
    // on 8 GB; it starts on first use instead). SOL_GHOST_GODS_EYE=0 turns God's Eye off entirely.
    SOLOMON_GODS_EYE_PREWARM: '0',
    // The operator's money rule for Ghost (2026-10-07): a payment is possible by voice while Ghost is awake,
    // after a yes and then a second confirmation that repeats the amount and payee Solomon reads back.
    // A missing amount or payee is refused; credentials stay prohibited; local programs/MCP can't confirm.
    // SOLOMON_MONEY_POLICY=prohibited in the environment restores the window app's rule (no payments).
    SOLOMON_MONEY_POLICY: 'spoken-second-confirm',
    ...(env.SOL_GHOST_GODS_EYE === '0' ? { SOLOMON_GODS_EYE_APP_ROOT: join(paths.state, 'gods-eye-off') } : {}),
    SOLOMON_SYSTEM_TTS_EXECUTABLE: join(paths.resources, 'voice-runtime', 'tts', 'solomon-system-tts'),
    SOLOMON_WAKE_WORD_PATH: paths.voice.wakePhraseFile,
    SOLOMON_HEADLESS_LAUNCHER: 'sol-ghost',
    // Self-diagnosis reads ITS app's folder (voice log, launch timings), never the window app's.
    SOLOMON_DESKTOP_USER_DATA: paths.userData,
  };
  const merged = { ...defaults };
  // The operator's own environment wins for anything not fixed below (same rule as the desktop).
  for (const [key, value] of Object.entries(env)) if (value !== undefined && /^(SOLOMON_|OLLAMA_)/.test(key)) merged[key] = value;
  return {
    ...env,
    ...merged,
    PATH: path,
    ELECTRON_RUN_AS_NODE: '1',
    SOLOMON_HEADLESS_HOME: paths.runtimeHome,
    SOLOMON_MANAGED_RUNTIME_ROOT: paths.managedRuntimes,
    SOLOMON_PORT: String(port),
    // Fixed: never taken from the environment, never logged, never written to disk.
    SOLOMON_DESKTOP_CONTROL_NONCE: secrets.nonce,
    SOLOMON_VOICE_ATTESTATION_KEY: secrets.voiceKey,
  };
}

/** Env keys safe to print (doctor / --print-env). */
export function redactedEnv(backendEnv) {
  const out = {};
  for (const [key, value] of Object.entries(backendEnv)) {
    if (!/^(SOLOMON_|OLLAMA_)/.test(key)) continue;
    out[key] = /KEY|TOKEN|SECRET|PASSWORD|NONCE/i.test(key) ? '<set>' : value;
  }
  return out;
}
