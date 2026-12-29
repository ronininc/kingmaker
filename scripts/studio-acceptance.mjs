#!/usr/bin/env node
// scripts/studio-acceptance.mjs — runs the Studio acceptance checks at the pinned commit
// and writes one receipts folder. See docs/STUDIO-ACCEPTANCE-RUNBOOK.md.
//
// It is read-only toward the installed app, does not deploy, publish, approve or pull models.
// It never treats a blocked or skipped step as a pass.
//
//   node scripts/studio-acceptance.mjs --out <receipts-dir> [options]
//
// Options:
//   --out <dir>            receipts folder (default: $HOME/kingmaker-studio-receipts/<UTC time>)
//   --pin <sha>            expected commit (default: the pinned commit below)
//   --installed <app>      installed candidate (default: /Applications/Kingmaker.app)
//   --soak-config <file>   config for scripts/soak-work.mjs (only used with --run-soak)
//   --run-soak             run the local inference soak (needs a quiet Ollama window)
//   --job-smoke            submit one propose-only job with `kingmaker job`
//   --quick                skip the long `npm test` suite; a quick run is NOT acceptance
//   --allow-other-platform dry-run on a non-Studio host (never acceptance; recorded as such)
//   --help                 show this text

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, platform, arch, release } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_COMMIT = '8dabbbda8bfe60da74e59f24cf0798a56b418097';
export const SCHEMA = 'kingmaker.studio-acceptance/1';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SOAK_BASELINE = 'catalog/bench/m5-pro-24gb.json';
const MIN_NODE_MAJOR = 24;

const HELP = `Studio acceptance at the pinned commit (${PINNED_COMMIT})

  node scripts/studio-acceptance.mjs --out <receipts-dir> [options]

  --out <dir>            receipts folder (default: $HOME/kingmaker-studio-receipts/<UTC time>)
  --installed <app>      installed candidate (default: /Applications/Kingmaker.app)
  --soak-config <file>   config for scripts/soak-work.mjs (only with --run-soak)
  --run-soak             run the local inference soak (needs a quiet Ollama window)
  --job-smoke            submit one propose-only job with: kingmaker job
  --quick                skip the long npm test suite (a quick run is NOT acceptance)
  --allow-other-platform dry-run outside a Studio host (NOT acceptance)
  --min-free-gb <n>      free disk gate in GiB (default: 20)
  --help                 show this text
`;

/** Reads the flags. Returns { help: true }, or { error } for an unknown flag or a flag with no value (exit 2). */
export function parseArgs(argv = []) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const opts = {
    out: join(homedir(), 'kingmaker-studio-receipts', stamp),
    pin: PINNED_COMMIT,
    installed: '/Applications/Kingmaker.app',
    soakConfig: null,
    runSoak: false,
    jobSmoke: false,
    quick: false,
    allowOtherPlatform: false,
    minFreeGb: 20,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    else if (a === '--quick') opts.quick = true;
    else if (a === '--run-soak') opts.runSoak = true;
    else if (a === '--job-smoke') opts.jobSmoke = true;
    else if (a === '--allow-other-platform') opts.allowOtherPlatform = true;
    else if (a === '--out' || a === '--pin' || a === '--installed' || a === '--soak-config' || a === '--min-free-gb') {
      const v = argv[++i];
      if (!v) return { error: `missing value for ${a}` };
      if (a === '--out') opts.out = resolve(v);
      if (a === '--pin') opts.pin = v;
      if (a === '--installed') opts.installed = resolve(v);
      if (a === '--soak-config') opts.soakConfig = resolve(v);
      if (a === '--min-free-gb') opts.minFreeGb = Number(v);
    } else return { error: `unknown option: ${a}` };
  }
  return opts;
}

/** Fail-closed verdict: pass only when every required receipt is a pass. A skipped, blocked or failed required
 *  step fails the run, so `--quick` (its required full-suite step is skipped) and a missing installed app never pass. */
