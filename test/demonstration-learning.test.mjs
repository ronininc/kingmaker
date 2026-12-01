import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { learnDecodedDemonstration, observeLocalDemonstration } from '../lib/demonstration-learning.mjs';
import { parseMethodFile } from '../lib/method-conductor.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pixels = Buffer.alloc(320 * 180 * 3, 58);
const decoded = { width: 320, height: 180, frames: [{ index: 0, pixels, sha256: hash(pixels) }] };
const model = { name: 'vision-fixture', sha256: hash('synthetic model digest') };
const observation = {
  title: 'Fixture shape', outcome: 'One mesh at the origin',
  procedure: [{ frame: 0, action: 'Create a mesh at the origin' }], uncertainties: [],
  blenderWorkflow: { schema: 'kingmaker.blender-workflow/1', operations: [{ op: 'create', kind: 'cube', id: 'cube' }] },
  blenderOutcome: { exactMeshCount: 1, objects: [{ id: 'cube', type: 'MESH', position: [0, 0, 0] }] },
  outcomeFrame: 0,
};

test('sends verified PNG frames only to loopback and requires a complete streamed reply', async () => {
  const routes = [];
  const fetchImpl = async (url, options) => {
    routes.push(url);
    assert.equal(options.redirect, 'error');
    assert.equal(new URL(url).origin, 'http://127.0.0.1:11434');
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: model.name, digest: model.sha256, capabilities: ['vision'] }] });
    const request = JSON.parse(options.body);
    assert.equal(request.stream, true);
    assert.equal(request.keep_alive, 0);
    const image = Buffer.from(request.messages[0].images[0], 'base64');
    assert.equal(image.subarray(1, 4).toString(), 'PNG');
    assert.equal(image.readUInt32BE(16), 320);
    const content = JSON.stringify(observation);
    return new Response([
      JSON.stringify({ model: model.name, message: { content: content.slice(0, 30) } }),
      JSON.stringify({ model: model.name, message: { content: content.slice(30) } }),
      JSON.stringify({ model: model.name, done: true, done_reason: 'stop' }),
    ].join('\n'));
  };
  const result = await observeLocalDemonstration({ decoded, fetchImpl });
  assert.deepEqual(routes, ['http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:11434/api/chat']);
  assert.equal(result.observation.outcomeFrameSha256, decoded.frames[0].sha256);
  await assert.rejects(observeLocalDemonstration({
    decoded, fetchImpl: async url => url.endsWith('/tags')
      ? Response.json({ models: [{ name: model.name, digest: model.sha256, capabilities: ['vision'] }] })
      : new Response(JSON.stringify({ model: model.name, done: false })),
  }), /DEMONSTRATION_LOCAL_MODEL_STREAM_INCOMPLETE/);
  await assert.rejects(observeLocalDemonstration({
    decoded: { ...decoded, frames: [{ ...decoded.frames[0], sha256: 'f'.repeat(64) }] },
    fetchImpl: () => assert.fail('unverified pixels must never be sent'),
  }), /DEMONSTRATION_FRAME_EVIDENCE_INVALID/);
});

test('writes a fleet-format draft and never registers a mismatched replication', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kingmaker-learn-demo-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputSha256 = hash('fixture input only');
  const userStore = join(directory, 'methods');
  const common = { inputSha256, decoded, directory, userStore,
    record: () => {}, observe: async () => ({ observation, model }),
    scan: async text => ({ sha256: hash(text), record: { verdict: 'pass' } }) };
  const draft = await learnDecodedDemonstration({ id: randomUUID(), ...common });
  assert.equal(draft.state, 'unverified-draft');
  const text = await readFile(draft.methodPath, 'utf8');
  assert.equal(parseMethodFile(text).domain, 'demonstration');
  assert.match(text, /- blenderWorkflow: .*"kind":"cube"/);
  const refused = await learnDecodedDemonstration({ id: randomUUID(), ...common,
    replicate: async ({ methodSha256 }) => ({ methodSha256, artifactSha256: hash('fixture artifact') }),
    verify: async call => ({ ok: true, inputSha256, methodSha256: call.methodSha256, artifactSha256: hash('different artifact') }),
  });
  assert.equal(refused.state, 'unverified-draft');
  assert.equal(refused.replication, 'not-verified');
  await assert.rejects(readFile(join(userStore, 'index.json')), { code: 'ENOENT' });
  const verified = await learnDecodedDemonstration({ id: randomUUID(), ...common,
    replicate: async ({ methodPath, methodSha256 }) => {
      assert.equal(hash(await readFile(methodPath)), methodSha256);
      return { methodSha256, artifactSha256: hash('fixture artifact') };
    },
    verify: async call => {
      assert.equal(call.outcomeFrameSha256, decoded.frames[0].sha256);
      assert.deepEqual(call.observedOutcome, observation.blenderOutcome);
      return { ok: true, inputSha256, methodSha256: call.methodSha256, artifactSha256: call.result.artifactSha256 };
    },
  });
  assert.equal(verified.state, 'acquired');
  assert.match(await readFile(join(userStore, 'index.json'), 'utf8'), /independent replication verified/);
});
