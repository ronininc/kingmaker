// Start and stop the windowless Solomon backend: the runtime's own headless-server.mjs, run by the
// runtime's own binary as Node — this Sol Ghost.app's bundled runtime, or (from a git checkout) the
// installed Solomon.app's. No Electron window, renderer, or GPU process is ever created.

import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { forkBackendLaunch } from './fork.mjs';
import { desktopAppPid, findGhostBinary, headlessHolder } from './paths.mjs';
import { ghostBackendEnv } from './profile.mjs';

export const DEFAULT_PORT = 3001;
const READY_LINE = /Solomon runtime listening on/;

export function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

/** Reasons Sol Ghost must not start, in plain words. Empty when it may. */
export async function startBlockers(paths, port, { exists = existsSync, desktopPid = desktopAppPid, otherHeadless = headlessHolder, isPortFree = portFree } = {}) {
  const out = [];
  if (paths.runtimeSource === 'fork') {
    if (!paths.forkInstalled) out.push(`Solomon's server dependencies are not installed. Run: npm ci --prefix ${paths.fork.solomon}/server`);
  } else if (!exists(paths.binary)) {
    out.push(paths.runtimeSource === 'bundle'
      ? `This Sol Ghost.app is missing its runtime (${paths.binary}). Rebuild it: TSS npm run package:ghost.`
      : `No Solomon to run: this checkout has no solomon/ and Solomon.app is not at ${paths.app}. Import Solomon into it (node scripts/import-solomon.mjs --from ~/Projects/TSS) or use the built Sol Ghost.app.`);
  } else if (!exists(paths.headlessEntry)) {
    out.push(`This Solomon build has no headless launcher (${paths.headlessEntry}). Rebuild from TSS main.`);
  }
  const pid = desktopPid(paths);
  if (pid) out.push(`The Solomon window app is running (pid ${pid}) on the data folder Sol Ghost was told to share. Quit it first: one data folder, one Solomon.`);
  const other = otherHeadless(paths);
  if (other) out.push(`Another headless Solomon (${other.launcher}, pid ${other.pid}) is running on ${paths.runtimeHome}. Stop it first (sol-ghost stop).`);
  if (!(await isPortFree(port))) out.push(`Port ${port} is already in use (another Solomon or Sol Ghost).`);
  return out;
}

export async function startBackend({ paths, port, secrets, env = process.env, log = () => {} }) {
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const logPath = join(paths.logs, 'server.log');
  if (existsSync(logPath)) { try { renameSync(logPath, join(paths.logs, 'server.prev.log')); } catch { /* keep going */ } }
  const sink = createWriteStream(logPath, { flags: 'a', mode: 0o600 });
  const ghostBin = findGhostBinary(env);
  let child;
  let backendEnv;
  if (paths.runtimeSource === 'fork') {
    // Solomon's server from source, under this Node, with the headless launcher's own environment and the
    // runtime home as its working directory (its data folder is cwd/data, as in the packaged app).
    mkdirSync(paths.runtimeHome, { recursive: true, mode: 0o700 });
    const launch = await forkBackendLaunch({ env, runtimeHome: paths.runtimeHome, resources: paths.resources, port });
    backendEnv = ghostBackendEnv({ env: launch.env, paths, port, secrets, ghostBin });
    delete backendEnv.ELECTRON_RUN_AS_NODE;
    child = spawn(process.execPath, launch.args, { cwd: paths.runtimeHome, env: backendEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  } else {
    backendEnv = ghostBackendEnv({ env, paths, port, secrets, ghostBin });
    child = spawn(paths.binary, [paths.headlessEntry], { cwd: paths.state, env: backendEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const bootTimer = setTimeout(() => readyReject(new Error(`no "listening" line within 240 s — see ${logPath}`)), 240_000);
  let tail = '';
  const onData = (chunk) => {
    sink.write(chunk);
    tail = (tail + chunk.toString('utf8')).slice(-4096);
    if (READY_LINE.test(tail)) { clearTimeout(bootTimer); readyResolve(); }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => {
    clearTimeout(bootTimer);
    readyReject(new Error(`backend exited during boot (code ${code}, signal ${signal}) — see ${logPath}`));
    sink.end();
    resolve({ code, signal });
  }));
  ready.catch(() => {});
  log('backend_spawned', { pid: child.pid, port, ghost: Boolean(ghostBin), logPath });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return exited;
    child.kill('SIGTERM');
    const force = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 20_000);
    const result = await exited;
    clearTimeout(force);
    return result;
  };
  return { child, ready, exited, stop, logPath, ghostBin, backendEnv };
}

export function writeDaemonState(paths, state) {
  mkdirSync(paths.state, { recursive: true, mode: 0o700 });
  writeFileSync(paths.stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function readDaemonState(paths) {
  try { return JSON.parse(readFileSync(paths.stateFile, 'utf8')); } catch { return null; }
}

export function clearDaemonState(paths) {
  try { rmSync(paths.stateFile, { force: true }); } catch { /* fine */ }
}
