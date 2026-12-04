#!/usr/bin/env node
// FRESH-CLONE SETUP — one command to bring a freshly-cloned Solomon up on a new machine,
// AUTO-CONFIGURED for that machine's specs.  `npm run setup`   (models only: `npm run setup -- --models-only`)
//
// A clone carries the code but NONE of the gitignored local data (node_modules, the local models,
// per-box embeddings, the browser runtime). This installs dependencies + builds every workspace, DETECTS
// the device (RAM / CPU / platform / GPU), makes sure the local brain (Ollama) is serving and pulls the
// model tier that FITS the machine, provisions the embeddings + browser runtime INTO THE DIRECTORIES THE
// DESKTOP APP READS, then prints an HONEST report. It never fakes a green step.
//
// Exit codes (contract C5):
//   0  ready — built, and at least one local model is installed in the running Ollama
//   1  an install/build step failed (the real error is printed above the report), or Node is too old
//   3  built, but NOT READY — no local model is installed (Ollama missing/down or every pull failed);
//      the NOT READY block prints the exact command to finish (`npm run setup -- --models-only`);
//      also `--models-only` on a checkout that was never installed/built (models or not) — it names `npm run setup`.
// Flags / env:
//   --models-only             skip install + build; only (re)start Ollama, pull models, provision embeddings
//   --print-launch-command    print the command that launches Solomon against the endpoint setup provisions
//                             (install.sh and npm run provision print it too, so every "launch" line agrees); exit 0
//   --print-disk-need         print (JSON) what a full setup run here would download: {built, missing, gb} — the
//                             estimate npm run provision adds to its own preflight (setup runs last there); exit 0
//   SOLOMON_SETUP_DRY_RUN=1   print the resolved plan (repo path, Node check, device tier, paths, steps); exit 0
//   SOLOMON_SETUP_MODELS=a,b  override the model list      SOLOMON_SKIP_BROWSER_INSTALL=1  skip the browser step
//   SOLOMON_OLLAMA_ENDPOINT / OLLAMA_HOST  the Ollama endpoint (default http://127.0.0.1:11434). The app reads only
//                             SOLOMON_OLLAMA_ENDPOINT, so an endpoint taken from OLLAMA_HOST is carried into the launch command
//   SOLOMON_MIN_FREE_GB=<n>   free-disk floor checked BEFORE anything is installed. Default: only what this run
//                             downloads — max(15, 8 + missing models) GB for a first full setup; missing models + 2 GB
//                             when deps + builds already exist (2 GB with nothing to pull); missing models + 2 GB for
//                             --models-only (no check when nothing is missing). "Missing" = tier models the running
//                             Ollama lacks; a stopped local Ollama is started first, and with no Ollama reachable nothing
//                             is pulled, so no model counts. 0 disables the check

import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, openSync, closeSync, statSync, statfsSync } from 'node:fs';
import { cpus, platform, arch, tmpdir, homedir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveSolomonUserDataDir, resolveSolomonStaticEmbeddingDir, resolveSolomonPlaywrightBrowsersDir,
  resolveSolomonOllamaModelsDir,
} from './lib/solomon-user-data.mjs';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { detectRamGb, modelsForRam } from './lib/solomon-ram-tiers.mjs';
import { offerLaunch } from './lib/solomon-launch-prompt.mjs';

// fileURLToPath (not URL.pathname): pathname keeps %20 for spaces and yields "/C:/…" on Windows.
const REPO = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLOOR = [22, 13, 0];
const EXIT_READY = 0;
const EXIT_FAILED = 1;
const EXIT_NOT_READY = 3;
const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const ollamaModelsDir = resolveSolomonOllamaModelsDir();

const argv = process.argv.slice(2);
const MODELS_ONLY = argv.includes('--models-only');
const DRY_RUN = process.env.SOLOMON_SETUP_DRY_RUN === '1';
const unknownArgs = argv.filter((a) => a !== '--models-only' && a !== '--print-launch-command' && a !== '--print-disk-need');

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (s) => paint('31;1', s);
const bold = (s) => paint('1', s);

// ── 0) Node gate — BEFORE anything is installed. node:sqlite is unflagged from 22.13; pdfjs-dist and
//       Electron's installer need >=22.13 / >=22.12. A plain major check let 22.0-22.12 through to a build crash.
function nodeMeetsFloor(version) {
  const parts = String(version).replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((parts[i] ?? 0) > NODE_FLOOR[i]) return true;
    if ((parts[i] ?? 0) < NODE_FLOOR[i]) return false;
  }
  return true;
}
const nodeVersion = process.versions.node;
const nodeOk = nodeMeetsFloor(nodeVersion);
const nodeMessage = `Node ${nodeVersion} found — Solomon needs Node 22.13+ (24 LTS recommended): brew install node@24 | https://nodejs.org (LTS) | nvm install 24`;

