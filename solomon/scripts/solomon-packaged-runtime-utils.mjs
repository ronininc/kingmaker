import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { missingPackagedAppMessage, resolveRepoPackagedExecutable } from './lib/packaged-executable.mjs';

export const root = process.cwd();
export const proofDir = path.join(root, '.test-runtime', 'proofs');

export function assertInsideWorkspace(targetPath) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to use path outside workspace: ${resolvedTarget}`);
  }
}

export function writeJsonProof(relativePath, report) {
  const reportPath = path.join(root, relativePath);
  assertInsideWorkspace(reportPath);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return reportPath;
}

export function readJsonProof(relativePath) {
  const proofPath = path.join(root, relativePath);
  if (!fs.existsSync(proofPath)) {
    throw new Error(`Required proof file missing: ${proofPath}`);
  }
  return JSON.parse(fs.readFileSync(proofPath, 'utf8'));
}

export function readCleanInstallReport() {
  const report = readJsonProof(path.join('.test-runtime', 'proofs', 'clean-install-report.json'));
  if (report.status !== 'CLEAN_INSTALL_PASS') {
    throw new Error(`Clean install proof is not passing: ${report.status ?? 'UNKNOWN'}`);
  }
  for (const key of ['installDir', 'runtimeHome', 'runtimeDataDir', 'secureRoot']) {
    if (typeof report[key] !== 'string' || report[key].trim().length === 0) {
      throw new Error(`Clean install proof missing ${key}`);
    }
    assertInsideWorkspace(report[key]);
  }
  const exePath = report.exePath || path.join(report.installDir, 'Solomon.exe');
  if (!fs.existsSync(exePath)) {
    throw new Error(`Installed Solomon executable missing: ${exePath}`);
  }
  return { ...report, exePath };
}

export function readCurrentPackagedRuntime() {
  // linux-unpacked/solomon, win-unpacked/Solomon.exe, or mac-arm64|mac/Solomon.app per host/arch.
  const packaged = resolveRepoPackagedExecutable(root);
  const { installDir, exePath } = packaged;
  if (!packaged.exists) {
    throw new Error(`Current packaged Solomon executable missing: ${missingPackagedAppMessage(packaged)}`);
  }
  const runtimeRoot = path.join(root, '.test-runtime', `current-packaged-runtime-${process.pid}`);
  return {
    status: 'CURRENT_PACKAGE_READY',
    installDir,
    exePath,
    profileDir: path.join(runtimeRoot, 'electron-profile'),
    runtimeHome: path.join(runtimeRoot, 'runtime'),
    runtimeDataDir: path.join(runtimeRoot, 'runtime', 'data'),
    secureRoot: path.join(runtimeRoot, 'secure'),
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function findAvailableLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          reject(new Error('Operating system did not allocate a valid loopback proof port.'));
          return;
        }
        resolve(port);
      });
    });
  });
}

export async function requestJson(baseUrl, pathname, init = {}) {
  const url = pathname.startsWith('http') ? pathname : new URL(pathname, baseUrl).toString();
  const body = init.body === undefined
    ? undefined
    : typeof init.body === 'string'
      ? init.body
      : JSON.stringify(init.body);
  const headers = {
    ...(body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
    ...(init.headers ?? {}),
  };
  const response = await fetch(url, {
    method: init.method ?? (body ? 'POST' : 'GET'),
    body: init.body instanceof FormData ? init.body : body,
    headers: init.body instanceof FormData ? init.headers : headers,
    signal: AbortSignal.timeout(init.timeoutMs ?? 10000),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { ok: response.ok, status: response.status, body: parsed, text };
}

export async function probeHealth(baseUrl = 'http://127.0.0.1:3001') {
  try {
    const health = await requestJson(baseUrl, '/api/health', { timeoutMs: 1500 });
    return health.ok && health.body?.ok === true ? health : null;
  } catch {
    return null;
  }
}

async function waitForHealth(baseUrl, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not attempted';
  while (Date.now() < deadline) {
    try {
      const health = await probeHealth(baseUrl);
      if (health) return health;
      lastError = 'health not ok';
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (child?.exitCode !== null) {
      throw new Error(`Installed Solomon exited early with code ${child.exitCode}`);
    }
    await sleep(1000);
  }
  throw new Error(`Installed runtime health did not become ok:true (${lastError}).`);
}

export async function launchPackagedRuntime(options = {}) {
  const port = Number(options.port ?? 3001);
  const baseUrl = `http://127.0.0.1:${port}`;
  const existing = await probeHealth(baseUrl);
  if (existing) {
    if (options.failIfAlreadyRunning) {
      throw new Error(`Port ${port} already has a Solomon runtime responding. Stop it before running this proof.`);
    }
    const existingRuntime = options.runtimeSource === 'current-package' ? readCurrentPackagedRuntime() : readCleanInstallReport();
    return { started: false, child: null, baseUrl, health: existing, cleanInstall: existingRuntime };
  }

  const cleanInstall = options.runtimeSource === 'current-package'
    ? readCurrentPackagedRuntime()
    : readCleanInstallReport();
  const env = {
    ...process.env,
    // The packaged launcher (desktop/main.mjs) reads SOLOMON_DESKTOP_PORT, not PORT. Setting only PORT
    // left the app on its 3001 default while the proof health-checked `port`, so any non-3001 port read
    // as "fetch failed" even though the runtime was healthy. Set both so the app binds the chosen port.
    PORT: String(port),
    SOLOMON_DESKTOP_PORT: String(port),
    SOLOMON_DESKTOP_RUNTIME_HOME: cleanInstall.runtimeHome,
    SOLOMON_RUNTIME_ROOT: cleanInstall.runtimeHome,
    SOLOMON_RUNTIME_DATA_DIR: cleanInstall.runtimeDataDir,
    SOLOMON_DATA_DIR: cleanInstall.runtimeDataDir,
    SOLOMON_SECURE_ROOT: cleanInstall.secureRoot,
    SOLOMON_KEYS_ROOT: path.join(cleanInstall.secureRoot, 'keys'),
    SOLOMON_USER_DATA_DIR: cleanInstall.profileDir ?? path.join(cleanInstall.runtimeHome, 'electron-profile'),
    ...(cleanInstall.cleanInstallRootEmail
      ? { SOLOMON_PRIMARY_OWNER_EMAIL: cleanInstall.cleanInstallRootEmail }
      : {}),
    ...(options.env ?? {}),
  };
  const child = spawn(cleanInstall.exePath, Array.isArray(options.args) ? options.args : [], {
    cwd: cleanInstall.installDir,
    detached: process.platform !== 'win32',
    windowsHide: true,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = [];
  const stderr = [];
  child.stdout?.on('data', (chunk) => stdout.push(String(chunk).slice(0, 4000)));
  child.stderr?.on('data', (chunk) => stderr.push(String(chunk).slice(0, 4000)));
  const runtime = { started: true, child, baseUrl, health: null, cleanInstall, stdout, stderr };
  try {
    runtime.health = await waitForHealth(baseUrl, child, options.timeoutMs ?? 120000);
    return runtime;
  } catch (error) {
    // Startup failure must never orphan the Electron shell or its backend. A
    // caller cannot clean up a runtime it never received, so this boundary owns
    // the failed process tree before propagating the original failure.
    try { await stopPackagedRuntime(runtime); } catch { /* preserve startup failure */ }
    const diagnostic = [...stdout, ...stderr].join('\n').slice(-4000);
    throw new Error(`${error instanceof Error ? error.message : String(error)}${diagnostic ? `\nStartup diagnostic:\n${diagnostic}` : ''}`);
  }
}

export async function stopPackagedRuntime(runtime) {
  if (!runtime?.started || !runtime.child?.pid) return { stopped: false, reason: 'runtime was not started by this script' };
  const pid = runtime.child.pid;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
  } else {
    // The Electron shell owns a backend plus renderer/utility children. Signal
    // the isolated process group so macOS cannot leave a window-only resident
    // process after the backend has stopped.
    try { process.kill(-pid, 'SIGTERM'); } catch { runtime.child.kill('SIGTERM'); }
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const health = await probeHealth(runtime.baseUrl);
    const processExited = runtime.child.exitCode !== null || runtime.child.signalCode !== null;
    if (!health && processExited) return { stopped: true, pid, forced: false };
    await sleep(500);
  }
  if (process.platform !== 'win32') {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { runtime.child.kill('SIGKILL'); } catch { /* already exited */ } }
    const forcedDeadline = Date.now() + 5000;
    while (Date.now() < forcedDeadline) {
      const health = await probeHealth(runtime.baseUrl);
      const processExited = runtime.child.exitCode !== null || runtime.child.signalCode !== null;
      if (!health && processExited) return { stopped: true, pid, forced: true };
      await sleep(250);
    }
  }
  throw new Error(`Packaged runtime process tree did not stop on ${runtime.baseUrl}`);
}
