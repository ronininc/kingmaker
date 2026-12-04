// test/helpers/brain-tools-binary-identify-runner.mjs — the child process
// test/brain-tools-binary-identify.test.mjs spawns (with --experimental-transform-types).
// Two modes, one process each (the brain bundle caches its add-on module per process, so the
// fail-closed scenario needs a fresh process with an empty state dir):
//
//   BRAIN_TEST_MODE=full   — the parent points KINGMAKER_STATE_DIR at a state dir whose
//                            addons/ tree this runner stages (the add-on loader's shape:
//                            k-office/current.json → <version>/lib/binary-identify.mjs), then
//                            checks manifest adoption + execution through buildBrainToolBundle.
//   BRAIN_TEST_MODE=closed — the parent points KINGMAKER_STATE_DIR at an EMPTY state dir;
//                            the tool must refuse, named, and fabricate nothing.
//
// The staged engine module is a contract fixture: it carries the companion's real inputSchema
// and answers with a canned identify record. Engine correctness (real bytes → real record) is
// proven in the K Office repo's own suite + parity run (docs/absorption-die/05); this runner
// proves the HOST side — manifest adoption, add-on resolution, execution, fail-closed hygiene.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

register('./ts-js-to-ts-loader.mjs', { parentURL: import.meta.url });

const mode = process.env.BRAIN_TEST_MODE;
const stateDir = process.env.KINGMAKER_STATE_DIR;
const target = process.env.BRAIN_TEST_TARGET;
assert.ok(stateDir, 'KINGMAKER_STATE_DIR is set by the parent test');
assert.ok(target, 'BRAIN_TEST_TARGET is set by the parent test');

const root = new URL('../../', import.meta.url);
const { BRAIN_TOOL_MANIFEST, buildBrainToolBundle } = await import(
  new URL('solomon/server/src/runtime/brain-tools.ts', root));

if (mode === 'closed') {
  const bundle = buildBrainToolBundle({ tenantId: 'brain-test' });
  const refused = await bundle.execute('kingmaker_binary_identify', { path: target });
  assert.match(refused, /Binary identify is not reachable from this turn/);
  assert.equal(bundle.calls[0].ok, false);
  console.log('BRAIN-IDENTIFY PASS closed: no add-on installed → the named refusal, no fabricated record');
  console.log('BRAIN-IDENTIFY PASS all');
  process.exit(0);
}

assert.equal(mode, 'full', 'BRAIN_TEST_MODE is full or closed');

// Stage the add-on layout the loader resolves: current.json names the version in force.
const idRoot = join(stateDir, 'addons', 'k-office');
mkdirSync(join(idRoot, '0.1.0', 'lib'), { recursive: true });
writeFileSync(join(idRoot, 'current.json'), JSON.stringify({ version: '0.1.0' }));
writeFileSync(join(idRoot, '0.1.0', 'lib', 'binary-identify.mjs'), `
export async function binaryIdentifyToolResult(args = {}) {
  if (typeof args?.path !== 'string' || !args.path) {
    return { schema: 'kingmaker.k-office/binary-identify/1', status: 'refused', refusal: 'a path is required' };
  }
  return {
    schema: 'kingmaker.k-office/binary-identify/1', status: 'ok',
    format: { name: 'Mach-O FAT' }, detections: [{ type: 'converter', name: 'lipo', basis: 'fixture basis' }],
    packed: false, fixture: true, path: args.path,
  };
}
`);

// 1. Manifest adoption: present exactly once, with the companion tool's own schema.
const entries = BRAIN_TOOL_MANIFEST.filter((t) => t.function?.name === 'kingmaker_binary_identify');
assert.equal(entries.length, 1, 'kingmaker_binary_identify is registered exactly once in BRAIN_TOOL_MANIFEST');
const fn = entries[0].function;
assert.deepEqual(fn.parameters, {
  type: 'object',
  properties: { path: { type: 'string', description: 'Path of the local file to identify.' } },
  required: ['path'],
  additionalProperties: false,
}, 'brain schema matches the companion BINARY_IDENTIFY_TOOL inputSchema exactly');
assert.match(fn.description, /Read-only/, 'manifest description carries the read-only rule');
console.log('BRAIN-IDENTIFY PASS manifest: kingmaker_binary_identify registered, schema parity with the companion tool');

// 2. Execution: the bundle runs the tool against the installed add-on copy and returns its record.
const bundle = buildBrainToolBundle({ tenantId: 'brain-test' });
const out = JSON.parse(await bundle.execute('kingmaker_binary_identify', { path: target }));
assert.equal(out.schema, 'kingmaker.k-office/binary-identify/1');
assert.equal(out.format.name, 'Mach-O FAT');
assert.equal(out.detections[0].basis, 'fixture basis', 'the record came from the installed add-on module');
assert.equal(bundle.calls.length, 1);
assert.equal(bundle.calls[0].ok, true);
console.log('BRAIN-IDENTIFY PASS execute: bundle executed the tool against the installed add-on copy');

console.log('BRAIN-IDENTIFY PASS all');