// ── Rosetta / x64 Node on Apple silicon: installs x64 native modules and an x64 Electron — stop early.
function sysctlValue(key) {
  try { return execFileSync('sysctl', ['-n', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}
function rosettaProblem() {
  if (platform() !== 'darwin') return null;
  if (sysctlValue('hw.optional.arm64') !== '1') return null; // Intel Mac: x64 Node is correct
  const translated = sysctlValue('sysctl.proc_translated') === '1';
  if (arch() !== 'x64' && !translated) return null;
  return `This Mac has an Apple-silicon CPU but Node is running as ${arch()}${translated ? ' under Rosetta' : ''} (${process.execPath}). `
    + 'That installs x64 native modules and an x64 Electron. Install a native arm64 Node (e.g. brew at /opt/homebrew: '
    + 'brew install node@24, then put "$(/opt/homebrew/bin/brew --prefix node@24)/bin" first on PATH) and re-run.';
}

// ── Device → local-model tier (contract C3): modelsForRam lives in ./lib/solomon-ram-tiers.mjs, shared with
//    npm run provision (bundlesForRam) and the North-Star bootstrap, so the thresholds exist once.
function pickDeviceProfile() {
  const ramGb = detectRamGb();
  const isMacArm = platform() === 'darwin' && arch() === 'arm64';
  const gpu = isMacArm ? 'Apple Metal (unified memory)' : platform() === 'darwin' ? 'macOS' : 'CPU / discrete (probed at runtime)';
  let { tier, models } = modelsForRam(ramGb);
  const override = (process.env.SOLOMON_SETUP_MODELS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (override.length) { models = override; tier = `${tier}, overridden by SOLOMON_SETUP_MODELS`; }
  return { ramGb, cores: cpus().length, platform: platform(), arch: arch(), gpu, tier, models };
}

// ── Disk preflight (before anything is downloaded). A full setup needs node_modules for three workspaces,
//    the builds, the browser runtime and the model tier; on an 8 GB Mac APFS swap shares the same container,
//    so running the disk down to ~2 GB mid-install makes the whole machine unstable. Fail early instead.
const MODEL_SIZE_GB = { 'qwen3:0.6b': 0.6, 'qwen3:1.7b': 1.4, 'qwen2.5-coder:1.5b': 1.0, 'granite-code:3b': 2.0, 'llama3.2:3b': 2.0, 'qwen3:8b': 5.2, 'qwen2.5-coder:7b': 4.7, 'qwen3:14b': 9.3 };
function modelsSizeGb(models) { return models.reduce((sum, m) => sum + (MODEL_SIZE_GB[m] ?? 5), 0); }
function freeGb(dir) {
  try { const s = statfsSync(dir); return (Number(s.bavail) * Number(s.bsize)) / (1024 ** 3); } catch { return null; }
}
// Only what this run will actually download counts: models already in the running Ollama are not pulled
// again, and dependencies + builds that are already on disk are replaced in place (npm ci reuses its cache).
function missingModels(models, tags) {
  const have = new Set(tags ?? []);
  return models.filter((m) => !have.has(normaliseModelName(m)));
}
function installAlreadyBuilt(repo = REPO) {
  return ['node_modules', join('server', 'node_modules'), join('app', 'node_modules'), join('server', 'dist'), join('app', 'dist'), join('desktop', 'build')]
    .every((rel) => existsSync(join(repo, rel)));
}
function diskNeedGb({ missing, modelsOnly, built, env = process.env }) {
  const raw = String(env.SOLOMON_MIN_FREE_GB ?? '').trim();
  if (raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  const pulls = modelsSizeGb(missing);
  if (modelsOnly) return missing.length ? Math.ceil(pulls + 2) : 0;
  if (built) return missing.length ? Math.ceil(pulls + 2) : 2;
  return Math.max(15, Math.ceil(8 + pulls));
}
function diskProblem({ missing, modelsOnly, built, env = process.env }) {
  const need = diskNeedGb({ missing, modelsOnly, built, env });
  if (need <= 0) return null;
  const places = [...new Set([REPO, homedir()])].map((dir) => ({ dir, free: freeGb(dir) })).filter((p) => p.free !== null);
  const worst = places.sort((a, b) => a.free - b.free)[0];
  if (!worst || worst.free >= need) return null;
  const what = modelsOnly ? `pulling ${missing.join(', ')}`
    : `a ${built ? 'setup re-run' : 'full setup (dependencies, builds, browser runtime'}${missing.length ? `${built ? ' pulling ' : ', local models '}${missing.join(', ')}` : ''}${built ? '' : ')'}`;
  return `Only ${worst.free.toFixed(1)} GB free on the disk holding ${worst.dir}; ${what} needs about ${need} GB. `
    + 'Free up space (empty the Trash, remove old downloads), then re-run. To override the check: SOLOMON_MIN_FREE_GB=<GB> npm run setup';
}

// ── Electron binary check after the dependency install. npm 12 blocks install scripts that are not listed
//    in allowScripts, and a blocked/failed electron postinstall leaves node_modules/electron without its
//    binary — `npm run desktop:run` then dies. Verify it and repair it with Electron's own installer.
function electronBinaryProblem() {
  const r = spawnSync(process.execPath, ['-e', "const p=require('electron');process.stdout.write(String(p))"], { cwd: REPO, encoding: 'utf8' });
  const binary = String(r.stdout || '').trim();
  if (r.status === 0 && binary && existsSync(binary)) return null;
  return binary ? `the Electron binary is missing (${binary})` : `node_modules/electron has no downloaded binary (${String(r.stderr || '').trim().split('\n').find((l) => /^\w*Error: /.test(l.trim())) || 'require("electron") failed'})`;
}

// ── Ollama endpoint — SOLOMON_OLLAMA_ENDPOINT (what desktop:run and the app read), else the Ollama CLI's OLLAMA_HOST.
//    OLLAMA_HOST follows Ollama's own parsing: "host", "host:port", ":port", "http(s)://host[:port]".
function resolveOllamaEndpoint(env = process.env) {
  const explicit = String(env.SOLOMON_OLLAMA_ENDPOINT ?? '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const raw = String(env.OLLAMA_HOST ?? '').trim();
  if (!raw) return DEFAULT_OLLAMA;
  let scheme = 'http';
  let hostport = raw;
  let defaultPort = '11434';
  const sep = raw.indexOf('://');
  if (sep >= 0) {
    scheme = raw.slice(0, sep).toLowerCase();
    hostport = raw.slice(sep + 3);
    defaultPort = scheme === 'https' ? '443' : '80';
  }
  hostport = hostport.split('/')[0];
  let host = hostport;
  let port = defaultPort;
  const m = /^(\[[^\]]*\]|[^:]*):(\d+)$/.exec(hostport);
  if (m) { host = m[1]; port = m[2]; }
  if (!host || host === '0.0.0.0' || host === '[::]' || host === '::') host = '127.0.0.1';
  return `${scheme}://${host}:${port}`;
}
// desktop:run and the desktop shell honour ONLY SOLOMON_OLLAMA_ENDPOINT (default localhost:11434). When setup
// takes a non-default endpoint from OLLAMA_HOST, the launch command must carry it, or the app checks a
// different server than the one setup just provisioned.
function launchCommandFor(env = process.env, os = platform()) {
  const ep = resolveOllamaEndpoint(env);
  const endpointFromOllamaHost = !String(env.SOLOMON_OLLAMA_ENDPOINT ?? '').trim() && Boolean(String(env.OLLAMA_HOST ?? '').trim()) && ep !== DEFAULT_OLLAMA;
  const launchCommand = !endpointFromOllamaHost ? 'npm run desktop:run'
    : os === 'win32' ? `$env:SOLOMON_OLLAMA_ENDPOINT="${ep}"; npm run desktop:run   (PowerShell)`
      : `SOLOMON_OLLAMA_ENDPOINT=${ep} npm run desktop:run`;
  return { endpointFromOllamaHost, launchCommand };
}
function isLoopbackEndpoint(endpoint) {
  try {
    const h = new URL(endpoint).hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || /^127\./.test(h);
  } catch { return false; }
}
function normaliseModelName(name) { const n = String(name).trim(); return n.includes(':') ? n : `${n}:latest`; }

async function ollamaTags(endpoint) {
  try {
    const res = await fetch(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = await res.json();
    return (Array.isArray(body?.models) ? body.models : []).map((m) => normaliseModelName(m.name || m.model || '')).filter(Boolean);
  } catch { return null; }
}

function findOllamaBinary() {
  const exe = platform() === 'win32' ? 'ollama.exe' : 'ollama';
  const dirs = String(process.env.PATH || '').split(delimiter).filter(Boolean);
  const candidates = [
    ...dirs.map((d) => join(d, exe)),
    '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama',
    join(homedir(), 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe') : '',
  ].filter(Boolean);
  for (const c of candidates) { try { if (existsSync(c) && statSync(c).isFile()) return c; } catch { /* next */ } }
  return null;
}

async function startOllama(bin, endpoint) {
  const logPath = join(tmpdir(), 'solomon-ollama.log');
  const env = {
    ...process.env,
    OLLAMA_MODELS: ollamaModelsDir,
    // 8 GB discipline: one resident model, one request at a time (the desktop shell applies the same caps).
    OLLAMA_MAX_LOADED_MODELS: process.env.OLLAMA_MAX_LOADED_MODELS || '1',
    OLLAMA_NUM_PARALLEL: process.env.OLLAMA_NUM_PARALLEL || '1',
  };
  if (endpoint !== DEFAULT_OLLAMA) { const u = new URL(endpoint); env.OLLAMA_HOST = `${u.hostname}:${u.port || '11434'}`; }
  let fd = null;
  let spawnError = null;
  try {
    fd = openSync(logPath, 'a');
    const child = spawn(bin, ['serve'], { detached: true, stdio: ['ignore', fd, fd], env, windowsHide: true });
    child.on('error', (e) => { spawnError = e; });
    child.unref();
  } catch (e) { spawnError = e; }
  finally { if (fd !== null) { try { closeSync(fd); } catch { /* child keeps its own copy */ } } }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (spawnError) break;
    if (await ollamaTags(endpoint)) return { ok: true, logPath };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, logPath, detail: spawnError ? `${spawnError.code || ''} ${spawnError.message}`.trim() : `not answering at ${endpoint} after 15 s` };
}

// Pull through Ollama's HTTP API (works when only Ollama.app / the server is present, no CLI on PATH).
async function pullViaHttp(endpoint, model) {
  const ctl = new AbortController();
  let idle = null;
  const bump = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(new Error('no download progress for 120 s')), 120_000); };
  bump();
  let res;
  try {
    res = await fetch(`${endpoint}/api/pull`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, name: model, stream: true }), signal: ctl.signal,
    });
  } catch (e) { clearTimeout(idle); const err = new Error(`could not reach ${endpoint}/api/pull (${e?.cause?.code || e.message})`); err.transport = true; throw err; }
  if (!res.ok || !res.body) { clearTimeout(idle); const err = new Error(`${endpoint}/api/pull answered HTTP ${res.status}`); err.transport = true; throw err; }
  const decoder = new TextDecoder();
  let buf = '';
  let success = false;
  let failure = null;
  let lastLine = '';
  let lastPctStep = -1;
  const handle = (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.error) { failure = String(msg.error); return; }
    if (msg.status === 'success') { success = true; return; }
    if (msg.total && msg.completed !== undefined) {
      const pct = Math.floor((Number(msg.completed) / Number(msg.total)) * 100);
      const step = Math.floor(pct / 10);
      if (step !== lastPctStep) { lastPctStep = step; process.stdout.write(`    ${msg.status} ${pct}%\n`); }
      return;
    }
    if (msg.status && msg.status !== lastLine) { lastLine = msg.status; lastPctStep = -1; process.stdout.write(`    ${msg.status}\n`); }
  };
  try {
    for await (const chunk of res.body) {
      bump();
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handle(line); }
    }
    if (buf.trim()) handle(buf.trim());
  } catch (e) {
    throw new Error(`download interrupted (${ctl.signal.reason?.message || e.message})`);
  } finally { clearTimeout(idle); }
  if (failure) throw new Error(failure);
  if (!success) throw new Error('the pull stream ended without "success"');
}

