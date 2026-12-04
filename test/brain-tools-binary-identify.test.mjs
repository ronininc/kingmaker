// test/brain-tools-binary-identify.test.mjs — absorption test 1 (Detect It Easy) activation:
// kingmaker_binary_identify adopted into the TS BRAIN_TOOL_MANIFEST and executed by the brain
// bundle against the installed K Office add-on copy (the add-on loader's staged layout).
// The TS runtime has no build step available in this tree (no node_modules), so the functional
// proof runs in child processes with Node's type transform + the .js→.ts resolve hook
// (test/helpers/), importing the real brain-tools.ts — see
// test/helpers/brain-tools-binary-identify-runner.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('./helpers/brain-tools-binary-identify-runner.mjs', import.meta.url));
// A real local binary as the identify target (the host's own Node — present wherever this runs).
const target = process.execPath;

function run(mode, stateDir) {
  return spawnSync(process.execPath,
    ['--experimental-sqlite', '--experimental-transform-types', runner],
    {
      encoding: 'utf8', timeout: 300_000,
      env: {
        ...process.env, BRAIN_TEST_MODE: mode,
        KINGMAKER_STATE_DIR: stateDir, BRAIN_TEST_TARGET: target,
      },
    });
}

test('brain manifest: kingmaker_binary_identify is registered, schema-true, and callable through the bundle', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'k-office-brain-id-'));
  const r = run('full', stateDir);
  assert.equal(r.status, 0, `runner failed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /BRAIN-IDENTIFY PASS manifest/);
  assert.match(r.stdout, /BRAIN-IDENTIFY PASS execute/);
  assert.match(r.stdout, /BRAIN-IDENTIFY PASS all/);
});

test('brain manifest: kingmaker_binary_identify fails closed when the add-on is not installed', () => {
  const emptyState = mkdtempSync(join(tmpdir(), 'k-office-brain-id-empty-'));
  const r = run('closed', emptyState);
  assert.equal(r.status, 0, `runner failed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /BRAIN-IDENTIFY PASS closed/);
  assert.match(r.stdout, /BRAIN-IDENTIFY PASS all/);
});
