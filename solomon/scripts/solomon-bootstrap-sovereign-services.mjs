#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const start = process.argv.includes('--start');
// Same per-machine root as the desktop shell's managed runtimes (Electron appData/solomon-desktop):
// the shell passes it explicitly; run standalone, fall back to the platform's appData location
// (this used to create ~/Library/Application Support on Linux and Windows).
function platformAppDataRoot() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config');
}
const dataRoot = process.env.SOLOMON_SOVEREIGN_SERVICES_ROOT?.trim()
  ? resolve(process.env.SOLOMON_SOVEREIGN_SERVICES_ROOT.trim())
  : join(platformAppDataRoot(), 'solomon-desktop', 'services');
const searxRoot = join(dataRoot, 'searxng');
const settingsPath = join(searxRoot, 'settings.yml');
// Native lane: a SearXNG checkout in its own venv, used when no Docker daemon exists.
// ~76MB resident vs a Linux VM on an 8GB Mac. Installed out of band, never at boot.
const nativeRoot = join(dataRoot, 'searxng-native');
const nativePython = join(nativeRoot, 'venv', 'bin', 'python');
const nativeSettingsPath = join(nativeRoot, 'settings.yml');
const requestedPort = Number(process.env.SOLOMON_SEARXNG_PORT ?? '8890');
const searxPort = Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535 ? requestedPort : 8890;
const containerName = searxPort === 8890 ? 'solomon-searxng' : `solomon-searxng-${searxPort}`;
const loopbackUrl = `http://127.0.0.1:${searxPort}`;
const image = 'searxng/searxng@sha256:ec536bcd1e83577aad4cc07f7ecb9a30858a9a905d2d57c8796abc83f872a036';
const archiveBoxImage = 'archivebox/archivebox@sha256:1a5a37331091d9df865ead2b9c231aa5a892fc26fe0422ce6140d9e2d9532327';

function run(command, args, timeout = 120_000) {
  return spawnSync(command, args, { encoding:'utf8', timeout, stdio:'pipe' });
}

mkdirSync(searxRoot, { recursive:true, mode:0o700 });
if (!existsSync(settingsPath)) {
  const secret = randomBytes(32).toString('hex');
  writeFileSync(settingsPath, [
    'use_default_settings: true',
    'server:',
    `  secret_key: "${secret}"`,
    '  bind_address: "0.0.0.0"',
    '  port: 8080',
    'search:',
    '  safe_search: 0',
    '  formats:',
    '    - html',
    '    - json',
    '',
  ].join('\n'), { mode:0o600 });
}

const settingsDigest = createHash('sha256').update(readFileSync(settingsPath)).digest('hex');
const probeHealth = () => run('curl', ['-fsS', '--max-time', '3', `${loopbackUrl}/healthz`], 5_000);
let serviceHealth = probeHealth();
let runtimeLane = serviceHealth.status === 0 ? 'already-running' : 'none';
function waitHealthy(ms) {
  const readyDeadline = Date.now() + ms;
  while (Date.now() < readyDeadline) {
    serviceHealth = probeHealth();
    if (serviceHealth.status === 0) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  return false;
}
function startNative() {
  if (!existsSync(nativeSettingsPath)) {
    writeFileSync(nativeSettingsPath, [
      'use_default_settings: true',
      'server:',
      `  secret_key: "${randomBytes(32).toString('hex')}"`,
      '  bind_address: "127.0.0.1"',
      `  port: ${searxPort}`,
      '  limiter: false',
      '  public_instance: false',
      'search:',
      '  safe_search: 0',
      '  formats:',
      '    - html',
      '    - json',
      '',
    ].join('\n'), { mode:0o600 });
  }
  // Detached so the service outlives this bootstrap; loopback-only by its settings.
  const child = spawn(nativePython, ['-m', 'searx.webapp'], {
    cwd:nativeRoot, detached:true, stdio:'ignore',
    env:{ PATH:process.env.PATH || '/usr/bin:/bin', HOME:homedir(), SEARXNG_SETTINGS_PATH:nativeSettingsPath },
  });
  child.unref();
  if (!waitHealthy(45_000)) throw new Error(`Native SearXNG did not become healthy on ${loopbackUrl}.`);
  runtimeLane = 'native-venv';
}
if (start) {
  const docker = run('docker', ['version']);
  if (serviceHealth.status === 0) {
    // Already serving (native or container): nothing to start.
  } else if (docker.status !== 0 && existsSync(nativePython)) {
    startNative();
  } else if (docker.status !== 0) {
    // Sovereign services (SearXNG, ArchiveBox) are OPTIONAL. On a machine without a
    // running Docker daemon we must skip gracefully, never crash the boot: emit one
    // clear warning and fall through to the receipt below (running:false), which lets
    // local research fall back to the native fetch lane and keeps the exit code at 0.
    console.warn('Docker not available — skipping sovereign services; local research falls back to the native lane.');
  } else if (serviceHealth.status !== 0) {
    run('docker', ['rm', '-f', containerName]);
    const launched = run('docker', [
      'run', '-d', '--name', containerName, '--restart', 'unless-stopped',
      '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=256m',
      '--security-opt', 'no-new-privileges:true', '--cap-drop', 'ALL',
      '-p', `127.0.0.1:${searxPort}:8080`,
      '-v', `${searxRoot}:/etc/searxng:rw`, image,
    ]);
    if (launched.status !== 0) throw new Error(`SearXNG launch failed: ${String(launched.stderr || launched.stdout).trim()}`);
    if (!waitHealthy(30_000)) throw new Error(`SearXNG did not become healthy on ${loopbackUrl}.`);
    runtimeLane = 'docker';
  }
}

const archiveBoxInstalled = run('docker',['image','inspect',archiveBoxImage],10_000).status===0;
console.log(JSON.stringify({
  service:'searxng', image, loopbackUrl,
  running:serviceHealth.status === 0, lane:runtimeLane,
  runtime:serviceHealth.status === 0 ? 'healthy-loopback-service' : 'unavailable',
  settingsDigest, jsonSearchEnabled:true,
  solomonEnvironment:{ SOLOMON_SEARXNG_PORT:String(searxPort) },
  staticReceipts:{service:'archivebox',image:archiveBoxImage,installed:archiveBoxInstalled,startMode:'on-demand-serialized',memoryLimitMb:768,profile:'wget+warc'},
}, null, 2));