// ── Step runner. A spawn failure (bad cwd, missing shell) prints its real code/path instead of a bare
//    "fix the error above" with nothing above it.
const steps = [];
function run(label, cmd, { optional = false, env } = {}) {
  process.stdout.write(`\n▶ ${label}\n  $ ${cmd}\n`);
  if (!existsSync(REPO)) {
    const detail = `repository directory not found: ${REPO}`;
    steps.push({ label, ok: false, optional, detail });
    if (!optional) return fatal(label, detail);
    return false;
  }
  const r = spawnSync(cmd, { cwd: REPO, stdio: 'inherit', shell: true, env: env ? { ...process.env, ...env } : process.env });
  if (!r.error && r.status === 0) { steps.push({ label, ok: true }); return true; }
  const detail = r.error
    ? `could not start the command (${r.error.code || 'error'}${r.error.path ? ` ${r.error.path}` : ''}, cwd ${REPO}): ${r.error.message}`
    : r.signal ? `stopped by signal ${r.signal}` : `exited with code ${r.status}`;
  steps.push({ label, ok: false, optional, detail });
  if (!optional) return fatal(label, detail);
  console.warn(`  (optional step not completed: ${label} — ${detail})`);
  return false;
}
// process.exit() does not wait for stdout/stderr: when they are a pipe or socket (`npm run setup | tee log`, a
// CI runner, a parent process) the tail of a long report is silently cut off. Exit only after both have flushed.
function exitAfterFlush(code) {
  process.exitCode = code;
  return new Promise(() => {
    let pending = 2;
    const done = () => { pending -= 1; if (pending === 0) process.exit(code); };
    process.stdout.write('', done);
    process.stderr.write('', done);
  });
}
// Returns a never-settling promise (the process exits once stdout/stderr have flushed), so the failure report gets
// the same flush as every other final exit. Every caller of fatal() — and of a REQUIRED run(), which returns this
// promise — must `await` it, so nothing after a failed required step runs. exitCode is set first, so even an
// unexpected early exit still reports failure.
function fatal(label, detail) {
  console.error(`\n${red(`✗ ${label} FAILED`)} — ${detail}. The command's own error output is above; fix it and re-run \`npm run setup\`.`);
  report();
  return exitAfterFlush(EXIT_FAILED);
}
function report() {
  console.log('\n────────────────────────────────────────────────────────');
  console.log('SETUP REPORT');
  for (const s of steps) console.log(`  ${s.ok ? '✓' : (s.optional ? '•' : '✗')} ${s.label}${s.detail ? ` — ${s.detail}` : ''}`);
  console.log('────────────────────────────────────────────────────────');
}

