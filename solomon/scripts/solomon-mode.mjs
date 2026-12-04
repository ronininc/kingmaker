#!/usr/bin/env node
// npm run solomon:mode -- lean | full | status [--json] [--env-file <path>]
//
// Switch Solomon between lean (load models on demand, release them 3-5 minutes after use) and full (keep them
// warm, the behaviour before this switch existed), or show which one is in force. The same setting the spoken
// "Solomon, go lean" / "go full" / "what mode are you in" commands use: SOLOMON_RUNTIME_PROFILE in the
// desktop's runtime .env (desktop/runtime-profile.mjs). Plain Node, no Electron: works on macOS, Linux and
// Windows, whether or not Solomon is running.
//
// The file is the desktop's <userData>/runtime/.env (scripts/lib/solomon-user-data.mjs: SOLOMON_DESKTOP_RUNTIME_HOME
// and SOLOMON_USER_DATA_DIR honoured), or --env-file for a headless or custom install. Writing it is a hand edit:
// atomic, owner-only, every other line untouched. A running Solomon picks the change up at its next launch (the
// spoken command applies it at once).
//
// Exit codes: 0 done, 64 usage error, 1 the settings file could not be read or written.

import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RUNTIME_PROFILE_KEY, describeProfile, envTextValue, parseProfile, writeProfile } from '../desktop/runtime-profile.mjs';
import { resolveSolomonRuntimeHome } from './lib/solomon-user-data.mjs';

export const EX_USAGE = 64;

const USAGE = [
  'usage: npm run solomon:mode -- <lean|full|status> [--json] [--env-file <path>]',
  '  lean    load models when a turn needs them and release them a few minutes after use',
  '  full    keep models loaded (the behaviour before lean existed)',
  '  status  show the mode in force and every setting it controls',
].join('\n');

/** Parse argv. npm drops a bare `--json` given without `--` into npm_config_json; honour that too. */
export function parseModeArgs(argv, env = process.env) {
  const out = { command: '', json: env.npm_config_json === 'true', envFile: '', error: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--env-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) { out.error = '--env-file needs a path'; return out; }
      out.envFile = next; i += 1;
    } else if (arg.startsWith('--env-file=')) out.envFile = arg.slice('--env-file='.length);
    else if (arg === '-h' || arg === '--help') out.command = 'help';
    else if (arg.startsWith('-')) { out.error = `unknown option ${arg}`; return out; }
    else if (!out.command) out.command = arg.toLowerCase();
    else { out.error = `unexpected argument ${arg}`; return out; }
  }
  if (!out.command) out.command = 'status';
  if (out.command !== 'status' && out.command !== 'help' && !parseProfile(out.command)) out.error = `unknown mode "${out.command}"`;
  return out;
}

/** The runtime .env this command reads and writes. */
export function resolveModeEnvPath(args, { env = process.env, platform = process.platform } = {}) {
  if (args.envFile) return path.resolve(args.envFile);
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(resolveSolomonRuntimeHome({ env, platform }), '.env');
}

function statusOf(envPath, env, totalMemBytes) {
  let text = '';
  let fileFound = true;
  try { text = readFileSync(envPath, 'utf8'); } catch { fileFound = false; }
  const fileLookup = (key) => envTextValue(text, key);
  // The desktop reads the shell env first, then the file (main.mjs runtimeEnvFileValue, C8); so does this report.
  const described = describeProfile({ env, fileLookup, fileValue: fileLookup(RUNTIME_PROFILE_KEY), desktop: true, totalMemBytes });
  const shellOverride = parseProfile(env[RUNTIME_PROFILE_KEY]);
  return { envPath, fileFound, fileValue: fileLookup(RUNTIME_PROFILE_KEY) || null, shellOverride, ...described };
}

function printStatus(s, log) {
  const how = s.source === 'set' ? 'set' : `automatic (${s.reason})`;
  log(`Solomon is in ${s.profile} mode — ${how}.`);
  log(`Settings file: ${s.envPath}${s.fileFound ? '' : ' (not created yet: launch Solomon once)'}`);
  if (s.shellOverride) log(`Note: ${RUNTIME_PROFILE_KEY}=${s.shellOverride} is set in this shell and wins over the file for apps launched from it.`);
  for (const k of s.knobs) {
    const from = k.source === 'explicit' ? 'set explicitly' : `${k.source} default`;
    log(`  ${k.what}: ${k.value}  (${k.key}, ${from}${k.when === 'launch' ? ', applies at launch' : ''})`);
  }
}

/** Run the command; returns the exit code. Output goes through `log` / `error` (console by default). */
export function main(argv = process.argv.slice(2), options = {}) {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line) => console.log(line));
  const error = options.error ?? ((line) => console.error(line));
  const totalMemBytes = options.totalMemBytes ?? totalmem();
  const args = parseModeArgs(argv, env);
  if (args.error) { error(`solomon:mode: ${args.error}`); error(USAGE); return EX_USAGE; }
  if (args.command === 'help') { log(USAGE); return 0; }
  const envPath = resolveModeEnvPath(args, { env, platform: options.platform ?? process.platform });

  if (args.command === 'status') {
    const s = statusOf(envPath, env, totalMemBytes);
    if (args.json) log(JSON.stringify(s, null, 2)); else printStatus(s, log);
    return 0;
  }

  const wanted = parseProfile(args.command);
  let result;
  try { result = writeProfile(envPath, wanted); }
  catch (err) {
    const message = err?.code === 'ENOENT'
      ? `no settings file at ${envPath}. Launch Solomon once to create it, or pass --env-file <path>.`
      : `could not update ${envPath}: ${err?.message ?? err}`;
    if (args.json) log(JSON.stringify({ ok: false, envPath, error: message }, null, 2)); else error(`solomon:mode: ${message}`);
    return 1;
  }
  const s = statusOf(envPath, env, totalMemBytes);
  if (args.json) {
    log(JSON.stringify({ ok: true, changed: result.changed, previous: result.previous, ...s }, null, 2));
    return 0;
  }
  log(result.changed
    ? `Solomon will run in ${wanted} mode. Wrote ${RUNTIME_PROFILE_KEY}=${wanted} to ${envPath}.`
    : `Solomon is already set to ${wanted} mode (${envPath}).`);
  log('A running Solomon picks this up the next time it launches. To switch while it runs, say "Solomon, go ' + wanted + '".');
  if (s.shellOverride && s.shellOverride !== wanted) log(`Note: ${RUNTIME_PROFILE_KEY}=${s.shellOverride} in this shell still wins for apps launched from it.`);
  const pinned = s.knobs.filter((k) => k.source === 'explicit');
  if (pinned.length) log(`Kept as set explicitly: ${pinned.map((k) => `${k.key}=${k.value}`).join(', ')}.`);
  return 0;
}

const isMain = (() => {
  try { return import.meta.url === pathToFileURL(process.argv[1] ?? '').href; } catch { return false; }
})();
if (isMain) process.exitCode = main();
