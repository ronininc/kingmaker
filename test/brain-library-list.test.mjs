import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { cmdLibrary } from '../lib/bench-cli.mjs';
import { buildLibrary, LIBRARY_REPO } from '../lib/brain-library.mjs';

async function capture(args, library = buildLibrary({ now: '2026-11-03T00:00:00.000Z' }), paths = {}) {
  const oldFetch = globalThis.fetch;
  const oldLog = console.log;
  const lines = [];
  globalThis.fetch = async () => ({ ok: true, json: async () => library });
  console.log = (...parts) => lines.push(parts.join(' '));
  let code = 0;
  try { code = await cmdLibrary(paths, args); } finally {
    globalThis.fetch = oldFetch;
    console.log = oldLog;
  }
  return { code, lines, library };
}

test('the shipped library list prints the floor role picks from the public catalog', async () => {
  const { code, lines, library } = await capture(['list']);
  assert.equal(code, 0);
  assert.ok(lines.some((line) => line.includes(LIBRARY_REPO)));
  assert.ok(lines.some((line) => line.includes('updated 2026-11-03')));
  assert.ok(library.floor && library.floor.roles, 'the catalog carries the floor, not classes');
  for (const tag of Object.values(library.floor.roles)) {
    assert.ok(lines.some((line) => line.includes(tag)), `the floor's ${tag} is listed`);
  }
});

test('an unknown library verb is refused', async () => {
  const { code, lines } = await capture(['all']);
  assert.equal(code, 1);
  assert.ok(lines.some((line) => line.includes('kingmaker models library')));
});

// The published library has its picks per Mac size, with Open Jev for the decisions on every one of them.
const JEV = 'zefancai/open-jev-2b:merged-abliterated';
function sized() {
  const { floor, ...rest } = buildLibrary({ now: '2026-12-20T00:00:00.000Z' });
  const jev = { tag: JEV, slug: 'zefancai-open-jev-2b-merged-abliterated', from: 'the merge', base: null, license: 'apache-2.0', kind: 'merged-model', redistributable: true, capabilities: ['scoring'], picks: [{ class: 8, role: 'scanner' }], status: 'pick', bench: [], weights: { release: 'model-jev', size: 1.3e9, parts: [{}] } };
  return { ...rest, models: [...rest.models, jev], classes: [{ class: 8, roles: { writer: floor.roles.writer, scanner: JEV }, maxResidentGb: 3.3, context: 4096, concurrent: 1, status: 'measured' }] };
}

test('a library with picks per Mac size lists this Mac\'s, Jev among them, and says it isn\'t for chatting', async () => {
  const { code, lines, library } = await capture(['list'], sized()), said = lines.join('\n');
  assert.equal(code, 0); assert.match(said, /The picks for 8 GB Macs/); assert.match(said, /scanner +zefancai\/open-jev-2b:merged-abliterated {2}\(weights in the library\)/); assert.ok(said.includes(library.classes[0].roles.writer));
  assert.match(said, /decides and checks after the others have answered/); assert.ok(said.includes(`${library.models.length} models in all`));
});

test('list all prints the whole library, the list the launcher shows', async (t) => {
  const state = mkdtempSync(join(tmpdir(), 'km-list-all-')); t.after(() => rmSync(state, { recursive: true, force: true }));
  const { code, lines, library } = await capture(['list', 'all'], sized(), { state }), said = lines.join('\n');
  assert.equal(code, 0); assert.match(said, /Open Jev 2B abliterated \[Abliterated\] Works after the big model/); assert.match(said, /Skills \(42\)/); assert.match(said, /OpenCode \[Ready\]/);
  assert.ok(lines.length > library.models.length + 100, 'one line for each entry');
});