// ══════════════════════════════════════════════════════════════════════════════════════════════════
if (argv.includes('--print-launch-command')) { process.stdout.write(`${launchCommandFor().launchCommand}\n`); await exitAfterFlush(EXIT_READY); }
// What a full (non --models-only) setup run would need here, sized exactly as its own preflight sizes it (a
// stopped local Ollama counts every tier model as missing, as setup would start it and pull them). The
// SOLOMON_MIN_FREE_GB override is NOT applied: the caller combines this estimate with its own work.
if (argv.includes('--print-disk-need')) {
  const endpointNow = resolveOllamaEndpoint();
  const tagsNow = await ollamaTags(endpointNow);
  const startable = Boolean(findOllamaBinary()) && isLoopbackEndpoint(endpointNow);
  const tier = pickDeviceProfile().models;
  const missing = tagsNow ? missingModels(tier, tagsNow) : startable ? tier : [];
  const builtNow = installAlreadyBuilt();
  const gb = builtNow ? Math.ceil(modelsSizeGb(missing)) : diskNeedGb({ missing, modelsOnly: false, built: false, env: {} });
  process.stdout.write(`${JSON.stringify({ built: builtNow, missing, gb })}\n`);
  await exitAfterFlush(EXIT_READY);
}
console.log(`\n${bold('Solomon setup')}${MODELS_ONLY ? ' (--models-only)' : ''}${DRY_RUN ? ' — DRY RUN (nothing is installed)' : ''}`);
console.log(`REPO: ${REPO}`);
if (unknownArgs.length) console.warn(`(ignoring unknown argument(s): ${unknownArgs.join(' ')} — the only flag is --models-only)`);

