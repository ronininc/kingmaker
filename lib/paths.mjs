// Where everything Sol Ghost uses lives. Pure except `exists`.
//
// The runtime, first match wins:
//   bundle       a Sol Ghost.app that carries Solomon's whole runtime inside itself (TSS `npm run
//                package:ghost`: Contents/MacOS/Solomon = Electron's binary used only as Node,
//                Contents/Resources = the desktop's runtimes), so it needs no Solomon.app.
//   fork         a git checkout that carries Solomon's source in solomon/ (TSS with the UI stripped, by
//                scripts/import-solomon.mjs): the server runs from that source on this Mac's Node.
//                Native runtimes the source does not build (voice binaries, guardrails, knowledge venv)
//                come from SOL_GHOST_RESOURCES, else the installed Solomon.app's Resources.
//   solomon-app  otherwise the installed Solomon.app (SOL_GHOST_SOLOMON_APP, default /Applications).
// SOL_GHOST_RUNTIME=app skips fork mode. The bundle always wins.
//
// The data: Sol Ghost keeps its OWN data folder (~/Library/Application Support/sol-ghost/runtime), so the
// window app and Sol Ghost can never write one runtime home at once. Sharing the window app's data is an
// explicit opt-in (SOL_GHOST_SOLOMON_USERDATA=<the desktop's userData>), and is still refused while the
// window runs on it (desktop/runtime-lock.mjs in the runtime, desktopAppPid here).

import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forkState } from './fork.mjs';

export const RUNTIME_BINARY = 'Solomon';
const BUNDLE_MARKER = `${sep}Contents${sep}Resources${sep}sol-ghost${sep}`;

/** The Sol Ghost.app this code runs from, or null (a git checkout). Pure. */
export function ownBundle(modulePath = fileURLToPath(import.meta.url)) {
  const at = modulePath.indexOf(BUNDLE_MARKER);
  if (at < 0) return null;
  const app = modulePath.slice(0, at);
  return app.endsWith('.app') ? app : null;
}

/**
 * Which Solomon runtime to run (see the top of this file).
 * { source: 'bundle' | 'fork' | 'solomon-app', app, binary, resources, fork }. Pure except `exists`.
 */
export function resolveRuntime(env = process.env, { modulePath, exists = existsSync } = {}) {
  const bundle = ownBundle(modulePath);
  if (bundle) {
    const resources = join(bundle, 'Contents', 'Resources');
    const binary = join(bundle, 'Contents', 'MacOS', RUNTIME_BINARY);
    if (exists(binary) && exists(join(resources, 'solomon-runtime'))) return { source: 'bundle', app: bundle, binary, resources };
  }
  const app = resolve(String(env.SOL_GHOST_SOLOMON_APP || '/Applications/Solomon.app'));
  const appResources = join(app, 'Contents', 'Resources');
  // Fork mode is for a git checkout only: never inside an app bundle (a thin dev build of Sol Ghost.app
  // carries no solomon/ and borrows the installed app). The checkout is the one this code runs from.
  const fork = bundle ? null : forkState(modulePath ? join(dirname(modulePath), '..') : undefined, exists);
  if (fork?.present && env.SOL_GHOST_RUNTIME !== 'app') {
    const resources = String(env.SOL_GHOST_RESOURCES || '').trim() ? resolve(String(env.SOL_GHOST_RESOURCES)) : appResources;
    return { source: 'fork', app, binary: join(app, 'Contents', 'MacOS', 'Solomon'), resources, fork };
  }
  return { source: 'solomon-app', app, binary: join(app, 'Contents', 'MacOS', 'Solomon'), resources: appResources, fork };
}