export function summarizeReceipts(receipts = []) {
  const failures = receipts.filter((r) => r.required && r.status !== 'pass').map((r) => ({ id: r.id, status: r.status }));
  const verdict = failures.length === 0 ? 'pass' : 'fail';
  return { verdict, complete: verdict === 'pass', failures };
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

function runCmd(argv, { cwd, timeoutMs, logBase, env }) {
  return new Promise((resolvePromise) => {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const child = spawn(argv[0], argv.slice(1), {
      cwd, env: { ...process.env, ...(env || {}) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [], err = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch {} }, timeoutMs || 600000);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { err.push(Buffer.from(String(e && e.stack || e))); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out), stderr = Buffer.concat(err);
      const stdoutFile = `${logBase}.stdout.txt`, stderrFile = `${logBase}.stderr.txt`;
      writeFileSync(stdoutFile, stdout);
      writeFileSync(stderrFile, stderr);
      resolvePromise({
        exitCode: code, signal: signal || null, timedOut,
        startMs: t0, durationMs: Date.now() - t0, startedAt, endedAt: new Date().toISOString(),
        stdout, stderr, stdoutFile, stderrFile,
      });
    });
  });
}

function fileInfo(base, rel) {
  const p = join(base, rel);
  if (!isFile(p)) return null;
  const b = readFileSync(p);
  return { path: rel, bytes: b.length, sha256: sha256(b) };
}

async function fetchJson(url, timeoutMs) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, status: res.status, json: await res.json() };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

