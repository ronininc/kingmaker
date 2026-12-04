// RUNTIME PROFILE — lean (load on demand) or full (keep warm). One key, SOLOMON_RUNTIME_PROFILE, in the
// runtime .env (<userData>/runtime/.env), so the desktop shell, the backend, headless mode and
// `npm run solomon:mode` all read and write the same setting, whether or not Solomon is running.
//
//   full  — what Solomon did before this switch existed: the chat model stays loaded 30 min, the voice
//           model 2 h, the speech models 10 min after their last use.
//   lean  — load on demand: models load when a turn needs them (the desktop starts the small model loading
//           the moment a voice turn opens, while the operator is still speaking) and leave memory 3-5 minutes
//           after their last use. Nothing is preloaded at boot or re-warmed after a memory-pressure
//           eviction.
//
// Unset, the desktop on an 8 GB-class Mac (≤ 8.5 GiB, the same line voice-startup-policy.ts draws) runs
// lean and every other host runs full. Only the desktop runtime picks lean on its own: a plain server or a
// test run on the same Mac keeps full unless the key says otherwise.
//
// The profile only supplies DEFAULTS. A knob set explicitly in the shell or the runtime .env (say
// SOLOMON_VOICE_PIN_KEEP_ALIVE=2h) always wins over the profile.
//
// Pure apart from readProfile/writeProfile (node:fs). The server imports this file the way identity-lease.ts
// imports wake-keywords.mjs, so the shell and the backend can never disagree about what a profile means.

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const RUNTIME_PROFILE_KEY = 'SOLOMON_RUNTIME_PROFILE';
export const RUNTIME_PROFILES = Object.freeze(['lean', 'full']);
/** The 8 GB class: 8 GiB of RAM reads as ≤ 8.5 GiB after the OS takes its share. */
export const LEAN_HOST_MAX_BYTES = 8.5 * 1024 ** 3;

/**
 * What lean changes. `full` is every caller's own built-in default (shown here for the status line and the
 * docs; the code never injects it).
 */
export const PROFILE_KNOBS = Object.freeze({
  // Backend: how long a chat/reasoning model stays loaded after a call (ollama-local-provider.ts).
  SOLOMON_CHAT_KEEP_ALIVE: Object.freeze({ lean: '3m', full: '30m', when: 'live', what: 'chat model stays loaded after a reply' }),
  // Backend: how long the voice model stays pinned after a voice turn (voice-model-pin.ts).
  SOLOMON_VOICE_PIN_KEEP_ALIVE: Object.freeze({ lean: '5m', full: '2h', when: 'live', what: 'voice model stays loaded after a voice turn' }),
  // Backend: after a coding job evicts the chat model, load it straight back (coder-model-residency.ts).
  SOLOMON_CODER_RESTORE_CHAT: Object.freeze({ lean: '0', full: '1', when: 'live', what: 'reload the chat model after a coding job' }),
  // Backend: re-load the small model right after a memory-pressure eviction (memory-pressure-guardrail.ts).
  SOLOMON_MEMORY_PRESSURE_REWARM: Object.freeze({ lean: '0', full: '1', when: 'live', what: 'reload the small model after memory pressure' }),
  // Backend: load the small model at boot (voice-startup-policy.ts; full keeps its own 8 GB rule).
  SOLOMON_PRELOAD_CLASSIFIER_MODEL: Object.freeze({ lean: '0', full: 'on above 8 GB', when: 'launch', what: 'load the small model at startup' }),
  // Desktop: how long the model warmed at arm stays loaded with no turn (main.mjs).
  SOLOMON_WARM_KEEP_ALIVE: Object.freeze({ lean: '3m', full: '8m', when: 'launch', what: 'startup warm-up stays loaded' }),
  // Desktop: start loading the small model the moment a voice turn opens (main.mjs → voice-capture-controller).
  SOLOMON_TURN_PREWARM: Object.freeze({ lean: '1', full: '0', when: 'live', what: 'load the small model while you are still speaking' }),
  // Desktop: release the resident speech-to-text and voice models after this long idle.
  SOLOMON_STT_IDLE_RELEASE_MS: Object.freeze({ lean: '180000', full: '600000', when: 'launch', what: 'speech-to-text unloads after idle (ms)' }),
  SOLOMON_TTS_IDLE_RELEASE_MS: Object.freeze({ lean: '180000', full: '600000', when: 'launch', what: 'reply voice unloads after idle (ms)' }),
});

const PROFILE_ALIASES = Object.freeze({
  lean: 'lean', 'on-demand': 'lean', ondemand: 'lean', 'on_demand': 'lean',
  full: 'full', warm: 'full', standard: 'full',
});

/** 'lean' | 'full' for a recognised value, null for empty / 'auto' / anything else. */
export function parseProfile(value) {
  const key = String(value ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PROFILE_ALIASES, key) ? PROFILE_ALIASES[key] : null;
}

function trimmed(value) {
  return String(value ?? '').trim();
}

/**
 * The profile in force and why.
 *   env           — the process environment (an explicit SOLOMON_RUNTIME_PROFILE here wins; on the backend the
 *                   runtime .env has already been loaded into it).
 *   fileValue     — the value read from the runtime .env (the desktop shell and the CLI, which do not load it).
 *   desktop       — this is the desktop runtime (default: the backend marker SOLOMON_PACKAGED_RUNTIME=1, which
 *                   the desktop shell sets for the backend it spawns, dev or packaged).
 *   totalMemBytes — host RAM.
 */
