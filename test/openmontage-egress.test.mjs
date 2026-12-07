import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectMeshSource } from '../lib/mesh-sentinel.mjs';

test('OpenMontage size exemptions are constrained to the reviewed path and hash', async () => {
  const events = [];
  const args = { payload: Buffer.alloc(0), record: event => events.push(event) };
  assert.equal((await inspectMeshSource({ ...args, openMontagePath: 'lib/__init__.py' })).length, 0);
  assert.equal(events[0].event, 'flow-allowed-by-exemption');
  await assert.rejects(inspectMeshSource(args), /MESH_SOURCE_SIZE_REFUSED/);
  await assert.rejects(inspectMeshSource({ ...args, openMontagePath: 'different/__init__.py' }), /MESH_SOURCE_SIZE_REFUSED/);
  await assert.rejects(inspectMeshSource({
    ...args, payload: Buffer.from('different bytes'), openMontagePath: 'lib/__init__.py', maxBytes: 1,
  }), /MESH_SOURCE_SIZE_REFUSED/);
});

test('reviewed provider exemptions pin a path, digest and explicit rules', async () => {
  const { entries } = JSON.parse(await readFile(new URL('../lib/openmontage-egress-exemptions.json', import.meta.url)));
  const heygen = entries.find(entry => entry.path === '.agents/skills/hyperframes-media/scripts/lib/heygen.mjs');
  assert.match(heygen.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(heygen.rules, ['behavior-covert-exfiltration']);
  assert.match(heygen.ruleReasons['behavior-covert-exfiltration'], /HeyGen/);
  assert.equal(entries.some(entry => /curl-examples/i.test(entry.path)), false);
  const quarantine = await mkdtemp(join(tmpdir(), 'kingmaker-openmontage-hold-'));
  try {
    const events = [];
    const result = await inspectMeshSource({
      payload: Buffer.from('unexpected bytes'), openMontagePath: 'scripts/backlot_visual_eval.py',
      quarantine, record: event => events.push(event),
      scanner: async (_text, _name, hash) => ({ format: 'scripture-armor-scan/1', target_sha256: hash,
        target_class: 'source', verdict: 'critical', findings: [{ rule: 'src-shell-eval', severity: 'high' }] }),
    });
    assert.equal(result, null);
    assert.equal(events.at(-1).event, 'flow-contained');
  } finally {
    await rm(quarantine, { recursive: true, force: true });
  }
});