function doctorRows(text) {
  const lines = text.split('\n');
  return { ok: lines.filter((l) => l.startsWith('✓ ')).length, bad: lines.filter((l) => l.startsWith('✗ ')).map((l) => l.slice(2).trim()) };
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) { console.log(HELP); return 0; }
  if (opts.error) { console.error(`${opts.error}\n\n${HELP}`); return 2; }
  const receiptsDir = opts.out;
  const logsDir = join(receiptsDir, 'logs');
  const artifactsDir = join(receiptsDir, 'artifacts');
  const workDir = join(receiptsDir, 'work');
  for (const d of [receiptsDir, logsDir, artifactsDir, workDir]) mkdirSync(d, { recursive: true });

  const receipts = [];
  const add = (r) => { receipts.push(r); return r; };
  const log = (id) => join(logsDir, id);

  // ---------- host facts ----------
  const gitHead = (await runCmd(['git', 'rev-parse', 'HEAD'], { cwd: ROOT, timeoutMs: 15000, logBase: log('git-head') })).stdout.toString().trim();
  const gitTrackedDirty = (await runCmd(['git', 'status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, timeoutMs: 15000, logBase: log('git-status') })).stdout.toString().trim();
  const gitUntracked = (await runCmd(['git', 'status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, timeoutMs: 15000, logBase: log('git-untracked') })).stdout.toString().split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3));
  const nodeVersion = process.versions.node;
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  let freeBytes = null;
  try { const st = statfsSync(ROOT); freeBytes = Number(st.bavail) * Number(st.bsize); } catch {}
  const swVers = platform() === 'darwin'
    ? (await runCmd(['sw_vers'], { cwd: ROOT, timeoutMs: 10000, logBase: log('sw-vers') })).stdout.toString().trim()
    : null;
  let memBytes = null;
  if (platform() === 'darwin') {
    const r = await runCmd(['sysctl', '-n', 'hw.memsize'], { cwd: ROOT, timeoutMs: 10000, logBase: log('hw-memsize') });
    memBytes = Number(r.stdout.toString().trim()) || null;
  } else {
    try { memBytes = (await import('node:os')).totalmem(); } catch {}
  }
  const host = {
    platform: platform(), arch: arch(), osRelease: release(),
    swVers, node: nodeVersion,
    memBytes, freeBytes, pinnedCommit: opts.pin, head: gitHead, headMatchesPin: gitHead === opts.pin,
    trackedChanges: gitTrackedDirty ? gitTrackedDirty.split('\n') : [], untrackedFiles: gitUntracked,
    version: pkg.version, cwd: ROOT, startedAt: new Date().toISOString(),
  };
  writeFileSync(join(receiptsDir, 'host.json'), JSON.stringify(host, null, 2) + '\n');

  // ---------- 1. preflight ----------
  const preflightChecks = {
    headMatchesPin: gitHead === opts.pin,
    trackedTreeClean: gitTrackedDirty === '',
    nodeMajorAtLeast24: Number(nodeVersion.split('.')[0]) >= MIN_NODE_MAJOR,
    [`freeDiskAtLeast${opts.minFreeGb}GiB`]: freeBytes !== null && freeBytes >= opts.minFreeGb * 1024 ** 3,
  };
  if (!opts.allowOtherPlatform) {
    preflightChecks.studioHost = platform() === 'darwin' && arch() === 'arm64';
  }
  const preflightOk = Object.values(preflightChecks).every(Boolean);
  const pre = add({
    id: 'preflight', title: 'Pinned commit, clean tree, host, Node and disk',
    required: true, status: preflightOk ? 'pass' : 'fail', exitCode: preflightOk ? 0 : 1,
    checks: preflightChecks,
    notes: opts.allowOtherPlatform ? ['--allow-other-platform dry run: this is NOT acceptance'] : [],
  });

  const finish = () => {
    const { verdict, complete, failures } = summarizeReceipts(receipts);
    const manifest = {
      schema: SCHEMA, runId: receiptsDir.split(/[\\/]/).pop(),
      startedAt: host.startedAt, endedAt: new Date().toISOString(),
      pinnedCommit: opts.pin, version: pkg.version, host,
      options: { quick: opts.quick, runSoak: opts.runSoak, jobSmoke: opts.jobSmoke, allowOtherPlatform: opts.allowOtherPlatform, installed: opts.installed, soakConfig: opts.soakConfig },
      verdict, complete, failures, receipts,
    };
    writeFileSync(join(receiptsDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`\n${verdict === 'pass' ? 'PASS' : 'FAIL'}  ${receiptsDir}/manifest.json`);
    for (const r of receipts) console.log(`  ${r.status.padEnd(7)} ${r.id}${r.required ? '' : ' (info)'}`);
    if (failures.length) console.log(`  failed or not passed: ${failures.map((f) => f.id).join(', ')}`);
    return verdict === 'pass' ? 0 : 1;
  };

  if (!preflightOk) {
    console.error('preflight failed; stopping before any build or test');
    return finish();
  }

  // ---------- 2. version ----------
  {
    const r = await runCmd(['./bin/kingmaker', 'version'], { cwd: ROOT, timeoutMs: 60000, logBase: log('version') });
    const printed = r.stdout.toString().trim();
    const ok = r.exitCode === 0 && printed === pkg.version;
    add({
      id: 'version', title: 'CLI version equals package.json version', required: true,
      status: ok ? 'pass' : 'fail', exitCode: r.exitCode, durationMs: r.durationMs,
      command: ['./bin/kingmaker', 'version'], printed, expected: pkg.version,
      log: fileInfo(receiptsDir, 'logs/version.stdout.txt'),
    });
  }

  // ---------- 3. focused tests ----------
  {
    const argv = ['node', '--test', 'test/current-version.test.mjs', 'test/portable-installers.test.mjs', 'test/portable-entrypoints.test.mjs'];
    const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 600000, logBase: log('focused-tests') });
    add({
      id: 'focused-tests', title: 'Current-version and portable installer/entrypoint tests',
      required: true, status: r.exitCode === 0 ? 'pass' : 'fail', exitCode: r.exitCode,
      timedOut: r.timedOut, durationMs: r.durationMs, command: argv,
      stdout: fileInfo(receiptsDir, 'logs/focused-tests.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/focused-tests.stderr.txt'),
    });
  }

  // ---------- 4. payload build ----------
  let payloadTar = null;
  {
    const argv = ['node', 'scripts/build-payload.mjs', '--out', join(workDir, 'payload')];
    const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 900000, logBase: log('build-payload') });
    payloadTar = join(workDir, 'payload', 'kingmaker-payload.tar');
    const info = existsSync(payloadTar) ? { path: payloadTar, bytes: statSync(payloadTar).size, sha256: sha256(readFileSync(payloadTar)) } : null;
    const ok = r.exitCode === 0 && Boolean(info);
    add({
      id: 'build-payload', title: 'Build the governed runtime payload', required: true,
      status: ok ? 'pass' : 'fail', exitCode: r.exitCode, durationMs: r.durationMs,
      command: argv, payload: info,
      stdout: fileInfo(receiptsDir, 'logs/build-payload.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/build-payload.stderr.txt'),
    });
    if (!ok) return finish();
  }

  // ---------- 5. portable installers ----------
  {
    const argv = ['node', 'scripts/build-portable-installers.mjs', '--payload', payloadTar, '--out', artifactsDir, '--version', pkg.version];
    const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 900000, logBase: log('portable-installers') });
    const files = readdirSync(artifactsDir).filter((f) => isFile(join(artifactsDir, f))).sort().map((f) => {
      const b = readFileSync(join(artifactsDir, f));
      return { file: f, bytes: b.length, sha256: sha256(b) };
    });
    const names = files.map((f) => f.file);
    const ok = r.exitCode === 0 && names.includes('portable-artifacts.json') &&
      names.some((n) => /linux-x64\.tar\.gz$/.test(n)) && names.some((n) => /windows-x64\.zip$/.test(n));
    add({
      id: 'portable-installers', title: 'Build Linux x64 and Windows x64 portable units', required: true,
      status: ok ? 'pass' : 'fail', exitCode: r.exitCode, durationMs: r.durationMs,
      command: argv, files,
      stdout: fileInfo(receiptsDir, 'logs/portable-installers.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/portable-installers.stderr.txt'),
    });
  }

  // ---------- 6. native portable proof on this host ----------
  {
    const argv = ['node', 'test/portable-native-platform.proof.mjs'];
    const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 300000, logBase: log('portable-native-proof') });
    add({
      id: 'portable-native-platform-proof', title: 'Install a portable unit on this host and prove tamper refusal',
      required: true, status: r.exitCode === 0 ? 'pass' : 'fail', exitCode: r.exitCode,
      timedOut: r.timedOut, durationMs: r.durationMs, command: argv,
      stdout: fileInfo(receiptsDir, 'logs/portable-native-proof.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/portable-native-proof.stderr.txt'),
    });
  }

  // ---------- 7. full test suite ----------
  if (opts.quick) {
    add({
      id: 'full-suite', title: 'Full npm test suite', required: true, status: 'skipped',
      notes: ['--quick was used: a quick run is NOT acceptance'],
    });
  } else {
    const r = await runCmd(['npm', 'test'], { cwd: ROOT, timeoutMs: 1800000, logBase: log('full-suite') });
    add({
      id: 'full-suite', title: 'Full npm test suite', required: true,
      status: r.exitCode === 0 && !r.timedOut ? 'pass' : 'fail', exitCode: r.exitCode, timedOut: r.timedOut,
      durationMs: r.durationMs, command: ['npm', 'test'],
      stdout: fileInfo(receiptsDir, 'logs/full-suite.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/full-suite.stderr.txt'),
    });
  }

  // ---------- 8. doctor (evidence only, never a gate) ----------
  {
    const argv = ['./bin/kingmaker', 'doctor'];
    const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 180000, logBase: log('doctor') });
    const text = r.stdout.toString() + '\n' + r.stderr.toString();
    const rows = doctorRows(text);
    add({
      id: 'doctor', title: 'kingmaker doctor report (evidence; not a pass gate)', required: false,
      status: rows.bad.length ? 'blocked' : 'info', exitCode: r.exitCode, durationMs: r.durationMs,
      command: argv, okRows: rows.ok, badRows: rows.bad,
      stdout: fileInfo(receiptsDir, 'logs/doctor.stdout.txt'),
      stderr: fileInfo(receiptsDir, 'logs/doctor.stderr.txt'),
    });
  }

  // ---------- 9. installed candidate ----------
  {
    const app = opts.installed;
    if (!existsSync(app)) {
      add({
        id: 'installed-app', title: 'Installed candidate version and signature', required: true,
        status: 'blocked', notes: [`installed candidate not found at ${app}`],
      });
    } else {
      const rv = await runCmd(['defaults', 'read', join(app, 'Contents/Info'), 'CFBundleShortVersionString'], { cwd: ROOT, timeoutMs: 15000, logBase: log('installed-version') });
      const installedVersion = rv.stdout.toString().trim();
      const rc = await runCmd(['codesign', '--verify', '--deep', '--strict', '--verbose=2', app], { cwd: ROOT, timeoutMs: 300000, logBase: log('installed-codesign') });
      const rd = await runCmd(['codesign', '-dv', '--verbose=2', app], { cwd: ROOT, timeoutMs: 60000, logBase: log('installed-codesign-display') });
      const ok = rv.exitCode === 0 && installedVersion === pkg.version && rc.exitCode === 0;
      add({
        id: 'installed-app', title: 'Installed candidate version and signature', required: true,
        status: ok ? 'pass' : 'fail', app, installedVersion, expectedVersion: pkg.version,
        verifyExitCode: rc.exitCode, verifyTimedOut: rc.timedOut,
        codesignDisplay: rd.stderr.toString().trim().split('\n').filter(Boolean),
        logs: [
          fileInfo(receiptsDir, 'logs/installed-version.stdout.txt'),
          fileInfo(receiptsDir, 'logs/installed-codesign.stderr.txt'),
          fileInfo(receiptsDir, 'logs/installed-codesign-display.stderr.txt'),
        ].filter(Boolean),
      });
    }
  }

  // ---------- 10. quiet-window check (read-only) ----------
  let quiet = false;
  const ps = await fetchJson('http://127.0.0.1:11434/api/ps', 2500);
  if (!ps.ok) {
    add({
      id: 'soak-guard', title: 'Quiet-window check on the local Ollama endpoint (read-only)', required: false,
      status: 'blocked', endpoint: 'http://127.0.0.1:11434/api/ps',
      notes: [ps.error ? `not reachable: ${ps.error}` : `HTTP ${ps.status}`],
    });
  } else {
    const models = Array.isArray(ps.json?.models) ? ps.json.models.map((m) => m.name || m.model) : [];
    quiet = models.length === 0;
    add({
      id: 'soak-guard', title: 'Quiet-window check on the local Ollama endpoint (read-only)', required: false,
      status: quiet ? 'info' : 'blocked', endpoint: 'http://127.0.0.1:11434/api/ps',
      residentModels: models,
      notes: quiet ? ['no model is resident; soaks may run only if the owner reserved this window']
        : ['a model is resident; no soak and no job smoke were started'],
    });
  }

  // ---------- 11. optional: work soak ----------
  if (opts.runSoak) {
    if (!opts.soakConfig || !isFile(opts.soakConfig)) {
      add({ id: 'soak-work', title: 'Local inference work soak', required: true, status: 'blocked', notes: ['--run-soak needs --soak-config <file>'] });
    } else if (!quiet) {
      add({ id: 'soak-work', title: 'Local inference work soak', required: true, status: 'blocked', notes: ['Ollama endpoint is not quiet or not reachable'] });
    } else {
      const report = join(receiptsDir, 'soak-work-report.json');
      const argv = ['node', 'scripts/soak-work.mjs', '--config', opts.soakConfig, '--run', '--baseline', SOAK_BASELINE, '--json', report];
      const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 1500000, logBase: log('soak-work') });
      let reportVerdict = null;
      if (isFile(report)) {
        try { const j = JSON.parse(readFileSync(report, 'utf8')); reportVerdict = { status: j.status ?? null, ok: j.result?.ok ?? null, failures: j.result?.failures ?? null }; } catch {}
      }
      add({
        id: 'soak-work', title: 'Local inference work soak', required: true,
        status: r.exitCode === 0 && !r.timedOut && reportVerdict?.ok === true ? 'pass' : 'fail',
        exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs, command: argv,
        report: fileInfo(receiptsDir, 'soak-work-report.json'), reportVerdict,
        baseline: SOAK_BASELINE,
        notes: ['baseline mismatch (chip, RAM, model, context or Ollama version) fails the strict result by design'],
        stdout: fileInfo(receiptsDir, 'logs/soak-work.stdout.txt'),
        stderr: fileInfo(receiptsDir, 'logs/soak-work.stderr.txt'),
      });
    }
  }

  // ---------- 12. optional: job smoke (propose-only) ----------
  if (opts.jobSmoke) {
    if (!quiet) {
      add({ id: 'job-smoke', title: 'One propose-only job through the job inbox', required: true, status: 'blocked', notes: ['quiet window not available'] });
    } else {
      const argv = ['kingmaker', 'job', 'write one sentence about a taco truck in Phoenix', '--conversation', 'studio-acceptance', '--json'];
      const r = await runCmd(argv, { cwd: ROOT, timeoutMs: 300000, logBase: log('job-smoke') });
      let job = null;
      try { job = JSON.parse(r.stdout.toString()); } catch {}
      const ok = r.exitCode === 0 && job && job.state === 'done';
      add({
        id: 'job-smoke', title: 'One propose-only job through the job inbox', required: true,
        status: ok ? 'pass' : 'fail', exitCode: r.exitCode, durationMs: r.durationMs, command: argv,
        job: job ? { id: job.id, state: job.state, textSha256: job.textSha256, barLog: job.barLog, answerLines: Array.isArray(job.answer) ? job.answer.length : null } : null,
        notes: ['propose-only; a job never approves, sends, spends or installs'],
        stdout: fileInfo(receiptsDir, 'logs/job-smoke.stdout.txt'),
        stderr: fileInfo(receiptsDir, 'logs/job-smoke.stderr.txt'),
      });
    }
  }

  return finish();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
