import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { learnDecodedDemonstration, observeLocalDemonstration } from '../lib/demonstration-learning.mjs';
import { intakeDemonstration } from '../lib/demonstration-intake.mjs';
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

test('compiles vision evidence through local Open JEV and applies the same observation check', async () => {
  const compiler = { name: 'open-jev-2b:q4', digest: hash('compiler') };
  const transcript = [{ timestamp: '0:05', text: 'Create a cube' }];
  const result = await observeLocalDemonstration({
    decoded: { ...decoded, transcript },
    model: model.name,
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, 'http://127.0.0.1:11434');
      if (url.endsWith('/tags')) return Response.json({ models: [{ name: model.name, digest: model.sha256, capabilities: ['vision'] }, compiler] });
      const request = JSON.parse(init.body);
      if (request.model === compiler.name) {
        assert.equal(request.messages[1].images, undefined);
        assert.deepEqual(JSON.parse(request.messages[1].content).transcript, transcript);
        assert.deepEqual(request.format.properties.procedure.items.properties.frame, { type: 'integer', minimum: 0, maximum: 0 });
        assert.deepEqual(request.format.properties.outcomeFrame, { type: 'integer', minimum: 0, maximum: 0 });
        return Response.json({ model: compiler.name, done: true, done_reason: 'stop', message: { content: JSON.stringify(observation) } });
      }
      const raw = { ...observation, procedure: [{ frame: 9, action: 'Create a cube' }] };
      return new Response(JSON.stringify({ model: model.name, done: true, done_reason: 'stop', message: { content: JSON.stringify(raw) } }));
    },
  });
  assert.equal(result.compiler.sha256, compiler.digest);
  assert.equal(result.observation.blenderWorkflow.operations[0].kind, 'cube');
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
  const registered = parseMethodFile(await readFile(verified.methodPath, 'utf8'));
  assert.equal(registered.steps[0].type, 'replicate-blender');
  assert.equal(registered.steps[1].template, '{{answer.artifactPath}}');
  assert.match(await readFile(join(userStore, 'index.json'), 'utf8'), /independent replication verified/);
});

test('compact watch intake passes pinned pixels and timestamped captions to the local learner', async t => {
  const state = await mkdtemp(join(tmpdir(), 'kingmaker-compact-intake-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const id = randomUUID();
  const dir = join(state, 'compact-watch');
  await mkdir(dir);
  const evidence = {
    watched: true, trigger: 'pane-url-drop', source: 'https://www.youtube.com/watch?v=Y99L5YC-Uw0',
    result: 'Fixture scene', durationSeconds: 30,
    transcript: [{ timestamp: '0:05', text: 'A mesh appears' }],
    frames: [{ timestampMs: 5000, rgb: pixels.toString('base64'), sha256: hash(pixels) }],
  };
  const file = join(dir, id + '.json');
  await writeFile(file, JSON.stringify(evidence));
  const reference = { compactWatchId: id };
  const options = { reference, runtimeHome: state, state };
  const name = process.env.KINGMAKER_LEARNER_VISION_MODEL || 'huihui_ai/qwen3.5-abliterated:2b';
  const mockedFetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).origin, 'http://127.0.0.1:11434');
    if (url.endsWith('/tags')) return Response.json({ models: [{ name, digest: model.sha256, capabilities: ['vision'] }] });
    const request = JSON.parse(init.body);
    assert.equal(request.model, name);
    assert.match(request.messages[0].content, /0:05.*A mesh appears/);
    assert.equal(request.messages[0].images.length, 1);
    const { blenderWorkflow, blenderOutcome, outcomeFrame, ...draft } = observation;
    return new Response([
      JSON.stringify({ model: name, message: { content: JSON.stringify(draft) } }),
      JSON.stringify({ model: name, done: true, done_reason: 'stop' }),
    ].join('\n'));
  });

  evidence.frames[0].sha256 = 'f'.repeat(64);
  await writeFile(file, JSON.stringify(evidence));
  await assert.rejects(intakeDemonstration(options), /COMPACT_WATCH_FRAME_PIN_MISMATCH/);
  assert.equal(mockedFetch.mock.callCount(), 0);

  evidence.frames[0].sha256 = hash(pixels);
  await writeFile(file, JSON.stringify(evidence));
  const receipt = await intakeDemonstration(options);
  assert.equal(receipt.watched, true);
  assert.equal(receipt.transcriptRows, 1);
  assert.equal(receipt.state, 'unverified-draft');
  assert.equal(receipt.replication, 'not-run');
  assert.match(await readFile(receipt.methodPath, 'utf8'), /Fixture shape/);
  assert.equal(mockedFetch.mock.callCount(), 2);

  const engineId = randomUUID();
  await writeFile(join(dir, engineId + '.json'), JSON.stringify({ ...evidence, trigger: 'engine-url-intake' }));
  const engineReceipt = await intakeDemonstration({ ...options, reference: { compactWatchId: engineId } });
  assert.equal(engineReceipt.watched, true);
  assert.equal(engineReceipt.trigger, 'engine-url-intake');
  assert.equal(mockedFetch.mock.callCount(), 4);
});

test('physical printer demonstrations write a gated method without a callable step', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kingmaker-printer-gate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const userStore = join(directory, 'methods');
  const result = await learnDecodedDemonstration({
    id: randomUUID(), inputSha256: hash('watched source'), directory, userStore,
    decoded: { ...decoded, title: 'First print tutorial',
      transcript: [{ timestamp: '0:07', text: 'Switch on the printer.' },
        { timestamp: '0:34', text: 'Load the filament.' }] },
    record: () => {},
    observe: async () => ({ model, observation: { ...observation, outcome: 'The printer is powered on.' } }),
    replicate: () => assert.fail('printer-gated demonstrations must not replicate'),
  });
  assert.equal(result.state, 'hardware-gated');
  assert.deepEqual(result.hardware.missing, ['admitted 3D printer']);
  const method = await readFile(result.methodPath, 'utf8');
  assert.match(method, /3D printer/);
  assert.doesNotMatch(method, /```kingmaker-method/);
  await assert.rejects(readFile(join(userStore, 'index.json')), { code: 'ENOENT' });
});
