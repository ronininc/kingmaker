// scripts/app-stream-demo.mjs — fold-in item 2 demonstration (2026-11-05), FIXTURE-GRADE.
// Runs the APP ENTRY (lib/bench-cli.mjs cmdLibrary — `kingmaker models library …`) end to end
// against a local fixture that plays the GitHub contents/release/asset APIs and the signed
// Range host, exactly like test/brain-library-pull.test.mjs:
//   1. list    — brains listed through the access layer (lib/brain-library.mjs libraryFetchFile)
//   2. portion — exactly 4,096 named bytes streamed through lib/brain-puller.mjs pullPortion
//   3. pull    — a 17,000,000-byte part streamed through downloadPartResumable in 8 MiB range
//                segments (counted below), assembled, SHA-256-verified, handed to Ollama
//                (OLLAMA_BIN stub — no real Ollama on this machine)
// The live leg to the private repo ronininc/kingmaker-brain-library is NOT run here: the single
// GitHub lane is held by another job. scripts/streaming-puller-proof.mjs is that live run.
// Usage: node scripts/app-stream-demo.mjs
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdLibrary } from '../lib/bench-cli.mjs';

const PART = Buffer.alloc(17_000_000);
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

let rangeRequests = 0; const ranges = [];
globalThis.fetch = async (url, o = {}) => {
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
    rangeRequests += 1; ranges.push(`${m[1]}-${m[2]}`);
    const [s, e] = [Number(m[1]), Number(m[2])];
    return new Response(PART.subarray(s, e + 1), { status: 206, headers: { 'content-range': `bytes ${s}-${e}/${PART.length}` } });
  }
  return new Response('', { status: 404 });
};
process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN = 'fixture-token-never-real';

const dir = mkdtempSync(join(tmpdir(), 'app-stream-demo-'));
const stub = join(dir, 'ollama-stub');
writeFileSync(stub, '#!/bin/sh\necho "ollama-stub: create $1"\nexit 0\n'); chmodSync(stub, 0o755);
process.env.OLLAMA_BIN = stub;
const state = join(dir, 'state');
try {
  console.log('═══ 1 — LIST through the app entry (access layer) ═══');
  console.log(`exit=${await cmdLibrary({ state }, ['list'])}`);
  console.log('\n═══ 2 — PORTION through the app entry (puller portion seam) ═══');
  const slice = join(dir, 'slice.bin');
  console.log(`exit=${await cmdLibrary({ state }, ['portion', 'fixture-brain-1b', '--start', '10000000', '--length', '4096', '--out', slice])}`);
  console.log(`slice byte-identical to part[10000000..10004095]: ${readFileSync(slice).equals(PART.subarray(10_000_000, 10_004_096))}`);
  console.log(`range requests so far: ${rangeRequests} (${ranges.join(', ')})`);
  console.log('\n═══ 3 — PULL through the app entry (puller resumable streaming) ═══');
  const before = rangeRequests;
  console.log(`exit=${await cmdLibrary({ state }, ['pull', 'fixture-brain-1b'])}`);
  const gguf = join(state, 'models', 'library', 'fixture-brain-1b', 'fixture.gguf');
  console.log(`assembled GGUF present: ${existsSync(gguf)} · bytes ${readFileSync(gguf).length} · sha256 matches catalog: ${createHash('sha256').update(readFileSync(gguf)).digest('hex') === PART_SHA}`);
  console.log(`pull moved the part in ${rangeRequests - before} range segment(s): ${ranges.slice(before).join(', ')}`);
  console.log('\nDEMO COMPLETE — fixture-grade: the live private-repo leg awaits the GitHub lane (scripts/streaming-puller-proof.mjs).');
} finally { rmSync(dir, { recursive: true, force: true }); }
