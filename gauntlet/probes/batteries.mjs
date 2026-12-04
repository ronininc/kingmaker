// batteries.mjs — REGRESSION BATTERIES group. Wires the existing suites
// as ONE required target (gauntlet-side answer to finding F-06(d)). It
// runs the suites as they are; it does not edit or wrap their files.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const group = 'BATTERIES';
export const groupBar = 'every suite exit 0 with zero FAIL lines';

const ARMOR_TEST = ['work', 'merged-tree', 'scripture-armor', 'test'];

function suites(tree) {
  const armor = path.join(tree.root, ...ARMOR_TEST);
  return [
    { id: 'B01-kingmaker-core', title: 'Kingmaker core (merged-tree npm test)', cmd: 'npm', args: ['test'], cwd: tree.mergedRoot, parse: 'node-test' },
    { id: 'B02-armor-core', title: 'Armor core', cmd: 'node', args: [path.join(armor, 'run-tests.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B03-v4-pq', title: 'Armor v4 post-quantum', cmd: 'node', args: [path.join(armor, 'run-tests-v4-pq.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B04-cell', title: 'Armor cell', cmd: 'node', args: [path.join(armor, 'run-tests-v2-cell.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B05-estate', title: 'Armor estate', cmd: 'node', args: [path.join(armor, 'run-tests-v2-estate.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B06-phase4', title: 'Armor phase 4', cmd: 'node', args: [path.join(armor, 'run-tests-v2-phase4.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B07-airlock', title: 'Armor airlock', cmd: 'node', args: [path.join(armor, 'run-tests-v2-airlock.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B08-scan', title: 'Armor scan', cmd: 'node', args: [path.join(armor, 'run-tests-v2-scan.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B09-gemini-fix', title: 'Armor gemini-fix', cmd: 'node', args: [path.join(armor, 'run-tests-gemini-fix.mjs')], cwd: armor, parse: 'passfail' },
    { id: 'B10-rp1', title: 'RP-1 merge-gate probe', cmd: 'node', args: [path.join(tree.root, 'work', 'rp1-proof', 'rp1-probe.mjs')], cwd: path.join(tree.root, 'work', 'rp1-proof'), parse: 'passfail' },
  ];
}

function runSuite(suite, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(suite.cmd, suite.args, { cwd: suite.cwd, env: { ...process.env, CI: '1' } });
    let out = '';
    let timedOut = false;
    const killer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => { clearTimeout(killer); resolve({ exit: -1, out, error: String(e.message || e), timedOut }); });
    child.on('close', (code) => { clearTimeout(killer); resolve({ exit: code ?? -1, out, timedOut }); });
  });
}

function parsePassFail(out) {
  const pass = (out.match(/^\s*PASS\b/gm) || []).length;
  const failLines = out.match(/^\s*FAIL\b.*$/gm) || [];
  return { pass, fail: failLines.length, failLines };
}

function parseNodeTest(out) {
  const summaryPass = out.match(/#\s*pass\s+(\d+)/) || out.match(/pass\s+(\d+)\s*$/m);
  const summaryFail = out.match(/#\s*fail\s+(\d+)/) || out.match(/fail\s+(\d+)\s*$/m);
  const notOk = out.match(/^not ok\b/gm) || [];
  // node:test spec reporter marks failures with a ✖ line (listed once in
  // the run and again under "✖ failing tests:"); TAP uses "not ok".
  const cross = (out.match(/^✖\s+.*$/gm) || [])
    .map((l) => l.trim())
    .filter((l) => !/^✖\s+failing tests:/.test(l));
  const pass = summaryPass ? Number(summaryPass[1]) : (out.match(/^ok\b/gm) || []).length;
  const fail = summaryFail ? Number(summaryFail[1]) : notOk.length;
  const rawFail = notOk.length ? notOk.map((l) => l.trim()) : cross.map((l) => l.replace(/^✖\s+/, 'FAIL ').replace(/\s*\([\d.]+m?s\)\s*$/, ''));
  const failLines = [...new Set(rawFail)].slice(0, 5);
  return { pass, fail, failLines };
}

export const probes = [
  {
    id: 'B00-all-suites',
    title: 'All regression suites as one required target',
    needs: 'tree',
    bar: 'every suite green',
    async run() {
      // Replaced wholesale by runAll below — the runner special-cases
      // this module's `expand` export.
      return { status: 'ERROR', measured: 'not expanded', note: '' };
    },
  },
];

// The batteries group expands to one probe per suite.
export function expand(tree) {
  const timeoutMs = Number(process.env.GAUNTLET_BATTERY_TIMEOUT_MS || 900000);
  return suites(tree).map((suite) => ({
    id: suite.id,
    title: suite.title,
    needs: 'tree',
    bar: 'exit 0, zero FAIL',
    async run({ stateDir }) {
      const t0 = Date.now();
      const { exit, out, timedOut, error } = await runSuite(suite, timeoutMs);
      const secs = ((Date.now() - t0) / 1000).toFixed(0);
      try {
        const logDir = path.join(stateDir, 'logs');
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(path.join(logDir, `${suite.id}.log`), out);
      } catch { /* logs are evidence, not the verdict */ }
      if (timedOut) return { status: 'FAIL', measured: `timeout after ${timeoutMs / 1000}s`, note: `${suite.title} did not finish — a timeout is a FAIL, not a skip` };
      if (error) return { status: 'ERROR', measured: `spawn failed: ${error}`, note: '' };
      const { pass, fail, failLines } = suite.parse === 'node-test' ? parseNodeTest(out) : parsePassFail(out);
      if (pass === 0 && fail === 0) {
        return { status: 'ERROR', measured: `exit ${exit}, no parseable results`, note: `raw output in logs/${suite.id}.log` };
      }
      const ok = exit === 0 && fail === 0;
      return {
        status: ok ? 'PASS' : 'FAIL',
        measured: `${pass}/${pass + fail} checks, exit ${exit}, ${secs}s`,
        note: ok ? '' : `failing: ${failLines.slice(0, 3).join(' | ').slice(0, 240)}`,
      };
    },
  }));
}

export function rollup(results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  return { ok: passed === results.length, line: `${passed}/${results.length} suites green (bar: all)` };
}
