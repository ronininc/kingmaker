// Tests and Scripture Armor: where none is installed, a test that needs the real one is skipped by name and a test that only
// needs one to be there gets a stand-in. Where the real one is asked for (KINGMAKER_TEST_REQUIRE_ARMOR=1, the workflow that
// tests every change), neither happens: such a test runs, and fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const at = (path) => JSON.stringify(new URL(path, import.meta.url).href);
function without(armor, source, env = {}) {
  const home = mkdtempSync(join(tmpdir(), 'km-no-armor-'));
  const { KINGMAKER_ARMOR_PIN, KINGMAKER_TEST_REQUIRE_ARMOR, NODE_TEST_CONTEXT, ...clean } = process.env;
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env: { ...clean, HOME: home, TMPDIR: home, KINGMAKER_ARMOR_HOME: join(home, armor), ...env } });
    return { ...run, left: readdirSync(home) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test('a test that needs the real Armor says so by name when it is skipped, and runs and fails where the real one is asked for', () => {
  const needs = `import test from 'node:test'; import { ARMOR_SKIP } from ${at('./helpers/host-tool-skips.mjs')}; import { armorScan } from ${at('../lib/armor-connection.mjs')};
    test('asks what Armor finds', { skip: ARMOR_SKIP }, () => { armorScan.scanSourceText('x', 'x', 'x'); });`;
  const skipped = without('nowhere', needs);
  assert.equal(skipped.status, 0, skipped.stdout); assert.match(skipped.stdout, /asks what Armor finds.*# skipped: no usable installed Scripture Armor \(ARMOR_MISSING\)/);
  const asked = without('nowhere', needs, { KINGMAKER_TEST_REQUIRE_ARMOR: '1' });
  assert.equal(asked.status, 1); assert.match(asked.stdout, /✖ asks what Armor finds[\s\S]*Scripture Armor unavailable \(ARMOR_MISSING\)/);
});

test('the stand-in is loaded like the real one, says it looked at nothing, and is gone afterwards; never where the real one is asked for', () => {
  const uses = `import ${at('./helpers/armor-stand-in.mjs')}; import { armorConnectionState } from ${at('../lib/armor-connection.mjs')}; import { scanLearningMethod } from ${at('../lib/learning-armor-scan.mjs')};
    const state = armorConnectionState(); if (!state.ok) { console.log(state.code); process.exit(3); }
    console.log(state.auth.method, (await scanLearningMethod('a method')).record.engine.version);`;
  const stood = without('nowhere', uses);
  assert.equal(stood.status, 0, stood.stderr); assert.match(stood.stdout, /^owner-pin stand-in: looked at nothing$/m); assert.deepEqual(stood.left, []);
  const asked = without('nowhere', uses, { KINGMAKER_TEST_REQUIRE_ARMOR: '1' });
  assert.equal(asked.status, 3); assert.match(asked.stdout, /ARMOR_MISSING/);
});
