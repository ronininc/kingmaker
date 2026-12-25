// The runner behind "every change is tested" (scripts/run-test-shard.mjs, .github/workflows/test.yml): it takes every test
// folder of the repository, gives each file to exactly one part, and ends red, naming the test, when one fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../scripts/run-test-shard.mjs', import.meta.url));
const passes = (name) => `import test from 'node:test'; test('${name}', () => {});\n`;

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'km-shards-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(root, dirname(path)), { recursive: true }); writeFileSync(join(root, path), text); }
  return (shard = 0, shards = 1) => {
    const { NODE_TEST_CONTEXT, GITHUB_ACTIONS, ...env } = process.env;   // a run inside a run would report to the outer one
    const run = spawnSync(process.execPath, [runner], { cwd: root, encoding: 'utf8', env: { ...env, KINGMAKER_TEST_SHARD: shard, KINGMAKER_TEST_SHARDS: shards, KINGMAKER_TEST_OUTPUT_DIR: join(root, 'out', String(shard)) } });
    return { ...run, files: JSON.parse(readFileSync(join(root, 'out', String(shard), `shard-${shard}.json`), 'utf8')).results.map((r) => r.file) };
  };
}

const EVERY = {
  'test/one.test.mjs': passes('one'), 'test/two.test.mjs': passes('two'), 'test/helpers/not-a-test.mjs': 'throw new Error("not a test");\n',
  'addons/notes/test/three.test.mjs': passes('three'), 'addons/without-tests/readme.md': '', 'tests/four.test.mjs': passes('four'),
  // TypeScript that names its neighbour the way the compiler wants it: only tsx finds the .ts behind the .js.
  'test-os/five.test.ts': `import test from 'node:test'; import { five } from './answer.js'; test('five', () => { if (five !== 5) throw new Error('five'); });\n`,
  'test-os/answer.ts': 'export const five: number = 5;\n',
};

test('every test folder is taken, and each file belongs to exactly one part', (t) => {
  const run = project(t, EVERY);
  const all = run();
  assert.equal(all.status, 0, all.stdout);
  assert.deepEqual([...all.files].sort(), ['addons/notes/test/three.test.mjs', 'test-os/five.test.ts', 'test/one.test.mjs', 'test/two.test.mjs', 'tests/four.test.mjs']);
  assert.deepEqual([0, 1, 2].flatMap((shard) => run(shard, 3).files).sort(), [...all.files].sort());
});

test('one failing test turns the part red, and its name stands at the very end', (t) => {
  const run = project(t, { ...EVERY, 'tests/four.test.mjs': `import test from 'node:test'; test('four is wrong', () => { throw new Error('four'); });\n` })();
  assert.equal(run.status, 1);
  assert.match(run.stdout.trim().split('\n').slice(-2).join('\n'), /^FAIL tests\/four\.test\.mjs\n {2}✖ four is wrong$/);
});
