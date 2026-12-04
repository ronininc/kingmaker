// App-path wiring for the streaming puller (fold-in item 2, 2026-11-05): `kingmaker models
// library pull` and `kingmaker models library portion` (lib/bench-cli.mjs cmdLibrary) must flow
// through lib/brain-puller.mjs — byte-range segments through the access layer — not a whole-part
// fetch. Fixture-grade: a local fetch plays the GitHub contents/release/asset APIs and the
// signed host (Range-aware, like test/brain-puller.test.mjs); OLLAMA_BIN points at a stub so the
// post-pull `ollama create` step runs without a real Ollama. No network leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdLibrary } from '../lib/bench-cli.mjs';

const PART = Buffer.alloc(300_000);
for (let i = 0; i < PART.length; i += 1) PART[i] = (i * 31 + 7) % 251;
const PART_SHA = createHash('sha256').update(PART).digest('hex');

const LIB = {
  schema: 'kingmaker.brain-library/1', updatedAt: '2026-11-05T00:00:00.000Z',
  classes: [8, 16, 24, 32, 48, 64].map((c) => ({ class: c, pack: String(c), status: 'estimate', roles: { writer: 'fixture-brain:1b' } })),
  models: [{
    tag: 'fixture-brain:1b', slug: 'fixture-brain-1b', status: 'pick', kind: 'stock', license: 'mit', redistributable: true,
    weights: { release: 'model-fixture-brain-1b', gguf: 'fixture.gguf', sha256: PART_SHA, size: PART.length, modelfile: 'Modelfile', parts: [{ name: 'part-000', size: PART.length, sha256: PART_SHA }] },
  }],
  bigOptions: [], applications: [],
};

let rangeRequests = 0;
const fixtureFetch = async (url, o = {}) => {
  const u = String(url);
  if (u.includes('/contents/library.json')) return Response.json(LIB);
  if (u.includes('/releases/tags/')) return Response.json({ assets: [
    { name: 'part-000', url: 'https://api.github.com/fixture/assets/part' },
    { name: 'Modelfile', url: 'https://api.github.com/fixture/assets/modelfile' },
  ] });
  if (u.endsWith('/assets/part')) return new Response(null, { status: 302, headers: { location: 'https://signed.fixture/part-000' } });
  if (u.endsWith('/assets/modelfile')) return new Response('FROM placeholder\nPARAMETER temperature 0.7\n', { status: 200 });
  if (u.startsWith('https://signed.fixture/')) {
    const m = /^bytes=(\d+)-(\d+)$/.exec(o.headers?.range ?? '');
    if (!m) return new Response(PART, { status: 200 });
    rangeRequests += 1;
    const [s, e] = [Number(m[1]), Number(m[2])];
    return new Response(PART.subarray(s, e + 1), { status: 206, headers: { 'content-range': `bytes ${s}-${e}/${PART.length}` } });
  }
  return new Response('', { status: 404 });
};

async function withFixture(fn) {
  const oldFetch = globalThis.fetch, oldToken = process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN, oldBin = process.env.OLLAMA_BIN;
  const dir = mkdtempSync(join(tmpdir(), 'lib-pull-'));
  const stub = join(dir, 'ollama-stub');
  writeFileSync(stub, '#!/bin/sh\nexit 0\n'); chmodSync(stub, 0o755);
  globalThis.fetch = fixtureFetch;
  process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN = 'test-token';
  process.env.OLLAMA_BIN = stub;
  const lines = []; const oldLog = console.log;
  console.log = (...p) => lines.push(p.join(' '));
  try { return await fn(dir, lines); } finally {
    console.log = oldLog; globalThis.fetch = oldFetch;
    if (oldToken === undefined) delete process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN; else process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN = oldToken;
    if (oldBin === undefined) delete process.env.OLLAMA_BIN; else process.env.OLLAMA_BIN = oldBin;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('app pull: cmdLibrary pull streams the part through the puller (range requests), assembles and hash-verifies it', async () => {
  rangeRequests = 0;
  await withFixture(async (dir, lines) => {
    const state = join(dir, 'state');
    assert.equal(await cmdLibrary({ state }, ['pull', 'fixture-brain-1b']), 0);
    const gguf = join(state, 'models', 'library', 'fixture-brain-1b', 'fixture.gguf');
    assert.ok(existsSync(gguf), 'assembled GGUF landed in the library model dir');
    assert.ok(readFileSync(gguf).equals(PART), 'assembled bytes are the catalog part, byte for byte');
    assert.ok(rangeRequests >= 1, `the part moved as range segments through the puller (${rangeRequests} range request(s)), not one whole fetch`);
    assert.ok(lines.some((l) => /streamed in segments, SHA-256 verified|already here/.test(l)), 'pull reports the puller path');
    assert.match(readFileSync(join(state, 'models', 'library', 'fixture-brain-1b', 'Modelfile'), 'utf8'), /FROM .*fixture\.gguf/);
  });
});

test('app portion: cmdLibrary portion streams exactly the named bytes through the puller', async () => {
  rangeRequests = 0;
  await withFixture(async (dir, lines) => {
    const out = join(dir, 'slice.bin');
    assert.equal(await cmdLibrary({ state: join(dir, 'state') }, ['portion', 'fixture-brain-1b', '--start', '100000', '--length', '4096', '--out', out]), 0);
    assert.ok(readFileSync(out).equals(PART.subarray(100_000, 104_096)), 'the written slice is byte-identical to that range of the part');
    assert.equal(rangeRequests, 1, 'exactly one range request moved the portion — nothing more');
    assert.ok(lines.some((l) => /streamed 4096 bytes through the puller/.test(l)));
  });
});
