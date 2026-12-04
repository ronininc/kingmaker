/**
 * Solomon Runtime launcher
 * Single-file Node.js launcher with a small local dashboard - no terminal knowledge required.
 * Windows: double-click START-SOLOMON.bat (it runs this file). macOS/Linux: `node launcher.mjs`.
 *
 * Ports (defaults):
 *   Launcher dashboard  http://localhost:4000   (SOLOMON_LAUNCHER_PORT overrides)
 *   Operator console    http://localhost:3001   served by the backend in the default PROD mode
 *                                               (SOLOMON_LAUNCHER_BACKEND_PORT overrides)
 *   Vite dev server     http://localhost:5173   only with --dev / SOLOMON_DEV=1
 *
 * Safety:
 *   - The control API only answers requests whose Host is this launcher's own loopback address and
 *     whose Origin (when sent) is this launcher's own page. There is no wildcard CORS.
 *   - Every POST needs the per-launch token that is embedded in the dashboard page
 *     (header X-Solomon-Launcher-Token). /reset additionally needs {"confirm":"RESET"}.
 *   - Stop and Reset stop the whole backend process tree and wait until its port is closed;
 *     the database is only deleted after that.
 *   - Node.js 22.13 or newer is required (Node 24 LTS recommended); older versions are refused
 *     before anything is spawned.
 *
 * Flags: --dev (live Vite on :5173), --no-open (do not open a browser tab; SOLOMON_LAUNCHER_NO_OPEN=1).
 */
import { createServer, get as httpGet, request as httpRequest } from 'node:http';
import { spawn, exec, execFile, execFileSync } from 'node:child_process';
import { existsSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';

// ── Node.js version gate (runs before anything is spawned or bound) ────────
const MIN_NODE = [22, 13, 0];
{
  const cur = String(process.versions.node || '0.0.0').split('.').map(n => Number.parseInt(n, 10) || 0);
  let ok = true;
  for (let i = 0; i < 3; i++) {
    if (cur[i] > MIN_NODE[i]) break;
    if (cur[i] < MIN_NODE[i]) { ok = false; break; }
  }
  if (!ok) {
    console.error('');
    console.error(`  Solomon needs Node.js 22.13 or newer (this is Node.js ${process.versions.node}).`);
    console.error('  Install the Node.js 24 LTS from https://nodejs.org');
    console.error('  (Windows: winget install OpenJS.NodeJS.LTS  |  macOS: brew install node@24)');
    console.error('  then start Solomon again.');
    console.error('');
    process.exit(1);
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));

function envPort(name, fallback) {
  const raw = (process.env[name] ?? '').trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error(`  ${name}=${raw} is not a valid TCP port (1-65535).`);
    process.exit(1);
  }
  return n;
}

const PORT          = envPort('SOLOMON_LAUNCHER_PORT', 4000);
const BACKEND_PORT  = envPort('SOLOMON_LAUNCHER_BACKEND_PORT', 3001);
const FRONTEND_PORT = 5173;
const SERVER_DIR    = join(__dirname, 'server');
const APP_DIR       = join(__dirname, 'app');
const TSX_CLI       = join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const IS_WIN        = process.platform === 'win32';
const NPM           = IS_WIN ? 'npm.cmd' : 'npm';
const NO_OPEN       = process.argv.includes('--no-open') || process.env.SOLOMON_LAUNCHER_NO_OPEN === '1';

// Minimal dotenv-compatible reader (KEY=VALUE, optional `export`, quotes, # comments). Values only
// feed the data-dir resolution below; nothing is logged.
function readEnvFile(path) {
  const out = {};
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (!m) continue;
    let v = (m[2] ?? '').trim();
    const q = v[0];
    if ((q === '"' || q === "'" || q === '`') && v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '').trim();
    if (!(m[1] in out)) out[m[1]] = v;
  }
  return out;
}

// The backend resolves its data directory exactly like this (server/src/utils/runtime-paths.ts):
// SOLOMON_DATA_DIR (relative to the runtime root) or <runtime root>/data, where the runtime root is
// SOLOMON_RUNTIME_ROOT - resolved against the BACKEND's working directory, server/ - or server/ itself.
// The backend reads these from process.env, then server/.env, then the repo-root .env
// (server/src/config/load-env.ts; dotenv never overwrites), so the launcher applies the same precedence.
// Reset must delete THAT database.
function backendEnvValue(name, envFiles) {
  if (process.env[name] !== undefined) return process.env[name];
  for (const f of envFiles) if (f[name] !== undefined) return f[name];
  return undefined;
}
function resolveDataRoot() {
  const envFiles = [readEnvFile(join(SERVER_DIR, '.env')), readEnvFile(join(__dirname, '.env'))];
  const rootOverride = (backendEnvValue('SOLOMON_RUNTIME_ROOT', envFiles) ?? '').trim();
  const runtimeRoot = rootOverride ? resolve(SERVER_DIR, rootOverride) : SERVER_DIR;
  const dataOverride = (backendEnvValue('SOLOMON_DATA_DIR', envFiles) ?? '').trim();
  if (dataOverride) return isAbsolute(dataOverride) ? dataOverride : resolve(runtimeRoot, dataOverride);
  return join(runtimeRoot, 'data');
}
const DATA_ROOT   = resolveDataRoot();
const DB_PATH     = join(DATA_ROOT, 'sqlite', 'solomon.db');
const EXPORTS_DIR = join(DATA_ROOT, 'exports');

// PHASE-2 density (8GB condensation plan): default is PROD - the backend serves the prebuilt
// app/dist bundle at :3001 (no Vite dev server, ~280 MB saved). `--dev` (or SOLOMON_DEV=1)
// restores live Vite on :5173 for hot-reload. UI_PORT is where the operator console actually lives.
const DEV          = process.argv.includes('--dev') || process.env.SOLOMON_DEV === '1';
const UI_PORT      = DEV ? FRONTEND_PORT : BACKEND_PORT;
// PHASE-7 density (8GB plan): an OPTIONAL hard heap cap for the backend. --max-old-space-size turns a
// leak/runaway into a clean OOM+restart instead of pressuring the 8GB box into swap. GATED per the
// capability-preservation invariant §5.2: a value BELOW a real workload's peak heap would clip a
// legitimate operation (a capability regression), so it is OPT-IN — set SOLOMON_MAX_OLD_SPACE_MB only
// after measuring peak heap under heavy workloads (scripts/solomon-memory-profile.mjs). Unset leaves
// V8's default (~2 GB): no new cap, no regression. The plan's 512 MB is a candidate to VALIDATE, not impose.
const MAX_OLD_SPACE_MB     = Number(process.env.SOLOMON_MAX_OLD_SPACE_MB);
const BACKEND_NODE_OPTIONS = Number.isFinite(MAX_OLD_SPACE_MB) && MAX_OLD_SPACE_MB > 0
  ? `--experimental-sqlite --max-old-space-size=${Math.round(MAX_OLD_SPACE_MB)}`
  : '--experimental-sqlite';

