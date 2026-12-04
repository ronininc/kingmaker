#!/usr/bin/env tsx
/**
 * PROOF EXIT-STATUS INTEGRITY SUITE
 *
 * Regression guard for the defect where a proof wrapper reported PASS for a suite
 * that never ran. `spawnSync` sets `status` to null when the child is terminated
 * by a signal, so `process.exit(r.status || 0)` turned an OOM-kill or a CI timeout
 * into exit 0 — and the flagship gate runner, which keys off exit status, recorded
 * it as PASS.
 *
 * The check is end to end rather than a unit test of the exit expression: it spawns
 * the real proof script, waits for it to fork its child suite, SIGKILLs only that
 * child, and then asserts the wrapper itself exits non-zero. That is exactly the
 * production failure shape, and it fails against `process.exit(r.status || 0)`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

interface Result { test: string; pass: boolean; detail: string }

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const PROOF_SCRIPT = 'scripts/solomon-codegen-flagship-functional-proof.mjs';

function childPidsOf(pid: number): number[] {
  const r = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
  return (r.stdout ?? '')
    .split('\n')
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

async function waitForChild(pid: number, timeoutMs: number): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [first] = childPidsOf(pid);
    if (first !== undefined) return first;
    await delay(100);
  }
  return null;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON PROOF EXIT-STATUS INTEGRITY SUITE');
  console.log('============================================================\n');

  const proof = spawn('node', [PROOF_SCRIPT], { stdio: 'ignore' });
  const proofPid = proof.pid;
  if (proofPid === undefined) {
    check('PEI-01 proof wrapper spawned', false, 'wrapper did not start');
    process.exit(1);
  }

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proof.on('exit', (code, signal) => resolve({ code, signal }));
  });

  const childPid = await waitForChild(proofPid, 20_000);
  check(
    'PEI-01 proof wrapper forked its child suite',
    childPid !== null,
    `wrapperPid=${proofPid} childPid=${String(childPid)}`,
  );

  if (childPid !== null) {
    // Kill only the child. The wrapper survives and must decide what to report.
    spawnSync('pkill', ['-9', '-P', String(childPid)]);
    process.kill(childPid, 'SIGKILL');
  }

  const outcome = await exitPromise;

  check(
    'PEI-02 a signal-killed suite does not report success',
    outcome.code !== 0,
    `wrapperExitCode=${String(outcome.code)} wrapperSignal=${String(outcome.signal)}`,
  );

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  PROOF EXIT-STATUS INTEGRITY: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
