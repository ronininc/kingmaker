#!/usr/bin/env tsx
/**
 * LAUNCHER-CONTROL — launcher.mjs (the START-SOLOMON.bat route) reaches ready in PROD mode, its control API
 * refuses cross-site / unauthenticated requests, Stop and Reset really stop the backend tree, and the
 * Windows scripts carry the safe patterns.
 *
 *   LC-01  Node version gate: a Node < 22.13 refuses with 'Node.js 22.13 or newer' before binding or spawning
 *   LC-02  GET / serves the dashboard with a per-launch token; no response carries Access-Control-Allow-Origin
 *   LC-03  POST without token -> 403; foreign Origin (text/plain, the no-cors shape) -> 403; foreign Host
 *          (DNS rebinding) -> 403; nothing is started by a refused request
 *   LC-04  POST /start (token) -> /status ready:true within 90 s in PROD mode, frontend SERVED_BY_BACKEND,
 *          dev:false, uiPort = backend port
 *   LC-05  a second launcher on the same port prints 'already running' and exits 0 without a stack trace
 *   LC-06  cross-site /reset and a token /reset without {"confirm":"RESET"} leave the DB byte-identical
 *   LC-07  POST /stop -> backend port closed within 10 s and the backend's grandchild (the real server under
 *          the tsx wrapper) is gone - no orphan
 *   LC-08  POST /reset (token + confirm) -> DB, -wal and -shm removed only after the port closed; re-seed OK
 *   LC-09  static: every .bat is ASCII, has no `color 00`, no substring `findstr /R ":3001 "` port kill,
 *          enforces Node >= 22.13, treats seed failures as errors; Setup copies server\.env.example;
 *          .gitattributes pins install.sh=lf and *.bat/*.ps1=crlf
 *
 * Hermetic: a temp root (path with a space) holds a copy of launcher.mjs plus a stub server tree whose
 * server/node_modules/tsx/dist/cli.mjs mimics the real wrapper (it spawns the actual HTTP server as a child
 * and does NOT forward signals - exactly the shape that orphaned the backend before). Ports are free
 * ephemeral ports, never 3001/4000.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const IS_WIN = process.platform === 'win32';

let passed = 0;
let failed = 0;
const failures: string[] = [];
async function check(id: string, name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${id} ${name}`);
  } catch (e) {
    failed++;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${id}: ${msg}`);
    console.log(`  ✗ ${id} ${name}\n      ${msg.split('\n').join('\n      ')}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

type Resp = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
function http(port: number, method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { Host: `localhost:${port}`, ...(opts.headers ?? {}) }, timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`timeout ${method} ${path}`)); });
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms: number, step = 500): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = await fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

// ── Fixture ───────────────────────────────────────────────────────────────
const base = mkdtempSync(join(tmpdir(), 'launcher-control-'));
const root = join(base, 'My Projects', 'TSS');
const serverDir = join(root, 'server');
const dataDir = join(serverDir, 'data');
const dbPath = join(dataDir, 'sqlite', 'solomon.db');
const childPidFile = join(base, 'backend-child.pid');
mkdirSync(join(serverDir, 'node_modules', 'tsx', 'dist'), { recursive: true });
mkdirSync(join(serverDir, 'src'), { recursive: true });
mkdirSync(join(serverDir, 'scripts'), { recursive: true });
mkdirSync(join(root, 'app', 'dist'), { recursive: true });
mkdirSync(join(root, 'tests'), { recursive: true });
cpSync(join(REPO, 'launcher.mjs'), join(root, 'launcher.mjs'));
writeFileSync(join(root, 'app', 'dist', 'index.html'), '<!doctype html><title>console</title>');
writeFileSync(join(serverDir, 'src', 'index.ts'), '// stub entry (the fixture cli.mjs runs stub-server.mjs)\n');
writeFileSync(join(serverDir, 'scripts', 'seed.ts'), '// stub seed\n');
writeFileSync(join(serverDir, '.env'), 'SOLOMON_PROVIDER=local\n');

// The "real" server: health liveness payload like server/src/routes/health.ts, console at /.
writeFileSync(join(serverDir, 'stub-server.mjs'), `
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const db = process.env.STUB_DB_PATH;
mkdirSync(dirname(db), { recursive: true });
writeFileSync(db, 'live-db');
writeFileSync(db + '-wal', 'wal');
writeFileSync(db + '-shm', 'shm');
writeFileSync(process.env.STUB_CHILD_PID_FILE, String(process.pid));
createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: { mode: 'LOCAL', runtimeSurface: 'operator', runtimeEdition: 'PAID_CORE', lastChecked: new Date().toISOString(), statusSummaryPlain: 'Solomon runtime is accepting work.' }, validator: 'liveness' }));
    return;
  }
  if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html>console'); return; }
  res.writeHead(401); res.end('{}');
}).listen(Number(process.env.PORT), '127.0.0.1');
`);

// Stub of server/node_modules/tsx/dist/cli.mjs: spawns the real work as a CHILD and does not forward signals.
writeFileSync(join(serverDir, 'node_modules', 'tsx', 'dist', 'cli.mjs'), `
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createConnection } from 'node:net';
const script = process.argv[2];
const env = { ...process.env, STUB_DB_PATH: ${JSON.stringify(dbPath)}, STUB_CHILD_PID_FILE: ${JSON.stringify(childPidFile)} };
if (!process.execArgv.includes('--experimental-sqlite') && !String(process.env.NODE_OPTIONS).includes('--experimental-sqlite')) {
  console.error('stub: --experimental-sqlite missing'); process.exit(3);
}
if (script === 'src/index.ts') {
  spawn(process.execPath, [join(process.cwd(), 'stub-server.mjs')], { env, stdio: 'inherit' });
  setInterval(() => {}, 1 << 30);
} else if (script === 'scripts/seed.ts') {
  // Like the real seed: it cannot work on a database a live server still holds.
  const port = Number(${JSON.stringify('PORT_PLACEHOLDER')});
  const s = createConnection({ host: '127.0.0.1', port });
  s.on('connect', () => { s.destroy(); console.error('Error: disk I/O error (database in use by a live server)'); process.exit(1); });
  s.on('error', () => {
    const db = ${JSON.stringify(dbPath)};
    if (existsSync(db) || existsSync(db + '-wal') || existsSync(db + '-shm')) { console.error('seed: old database files still present'); process.exit(1); }
    mkdirSync(dirname(db), { recursive: true });
    writeFileSync(db, 'seeded-db');
    console.log('seed complete');
    process.exit(0);
  });
} else {
  console.log('✓ stub acceptance'); process.exit(0);
}
`);

let launcherPort = 0;
let backendPort = 0;
const procs: ChildProcess[] = [];

function launcherEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SOLOMON_RUNTIME_ROOT;
  delete env.SOLOMON_DEV;
  delete env.NODE_OPTIONS;
  return {
    ...env,
    SOLOMON_LAUNCHER_PORT: String(launcherPort),
    SOLOMON_LAUNCHER_BACKEND_PORT: String(backendPort),
    SOLOMON_DATA_DIR: dataDir,
    SOLOMON_LAUNCHER_NO_OPEN: '1',
    ...extra,
  };
}

function runLauncherSync(args: string[], extraEnv: Record<string, string> = {}, timeout = 20000) {
  return spawnSync(process.execPath, [...args], { cwd: root, env: launcherEnv(extraEnv), encoding: 'utf8', timeout });
}

async function main(): Promise<void> {
  launcherPort = await freePort();
  backendPort = await freePort();
  while (backendPort === launcherPort) backendPort = await freePort();
  const cliPath = join(serverDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  writeFileSync(cliPath, readFileSync(cliPath, 'utf8').replace('"PORT_PLACEHOLDER"', String(backendPort)));

  console.log(`LAUNCHER-CONTROL fixture: ${root} (launcher :${launcherPort}, backend :${backendPort})`);

  await check('LC-01', 'Node < 22.13 is refused before anything is bound or spawned', () => {
    const preload = join(base, 'old-node.mjs');
    writeFileSync(preload, "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '22.12.0' } });\n");
    const r = runLauncherSync(['--import', pathToFileURL(preload).href, 'launcher.mjs']);
    assert.equal(r.status, 1, `exit ${r.status}; stderr=${r.stderr}`);
    assert.match(r.stderr, /Node\.js 22\.13 or newer/);
    assert.doesNotMatch(r.stdout, /Dashboard/);
    assert.equal(existsSync(childPidFile), false, 'nothing may be spawned');
  });

  const launcher = spawn(process.execPath, ['launcher.mjs'], { cwd: root, env: launcherEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(launcher);
  let launcherOut = '';
  launcher.stdout?.on('data', (d) => { launcherOut += d; });
  launcher.stderr?.on('data', (d) => { launcherOut += d; });
  const up = await until(() => portOpen(launcherPort), 20000, 200);
  if (!up) throw new Error(`launcher did not listen on :${launcherPort}\n${launcherOut}`);

  let token = '';
  const allResponses: Resp[] = [];
  const rec = async (p: Promise<Resp>) => { const r = await p; allResponses.push(r); return r; };

  await check('LC-02', 'dashboard carries a per-launch token and no wildcard CORS', async () => {
    const r = await rec(http(launcherPort, 'GET', '/'));
    assert.equal(r.status, 200);
    const m = r.body.match(/name="solomon-launcher-token" content="([0-9a-f]{48})"/);
    assert.ok(m, 'token meta tag missing');
    token = m![1];
    assert.equal(r.headers['access-control-allow-origin'], undefined);
    const s = await rec(http(launcherPort, 'GET', '/status'));
    const st = JSON.parse(s.body);
    assert.equal(st.dev, false);
    assert.equal(st.uiPort, backendPort);
    assert.equal(st.ready, false);
  });

  await check('LC-03', 'unauthenticated / cross-site / rebinding requests are refused (403)', async () => {
    const noTok = await rec(http(launcherPort, 'POST', '/start'));
    assert.equal(noTok.status, 403, 'POST without token');
    const evil = await rec(http(launcherPort, 'POST', '/start', { headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain', 'X-Solomon-Launcher-Token': token }, body: 'x' }));
    assert.equal(evil.status, 403, 'foreign Origin');
    const nullOrigin = await rec(http(launcherPort, 'POST', '/start', { headers: { Origin: 'null', 'X-Solomon-Launcher-Token': token } }));
    assert.equal(nullOrigin.status, 403, 'Origin: null');
    const rebind = await rec(http(launcherPort, 'GET', '/', { headers: { Host: `evil.example:${launcherPort}` } }));
    assert.equal(rebind.status, 403, 'foreign Host');
    assert.doesNotMatch(rebind.body, /solomon-launcher-token/);
    const pre = await rec(http(launcherPort, 'OPTIONS', '/reset', { headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } }));
    assert.equal(pre.status, 403, 'foreign preflight');
    const wrongTok = await rec(http(launcherPort, 'POST', '/stop', { headers: { 'X-Solomon-Launcher-Token': 'f'.repeat(48) } }));
    assert.equal(wrongTok.status, 403, 'wrong token');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await portOpen(backendPort), false, 'a refused request must not start the backend');
  });

  const auth = { 'X-Solomon-Launcher-Token': '' };
  await check('LC-04', 'POST /start reaches ready in PROD mode within 90 s (frontend SERVED_BY_BACKEND)', async () => {
    auth['X-Solomon-Launcher-Token'] = token;
    const r = await rec(http(launcherPort, 'POST', '/start', { headers: { ...auth, Origin: `http://localhost:${launcherPort}` } }));
    assert.equal(r.status, 200);
    const st = await until(async () => {
      const s = JSON.parse((await rec(http(launcherPort, 'GET', '/status'))).body);
      return s.ready === true ? s : null;
    }, 90000, 1000);
    assert.ok(st, `not ready within 90 s\n${launcherOut.slice(-2000)}`);
    assert.equal(st.backend, 'RUNNING');
    assert.equal(st.frontend, 'SERVED_BY_BACKEND');
    assert.equal(st.health, 'OK');
    assert.equal(st.launcherOwnsBackend, true);
    assert.ok(existsSync(dbPath));
  });

  await check('LC-05', 'a second launcher says "already running" and exits cleanly', () => {
    const r = runLauncherSync(['launcher.mjs']);
    assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /already running at http:\/\/localhost:\d+/);
    assert.doesNotMatch(r.stdout + r.stderr, /EADDRINUSE|at Server\.|throw er/);
  });

  await check('LC-06', 'cross-site and unconfirmed /reset leave the database intact', async () => {
    const before = sha(dbPath);
    const evil = await rec(http(launcherPort, 'POST', '/reset', { headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain' }, body: '{"confirm":"RESET"}' }));
    assert.equal(evil.status, 403);
    const unconfirmed = await rec(http(launcherPort, 'POST', '/reset', { headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' }));
    assert.equal(unconfirmed.status, 400);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(sha(dbPath), before, 'DB changed');
    assert.equal(await portOpen(backendPort), true, 'backend must still be running');
  });

  await check('LC-07', 'POST /stop closes the backend port within 10 s and leaves no orphan', async () => {
    const childPid = Number(readFileSync(childPidFile, 'utf8'));
    assert.ok(pidAlive(childPid), 'stub server child should be alive before stop');
    const t0 = Date.now();
    const r = await rec(http(launcherPort, 'POST', '/stop', { headers: auth }));
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).portOpen, false);
    assert.ok(Date.now() - t0 < 10000, `stop took ${Date.now() - t0} ms`);
    assert.equal(await portOpen(backendPort), false, 'backend still answering after stop');
    const gone = await until(async () => !pidAlive(childPid), 5000, 200);
    assert.ok(gone, `backend child ${childPid} survived Stop (orphaned)`);
    const st = JSON.parse((await rec(http(launcherPort, 'GET', '/status'))).body);
    assert.equal(st.backend, 'STOPPED');
  });

  await check('LC-08', 'Reset stops first, removes DB + -wal/-shm after the port closed, re-seeds', async () => {
    await rec(http(launcherPort, 'POST', '/start', { headers: auth }));
    const ready = await until(async () => {
      const st = JSON.parse((await rec(http(launcherPort, 'GET', '/status'))).body);
      return st.ready === true && st.busy === null;
    }, 90000, 500);
    assert.ok(ready, 'restart not ready');
    assert.ok(existsSync(dbPath + '-wal') && existsSync(dbPath + '-shm'));
    const childPid = Number(readFileSync(childPidFile, 'utf8'));
    const r = await rec(http(launcherPort, 'POST', '/reset', { headers: { ...auth, 'Content-Type': 'application/json' }, body: '{"confirm":"RESET"}' }));
    assert.equal(r.status, 200, r.body);
    const done = await until(async () => /Runtime data reset complete|Reset failed/.test(await sseLog()) ? true : null, 60000, 500);
    const logText = await sseLog();
    assert.ok(done, 'reset did not finish');
    assert.doesNotMatch(logText, /Reset failed/, logText.slice(-1500));
    assert.equal(readFileSync(dbPath, 'utf8'), 'seeded-db');
    assert.equal(existsSync(dbPath + '-wal'), false);
    assert.equal(existsSync(dbPath + '-shm'), false);
    assert.ok(await until(async () => !pidAlive(childPid), 5000, 200), 'old backend child still alive after reset');
    assert.equal(await portOpen(backendPort), false);
  });

  async function sseLog(): Promise<string> {
    return new Promise((resolve) => {
      let buf = '';
      const req = request({ host: '127.0.0.1', port: launcherPort, path: '/events', headers: { Host: `localhost:${launcherPort}` } }, (res) => {
        res.on('data', (d) => { buf += d; });
      });
      req.on('error', () => resolve(buf));
      req.end();
      setTimeout(() => { req.destroy(); resolve(buf); }, 700);
    });
  }

  await check('LC-02b', 'no response ever carried Access-Control-Allow-Origin', () => {
    const bad = allResponses.filter((r) => r.headers['access-control-allow-origin'] !== undefined);
    assert.equal(bad.length, 0);
    assert.ok(allResponses.length > 10);
  });

  await check('LC-12', 'STOP-SOLOMON.bat finds the token the way it is served, and POST /shutdown stops + exits', async () => {
    const stopBat = readFileSync(join(REPO, 'STOP-SOLOMON.bat'), 'utf8');
    const m = stopBat.match(/-match '([^']+)'/);
    assert.ok(m, 'token regex not found in STOP-SOLOMON.bat');
    const page = await rec(http(launcherPort, 'GET', '/'));
    const tm = page.body.match(new RegExp(m![1]));
    assert.ok(tm && tm[1] === token, 'STOP-SOLOMON.bat regex does not extract the served token');
    await rec(http(launcherPort, 'POST', '/start', { headers: auth }));
    const ready = await until(async () => {
      const st = JSON.parse((await rec(http(launcherPort, 'GET', '/status'))).body);
      return st.ready === true && st.busy === null;
    }, 90000, 500);
    assert.ok(ready, 'restart before shutdown not ready');
    const childPid = Number(readFileSync(childPidFile, 'utf8'));
    const refused = await rec(http(launcherPort, 'POST', '/shutdown'));
    assert.equal(refused.status, 403, 'shutdown without token');
    const r = await rec(http(launcherPort, 'POST', '/shutdown', { headers: auth }));
    assert.equal(r.status, 200);
    const exited = await until(async () => launcher.exitCode !== null, 5000, 100);
    assert.ok(exited, 'launcher did not exit after /shutdown');
    assert.equal(launcher.exitCode, 0);
    assert.equal(await portOpen(backendPort), false);
    assert.equal(await portOpen(launcherPort), false);
    assert.ok(await until(async () => !pidAlive(childPid), 5000, 200), 'backend child survived /shutdown');
  });
  if (launcher.exitCode === null) {
    launcher.kill('SIGTERM');
    await until(async () => launcher.exitCode !== null || launcher.signalCode !== null, 5000, 100);
  }

  // ── A second launcher instance for the race / signal checks ─────────────
  async function startLauncherB(): Promise<{ proc: ChildProcess; port: number; token: string; out: () => string }> {
    const port = await freePort();
    // Own process group, so the signals below reach this launcher only (not the test runner).
    const proc = spawn(process.execPath, ['launcher.mjs'], {
      cwd: root, env: launcherEnv({ SOLOMON_LAUNCHER_PORT: String(port) }), stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WIN,
    });
    procs.push(proc);
    let out = '';
    proc.stdout?.on('data', (d) => { out += d; });
    proc.stderr?.on('data', (d) => { out += d; });
    if (!(await until(() => portOpen(port), 20000, 200))) throw new Error(`launcher B did not listen on :${port}\n${out}`);
    const page = await http(port, 'GET', '/');
    const m = page.body.match(/name="solomon-launcher-token" content="([0-9a-f]{48})"/);
    if (!m) throw new Error('launcher B token missing');
    return { proc, port, token: m[1], out: () => out };
  }
  async function statusOf(port: number) { return JSON.parse((await http(port, 'GET', '/status')).body); }

  await check('LC-13', 'Stop pressed while Start is still starting cancels the start (no backend comes up afterwards)', async () => {
    const b = await startLauncherB();
    const h = { 'X-Solomon-Launcher-Token': b.token };
    try {
      for (let trial = 1; trial <= 8; trial++) {
        const s = await http(b.port, 'POST', '/start', { headers: h });
        assert.equal(s.status, 200, `trial ${trial}: /start ${s.status} ${s.body}`);
        // /start was acknowledged (the start job is running) - Stop now, as fast as a click can.
        const stop = await http(b.port, 'POST', '/stop', { headers: h });
        assert.equal(stop.status, 200, `trial ${trial}: /stop ${stop.status} ${stop.body}`);
        const idle = await until(async () => (await statusOf(b.port)).busy === null, 20000, 200);
        assert.ok(idle, `trial ${trial}: start job never finished`);
        await new Promise((r) => setTimeout(r, 1500));
        const st = await statusOf(b.port);
        assert.equal(await portOpen(backendPort), false,
          `trial ${trial}: /stop answered ${stop.body} but the backend came up afterwards (backend=${st.backend}, ready=${st.ready})\n${b.out().slice(-1500)}`);
        assert.equal(st.backend, 'STOPPED', `trial ${trial}`);
        assert.equal(st.launcherOwnsBackend, false, `trial ${trial}`);
      }
    } finally {
      await http(b.port, 'POST', '/shutdown', { headers: h }).catch(() => null);
      await until(async () => b.proc.exitCode !== null || b.proc.signalCode !== null, 8000, 100);
    }
  });

  for (const sig of ['SIGHUP', 'SIGQUIT'] as const) {
    await check(sig === 'SIGHUP' ? 'LC-14' : 'LC-14b', `closing the terminal (${sig} to the launcher) stops the detached backend tree - no orphan`, async () => {
      if (IS_WIN) { console.log(`      SKIP: ${sig} does not exist on Windows (taskkill /T covers the tree there)`); return; }
      const b = await startLauncherB();
      const h = { 'X-Solomon-Launcher-Token': b.token };
      await http(b.port, 'POST', '/start', { headers: h });
      const ready = await until(async () => { const st = await statusOf(b.port); return st.ready === true && st.busy === null; }, 90000, 500);
      assert.ok(ready, `launcher B not ready\n${b.out().slice(-1500)}`);
      const childPid = Number(readFileSync(childPidFile, 'utf8'));
      assert.ok(pidAlive(childPid));
      process.kill(b.proc.pid!, sig);
      const exited = await until(async () => b.proc.exitCode !== null || b.proc.signalCode !== null, 8000, 100);
      assert.ok(exited, `launcher did not exit on ${sig}`);
      const gone = await until(async () => !pidAlive(childPid), 8000, 200);
      assert.ok(gone, `backend child ${childPid} survived the launcher's ${sig} (orphaned, port open=${await portOpen(backendPort)})`);
      assert.equal(await portOpen(backendPort), false, 'backend port still open after the launcher died');
    });
  }

  await check('LC-15', 'Reset deletes the database the backend uses (relative SOLOMON_RUNTIME_ROOT + SOLOMON_DATA_DIR from server/.env)', async () => {
    // The backend resolves a relative SOLOMON_RUNTIME_ROOT against ITS cwd (server/) and reads SOLOMON_DATA_DIR
    // from server/.env; the launcher runs from the repo root and must still land on the same file.
    const envPath = join(serverDir, '.env');
    const envBefore = readFileSync(envPath, 'utf8');
    const real = join(serverDir, 'rt', 'alt-data', 'sqlite', 'solomon.db');
    const decoyCwd = join(root, 'rt', 'alt-data', 'sqlite', 'solomon.db');       // resolved against the launcher's cwd
    const decoyNoEnvFile = join(serverDir, 'rt', 'data', 'sqlite', 'solomon.db'); // server/.env ignored
    for (const f of [real, decoyCwd, decoyNoEnvFile]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, 'db'); }
    writeFileSync(real + '-wal', 'wal');
    for (const sfx of ['', '-wal', '-shm']) rmSync(dbPath + sfx, { force: true }); // the stub seed re-creates dbPath
    writeFileSync(envPath, `${envBefore}# comment\nSOLOMON_DATA_DIR="alt-data"  \n`);
    const port = await freePort();
    const env = launcherEnv({ SOLOMON_LAUNCHER_PORT: String(port), SOLOMON_RUNTIME_ROOT: 'rt' });
    delete env.SOLOMON_DATA_DIR;
    const proc = spawn(process.execPath, ['launcher.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(proc);
    let out = '';
    proc.stdout?.on('data', (d) => { out += d; });
    proc.stderr?.on('data', (d) => { out += d; });
    try {
      assert.ok(await until(() => portOpen(port), 20000, 200), `launcher did not listen\n${out}`);
      const page = await http(port, 'GET', '/');
      const tok = page.body.match(/name="solomon-launcher-token" content="([0-9a-f]{48})"/)![1];
      const r = await http(port, 'POST', '/reset', { headers: { 'X-Solomon-Launcher-Token': tok, 'Content-Type': 'application/json' }, body: '{"confirm":"RESET"}' });
      assert.equal(r.status, 200, r.body);
      const done = await until(async () => (JSON.parse((await http(port, 'GET', '/status')).body).busy === null ? true : null), 30000, 300);
      assert.ok(done, 'reset did not finish');
      assert.equal(existsSync(real), false, `the backend's database ${real} was not deleted`);
      assert.equal(existsSync(real + '-wal'), false);
      assert.equal(readFileSync(decoyCwd, 'utf8'), 'db', 'deleted a database relative to the launcher cwd instead');
      assert.equal(readFileSync(decoyNoEnvFile, 'utf8'), 'db', 'deleted the database server/.env does not point at');
    } finally {
      writeFileSync(envPath, envBefore);
      proc.kill('SIGTERM');
      await until(async () => proc.exitCode !== null || proc.signalCode !== null, 5000, 100);
    }
  });

  // ── LC-09 static Windows-script checks ──────────────────────────────────
  const bats = readdirSync(REPO).filter((f) => f.toLowerCase().endsWith('.bat'));
  await check('LC-09', 'Windows .bat files: ASCII, no color 00, safe port handling, Node >= 22.13, honest seed', () => {
    assert.ok(bats.length >= 4, `found ${bats.join(',')}`);
    for (const f of bats) {
      const text = readFileSync(join(REPO, f), 'utf8');
      assert.ok(!/[^\x00-\x7F]/.test(text), `${f}: non-ASCII bytes (cmd.exe reads .bat in the OEM code page)`);
      assert.ok(!/color 00/i.test(text), `${f}: color 00`);
      assert.ok(!/findstr \/R ":\d+ "/i.test(text), `${f}: substring findstr port match`);
      assert.ok(!/taskkill \/PID %%p \/F/i.test(text), `${f}: unconditional PID kill from netstat`);
      assert.ok(!/may still work/i.test(text), `${f}: seed failure downplayed`);
      assert.ok(!/Node\.js 18|Node\.js 18\+|18 or newer/i.test(text), `${f}: stale Node 18 floor`);
      if (f !== 'STOP-SOLOMON.bat') assert.ok(/22\.13/.test(text), `${f}: no Node 22.13 check`);
    }
    const setup = readFileSync(join(REPO, 'Solomon-Setup.bat'), 'utf8');
    assert.ok(/copy \/Y "!ROOT!server\\\.env\.example" "!ROOT!server\\\.env"/i.test(setup), 'Setup must copy server\\.env.example');
    assert.ok(/npm ci/.test(setup), 'Setup must use npm ci');
    const first = readFileSync(join(REPO, 'LAUNCH-SOLOMON-FIRST-RUN.bat'), 'utf8');
    assert.ok(/call "[^"]*Solomon-Setup\.bat"/i.test(first), 'FIRST-RUN must call Solomon-Setup.bat');
    const start = readFileSync(join(REPO, 'START-SOLOMON.bat'), 'utf8');
    assert.ok(!/localhost:5173/.test(start), 'START names :5173 as the console');
    assert.ok(/http:\/\/localhost:3001/.test(start), 'START must name the :3001 console');
    assert.ok(!/call "!ROOT!Solomon-Setup\.bat"\s*\r?\n\s*exit \/b\s*\r?\n/i.test(start), 'START must continue after Setup');
    assert.ok(/call "!ROOT!STOP-SOLOMON\.bat" \/quiet/i.test(start), 'START must clear ports through STOP-SOLOMON.bat (ownership-checked)');
    assert.ok(!/start "" "http:\/\/localhost:4000"/i.test(start), 'START must not open a second browser tab (the launcher opens one)');
    for (const f of ['STOP-SOLOMON.bat']) {
      const t = readFileSync(join(REPO, f), 'utf8');
      assert.ok(/\/shutdown/.test(t) && /X-Solomon-Launcher-Token/.test(t), `${f}: must first ask the launcher to stop (with its token)`);
      assert.ok(!/WINDOWTITLE/i.test(t), `${f}: stale window-title kills`);
      assert.ok(/-State Listen/.test(t), `${f}: must only consider LISTENING sockets`);
      assert.ok(/Win32_Process/.test(t), `${f}: must check the owning process`);
      assert.ok(/node\.exe/.test(t), `${f}: must only kill node.exe it can prove is Solomon's`);
    }
  });

  await check('LC-10', '.gitattributes pins line endings (install.sh lf, .bat/.ps1 crlf)', () => {
    const attrs = readFileSync(join(REPO, '.gitattributes'), 'utf8');
    assert.ok(/^\*\.sh\s+text eol=lf/m.test(attrs), '*.sh eol=lf missing');
    assert.ok(/^\*\.bat\s+text eol=crlf/m.test(attrs), '*.bat eol=crlf missing');
    assert.ok(/^\*\.ps1\s+text eol=crlf/m.test(attrs), '*.ps1 eol=crlf missing');
    const git = spawnSync('git', ['check-attr', 'eol', '--', 'install.sh', 'START-SOLOMON.bat', 'scripts/solomon-doctor.ps1'], { cwd: REPO, encoding: 'utf8' });
    if (git.status !== 0) {
      console.log(`      (git check-attr not available here: ${String(git.stderr || git.error?.message).trim()} - file content checked only)`);
      return;
    }
    assert.match(git.stdout, /install\.sh: eol: lf/);
    assert.match(git.stdout, /START-SOLOMON\.bat: eol: crlf/);
    assert.match(git.stdout, /solomon-doctor\.ps1: eol: crlf/);
  });

  await check('LC-10b', '.gitattributes keeps node packs byte-exact (their runtimeHash is checked on install)', () => {
    const attrs = readFileSync(join(REPO, '.gitattributes'), 'utf8');
    assert.ok(/^node-packs\/\*\* -text$/m.test(attrs), 'node-packs/** -text missing');
    const git = spawnSync('git', ['check-attr', 'text', '--', 'node-packs/decision-node/index.mjs'], { cwd: REPO, encoding: 'utf8' });
    if (git.status !== 0) {
      console.log(`      (git check-attr not available here: ${String(git.stderr || git.error?.message).trim()} - file content checked only)`);
      return;
    }
    assert.match(git.stdout, /text: unset/, `node-packs/decision-node/index.mjs is still converted: ${git.stdout.trim()}`);
  });

  await check('LC-16', 'installed-parity: every failure path still removes the shortcuts + temp install the silent install created', () => {
    if (IS_WIN) { console.log('      SKIP: this check fakes the NSIS installer with a POSIX shell script; on Windows the real script runs in CI'); return; }
    if (!existsSync('/bin/sh')) { console.log('      SKIP: /bin/sh not available to fake the installer'); return; }
    const pr = join(base, 'parity root');
    const dist = join(pr, 'desktop', 'dist');
    const unpacked = join(dist, 'win-unpacked');
    mkdirSync(join(unpacked, 'resources'), { recursive: true });
    writeFileSync(join(unpacked, 'Solomon.exe'), 'exe');
    writeFileSync(join(unpacked, 'resources', 'app.txt'), 'app');
    cpSync(join(REPO, 'desktop', 'verify-installed-parity.mjs'), join(pr, 'desktop', 'verify-installed-parity.mjs'));
    writeFileSync(join(pr, 'package.json'), JSON.stringify({ version: '9.9.9', build: { productName: 'Solomon', nsis: { shortcutName: 'Solomon', menuCategory: 'Solomon' } } }));
    writeFileSync(join(pr, 'desktop', 'run-packaged-smoke.mjs'), 'process.exit(Number(process.env.FAKE_SMOKE_EXIT || 0));\n');
    const installer = join(dist, 'Solomon-Setup-9.9.9.exe');
    // Fake silent NSIS install: copy the payload to /D=, create the current user's shortcuts like createDesktopShortcut/createStartMenuShortcut.
    writeFileSync(installer, [
      '#!/bin/sh',
      'target="${2#/D=}"',
      `cp -R ${JSON.stringify(unpacked)}/. "$target"/`,
      '[ -n "$FAKE_PAYLOAD_DRIFT" ] && echo drift > "$target/extra.bin"',
      'mkdir -p "$HOME/Desktop" "$APPDATA/Microsoft/Windows/Start Menu/Programs/Solomon"',
      'echo installer-lnk > "$HOME/Desktop/Solomon.lnk"',
      'echo installer-lnk > "$APPDATA/Microsoft/Windows/Start Menu/Programs/Solomon/Solomon.lnk"',
      'exit 0', ''].join('\n'), { mode: 0o755 });
    const preload = join(base, 'fake-win32.mjs');
    writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n");
    const home = join(base, 'parity home');
    const appdata = join(home, 'AppData', 'Roaming');
    const tmp = join(base, 'parity tmp');
    const desktopLnk = join(home, 'Desktop', 'Solomon.lnk');
    const menuDir = join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Solomon');
    const cases: Array<{ name: string; env: Record<string, string>; exit: number; msg: RegExp }> = [
      { name: 'payload drift', env: { FAKE_PAYLOAD_DRIFT: '1' }, exit: 1, msg: /Installer payload differs/ },
      { name: 'smoke failure', env: { FAKE_SMOKE_EXIT: '1' }, exit: 1, msg: /Installed-runtime smoke exited with 1/ },
      { name: 'success', env: {}, exit: 0, msg: /Installed payload matches win-unpacked/ },
    ];
    for (const c of cases) {
      rmSync(home, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(join(home, 'Desktop'), { recursive: true });
      mkdirSync(tmp, { recursive: true });
      writeFileSync(desktopLnk, 'users-own-shortcut'); // pre-existing: must come back byte-identical
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: appdata, TMPDIR: tmp, TMP: tmp, TEMP: tmp, PATH: process.env.PATH ?? '', ...c.env };
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(pr, 'desktop', 'verify-installed-parity.mjs')], { cwd: pr, env, encoding: 'utf8', timeout: 60000 });
      const out = `${r.stdout}\n${r.stderr}`;
      assert.equal(r.status, c.exit, `${c.name}: exit ${r.status}\n${out}`);
      assert.match(out, c.msg, `${c.name}: ${out}`);
      assert.equal(readFileSync(desktopLnk, 'utf8'), 'users-own-shortcut', `${c.name}: the user's Desktop shortcut was not restored`);
      assert.equal(existsSync(menuDir), false, `${c.name}: Start Menu\\Programs\\Solomon left behind`);
      const leftovers = readdirSync(tmp).filter((f) => f.startsWith('solomon-install-compare-'));
      assert.deepEqual(leftovers, [], `${c.name}: temp install dir left behind`);
    }
  });

  await check('LC-11', 'doctor + installed-parity scripts are portable (no developer profile, derived version)', () => {
    const parity = readFileSync(join(REPO, 'desktop', 'verify-installed-parity.mjs'), 'utf8');
    const doctor = readFileSync(join(REPO, 'scripts', 'solomon-doctor.ps1'), 'utf8');
    assert.ok(!/robbi/i.test(parity + doctor), 'developer profile path (robbi) still hardcoded');
    assert.ok(!/Setup-1\.0\.0/.test(parity + doctor), 'installer version 1.0.0 hardcoded');
    assert.ok(!/npx tsx/.test(doctor), 'doctor still runs npx tsx from the repo root');
    assert.ok(/server\\node_modules\\tsx\\dist\\cli\.mjs/.test(doctor), 'doctor must use server\\node_modules\\tsx');
  });
}

main()
  .catch((e) => {
    failed++;
    failures.push(`fatal: ${e instanceof Error ? e.stack : String(e)}`);
    console.error(e);
  })
  .finally(() => {
    for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
    try {
      const pid = Number(readFileSync(childPidFile, 'utf8'));
      if (pid && pidAlive(pid) && !IS_WIN) process.kill(pid, 'SIGKILL');
    } catch {}
    rmSync(base, { recursive: true, force: true });
    console.log(`\nLAUNCHER-CONTROL: ${passed} passed, ${failed} failed`);
    if (failed) { for (const f of failures) console.log(`  - ${f}`); }
    process.exit(failed ? 1 : 0);
  });
