#!/usr/bin/env node
// SOLOMON MEMORY PROFILE — Phase 1 of the 8GB Solomon+Kingmaker condensation plan.
//
// The budget table in docs/solomon-kingmaker-8gb-condensation.md rows 2/4 carry ESTIMATED
// backend RSS ("~250-400 MB, no RSS profile exists in-repo yet"). This replaces the estimate
// with a REAL measurement: it boots the backend exactly as launcher.mjs does (npx tsx
// src/index.ts, from server/, with PORT + --experimental-sqlite), waits for /api/health to go
// steady-state, then reads the actual resident set size of the backend process tree via `ps`.
//
// Honest by construction: if the backend does not reach a healthy steady state within the
// timeout, this reports the failure and exits non-zero — it never prints a fabricated number.
// No pin, no config change — measurement only (the plan's "measure, then pin" order).

import { spawn, spawnSync } from 'node:child_process';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = join(REPO_ROOT, 'server');
const PORT = Number(process.env.PROFILE_PORT ?? 3191);
const BOOT_TIMEOUT_MS = Number(process.env.PROFILE_BOOT_TIMEOUT_MS ?? 150_000);
// Loose sanity ceiling: a single backend process well under the 8GB machine budget. The point
// is the MEASURED number (to replace the doc estimate), not a tight pass/fail — but a backend
// over this ceiling is a real regression worth failing on.
const RSS_CEILING_MB = Number(process.env.PROFILE_RSS_CEILING_MB ?? 900);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sum RSS (KB) of a pid and every descendant, so the tsx→node child is counted. */
function subtreeRssKb(rootPid) {
  const out = spawnSync('ps', ['-Ao', 'pid,ppid,rss'], { encoding: 'utf8' });
  if (out.status !== 0) return null;
  const byParent = new Map();
  const rssByPid = new Map();
  for (const line of out.stdout.trim().split('\n').slice(1)) {
    const [pid, ppid, rss] = line.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(pid)) continue;
    rssByPid.set(pid, rss);
    if (!byParent.has(ppid)) byParent.set(ppid, []);
    byParent.get(ppid).push(pid);
  }
  let total = 0;
  const stack = [rootPid];
  const seen = new Set();
  while (stack.length) {
    const pid = stack.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    total += rssByPid.get(pid) ?? 0;
    for (const child of byParent.get(pid) ?? []) stack.push(child);
  }
  return total; // KB
}

function healthOnce() {
  return new Promise((resolve) => {
    const req = get(`http://127.0.0.1:${PORT}/api/health`, { timeout: 2500 }, (res) => {
      res.resume();
      resolve(res.statusCode && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function main() {
  console.log(`[profile] booting backend: npx tsx src/index.ts (cwd=server, PORT=${PORT})`);
  const proc = spawn('npx', ['tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite', PORT: String(PORT), SOLOMON_MEMORY_PROFILE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // new process group so kill(-pid) reaps the tsx->node child too
  });
  let bootError = '';
  proc.stderr.on('data', (d) => { bootError += d.toString(); });

  const kill = () => { try { process.kill(-proc.pid, 'SIGKILL'); } catch {} try { proc.kill('SIGKILL'); } catch {} };
  process.on('exit', kill);

  // 1. Wait for steady-state health.
  const start = Date.now();
  let healthy = false;
  while (Date.now() - start < BOOT_TIMEOUT_MS) {
    if (await healthOnce()) { healthy = true; break; }
    if (proc.exitCode !== null) break;
    await sleep(1500);
  }
  if (!healthy) {
    kill();
    console.error(`\nMEMORY_PROFILE FAIL — backend did not reach /api/health within ${Math.round(BOOT_TIMEOUT_MS / 1000)}s (exitCode=${proc.exitCode}).`);
    console.error(bootError.split('\n').slice(-12).join('\n'));
    process.exit(1);
  }
  const bootMs = Date.now() - start;

  // 2. Warm a few routes, then let it settle to a steady state.
  for (let i = 0; i < 5; i++) { await healthOnce(); }
  await sleep(4000);

  // 3. Measure — three samples, report the median.
  const samples = [];
  for (let i = 0; i < 3; i++) { samples.push(subtreeRssKb(proc.pid)); await sleep(1000); }
  const valid = samples.filter((s) => typeof s === 'number' && s > 0).sort((a, b) => a - b);
  kill();

  if (valid.length === 0) {
    console.error('MEMORY_PROFILE FAIL — could not read RSS from ps.');
    process.exit(1);
  }
  const medianKb = valid[Math.floor(valid.length / 2)];
  const rssMb = Math.round(medianKb / 1024);

  console.log('\n============================================================');
  console.log('  SOLOMON BACKEND MEMORY PROFILE (real, this machine)');
  console.log('============================================================');
  console.log(`  boot-to-healthy:      ${(bootMs / 1000).toFixed(1)}s`);
  console.log(`  process-tree RSS:     ${rssMb} MB   (samples MB: ${valid.map((k) => Math.round(k / 1024)).join(', ')})`);
  console.log(`  ceiling:              ${RSS_CEILING_MB} MB`);
  console.log(`  verdict:              ${rssMb <= RSS_CEILING_MB ? 'UNDER CEILING' : 'OVER CEILING'}`);
  console.log('============================================================');
  console.log(`  This is the measured backend RSS that replaces the estimated`);
  console.log(`  ~250-400 MB in the budget table (rows 2+4). It is one process`);
  console.log(`  (Solomon backend); the full 8GB budget adds OS + model runtime +`);
  console.log(`  Kingmaker + browser/media per the plan.`);
  console.log('============================================================\n');

  if (rssMb > RSS_CEILING_MB) {
    console.error(`MEMORY_PROFILE FAIL — backend RSS ${rssMb} MB exceeds ceiling ${RSS_CEILING_MB} MB.`);
    process.exit(1);
  }
  console.log('MEMORY_PROFILE PASS');
}

main().catch((e) => { console.error('MEMORY_PROFILE ERROR', e); process.exit(1); });