// ── Control-API protection ─────────────────────────────────────────────────
// A random token per launch, embedded in the dashboard page only. A foreign web page cannot read the
// page (no CORS), cannot send the custom header without a preflight we refuse, and a DNS-rebinding
// page fails the Host check.
const LAUNCH_TOKEN  = randomBytes(24).toString('hex');
const TOKEN_HEADER  = 'x-solomon-launcher-token';
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map(h => `http://${h}`));

function tokenMatches(value) {
  if (typeof value !== 'string' || value.length !== LAUNCH_TOKEN.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(LAUNCH_TOKEN));
}

// ── State ──────────────────────────────────────────────────────────────────
let backendProc  = null;
let frontendProc = null;
let testProc     = null;
let sseClients   = [];
let logLines     = [];
let testLines    = [];
let testRunning  = false;
let busy         = null;   // name of the start/stop/reset operation in progress
// Bumped by every Stop. A Start captures it when it begins and gives up after any await at which it has
// changed, so a Stop pressed while Start is still between its checks and the spawn really stops it.
let stopGeneration = 0;
class StartCancelled extends Error {}
function assertNotStopped(gen) {
  if (gen !== stopGeneration) throw new StartCancelled('Start cancelled by Stop.');
}

// ── SSE broadcast ──────────────────────────────────────────────────────────
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients = sseClients.filter(c => !c.writableEnded);
  sseClients.forEach(c => { try { c.write(msg); } catch {} });
}

function log(msg, level = 'info') {
  const entry = { ts: new Date().toLocaleTimeString(), msg, level };
  logLines.push(entry);
  if (logLines.length > 300) logLines = logLines.slice(-200);
  broadcast('log', entry);
}

function broadcastStatus() {
  checkAllStatus().then(s => broadcast('status', s)).catch(() => {});
}