export function resolvePaths(env = process.env, home = homedir(), { modulePath, exists = existsSync } = {}) {
  const runtime = resolveRuntime(env, { modulePath, exists });
  const { resources } = runtime;
  const state = String(env.SOL_GHOST_HOME || join(home, 'Library', 'Application Support', 'sol-ghost'));
  // The desktop's userData: only ever READ here (the operator's wake word), unless the operator opts in to
  // sharing its data with SOL_GHOST_SOLOMON_USERDATA.
  const desktopUserData = join(home, 'Library', 'Application Support', 'solomon-desktop');
  const sharedUserData = String(env.SOL_GHOST_SOLOMON_USERDATA || '').trim();
  const userData = sharedUserData ? resolve(sharedUserData) : state;
  const voice = join(resources, 'voice-runtime');
  const isFork = runtime.source === 'fork';
  // Solomon's plain-Node desktop modules (chrome connector, owner voice, headless launcher): from the
  // imported source in fork mode, from the app's asar otherwise. Used as shipped either way.
  const desktopModules = isFork ? runtime.fork.layout.desktop : join(resources, 'app.asar', 'desktop');
  return {
    runtimeSource: runtime.source,
    app: runtime.app,
    binary: runtime.binary,
    resources,
    fork: runtime.fork?.layout ?? null,
    forkInstalled: Boolean(runtime.fork?.installed),
    desktopModules,
    headlessEntry: join(resources, 'app.asar', 'desktop', 'headless-server.mjs'),
    ownerVoiceModules: desktopModules,
    buildStamp: join(resources, 'solomon-runtime', 'solomon-build.json'),
    userData,
    sharesDesktopData: Boolean(sharedUserData),
    runtimeHome: String(env.SOL_GHOST_RUNTIME_HOME || join(userData, 'runtime')),
    // Machine-level installs (managed Playwright browsers, the DimOS venv) are tools, not governed data:
    // shared with the desktop so nothing is downloaded twice.
    managedRuntimes: join(desktopUserData, 'runtimes'),
    singletonLock: join(userData, 'SingletonLock'),
    voice: {
      whisper: join(voice, 'stt', 'whisper-cli'),
      sttModel: join(voice, 'models', 'stt', 'ggml-base.bin'),
      // The bundled CAM++ speaker-embedding sidecar the owner gate compares against the sealed print.
      speaker: join(voice, 'speaker', 'solomon-speaker-id'),
      speakerModel: join(voice, 'models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'),
      // The operator's wake word: Sol Ghost's own file, then the desktop spotter's (read-only), then the
      // bundled default.
      wakeKeywords: [...new Set([join(userData, 'solomon-wake-keywords.txt'), join(desktopUserData, 'solomon-wake-keywords.txt'), join(voice, 'solomon-wake-keywords.txt')])],
      // The plain wake PHRASE the server reads (assistant-identity.ts ownWakePhrase, SOLOMON_WAKE_WORD_PATH):
      // Sol Ghost's own wake-word.txt, else the desktop's (read-only); never the tokenized spotter file.
      wakePhraseFile: [join(userData, 'wake-word.txt'), join(desktopUserData, 'wake-word.txt')].find((p) => exists(p)) ?? join(userData, 'wake-word.txt'),
    },
    state,
    logs: join(state, 'logs'),
    stateFile: join(state, 'daemon.json'),
  };
}

export function findGhostBinary(env = process.env, exists = existsSync) {
  const explicit = String(env.SOL_GHOST_GHOST_BIN || '').trim();
  if (explicit) return exists(explicit) ? explicit : null;
  return ['/opt/homebrew/bin/ghost', '/usr/local/bin/ghost'].find((p) => exists(p)) ?? null;
}

/** Chromium's SingletonLock points at "<host>-<pid>". The pid, or null. Pure. */
export function singletonPid(target) {
  const m = /-(\d+)$/.exec(String(target ?? ''));
  return m ? Number(m[1]) : null;
}

/** Is the Solomon window app holding this data folder right now? */
export function desktopAppPid(paths, { readlink = readlinkSync, alive = pidAlive } = {}) {
  let target;
  try { target = readlink(paths.singletonLock); } catch { return null; }
  const pid = singletonPid(target);
  return pid && alive(pid) ? pid : null;
}

/** Another headless runtime (a second Sol Ghost, solomon-server) holding this runtime home: { pid, launcher } or null. */
export function headlessHolder(paths, { read = (p) => readFileSync(p, 'utf8'), alive = pidAlive } = {}) {
  let held;
  try { held = JSON.parse(read(join(paths.runtimeHome, 'runtime.lock'))); } catch { return null; }
  const pid = Number(held?.pid);
  return Number.isInteger(pid) && pid > 0 && alive(pid) ? { pid, launcher: String(held?.launcher ?? 'headless') } : null;
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}
