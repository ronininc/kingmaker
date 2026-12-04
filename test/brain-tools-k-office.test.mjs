// test/brain-tools-k-office.test.mjs — K Office Slice 2 (Phase 8): the office tool adopted into the
// TS BRAIN_TOOL_MANIFEST, executed by the brain bundle against the real office module.
// The TS runtime has no build step available in this tree (no node_modules), so the functional
// proof runs in a child process with Node's type transform + the .js→.ts resolve hook
// (test/helpers/), importing the real brain-tools.ts — see test/helpers/brain-tools-runner.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('./helpers/brain-tools-runner.mjs', import.meta.url));

test('brain manifest: kingmaker_office is registered and callable through the bundle', () => {
  const officeDir = mkdtempSync(join(tmpdir(), 'k-office-brain-'));
  const r = spawnSync(process.execPath,
    ['--experimental-sqlite', '--experimental-transform-types', runner],
    { encoding: 'utf8', env: { ...process.env, BRAIN_TEST_OFFICE_DIR: officeDir }, timeout: 300_000 });
  assert.equal(r.status, 0, `runner failed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /BRAIN-OFFICE PASS manifest/);
  assert.match(r.stdout, /BRAIN-OFFICE PASS seats/);
  assert.match(r.stdout, /BRAIN-OFFICE PASS tokens/);
  assert.match(r.stdout, /BRAIN-OFFICE PASS all/);
});