// ── Port check ─────────────────────────────────────────────────────────────
function tryConnect(host, port) {
  return new Promise(resolve => {
    const s = createConnection({ host, port });
    s.setTimeout(600);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error',   () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}
function isPortOpen(port) {
  return Promise.all([tryConnect('127.0.0.1', port), tryConnect('::1', port)])
    .then(([v4, v6]) => v4 || v6);
}
async function waitForPortClosed(port, maxWaitMs) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    if (!(await isPortOpen(port))) return true;
    await new Promise(r => setTimeout(r, 250));
  }
  return !(await isPortOpen(port));
}

// ── Backend HTTP probes ────────────────────────────────────────────────────
function httpGetText(path, timeoutMs = 2000) {
  return new Promise(resolve => {
    const req = httpGet({ host: '127.0.0.1', port: BACKEND_PORT, path, timeout: timeoutMs }, res => {
      let body = '';
      res.on('data', d => { if (body.length < 1_000_000) body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
async function httpGetJson(path) {
  const r = await httpGetText(path);
  if (!r || r.status < 200 || r.status >= 300) return null;
  try { return JSON.parse(r.body); } catch { return null; }
}
const fetchHealth     = () => httpGetJson('/api/health');
const fetchSyncStatus = () => httpGetJson('/api/sync/status');   // ROOT-only route: null without a session
async function consoleServed() {
  const r = await httpGetText('/');
  return !!r && r.status === 200;
}

// Status contract (GET /status):
//   backend   RUNNING | STOPPED                      (backend port open)
//   frontend  SERVED_BY_BACKEND | RUNNING | STOPPED  (PROD: GET / on the backend answers 200;
//                                                     --dev: Vite port open)
//   health    OK | UNREACHABLE                       (GET /api/health -> ok:true, the liveness route)
//   mode      LOCAL | PRODUCTION | null              (from /api/health)
//   provider  configured provider from server/.env (defaults to local)
//   ready     backend + console + health all good
async function checkAllStatus() {
  const backendPort = await isPortOpen(BACKEND_PORT);
  const health      = backendPort ? await fetchHealth() : null;
  const healthOk    = health?.ok === true;
  let frontend;
  if (DEV) {
    frontend = (await isPortOpen(FRONTEND_PORT)) ? 'RUNNING' : 'STOPPED';
  } else {
    frontend = backendPort && (await consoleServed()) ? 'SERVED_BY_BACKEND' : 'STOPPED';
  }
  const syncData = backendPort ? await fetchSyncStatus() : null;
  const envCheck = checkEnv(join(SERVER_DIR, '.env'));

  return {
    backend:    backendPort ? 'RUNNING' : 'STOPPED',
    frontend,
    health:     healthOk ? 'OK' : 'UNREACHABLE',
    mode:       health?.data?.mode ?? null,
    edition:    health?.data?.runtimeEdition ?? null,
    provider:   envCheck.provider ?? 'local',
    ready:      backendPort && healthOk && frontend !== 'STOPPED',
    dev:        DEV,
    uiPort:     UI_PORT,
    consoleUrl: `http://localhost:${UI_PORT}`,
    launcherOwnsBackend: !!backendProc,
    busy,
    missingEnv: envCheck.missing,
    hasEnv:     envCheck.exists,
    syncStatus:       syncData?.syncStatus ?? null,
    runningBuildId:   syncData?.runningBuildId ?? null,
    diskBuildId:      syncData?.diskBuildId ?? null,
    syncMessage:      syncData?.message ?? null,
  };
}

// ── Env check ─────────────────────────────────────────────────────────────
function checkEnv(envPath) {
  if (!existsSync(envPath)) {
    return {
      exists: false,
      provider: 'local',
      missing: ['server/.env not found - Solomon runs with safe local defaults. To customise it, copy server/.env.example to server/.env (Solomon-Setup.bat does this).'],
    };
  }
  const text = (() => { try { return readFileSync(envPath, 'utf8'); } catch { return ''; } })();
  const provider = (text.match(/^\s*SOLOMON_PROVIDER=(\S+)/m) || [])[1] ?? 'local';
  const missing = [];
  if (provider === 'anthropic' && !/^\s*ANTHROPIC_API_KEY=\S/m.test(text)) {
    missing.push('ANTHROPIC_API_KEY is not set in server/.env');
  }
  if (provider === 'openai' && !/^\s*OPENAI_API_KEY=\S/m.test(text)) {
    missing.push('OPENAI_API_KEY is not set in server/.env');
  }
  return { exists: true, missing, provider };
}

// ── Process helpers ────────────────────────────────────────────────────────
// Node scripts run as `<this node> [flags] server/node_modules/tsx/dist/cli.mjs <script>` - no npx
// wrapper (which does not forward signals and left the real server orphaned), no shell. On POSIX the
// child gets its own process group so Stop can signal the whole tree.
function spawnTsx(script, extraEnv = {}) {
  if (!existsSync(TSX_CLI)) {
    throw new Error(`Server dependencies are missing (${TSX_CLI} not found). Run Solomon-Setup.bat (Windows) or "npm --prefix server ci", then retry.`);
  }
  return spawn(process.execPath, [TSX_CLI, script], {
    cwd: SERVER_DIR,
    env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite', ...extraEnv },
    detached: !IS_WIN,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function killTree(proc, signal = 'SIGTERM') {
  if (!proc || proc.pid == null || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (IS_WIN) {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-proc.pid, signal);
    }
  } catch {
    try { proc.kill(signal); } catch {}
  }
}

function waitForExit(proc, maxWaitMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const t = setTimeout(() => resolve(false), maxWaitMs);
    proc.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}

function pipeLogs(proc, prefix) {
  proc.stdout?.on('data', d => log(prefix + d.toString().trim()));
  proc.stderr?.on('data', d => {
    const s = d.toString().trim();
    if (s && !s.includes('ExperimentalWarning')) log(prefix + s, 'warn');
  });
}

// ── Seed ───────────────────────────────────────────────────────────────────
function runSeed() {
  return new Promise((resolve, reject) => {
    log('Running database seed...');
    let p;
    try { p = spawnTsx('scripts/seed.ts'); } catch (e) { reject(e); return; }
    pipeLogs(p, '');
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(`seed exited ${code}`)));
  });
}

// ── Start services ─────────────────────────────────────────────────────────
async function startBackend(gen) {
  if (backendProc) {
    log('Backend already running');
    return;
  }
  const inUse = await isPortOpen(BACKEND_PORT);
  assertNotStopped(gen);
  if (inUse) {
    log(`Port ${BACKEND_PORT} is already in use by a process this launcher did not start. `
      + 'If that is an older Solomon, Stop here will NOT stop it - close it (or run STOP-SOLOMON.bat) first.', 'warn');
    return;
  }
  log('Starting backend server...');
  const proc = spawnTsx('src/index.ts', { NODE_OPTIONS: BACKEND_NODE_OPTIONS, PORT: String(BACKEND_PORT) });
  backendProc = proc;
  pipeLogs(proc, '[backend] ');
  proc.on('error', err => log('[backend] could not start: ' + err.message, 'error'));
  proc.on('close', code => {
    log(`[backend] process exited (${code})`, code === 0 || code === null ? 'info' : 'error');
    if (backendProc === proc) backendProc = null;
    broadcastStatus();
  });
}

async function ensureAppBuilt() {
  const distIndex = join(APP_DIR, 'dist', 'index.html');
  if (existsSync(distIndex)) { log('Prebuilt frontend bundle found (app/dist).'); return; }
  log('Building frontend bundle once (npm run build)...');
  await new Promise((resolve, reject) => {
    const b = spawn(NPM, ['run', 'build'], { cwd: APP_DIR, env: { ...process.env }, shell: IS_WIN, stdio: 'inherit', windowsHide: true });
    b.on('close', code => code === 0 ? resolve() : reject(new Error(`app build failed (exit ${code})`)));
    b.on('error', reject);
  });
  log('Frontend bundle built (app/dist).');
}

async function startFrontend(gen) {
  if (!DEV) {
    // PROD default: no Vite dev server. The backend serves the prebuilt app/dist bundle at
    // :3001 via express.static(getFrontendDistPath()) — the SAME UI, ~280 MB less resident
    // memory. Build the bundle once if it is missing; otherwise reuse it.
    await ensureAppBuilt();
    assertNotStopped(gen);
    log(`Operator console is served by the backend at http://localhost:${BACKEND_PORT} (prebuilt bundle, no Vite). Pass --dev for live hot-reload.`);
    return;
  }
  if (frontendProc) {
    log('Frontend already running');
    return;
  }
  const feInUse = await isPortOpen(FRONTEND_PORT);
  assertNotStopped(gen);
  if (feInUse) {
    log(`Port ${FRONTEND_PORT} is already in use by a process this launcher did not start.`, 'warn');
    return;
  }
  log('Starting frontend (Vite)...');
  const proc = spawn(NPM, ['run', 'dev'], {
    cwd: APP_DIR,
    env: { ...process.env },
    shell: IS_WIN,
    detached: !IS_WIN,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  frontendProc = proc;
  pipeLogs(proc, '[frontend] ');
  proc.on('close', code => {
    log(`[frontend] process exited (${code})`, code === 0 || code === null ? 'info' : 'error');
    if (frontendProc === proc) frontendProc = null;
    broadcastStatus();
  });
}

async function waitUntilHealthy(gen, maxWaitMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const status = await checkAllStatus();
    assertNotStopped(gen);
    broadcast('status', status);
    if (status.ready) return status;
    if (!backendProc && status.backend !== 'RUNNING') {
      throw new Error('The backend exited before it became ready - see the [backend] lines above.');
    }
    await new Promise(r => setTimeout(r, 1200));
    assertNotStopped(gen);
  }
  throw new Error(`Services did not become healthy within ${Math.round(maxWaitMs / 1000)} s`);
}

// Stops everything this launcher started (the whole process tree) and waits until the ports close.
// Resolves { stopped, portOpen } - portOpen means something still listens on the backend port.
async function stopAll() {
  stopGeneration++;
  const procs = [backendProc, frontendProc].filter(Boolean);
  for (const p of procs) killTree(p, 'SIGTERM');
  for (const p of procs) {
    if (!(await waitForExit(p, 8000))) {
      log(`Process ${p.pid} did not exit after SIGTERM - forcing it.`, 'warn');
      killTree(p, 'SIGKILL');
      await waitForExit(p, 3000);
    }
  }
  if (procs.includes(backendProc)) backendProc = null;
  if (procs.includes(frontendProc)) frontendProc = null;
  const closed = await waitForPortClosed(BACKEND_PORT, procs.length ? 10000 : 1000);
  if (DEV) await waitForPortClosed(FRONTEND_PORT, procs.length ? 5000 : 500);
  return { stopped: procs.length, portOpen: !closed };
}

// Synchronous best-effort kill for process exit (no awaiting possible there).
function killAllSync() {
  killTree(backendProc, 'SIGTERM');
  killTree(frontendProc, 'SIGTERM');
  killTree(testProc, 'SIGTERM');
}

// ── Run tests ──────────────────────────────────────────────────────────────
function runTests() {
  return new Promise((resolve) => {
    if (testRunning) { resolve({ passed: false, reason: 'Test already running' }); return; }
    testRunning = true;
    testLines = [];
    broadcast('test-start', {});

    try {
      testProc = spawnTsx('../tests/run-acceptance.ts');
    } catch (e) {
      testRunning = false;
      log(e.message, 'error');
      broadcast('test-done', { passed: false, code: -1 });
      resolve({ passed: false, code: -1 });
      return;
    }

    testProc.stdout.on('data', d => {
      const lines = d.toString().split('\n').filter(Boolean);
      lines.forEach(line => {
        // Skip verbose JSON log lines from the runtime
        if (line.startsWith('{"ts":')) return;
        testLines.push(line);
        broadcast('test-line', { line });
      });
    });
    testProc.stderr.on('data', d => {
      const lines = d.toString().split('\n').filter(Boolean);
      lines.forEach(line => {
        if (line.includes('ExperimentalWarning')) return;
        if (line.startsWith('{"ts":')) return;
        testLines.push('⚠ ' + line);
        broadcast('test-line', { line: '⚠ ' + line });
      });
    });
    testProc.on('close', code => {
      testRunning = false;
      testProc = null;
      const passed = code === 0;
      broadcast('test-done', { passed, code });
      resolve({ passed, code });
    });
  });
}

// ── Reset runtime data ────────────────────────────────────────────────────
async function resetRuntime() {
  log('Stopping services for reset...');
  const { portOpen } = await stopAll();
  if (portOpen || (await isPortOpen(BACKEND_PORT))) {
    throw new Error(`port ${BACKEND_PORT} is still in use (a backend this launcher did not start?). `
      + 'The database was NOT deleted - stop that process first, then Reset again.');
  }

  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const p = DB_PATH + suffix;
    if (!existsSync(p)) continue;
    rmSync(p, { force: true });
  }
  log('Database cleared (' + DB_PATH + ')');

  if (existsSync(EXPORTS_DIR)) {
    try {
      rmSync(EXPORTS_DIR, { recursive: true });
      mkdirSync(EXPORTS_DIR, { recursive: true });
      log('Export artifacts cleared');
    } catch (e) { log('Could not clear exports: ' + e.message, 'warn'); }
  }

  await runSeed();
  log('Runtime data reset complete. Press Start to run Solomon again.', 'success');
  broadcastStatus();
}

// ── Open browser ───────────────────────────────────────────────────────────
function openBrowser(url) {
  if (NO_OPEN) return;
  const done = err => { if (err) log('Could not open a browser automatically - open ' + url + ' yourself.', 'warn'); };
  if (IS_WIN) exec(`start "" "${url}"`, { windowsHide: true }, done);
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], done);
}

// ── HTTP helpers ───────────────────────────────────────────────────────────
function sendJson(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', d => {
      body += d;
      if (body.length > limit) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

// Returns a refusal reason, or null when the request may proceed.
function refuseReason(req, method) {
  const host = String(req.headers.host ?? '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return 'foreign Host header';
  const origin = req.headers.origin;
  if (origin !== undefined && !ALLOWED_ORIGINS.has(String(origin).toLowerCase())) return 'cross-site request';
  if (method !== 'GET' && method !== 'HEAD') {
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'cross-site request';
  }
  if (method === 'POST' && !tokenMatches(req.headers[TOKEN_HEADER])) return 'missing or wrong launcher token';
  return null;
}

async function runExclusive(name, fn) {
  if (busy) { log(`${name} ignored: ${busy} is still in progress.`, 'warn'); return; }
  busy = name;
  broadcastStatus();
  try { await fn(); }
  finally { busy = null; broadcastStatus(); }
}

// ── HTTP request router ────────────────────────────────────────────────────
async function router(req, res) {
  const url = (req.url ?? '/').split('?')[0];
  const method = req.method;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const refusal = refuseReason(req, method);
  if (refusal) {
    if (method === 'POST') log(`Refused ${method} ${url}: ${refusal}.`, 'warn');
    sendJson(res, 403, { ok: false, error: refusal });
    return;
  }
  // No CORS: the dashboard is same-origin and never needs a preflight.
  if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  // SSE stream
  if (url === '/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection:      'keep-alive',
    });
    sseClients.push(res);
    // Send initial state
    checkAllStatus().then(s => {
      res.write(`event: status\ndata: ${JSON.stringify(s)}\n\n`);
      logLines.slice(-30).forEach(l => res.write(`event: log\ndata: ${JSON.stringify(l)}\n\n`));
    }).catch(() => {});
    req.on('close', () => sseClients = sseClients.filter(c => c !== res));
    return;
  }

  // Status
  if (url === '/status' && method === 'GET') {
    sendJson(res, 200, await checkAllStatus());
    return;
  }

  // Start
  if (url === '/start' && method === 'POST') {
    if (busy) { sendJson(res, 409, { ok: false, error: `${busy} in progress` }); return; }
    sendJson(res, 200, { ok: true });
    const gen = stopGeneration;
    runExclusive('start', async () => {
      try {
        log('═══ Starting Solomon ═══');
        await startBackend(gen);
        await startFrontend(gen);
        log('Waiting for services to become healthy...');
        await waitUntilHealthy(gen);
        log(`Solomon is ready. Operator console: http://localhost:${UI_PORT}`, 'success');
        // ── Drift check after startup ──────────────────────────────────────
        try {
          const syncData = await fetchSyncStatus();
          if (syncData?.syncStatus === 'OUT_OF_SYNC') {
            log(`⚠ BUILD OUT OF SYNC: running ${syncData.runningBuildId} · stamp ${syncData.diskBuildId}`, 'warn');
            log('  Click "Sync Now" to hot-reload identity without restart.', 'warn');
          } else if (syncData?.syncStatus === 'SYNCED') {
            log(`✓ Build in sync: ${syncData.runningBuildId}`, 'success');
          } else if (syncData?.syncStatus === 'NO_STAMP') {
            log('  No build stamp found — run npm run stamp:dev to enable sync tracking.', 'info');
          }
        } catch {}
      } catch (e) {
        if (e instanceof StartCancelled) {
          // Stop may have run before this start spawned anything; make sure nothing it spawned survives.
          if (backendProc || frontendProc) await stopAll();
          log('Start cancelled by Stop.');
        } else {
          log('Start failed: ' + e.message, 'error');
        }
      }
    });
    return;
  }

  // Stop
  if (url === '/stop' && method === 'POST') {
    if (busy && busy !== 'start') { sendJson(res, 409, { ok: false, error: `${busy} in progress` }); return; }
    const result = await stopAll();
    if (result.portOpen) {
      log(`Stopped what this launcher started, but port ${BACKEND_PORT} is still in use by another process.`, 'warn');
    } else {
      log('Services stopped.');
    }
    broadcastStatus();
    sendJson(res, 200, { ok: !result.portOpen, stopped: result.stopped, portOpen: result.portOpen });
    return;
  }

  // Shutdown - used by STOP-SOLOMON.bat: stop everything this launcher started, then exit.
  if (url === '/shutdown' && method === 'POST') {
    const result = await stopAll();
    log('Launcher shutting down.');
    sendJson(res, 200, { ok: !result.portOpen, stopped: result.stopped, portOpen: result.portOpen });
    setTimeout(() => process.exit(0), 200);
    return;
  }

  // Test
  if (url === '/test' && method === 'POST') {
    sendJson(res, 200, { ok: true });
    runTests().then(({ passed }) => {
      log(passed ? 'Self-test: ALL PASSED' : 'Self-test: FAILURES DETECTED', passed ? 'success' : 'error');
    });
    return;
  }

  // Launch app
  if (url === '/open' && method === 'POST') {
    openBrowser(`http://localhost:${UI_PORT}`);
    log(`Opened operator console at http://localhost:${UI_PORT}`);
    sendJson(res, 200, { ok: true });
    return;
  }

  // Reset - destructive: token (checked above) AND an explicit confirmation body.
  if (url === '/reset' && method === 'POST') {
    let confirmed = false;
    try {
      const body = JSON.parse(await readBody(req));
      confirmed = body?.confirm === 'RESET';
    } catch {}
    if (!confirmed) {
      sendJson(res, 400, { ok: false, error: 'Reset needs the JSON body {"confirm":"RESET"}.' });
      return;
    }
    if (busy || testRunning) { sendJson(res, 409, { ok: false, error: `${busy ?? 'self-test'} in progress` }); return; }
    sendJson(res, 200, { ok: true });
    runExclusive('reset', () => resetRuntime().catch(e => log('Reset failed: ' + e.message, 'error')));
    return;
  }

  // Build drift — compares source stamp vs running server identity
  if (url === '/drift' && method === 'GET') {
    const stampPath = join(__dirname, 'solomon-build.json');
    let sourceStamp = null;
    try { sourceStamp = JSON.parse(readFileSync(stampPath, 'utf8')); } catch {}

    const integrity = await httpGetJson('/api/health/integrity');
    const serverIdent = integrity?.data?.buildIdentity ?? null;

    const drifted = sourceStamp && serverIdent
      ? sourceStamp.buildId !== serverIdent.buildId
      : false;

    sendJson(res, 200, {
      ok: true,
      sourceStamp,
      serverIdent,
      drifted,
      message: drifted
        ? `Drift detected: source build ${sourceStamp?.buildId} ≠ running build ${serverIdent?.buildId}. Restart the server.`
        : sourceStamp === null
          ? 'No source stamp found — run npm run stamp:dev to create one.'
          : serverIdent === null
            ? 'Server not running or stamp not available.'
            : `In sync: both at build ${sourceStamp.buildId}`,
    });
    return;
  }

  // Sync now — hot-reload build identity on running server (no restart required)
  if (url === '/sync-now' && method === 'POST') {
    log('[sync] Reloading build identity on running server...');
    try {
      const result = await new Promise((resolve) => {
        const req2 = httpRequest({
          host: '127.0.0.1', port: BACKEND_PORT, path: '/api/sync/reload',
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '0' },
          timeout: 5000,
        }, r => {
          let body = '';
          r.on('data', d => body += d);
          r.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
        });
        req2.on('error', () => resolve(null));
        req2.on('timeout', () => { req2.destroy(); resolve(null); });
        req2.end();
      });

      if (result?.syncStatus === 'SYNCED') {
        log(`[sync] ✓ Identity reloaded — now SYNCED at build ${result.newBuildId}`, 'success');
      } else if (result?.syncStatus === 'OUT_OF_SYNC') {
        log(`[sync] ⚠ Reloaded but still OUT_OF_SYNC: ${result.message}`, 'warn');
      } else if (result === null) {
        log('[sync] Server not reachable — is the backend running?', 'warn');
      } else {
        log(`[sync] Reload result: ${result.message ?? JSON.stringify(result)}`, 'info');
      }

      broadcastStatus();
      sendJson(res, 200, { ok: true, result });
    } catch (err) {
      log('[sync] Reload request failed: ' + err.message, 'error');
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  // UI
  if ((url === '/' || url === '/index.html') && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
    res.end(UI_HTML);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
}


// ── Start launcher ─────────────────────────────────────────────────────────
const server = createServer((req, res) => {
  router(req, res).catch(err => {
    console.error('Router error:', err);
    if (!res.headersSent) { res.writeHead(500); res.end('Internal error'); }
  });
});

function probeExistingLauncher() {
  return new Promise(resolve => {
    const req = httpGet({ host: '127.0.0.1', port: PORT, path: '/status', timeout: 2000, headers: { Host: `localhost:${PORT}` } }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try { const j = JSON.parse(body); resolve(typeof j?.backend === 'string' && 'uiPort' in j); } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

server.on('error', async err => {
  if (err && err.code === 'EADDRINUSE') {
    if (await probeExistingLauncher()) {
      console.log(`\n  Solomon launcher already running at http://localhost:${PORT} - open that address (or close the other launcher window first).\n`);
      openBrowser(`http://localhost:${PORT}`);
      setTimeout(() => process.exit(0), 300);
      return;
    }
    console.error(`\n  Port ${PORT} is already used by another program, so the Solomon launcher cannot start.`);
    console.error(`  Close that program, or start the launcher on another port: SOLOMON_LAUNCHER_PORT=4100 node launcher.mjs\n`);
    process.exit(1);
  }
  console.error(`\n  The Solomon launcher could not start: ${err?.message ?? err}\n`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Solomon Runtime launcher`);
  console.log(`  Dashboard:        http://localhost:${PORT}`);
  console.log(`  Operator console: http://localhost:${UI_PORT}  (after Start${DEV ? ', Vite dev mode' : ''})\n`);
  // Auto-open browser
  setTimeout(() => openBrowser(`http://localhost:${PORT}`), 800);
});

// The backend runs in its own process group/session on POSIX (detached, so Stop can kill the whole tree),
// so it does NOT receive the terminal's hangup when the launcher window closes. Every signal that ends the
// launcher must therefore take the tree down itself; a signal death would otherwise skip the 'exit' hook.
process.on('exit', () => killAllSync());
for (const sig of IS_WIN ? ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
  process.on(sig, () => { killAllSync(); process.exit(0); });
}

// ── Embedded UI ────────────────────────────────────────────────────────────
const UI_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="solomon-launcher-token" content="${LAUNCH_TOKEN}">
<title>Solomon Launcher</title>
<style>
:root {
  --bg:#06060a; --bg1:#0c0c12; --bg2:#101018; --bg3:#14141e; --bg4:#1a1a26;
  --b1:#1e1e2c; --b2:#282838; --b3:#343448;
  --t0:#d8d8d0; --t1:#8a8a82; --t2:#545450;
  --gold:#c8a050; --gold2:#7a5e28; --gold3:rgba(200,160,80,.1);
  --green:#3a9050; --green2:rgba(58,144,80,.15);
  --red:#c62828;   --red2:rgba(148,64,64,.18);
  --amber:#d08030; --amber2:rgba(160,104,40,.15);
  --blue:#4070b0;  --blue2:rgba(64,112,176,.15);
  --mono:'Courier New',Consolas,monospace;
}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--t0);font-family:var(--mono);min-height:100vh;overflow-x:hidden}

.header{border-bottom:1px solid var(--b1);padding:18px 32px;display:flex;align-items:center;gap:16px}
.header-brand{font-size:.72rem;letter-spacing:.22em;color:var(--gold);text-transform:uppercase}
.header-title{font-size:.65rem;letter-spacing:.14em;color:var(--t2);text-transform:uppercase}
.header-dot{color:var(--b3)}

.layout{display:grid;grid-template-columns:1fr 380px;gap:0;height:calc(100vh - 57px)}
@media(max-width:900px){.layout{grid-template-columns:1fr}}

/* ── Left panel ── */
.left{padding:28px 32px;display:flex;flex-direction:column;gap:20px;overflow-y:auto}

/* Status row */
.status-row{display:flex;gap:10px;flex-wrap:wrap}
.status-badge{
  display:flex;align-items:center;gap:7px;
  padding:7px 14px;border:1px solid var(--b2);border-radius:2px;
  font-size:.62rem;letter-spacing:.1em;text-transform:uppercase;
}
.status-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}
.status-label{color:var(--t2)}
.status-val{font-weight:700}

.col-green{color:var(--green)}  .bg-green{background:var(--green2);border-color:rgba(58,144,80,.3)}
.col-red{color:var(--red)}      .bg-red{background:var(--red2);border-color:rgba(148,64,64,.3)}
.col-amber{color:var(--amber)}  .bg-amber{background:var(--amber2);border-color:rgba(160,104,40,.3)}
.col-blue{color:var(--blue)}    .bg-blue{background:var(--blue2);border-color:rgba(64,112,176,.3)}
.col-mute{color:var(--t2)}      .bg-mute{background:transparent;border-color:var(--b2)}

/* Env warning */
.env-warn{
  background:rgba(148,64,64,.12);border:1px solid rgba(148,64,64,.3);
  border-radius:2px;padding:10px 14px;font-size:.68rem;color:#e07070;line-height:1.7
}

/* Buttons */
.btn-row{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
@media(max-width:600px){.btn-row{grid-template-columns:1fr}}

.btn-main{
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;
  padding:28px 16px;border-radius:2px;cursor:pointer;border:none;
  font-family:var(--mono);letter-spacing:.12em;text-transform:uppercase;
  transition:opacity .15s,transform .1s;user-select:none;
}
.btn-main:active{transform:scale(.98)}
.btn-main:disabled{opacity:.35;cursor:not-allowed;transform:none}
.btn-icon{font-size:1.8rem;line-height:1}
.btn-label{font-size:.7rem;font-weight:700;letter-spacing:.16em}
.btn-sub{font-size:.6rem;letter-spacing:.08em;opacity:.65;text-align:center;line-height:1.4}

.btn-start{background:var(--gold);color:var(--bg)}
.btn-start:hover:not(:disabled){background:#d8b060}
.btn-test {background:var(--blue2);color:var(--blue);border:1px solid rgba(64,112,176,.4)}
.btn-test:hover:not(:disabled){background:rgba(64,112,176,.25)}
.btn-open {background:var(--bg1);color:var(--t0);border:1px solid var(--b1)}
.btn-open:hover:not(:disabled){background:var(--bg3)}

/* Reset */
.btn-reset{
  align-self:flex-start;padding:7px 18px;font-family:var(--mono);font-size:.62rem;
  letter-spacing:.12em;text-transform:uppercase;background:transparent;
  border:1px solid var(--b2);color:var(--t2);border-radius:2px;cursor:pointer;
  transition:border-color .15s,color .15s
}
.btn-reset:hover{border-color:var(--amber);color:var(--amber)}

/* Test results */
.test-panel{border:1px solid var(--b1);border-radius:2px;overflow:hidden}
.test-header{background:var(--bg2);padding:10px 16px;font-size:.62rem;letter-spacing:.14em;text-transform:uppercase;color:var(--t2);border-bottom:1px solid var(--b1)}
.test-lines{padding:10px 14px;font-size:.7rem;line-height:1.8;max-height:200px;overflow-y:auto;background:var(--bg1)}
.test-lines .pass{color:var(--green)}
.test-lines .fail{color:var(--red)}
.test-lines .warn{color:var(--amber)}
.test-lines .line{color:var(--t1)}

.verdict-box{
  margin:10px 0 0;padding:20px;text-align:center;border-radius:2px;
  font-size:1.4rem;letter-spacing:.18em;font-weight:700
}
.verdict-safe{background:var(--green2);color:var(--green);border:1px solid rgba(58,144,80,.4)}
.verdict-fail{background:var(--red2);color:var(--red);border:1px solid rgba(148,64,64,.4)}
.verdict-idle{background:transparent;color:var(--t2);border:1px solid var(--b2);font-size:.75rem;font-weight:400}

/* ── Right panel ── */
.right{border-left:1px solid var(--b1);display:flex;flex-direction:column}
.log-header{background:var(--bg2);padding:10px 16px;font-size:.6rem;letter-spacing:.14em;color:var(--t2);text-transform:uppercase;border-bottom:1px solid var(--b1);display:flex;justify-content:space-between;align-items:center}
.log-clear{background:none;border:none;color:var(--t2);font-family:var(--mono);font-size:.6rem;cursor:pointer;letter-spacing:.08em;text-transform:uppercase}
.log-clear:hover{color:var(--t0)}
.log-body{flex:1;overflow-y:auto;padding:10px 14px;font-size:.68rem;line-height:1.8;background:var(--bg1)}
.log-body .info{color:var(--t1)}
.log-body .success{color:var(--green)}
.log-body .warn{color:var(--amber)}
.log-body .error{color:var(--red)}
.log-ts{color:var(--t2);margin-right:8px;font-size:.6rem}
</style>
</head>
<body>

<div class="header">
  <span class="header-brand">Solomon</span>
  <span class="header-dot">·</span>
  <span class="header-title">Solomon Runtime</span>
  <span style="margin-left:12px;font-size:.58rem;letter-spacing:.14em;padding:2px 10px;background:rgba(58,144,80,.08);border:1px solid rgba(58,144,80,.25);color:var(--green);border-radius:1px" id="live-badge" style="display:none">LIVE</span>
  <span style="margin-left:auto;font-size:.6rem;color:var(--t2)" id="provider-tag"></span>
</div>

<div class="layout">
  <div class="left">

    <!-- Status -->
    <div class="status-row" id="status-row">
      <div class="status-badge bg-mute" id="s-backend">
        <span class="status-dot" style="background:var(--t2)"></span>
        <span class="status-label">Backend</span>
        <span class="status-val col-mute" id="sv-backend">–</span>
      </div>
      <div class="status-badge bg-mute" id="s-frontend">
        <span class="status-dot" style="background:var(--t2)"></span>
        <span class="status-label">Console</span>
        <span class="status-val col-mute" id="sv-frontend">–</span>
      </div>
      <div class="status-badge bg-mute" id="s-health">
        <span class="status-dot" style="background:var(--t2)"></span>
        <span class="status-label">Health</span>
        <span class="status-val col-mute" id="sv-health">–</span>
      </div>
      <div class="status-badge bg-mute" id="s-mode">
        <span class="status-dot" style="background:var(--t2)"></span>
        <span class="status-label">Mode</span>
        <span class="status-val col-mute" id="sv-mode">–</span>
      </div>
      <div class="status-badge bg-mute" id="s-sync">
        <span class="status-dot" style="background:var(--t2)"></span>
        <span class="status-label">Build</span>
        <span class="status-val col-mute" id="sv-sync">–</span>
      </div>
    </div>

    <!-- Sync warning (shown when OUT OF SYNC) -->
    <div class="env-warn" id="sync-warn" style="display:none;background:rgba(160,104,40,.12);border-color:rgba(160,104,40,.3);color:#d09050"></div>

    <!-- Env warnings -->
    <div class="env-warn" id="env-warn" style="display:none"></div>

    <!-- Buttons -->
    <div class="btn-row">
      <button class="btn-main btn-start" id="btn-start" onclick="doStart()">
        <span class="btn-icon">▶</span>
        <span class="btn-label">Start Solomon</span>
        <span class="btn-sub">Starts the backend (serves the console)<br>waits until healthy</span>
      </button>
      <button class="btn-main btn-test" id="btn-test" onclick="doTest()">
        <span class="btn-icon">◈</span>
        <span class="btn-label">Run Self-Test</span>
        <span class="btn-sub">Synthetic data only<br>no external or buyer data</span>
      </button>
      <button class="btn-main btn-open" id="btn-open" onclick="doOpen()">
        <span class="btn-icon">⬡</span>
        <span class="btn-label">Open App</span>
        <span class="btn-sub">Opens operator console<br>in your browser</span>
      </button>
    </div>

    <!-- Test panel -->
    <div class="test-panel" id="test-panel" style="display:none">
      <div class="test-header">
        Self-Test Results
        <span id="test-summary" style="float:right;color:var(--t1)"></span>
      </div>
      <div class="test-lines" id="test-lines"></div>
      <div class="verdict-box verdict-idle" id="verdict-box">AWAITING TEST RUN</div>
    </div>

    <!-- Reset + Sync row -->
    <div style="display:flex;align-items:center;gap:12px;margin-top:4px;flex-wrap:wrap">
      <button class="btn-reset" id="btn-reset" onclick="doReset()">⟳ Reset Runtime</button>
      <button class="btn-reset" id="btn-sync-now" onclick="doSyncNow()" style="display:none;border-color:rgba(160,104,40,.4);color:var(--amber)" title="Hot-reload build identity from stamp file — no restart required">↺ Sync Now</button>
      <span style="font-size:.62rem;color:var(--t2)" id="reset-hint">Clears database and reseeds initial runtime data</span>
    </div>

  </div>

  <!-- Log panel -->
  <div class="right">
    <div class="log-header">
      Activity Log
      <button class="log-clear" onclick="clearLog()">clear</button>
    </div>
    <div class="log-body" id="log-body"></div>
  </div>
</div>

<script>
const TOKEN = document.querySelector('meta[name="solomon-launcher-token"]').content;
function post(path, body) {
  const headers = { 'X-Solomon-Launcher-Token': TOKEN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(path, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function applyStatus(status) {
  applyBadge('backend',  status.backend,  ['RUNNING'], ['STOPPED']);
  applyBadge('frontend', status.frontend, ['RUNNING', 'SERVED_BY_BACKEND'], ['STOPPED']);
  applyBadge('health',   status.backend === 'RUNNING' ? status.health : null, ['OK'], ['UNREACHABLE']);
  applyBadge('mode',     status.mode, ['LOCAL', 'PRODUCTION'], []);
  const fv = document.getElementById('sv-frontend');
  if (status.frontend === 'SERVED_BY_BACKEND') fv.textContent = 'SERVED BY BACKEND (:' + status.uiPort + ')';

  // Sync badge
  const syncBadge  = document.getElementById('s-sync');
  const syncVal    = document.getElementById('sv-sync');
  const syncWarn   = document.getElementById('sync-warn');
  const syncBtn    = document.getElementById('btn-sync-now');
  const ss = status.syncStatus;
  if (ss === 'SYNCED') {
    syncVal.textContent = status.runningBuildId ? status.runningBuildId.slice(0,7) : 'SYNCED';
    syncBadge.className = 'status-badge bg-green';
    syncVal.className   = 'status-val col-green';
    syncBadge.querySelector('.status-dot').style.background = 'var(--green)';
    syncBadge.querySelector('.status-dot').style.boxShadow = '0 0 5px var(--green)';
    syncWarn.style.display = 'none';
    syncBtn.style.display  = 'none';
  } else if (ss === 'OUT_OF_SYNC') {
    syncVal.textContent = 'OUT OF SYNC';
    syncBadge.className = 'status-badge bg-amber';
    syncVal.className   = 'status-val col-amber';
    syncBadge.querySelector('.status-dot').style.background = 'var(--amber)';
    syncBadge.querySelector('.status-dot').style.boxShadow = '0 0 5px var(--amber)';
    syncWarn.style.display = '';
    syncWarn.innerHTML = \`⚠ Build out of sync — running <strong>\${status.runningBuildId}</strong> · stamp <strong>\${status.diskBuildId}</strong>. Click Sync Now to hot-reload identity.\`;
    syncBtn.style.display = '';
  } else if (ss === 'NO_STAMP') {
    syncVal.textContent = 'NO STAMP';
    syncBadge.className = 'status-badge bg-mute';
    syncVal.className   = 'status-val col-mute';
    syncBadge.querySelector('.status-dot').style.background = 'var(--t2)';
    syncBadge.querySelector('.status-dot').style.boxShadow = '';
    syncWarn.style.display = 'none';
    syncBtn.style.display  = 'none';
  } else {
    // null / unknown (server not running yet)
    syncVal.textContent = '–';
    syncBadge.className = 'status-badge bg-mute';
    syncVal.className   = 'status-val col-mute';
    syncBadge.querySelector('.status-dot').style.background = 'var(--t2)';
    syncBadge.querySelector('.status-dot').style.boxShadow = '';
    syncWarn.style.display = 'none';
    syncBtn.style.display  = 'none';
  }

  // Env warnings
  const warnEl = document.getElementById('env-warn');
  if (status.missingEnv && status.missingEnv.length > 0) {
    warnEl.style.display = '';
    warnEl.innerHTML = '⚠ ' + status.missingEnv.join('<br>⚠ ');
  } else {
    warnEl.style.display = 'none';
  }

  // Provider tag
  const tag = document.getElementById('provider-tag');
  if (status.provider) tag.textContent = 'PROVIDER: ' + status.provider.toUpperCase();

  // Button states
  const running = status.ready === true;
  document.getElementById('btn-open').disabled  = !running;
  document.getElementById('btn-test').disabled  = !running;
}

function applyBadge(key, value, greenVals, redVals) {
  const badge = document.getElementById('s-' + key);
  const val   = document.getElementById('sv-' + key);
  val.textContent = value || '–';
  badge.className = 'status-badge';
  val.className   = 'status-val';
  const dot = badge.querySelector('.status-dot');
  if (greenVals.includes(value)) {
    badge.classList.add('bg-green'); val.classList.add('col-green');
    dot.style.background = 'var(--green)';
    dot.style.boxShadow  = '0 0 5px var(--green)';
  } else if (redVals.includes(value)) {
    badge.classList.add('bg-red'); val.classList.add('col-red');
    dot.style.background = 'var(--red)'; dot.style.boxShadow = '';
  } else {
    badge.classList.add('bg-mute'); val.classList.add('col-mute');
    dot.style.background = 'var(--t2)'; dot.style.boxShadow = '';
  }
}

function addLog(entry) {
  const el = document.getElementById('log-body');
  const div = document.createElement('div');
  div.className = entry.level || 'info';
  div.innerHTML = \`<span class="log-ts">\${entry.ts}</span>\${escHtml(entry.msg)}\`;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function clearLog() {
  document.getElementById('log-body').innerHTML = '';
}

function addTestLine(line) {
  const el = document.getElementById('test-lines');
  const div = document.createElement('div');
  const trimmed = line.trim();
  if (trimmed.startsWith('✓')) div.className = 'pass';
  else if (trimmed.startsWith('✗') || /\bfailed\b/i.test(trimmed) && !/\b0 failed\b/i.test(trimmed)) div.className = 'fail';
  else if (trimmed.startsWith('⚠')) div.className = 'warn';
  else div.className = 'line';
  div.textContent = trimmed;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// SSE
const es = new EventSource('/events');
es.addEventListener('status', e => applyStatus(JSON.parse(e.data)));
es.addEventListener('log',    e => addLog(JSON.parse(e.data)));
es.addEventListener('test-start', () => {
  document.getElementById('test-panel').style.display = '';
  document.getElementById('test-lines').innerHTML = '';
  document.getElementById('verdict-box').className = 'verdict-box verdict-idle';
  document.getElementById('verdict-box').textContent = 'RUNNING...';
  document.getElementById('test-summary').textContent = '';
  document.getElementById('btn-test').disabled = true;
});
es.addEventListener('test-line', e => addTestLine(JSON.parse(e.data).line));
es.addEventListener('test-done', e => {
  const { passed } = JSON.parse(e.data);
  const vbox = document.getElementById('verdict-box');
  vbox.className = 'verdict-box ' + (passed ? 'verdict-safe' : 'verdict-fail');
  vbox.textContent = passed ? '✓ MEETING SAFE' : '✗ NOT READY';
  document.getElementById('btn-test').disabled = false;

  // Count passes/fails from test lines
  const lines = document.querySelectorAll('#test-lines .pass, #test-lines .fail');
  let p = 0, f = 0;
  lines.forEach(l => l.classList.contains('pass') ? p++ : f++);
  document.getElementById('test-summary').textContent = p + ' passed · ' + f + ' failed';
});

// Actions
async function doStart() {
  const btn = document.getElementById('btn-start');
  btn.disabled = true;
  btn.querySelector('.btn-label').textContent = 'Starting...';
  try { await post('/start'); } catch{}
  await new Promise(r => setTimeout(r, 3000));
  btn.disabled = false;
  btn.querySelector('.btn-label').textContent = 'Start Solomon';
}

async function doTest() {
  try { await post('/test'); } catch{}
}

async function doOpen() {
  try { await post('/open'); } catch{}
}

async function doReset() {
  if (!confirm('Reset runtime data?\\n\\nThis will:\\n• Stop services\\n• Clear the database\\n• Reseed initial runtime data')) return;
  const btn = document.getElementById('btn-reset');
  btn.disabled = true;
  btn.textContent = '⟳ Resetting...';
  try {
    const r = await post('/reset', { confirm: 'RESET' });
    if (!r.ok) { const j = await r.json().catch(() => ({})); alert('Reset not started: ' + (j.error || r.status)); }
  } catch{}
  setTimeout(() => { btn.disabled=false; btn.textContent='⟳ Reset Runtime'; }, 5000);
}

async function doSyncNow() {
  const btn = document.getElementById('btn-sync-now');
  btn.disabled = true;
  btn.textContent = '↺ Syncing...';
  try {
    const r    = await post('/sync-now');
    const data = await r.json();
    const result = data.result;
    if (result?.syncStatus === 'SYNCED') {
      // Status badge will update via SSE broadcastStatus from server
    } else if (!result) {
      console.warn('[sync] No result from server');
    }
  } catch(e) {
    console.error('[sync] Sync Now request failed:', e);
  } finally {
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = '↺ Sync Now';
    }, 2000);
  }
}

// Poll status every 5s as fallback
setInterval(() => fetch('/status').then(r=>r.json()).then(applyStatus).catch(()=>{}), 5000);
</script>

</body>
</html>
`;
