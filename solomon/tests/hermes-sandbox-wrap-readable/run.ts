#!/usr/bin/env tsx
/**
 * HERMES HARDENED LAUNCH — WRAPPER ROOT READABLE IN THE SANDBOX (Codex 3827697483)
 *
 * launch-hardened.sh execs the jailed Python with $BOOTSTRAP (argv), $LAUNCHER_DIR (PYTHONPATH) and
 * $CONFIG_OVERLAY — all under $WRAP (the checkout, e.g. /Users/...). But both Seatbelt profiles granted
 * content reads only under HERMES_HOME / HERMES_TMPDIR / fixed system roots (/usr, /opt, …). So when the
 * checkout lived under /Users, the sandboxed Python could not even read its own bootstrap and the hardened
 * entrypoint died before Hermes started. The fix passes the wrapper root as a READ-ONLY sandbox parameter
 * (-D WRAP_ROOT=$WRAP) and both profiles allow file-read* over (param "WRAP_ROOT").
 *
 *   HW-01/02  both .sb profiles allow file-read* over (param "WRAP_ROOT")
 *   HW-03     launch-hardened.sh binds -D "WRAP_ROOT=$WRAP" in BOTH the scratch and strict SANDBOX_ARGS
 *   HW-04     (macOS + sandbox-exec) the strict profile genuinely REFERENCES the param as a read path:
 *             running it with WRAP_ROOT UNBOUND is a deterministic profile parse error (exit 65,
 *             "invalid data type of path filter") — a profile that did not reference it would not error.
 *
 * GATE SENSITIVITY: remove the WRAP_ROOT rule from the profiles → HW-01/02 and HW-04 fail; remove the
 * -D binding from the launcher → HW-03 fails.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/hermes-sandbox-wrap-readable/run.ts
 */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve repo files from THIS test's location, not the spawn cwd — run-all spawns suites from
// server/, where a bare 'hermes-wrapper/...' path (process.cwd()) does not exist.
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const strictSb = join(repo, 'hermes-wrapper', 'sandbox', 'hermes-deny.sb');
const scratchSb = join(repo, 'hermes-wrapper', 'sandbox', 'hermes-deny-with-scratch.sb');
const launcher = join(repo, 'hermes-wrapper', 'launch', 'launch-hardened.sh');
const wrapRoot = join(repo, 'hermes-wrapper');

const WRAP_READ_RULE = /\(allow file-read\*\s*\(subpath \(param "WRAP_ROOT"\)\)\)/;

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; }

// HW-01 / HW-02: both profiles allow reads over the wrapper root.
check('HW-01 strict profile allows file-read* over (param "WRAP_ROOT")', WRAP_READ_RULE.test(readFileSync(strictSb, 'utf8')));
check('HW-02 scratch profile allows file-read* over (param "WRAP_ROOT")', WRAP_READ_RULE.test(readFileSync(scratchSb, 'utf8')));

// HW-03: the launcher binds -D WRAP_ROOT in BOTH SANDBOX_ARGS branches (scratch + strict).
const launcherSrc = readFileSync(launcher, 'utf8');
const wrapBindings = launcherSrc.match(/-D "WRAP_ROOT=\$WRAP"/g) ?? [];
check('HW-03 launch-hardened.sh binds -D "WRAP_ROOT=$WRAP" in both sandbox branches', wrapBindings.length >= 2, `found ${wrapBindings.length} binding(s)`);

// HW-04: behavioral, deterministic (macOS only). The strict profile REFERENCES (param "WRAP_ROOT") as a
// path pattern, so running it with WRAP_ROOT unbound is a parse-time error — proving the read rule is live,
// not dead text. (A file-read probe under sandbox-exec is flaky here — interpreter startup file access
// intermittently SIGABRTs — but the profile PARSE error is deterministic and pre-exec.)
if (process.platform === 'darwin' && spawnSync('which', ['sandbox-exec'], { stdio: 'ignore' }).status === 0) {
  const tmp = mkdtempSync(join(tmpdir(), 'hermes-sb-'));
  mkdirSync(join(tmp, 'home')); mkdirSync(join(tmp, 'tmp'));
  const r = spawnSync('sandbox-exec', ['-D', `HERMES_HOME=${join(tmp, 'home')}`, '-D', `HERMES_TMPDIR=${join(tmp, 'tmp')}`, '-f', strictSb, '/usr/bin/true'], { encoding: 'utf8' });
  rmSync(tmp, { recursive: true, force: true });
  const parseErr = /invalid data type of path filter|unbound|WRAP_ROOT/i.test(`${r.stderr ?? ''}${r.stdout ?? ''}`);
  check('HW-04 strict profile references (param "WRAP_ROOT") — unbound → deterministic parse error', r.status === 65 && parseErr, `status=${r.status} stderr=${(r.stderr ?? '').trim()}`);
} else {
  console.log('SKIP HW-04 (sandbox-exec not available off macOS) — source-scan HW-01/02 cover the rule');
}

console.log(`\nHERMES_SANDBOX_WRAP_READABLE PASS (${passed} checks)`);
if (passed < 3) process.exit(1);