if (!nodeOk) {
  console.error(`\n${red('✗')} ${nodeMessage}`);
  console.error('  Nothing was installed. Upgrade Node, open a new terminal, then re-run: npm run setup');
  await exitAfterFlush(EXIT_FAILED);
}
console.log(`Node: ${nodeVersion} ✓ (needs 22.13+, 24 LTS recommended)`);
const rosetta = rosettaProblem();
if (rosetta) { console.error(`\n${red('✗')} ${rosetta}`); await exitAfterFlush(EXIT_FAILED); }

const dev = pickDeviceProfile();
const endpoint = resolveOllamaEndpoint();
const { endpointFromOllamaHost, launchCommand } = launchCommandFor();
const userData = resolveSolomonUserDataDir();
const embeddingDir = resolveSolomonStaticEmbeddingDir();
const browsersDir = resolveSolomonPlaywrightBrowsersDir();
const skipBrowser = MODELS_ONLY || process.env.SOLOMON_SKIP_BROWSER_INSTALL === '1';
// The same upstream-root discovery provision writes to and the voice build reads from (M20) — a root shared with
// the primary checkout counts as provisioned here too.
const voiceVenv = join(resolveSolomonDevAssetRoot(REPO, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT'), 'venv-wake');
console.log(`Device detected: ${dev.ramGb}GB RAM · ${dev.cores} cores · ${dev.platform}/${dev.arch} · ${dev.gpu}`);
console.log(`Model tier for this device: ${dev.tier} → [${dev.models.join(', ')}]  (override: SOLOMON_SETUP_MODELS)`);
console.log(`Ollama endpoint: ${endpoint}${endpointFromOllamaHost ? ' (from OLLAMA_HOST — Solomon reads SOLOMON_OLLAMA_ENDPOINT; the launch command below sets it)' : ''}   Desktop userData: ${userData}`);
console.log(`Solomon-managed Ollama models: ${ollamaModelsDir}   (override: SOLOMON_OLLAMA_MODELS_DIR)`);
// Probe Ollama FIRST so the disk preflight only counts models that still need downloading. When nothing
// answers but a local Ollama is installed (the app/service is simply stopped — after a reboot, or on the
// NOT READY path), start it BEFORE the preflight: otherwise every tier model looks missing and a run with
// nothing to download is refused for disk space it will never use.
let tags = await ollamaTags(endpoint);
const ollamaBin = findOllamaBinary();
const canStartOllama = Boolean(ollamaBin) && isLoopbackEndpoint(endpoint);
let ollamaStart = null; // { ok, logPath, detail } once a start was attempted
if (!tags && canStartOllama && !DRY_RUN) {
  process.stdout.write(`\n▶ Start Ollama (the local brain)\n  $ ${ollamaBin} serve   (OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1; log: ${join(tmpdir(), 'solomon-ollama.log')})\n`);
  ollamaStart = await startOllama(ollamaBin, endpoint);
  if (ollamaStart.ok) tags = await ollamaTags(endpoint);
}
const toPull = missingModels(dev.models, tags);
// Only models that CAN be pulled count toward disk: with no Ollama answering (none installed, a remote one
// down, or a local one that would not start) nothing is downloaded and the run ends NOT READY (exit 3).
// In a dry run a stopped local Ollama is not started, so its tier is sized as if every model were missing.
const pullable = tags || (DRY_RUN && canStartOllama) ? toPull : [];
const built = installAlreadyBuilt();
const diskNeed = diskNeedGb({ missing: pullable, modelsOnly: MODELS_ONLY, built });
const disk = diskProblem({ missing: pullable, modelsOnly: MODELS_ONLY, built });

if (DRY_RUN) {
  const bin = ollamaBin;
  console.log('\nPLANNED STEPS (dry run — nothing executed):');
  let n = 1;
  console.log(`  ${n++}. disk preflight: ${disk ? `WOULD STOP — ${disk}` : diskNeed <= 0 ? 'nothing to check (need 0 GB — nothing to download)' : `enough free space (need ${diskNeed} GB)`}`);
  if (!MODELS_ONLY) {
    console.log(`  ${n++}. npm ci --no-audit --no-fund                (root dependencies; never rewrites the lockfile)`);
    console.log(`  ${n++}. verify the Electron binary (repair: node node_modules/electron/install.js)`);
    console.log(`  ${n++}. npm run build:all                            (server + app + desktop)`);
  } else console.log('  -  install + build skipped (--models-only)');
  console.log(`  ${n++}. Ollama at ${endpoint}: ${tags ? `answering (${tags.length} model(s) installed)` : bin ? `not answering — would start: ${bin} serve (OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1), wait <=15 s` : 'not answering and no ollama binary found — setup would end NOT READY (exit 3)'}`);
  console.log(`  ${n++}. pull via POST ${endpoint}/api/pull: ${toPull.length ? toPull.join(', ') : 'nothing — every tier model is already installed'}${tags ? '' : ' (Ollama not answering yet: all assumed missing)'}`);
  console.log(`  ${n++}. embeddings → ${embeddingDir}   (npm --prefix server run bootstrap:embeddings)`);
  console.log(`  ${n++}. browser runtime → ${skipBrowser ? `skipped (${MODELS_ONLY ? '--models-only' : 'SOLOMON_SKIP_BROWSER_INSTALL=1'})` : `${browsersDir}   (npm --prefix server exec -- playwright install chromium, ~250 MB)`}`);
  console.log(`  ${n++}. voice runtime → ${MODELS_ONLY ? 'skipped (--models-only)' : platform() === 'darwin' && arch() === 'arm64' ? (existsSync(voiceVenv) ? 'npm run solomon:build-voice-runtime' : 'not provisioned (./install.sh provisions it; or: ./install.sh --voice)') : 'macOS arm64 only — typed Solomon on this OS'}`);
  console.log('\nExit contract: 0 ready · 1 install/build failure · 3 built but no local model (NOT READY).');
  await exitAfterFlush(EXIT_READY);
}

if (disk) {
  console.error(`\n${red('✗ Not enough disk space')} — ${disk}`);
  console.error('  Nothing was installed.');
  await exitAfterFlush(EXIT_FAILED);
}

// 1) Dependencies + build (build:all installs each workspace then builds it).
if (!MODELS_ONLY) {
  await run('Install root dependencies', 'npm ci --no-audit --no-fund');
  const electronProblem = electronBinaryProblem();
  if (electronProblem && !existsSync(join(REPO, 'node_modules', 'electron', 'install.js'))) {
    steps.push({ label: 'Electron package', ok: false, detail: 'node_modules/electron is missing after the install' });
    await fatal('Electron package', 'node_modules/electron is not installed although the dependency install reported success — delete node_modules and re-run npm run setup');
  }
  if (electronProblem) {
    console.warn(`\n  ${electronProblem} — usually because npm blocked or skipped Electron's install script. Repairing it:`);
    run('Download the Electron binary (repair)', 'node node_modules/electron/install.js', { optional: true });
    const still = electronBinaryProblem();
    if (still) {
      steps.push({ label: 'Electron binary', ok: false, detail: still });
      await fatal('Electron binary', `${still}. Check your network (it downloads from github.com), then run: node node_modules/electron/install.js`);
    }
  }
  steps.push({ label: 'Electron binary present', ok: true });
  await run('Install + build server, app, and desktop', 'npm run build:all');
} else {
  steps.push({ label: 'Install + build', ok: true, detail: 'skipped (--models-only)' });
}

// 2) Local brain: make sure Ollama is serving, then pull the tier that fits this machine.
//    (A stopped local Ollama was already started before the disk preflight; here its outcome is reported.)
let installed = tags ?? (ollamaStart?.ok ? await ollamaTags(endpoint) : null);
let ollamaNote = '';
if (ollamaStart?.ok) steps.push({ label: `Start Ollama at ${endpoint}`, ok: true });
if (!installed) {
  if (ollamaStart && !ollamaStart.ok) {
    ollamaNote = `Ollama is installed (${ollamaBin}) but did not start: ${ollamaStart.detail}. Log: ${ollamaStart.logPath}`;
    steps.push({ label: 'Start Ollama', ok: false, optional: true, detail: ollamaNote });
  } else if (ollamaStart?.ok) {
    ollamaNote = `Ollama started at ${endpoint} but stopped answering`;
    steps.push({ label: 'Ollama (local brain)', ok: false, optional: true, detail: ollamaNote });
  } else if (ollamaBin) {
    ollamaNote = `Ollama at ${endpoint} is not answering (a non-local endpoint is not started by setup)`;
    steps.push({ label: 'Ollama (local brain)', ok: false, optional: true, detail: ollamaNote });
  } else {
    ollamaNote = `Ollama is not installed and nothing answers at ${endpoint}`;
    steps.push({ label: 'Ollama (local brain)', ok: false, optional: true, detail: ollamaNote });
  }
}
const pullFailures = [];
if (installed) {
  const have = new Set(installed);
  for (const model of dev.models) {
    const label = `Pull local model ${model} (fits ${dev.ramGb}GB)`;
    if (have.has(normaliseModelName(model))) { steps.push({ label, ok: true, detail: 'already installed' }); continue; }
    process.stdout.write(`\n▶ ${label}\n  POST ${endpoint}/api/pull {"model":"${model}"}\n`);
    try {
      await pullViaHttp(endpoint, model);
      steps.push({ label, ok: true });
    } catch (e) {
      if (e.transport && ollamaBin) {
        // The HTTP API is unreachable/unsupported — fall back to the CLI against the same endpoint.
        const env = { OLLAMA_MODELS: ollamaModelsDir, ...(endpoint !== DEFAULT_OLLAMA ? { OLLAMA_HOST: endpoint } : {}) };
        if (run(`${label} (CLI fallback)`, `"${ollamaBin}" pull ${model}`, { optional: true, env })) { steps.pop(); steps.push({ label, ok: true, detail: 'via ollama CLI' }); continue; }
        steps.pop();
      }
      pullFailures.push({ model, reason: e.message });
      steps.push({ label, ok: false, optional: true, detail: e.message });
      console.warn(`  (pull failed: ${model} — ${e.message})`);
    }
  }
  installed = (await ollamaTags(endpoint)) ?? installed;
}
// An embedding-only model (nomic-embed-text, mxbai-embed-large…) cannot answer: it does not make Solomon READY.
const isEmbeddingOnly = (name) => /embed|minilm|^bge-/i.test(String(name));
const answeringModels = (installed ?? []).filter((m) => !isEmbeddingOnly(m));
const modelReady = answeringModels.length > 0;

// 3) Per-box embeddings — independent of Ollama (a Hugging Face download), written to the directory the
//    desktop backend reads (<userData>/runtime/data/models/static-embedding), not server/data.
const serverDepsPresent = existsSync(join(REPO, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs'));
if (serverDepsPresent) {
  run(`Provision per-box embeddings → ${embeddingDir}`, 'npm --prefix server run bootstrap:embeddings', { optional: true, env: { SOLOMON_STATIC_EMBEDDING_DIR: embeddingDir } });
} else {
  steps.push({ label: `Provision per-box embeddings → ${embeddingDir}`, ok: false, optional: true, detail: 'server dependencies are not installed yet — run `npm run setup` (without --models-only) first' });
}

// 4) Browser runtime (Playwright Chromium, pinned revision) into the managed dir the desktop backend uses.
//    Needed by CodeGen's browser checks and the governed login-once portals. Optional: reported honestly.
if (skipBrowser) {
  steps.push({ label: 'Browser runtime (Playwright Chromium)', ok: true, detail: MODELS_ONLY ? 'skipped (--models-only)' : 'skipped (SOLOMON_SKIP_BROWSER_INSTALL=1)' });
} else {
  console.log(`\n  (optional, ~250 MB download into ${browsersDir}; skip with SOLOMON_SKIP_BROWSER_INSTALL=1)`);
  run(`Install the browser runtime (Playwright Chromium) → ${browsersDir}`, 'npm --prefix server exec -- playwright install chromium', { optional: true, env: { PLAYWRIGHT_BROWSERS_PATH: browsersDir } });
}

// 5) Voice runtime staging. Only meaningful on macOS arm64 once ./install.sh (its voice step), --voice or --full provisioned the
//    voice sources/venvs; otherwise it is reported (typed Solomon works without it) instead of run to fail.
if (MODELS_ONLY) {
  steps.push({ label: 'Voice runtime', ok: true, detail: 'skipped (--models-only)' });
} else if (platform() !== 'darwin' || arch() !== 'arm64') {
  steps.push({ label: 'Voice runtime', ok: false, optional: true, detail: `the packaged voice runtime is macOS arm64 only — typed Solomon works on ${platform()}/${arch()}` });
} else if (!existsSync(voiceVenv)) {
  steps.push({ label: 'Voice runtime', ok: false, optional: true, detail: process.env.SOLOMON_SETUP_NO_LAUNCH_PROMPT === '1' ? 'not provisioned yet — ./install.sh installs the voice bundle next (after this setup)' : 'VOICE NOT INSTALLED — run: ./install.sh --voice (wake word + speech, ~15 GB); typed Solomon works without it' });
} else {
  run('Stage the packaged voice runtime (wake + STT + TTS)', 'npm run solomon:build-voice-runtime', { optional: true });
}

report();

if (!modelReady) {
  // --models-only never installs or builds: on a checkout that was never set up, say so (and name the full
  // setup as the next step) instead of claiming Solomon is built.
  const builtNow = !MODELS_ONLY || installAlreadyBuilt();
  console.log(`\n${red(builtNow
    ? 'NOT READY — Solomon is built, but no local model is installed, so it cannot answer yet.'
    : 'NOT READY — no local model is installed, and Solomon is not built yet (--models-only skips the install + build).')}`);
  if (!installed) {
    if (!ollamaBin) {
      console.log('  1. Install Ollama (the local brain):');
      if (platform() === 'darwin') console.log('       brew install ollama && brew services start ollama     (or the Ollama app: https://ollama.com/download)');
      else if (platform() === 'win32') console.log('       https://ollama.com/download   (run the installer; it starts Ollama in the tray)');
      else console.log('       curl -fsSL https://ollama.com/install.sh | sh     (asks for your sudo password)   or https://ollama.com/download');
    } else {
      console.log(`  1. Start Ollama: ${platform() === 'darwin' ? 'open -a Ollama   (or: brew services start ollama)' : 'ollama serve   (in its own terminal)'}${ollamaNote ? `\n       (${ollamaNote})` : ''}`);
    }
    console.log(builtNow ? '  2. Then pull the models (no rebuild):   npm run setup -- --models-only' : '  2. Then install, build and pull the models:   npm run setup');
  } else {
    if (installed.length) console.log(`  Installed, but embedding-only (they cannot answer): ${installed.join(', ')}`);
    for (const f of pullFailures) console.log(`  • ${f.model}: ${f.reason}`);
    console.log(`  Pull a model, then re-check:   ollama pull ${dev.models[0]}   &&   npm run setup -- --models-only`);
  }
  console.log('');
  await exitAfterFlush(EXIT_NOT_READY);
}

// --models-only installs models but never builds: a checkout that was never set up is not READY to launch.
if (MODELS_ONLY && !installAlreadyBuilt()) {
  console.log(`\n${red('NOT READY — the local models are installed, but Solomon is not built yet (--models-only skips the install + build).')}`);
  console.log(`  Local models: ${answeringModels.join(', ')}`);
  console.log('  Next: install + build (models already present are not pulled again):   npm run setup\n');
  await exitAfterFlush(EXIT_NOT_READY);
}
if (pullFailures.length) console.log(`\nSome models did not download (${pullFailures.map((f) => f.model).join(', ')}); Solomon runs on the installed ones. Retry any time: npm run setup -- --models-only`);
console.log(`\n${bold('READY')} — local models installed: ${answeringModels.join(', ')}`);
console.log('\nNEXT — start Solomon:');
console.log(`  1. Keep Ollama running whenever you use Solomon (${platform() === 'darwin' ? 'Ollama app or `brew services start ollama`' : '`ollama serve` or the Ollama service'}).`);
console.log(`  2. Launch Solomon:                                 ${launchCommand}`);
if (endpointFromOllamaHost) console.log(`     (your Ollama is at ${endpoint} via OLLAMA_HOST; Solomon only reads SOLOMON_OLLAMA_ENDPOINT — or export it in your shell profile)`);
console.log('  3. First run: the "Get Solomon Ready" screen asks for the microphone (and, on macOS, the permissions');
console.log('     macOS shows you — you approve them). An external-brain key is optional: add it later under');
console.log('     "Set up accounts" → Advanced, or Settings → Connectors. Details: SETUP.md#first-run');
console.log(`\nHeavier reasoning on a ${dev.ramGb}GB box can route to an external brain once you add a key; local models handle the fast path.\n`);
// READY: a person at the keyboard is asked once whether to launch now (never in CI, a pipe, or under ./install.sh,
// which asks at its own end after the voice step). See scripts/lib/solomon-launch-prompt.mjs.
await offerLaunch({ repo: REPO, os: platform(), endpoint: endpointFromOllamaHost ? endpoint : null });
await exitAfterFlush(EXIT_READY);