export function resolveProfile(options = {}) {
  const env = options.env ?? process.env;
  const fromEnv = parseProfile(env[RUNTIME_PROFILE_KEY]);
  if (fromEnv) return { profile: fromEnv, source: 'set', reason: `${RUNTIME_PROFILE_KEY}=${fromEnv}` };
  const fromFile = parseProfile(options.fileValue);
  if (fromFile) return { profile: fromFile, source: 'set', reason: `${RUNTIME_PROFILE_KEY}=${fromFile}` };
  const desktop = options.desktop ?? env.SOLOMON_PACKAGED_RUNTIME === '1';
  const mem = Number(options.totalMemBytes ?? totalmem());
  const small = Number.isFinite(mem) && mem > 0 && mem <= LEAN_HOST_MAX_BYTES;
  if (desktop && small) return { profile: 'lean', source: 'auto', reason: 'not set; 8 GB-class desktop' };
  return { profile: 'full', source: 'auto', reason: desktop ? 'not set; more than 8 GB of memory' : 'not set; not the desktop runtime' };
}

/**
 * The value a knob runs with: an explicit setting first (env, then — for callers that pass it — the runtime
 * .env reader), then the lean default when the profile is lean, else undefined (the caller keeps its own
 * built-in default, which is what `full` means).
 */
export function profileSetting(key, options = {}) {
  const env = options.env ?? process.env;
  const explicit = trimmed(env[key]) || trimmed(typeof options.fileLookup === 'function' ? options.fileLookup(key) : '');
  if (explicit) return explicit;
  const knob = PROFILE_KNOBS[key];
  if (!knob) return undefined;
  const { profile } = options.resolved ?? resolveProfile(options);
  return profile === 'lean' ? knob.lean : undefined;
}

/** Every knob with the value it runs with and where that value came from (for status output). */
export function describeProfile(options = {}) {
  const resolved = options.resolved ?? resolveProfile(options);
  const env = options.env ?? process.env;
  const fileLookup = typeof options.fileLookup === 'function' ? options.fileLookup : () => '';
  const knobs = Object.entries(PROFILE_KNOBS).map(([key, knob]) => {
    const explicit = trimmed(env[key]) || trimmed(fileLookup(key));
    const value = explicit || knob[resolved.profile];
    return { key, value, source: explicit ? 'explicit' : resolved.profile, when: knob.when, what: knob.what };
  });
  return { ...resolved, knobs };
}

// ── The runtime .env file ───────────────────────────────────────────────────────────────────────────────

const KEY_LINE = new RegExp(`^\\s*(?:export\\s+)?${RUNTIME_PROFILE_KEY}\\s*=(.*)$`);

/** A key's value in .env text: the LAST assignment wins (as Node's --env-file and main.mjs read it). '' when absent. */
export function envTextValue(text, key) {
  const line = new RegExp(`^\\s*(?:export\\s+)?${key.replace(/[^A-Z0-9_]/gi, '')}\\s*=(.*)$`);
  let found = '';
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = line.exec(raw);
    if (m) found = m[1].replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return found;
}

/** The raw SOLOMON_RUNTIME_PROFILE value in the file ('' when the key or the file is absent). */
export function readProfile(envPath) {
  try { return envTextValue(readFileSync(envPath, 'utf8'), RUNTIME_PROFILE_KEY); } catch { return ''; }
}

/**
 * Pure: the .env text with SOLOMON_RUNTIME_PROFILE set to `profile`. Every existing assignment of the key is
 * rewritten in place (so whichever one a reader honours carries the new value); with none, one line is
 * appended. Every other line — order, comments, line endings — is left byte-for-byte as it was.
 */
export function withProfile(text, profile) {
  const source = String(text ?? '');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    if (!KEY_LINE.test(line)) return line;
    replaced = true;
    return `${RUNTIME_PROFILE_KEY}=${profile}`;
  });
  if (replaced) return next.join(eol);
  if (source === '') return `${RUNTIME_PROFILE_KEY}=${profile}${eol}`;
  const body = source.endsWith('\n') ? source : `${source}${eol}`;
  return `${body}${RUNTIME_PROFILE_KEY}=${profile}${eol}`;
}

/**
 * Set the profile in the runtime .env: atomic (temp file in the same directory, fsync, rename), owner-only
 * (0o600), and a no-op when the file already says so. The file must already exist — the desktop writes its
 * full first-run defaults the first time it launches, and a file holding only this key would stop it from
 * doing so.
 */
export function writeProfile(envPath, profile) {
  const wanted = parseProfile(profile);
  if (!wanted) throw new Error(`unknown profile "${profile}" (use lean or full)`);
  if (!existsSync(envPath)) {
    const err = new Error(`no runtime settings file at ${envPath}; launch Solomon once to create it`);
    err.code = 'ENOENT';
    throw err;
  }
  // A symlinked settings file is updated where it really lives; the rename must not replace the link itself.
  const target = realpathSync(envPath);
  const before = readFileSync(target, 'utf8');
  const previous = parseProfile(envTextValue(before, RUNTIME_PROFILE_KEY));
  const after = withProfile(before, wanted);
  if (after === before) return { path: envPath, profile: wanted, previous, changed: false };
  const tmp = join(dirname(target), `.${basename(target)}.${process.pid}.${Date.now()}.tmp`);
  let fd = null;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeSync(fd, after);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } }
    try { unlinkSync(tmp); } catch { /* never created */ }
    throw err;
  }
  return { path: envPath, profile: wanted, previous, changed: true };
}
