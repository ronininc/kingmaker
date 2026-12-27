// The pass rule for one measured image-lane draw (lib/image-lane-measure.mjs, used by scripts/measure-image-lane.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IMAGE_MEASURE_LIMITS, measureImageLane, summarizeSamples, verdictImageRun } from '../lib/image-lane-measure.mjs';
import { parseArgs } from '../scripts/measure-image-lane.mjs';

const ok = { ok: true, ms: 90_000, file: '/tmp/x.png' };

test('a clean draw passes: picture out, swap grew 0 MB, lowest free memory 35%', () => {
  const v = verdictImageRun({ result: ok, memory: { minFreePct: 35, swapBeforeMb: 100, swapAfterMb: 100 } });
  assert.equal(v.pass, true); assert.equal(v.why, 'fits'); assert.equal(v.swapGrowthMb, 0); assert.equal(v.minFreePct, 35);
});

test('no picture fails with its reason; draw time and file do not matter', () => {
  const v = verdictImageRun({ result: { ok: false, reason: 'sd-cli exited 1' }, memory: { minFreePct: 50, swapBeforeMb: 0, swapAfterMb: 0 } });
  assert.equal(v.pass, false); assert.match(v.why, /no picture: sd-cli exited 1/);
});

test('swap growth over 256 MB fails, and exactly 256 MB passes', () => {
  const over = verdictImageRun({ result: ok, memory: { minFreePct: 40, swapBeforeMb: 200, swapAfterMb: 500 } });
  assert.equal(over.pass, false); assert.match(over.why, /swap grew 300 MB > 256 MB/); assert.equal(over.swapGrowthMb, 300);
  const edge = verdictImageRun({ result: ok, memory: { minFreePct: 40, swapBeforeMb: 0, swapAfterMb: 256 } });
  assert.equal(edge.pass, true);
  assert.equal(IMAGE_MEASURE_LIMITS.maxSwapGrowthMb, 256);
});

test('free memory at or below 10% fails as memory pressure; 11% passes', () => {
  const low = verdictImageRun({ result: ok, memory: { minFreePct: 10, swapBeforeMb: 0, swapAfterMb: 0 } });
  assert.equal(low.pass, false); assert.match(low.why, /memory pressure \(10% free <= 10%\)/);
  assert.equal(verdictImageRun({ result: ok, memory: { minFreePct: 11, swapBeforeMb: 0, swapAfterMb: 0 } }).pass, true);
});

test('missing swap or memory readings fail: the run does not count as proven', () => {
  const noSwap = verdictImageRun({ result: ok, memory: { minFreePct: 40, swapBeforeMb: null, swapAfterMb: 0 } });
  assert.equal(noSwap.pass, false); assert.match(noSwap.why, /swap growth unknown/); assert.equal(noSwap.swapGrowthMb, null);
  const noFree = verdictImageRun({ result: ok, memory: { minFreePct: null, swapBeforeMb: 0, swapAfterMb: 0 } });
  assert.equal(noFree.pass, false); assert.match(noFree.why, /free memory unknown/);
});

test('every failure names its cause, joined in one why line', () => {
  const v = verdictImageRun({ result: { ok: false, reason: 'timeout' }, memory: { minFreePct: 4, swapBeforeMb: 0, swapAfterMb: 900 } });
  assert.equal(v.pass, false);
  assert.equal(v.why, 'no picture: timeout; swap grew 900 MB > 256 MB; memory pressure (4% free <= 10%)');
});

// ── the measured flow (lib/image-lane-measure.mjs measureImageLane), with every macOS/Ollama call faked ──
const mac = { chip: 'M3', brand: 'Apple M3', ramGb: 16, model: 'Mac15,12', bandwidth: 100 };
const setup = { ready: true, bin: '/sd-cli', diffusion: '/d.gguf', vae: '/vae', llm: '/llm.gguf', out: '/pics' };
const reply = (body) => ({ ok: true, json: async () => body });
/** A fake Ollama: /api/ps lists `loaded`, /api/generate {keep_alive:0} unloads; calls are recorded in order. */
function fakeOllama(loaded = ['qwen3-abliterated:1.7b']) {
  const calls = []; let models = [...loaded];
  const fetchImpl = async (url, opts = {}) => {
    if (url.endsWith('/api/version')) return reply({ version: '0.31.1' });
    if (url.endsWith('/api/ps')) return reply({ models: models.map((name) => ({ name })) });
    if (url.endsWith('/api/generate')) { const b = JSON.parse(opts.body || '{}'); calls.push(`${b.model} keep_alive=${b.keep_alive}`); if (b.keep_alive === 0) models = models.filter((m) => m !== b.model); return reply({ done: true }); }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, calls, loaded: () => models };
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('flow: Ollama is freed first, then one draw is measured and the report is written; a clean run passes', async () => {
  const ollama = fakeOllama(['qwen3-abliterated:1.7b', 'granite4.1:3b']); const order = [];
  const writes = [];
  const r = await measureImageLane({
    mac, setup, base: 'http://127.0.0.1:11434', out: '/tmp/report.json', platform: 'darwin', osRelease: '24.0.0',
    memLevel: () => 40, swapUsedMb: () => 150, fetchImpl: ollama.fetchImpl,
    makeImage: async () => { order.push(`draw; ollama loaded: ${ollama.loaded().length ? ollama.loaded().join(',') : 'none'}`); await sleep(25); return { ok: true, ms: 90_000, file: '/pics/x.png' }; },
    writeReport: (file, text) => writes.push({ file, text }), sampleMs: 5, sleep, log: (l) => order.push(`log: ${l}`),
  });
  assert.equal(r.code, 0);
  assert.deepEqual(ollama.loaded(), [], 'both Ollama models were unloaded');
  assert.equal(ollama.calls.length, 2); assert.ok(order.some((x) => x.startsWith('draw; ollama loaded: none')), 'the draw started with no Ollama model loaded');
  assert.ok(r.report.ollama.before.includes('granite4.1:3b') && r.report.ollama.after.length === 0 && r.report.ollama.freed === true);
  assert.equal(r.report.memory.freePctBefore, 40); assert.equal(r.report.memory.minFreePct, 40); assert.equal(r.report.memory.swapBeforeMb, 150); assert.equal(r.report.memory.swapDeltaMb, 0);
  assert.ok(r.report.memory.samples >= 2, 'sampled during the draw');
  assert.deepEqual(r.report.image, { ok: true, ms: 90_000, file: '/pics/x.png' });
  assert.equal(r.report.host.chip, 'M3'); assert.equal(r.report.host.ramGb, 16); assert.equal(r.report.host.ollama, '0.31.1');
  assert.equal(r.report.verdict.pass, true); assert.equal(r.report.verdict.why, 'fits');
  assert.equal(writes.length, 1); assert.equal(writes[0].file, '/tmp/report.json'); assert.equal(JSON.parse(writes[0].text).verdict.pass, true);
  assert.ok(r.lines.some((l) => /^PASS: fits$/.test(l)));
});

test('flow: swap growth over the limit fails the run (code 1) and names the cause', async () => {
  const ollama = fakeOllama([]); let n = 0;
  const r = await measureImageLane({
    mac, setup, base: 'http://127.0.0.1:11434', out: '/tmp/r.json', platform: 'darwin',
    memLevel: () => 36, swapUsedMb: () => (n++ === 0 ? 100 : 500), // first reading is before the draw, all later ones after
    fetchImpl: ollama.fetchImpl, makeImage: async () => ({ ok: true, ms: 60_000, file: '/pics/x.png' }),
    writeReport: () => {}, sampleMs: 1000, sleep,
  });
  assert.equal(r.code, 1); assert.equal(r.report.verdict.pass, false); assert.match(r.report.verdict.why, /swap grew 400 MB > 256 MB/);
  assert.equal(r.report.memory.swapDeltaMb, 400); assert.ok(r.lines.some((l) => /^FAIL: swap grew 400 MB/.test(l)));
});

test('flow: no picture fails and keeps the image reason', async () => {
  const ollama = fakeOllama([]);
  const r = await measureImageLane({
    mac, setup, base: 'http://127.0.0.1:11434', platform: 'darwin', memLevel: () => 45, swapUsedMb: () => 0, fetchImpl: ollama.fetchImpl,
    makeImage: async () => { throw new Error('sd-cli exited 1'); }, sampleMs: 1000, sleep,
  });
  assert.equal(r.code, 1); assert.equal(r.report.image.ok, false); assert.match(r.report.verdict.why, /no picture: sd-cli exited 1/);
});

test('flow: Ollama not answering is reported, not fatal; the draw still runs', async () => {
  const r = await measureImageLane({
    mac, setup, base: 'http://127.0.0.1:11434', platform: 'darwin', memLevel: () => 45, swapUsedMb: () => 0,
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, makeImage: async () => ({ ok: true, ms: 70_000, file: '/pics/x.png' }), sampleMs: 1000, sleep,
  });
  assert.equal(r.code, 0); assert.deepEqual(r.report.ollama, { reachable: false, before: [], after: [], freed: false });
  assert.equal(r.report.image.ok, true); assert.ok(r.lines.some((l) => /Ollama is not answering/.test(l)));
});

test('flow: a model that will not unload is recorded as still loaded and the wait stops at 30 s', async () => {
  let t = 0; const sleeps = [];
  const fetchImpl = async (url) => (url.endsWith('/api/version') ? reply({ version: '0.31.1' }) : url.endsWith('/api/ps') ? reply({ models: [{ name: 'stuck:1b' }] }) : reply({ done: true }));
  const r = await measureImageLane({
    mac, setup, base: 'http://127.0.0.1:11434', platform: 'darwin', memLevel: () => 45, swapUsedMb: () => 0, fetchImpl,
    makeImage: async () => ({ ok: true, ms: 70_000, file: '/pics/x.png' }), sampleMs: 1000, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; },
  });
  assert.deepEqual(r.report.ollama, { reachable: true, before: ['stuck:1b'], after: ['stuck:1b'], freed: false });
  assert.equal(sleeps.length, 60, '30 s of 500 ms waits'); assert.equal(t, 30_000);
  assert.ok(r.lines.some((l) => /still loaded: stuck:1b/.test(l))); assert.equal(r.report.image.ok, true, 'the draw is still attempted and reported');
});

test('flow: not macOS, or the image setup missing, stops with code 2 and never draws', async () => {
  let drawn = false; const make = async () => { drawn = true; return ok; };
  const linux = await measureImageLane({ mac, setup, base: 'http://127.0.0.1:11434', platform: 'linux', makeImage: make });
  assert.equal(linux.code, 2); assert.match(linux.message, /Run it on the Mac/);
  const missing = await measureImageLane({ mac, setup: { ready: false, missing: ['bin', 'llm'] }, base: 'http://127.0.0.1:11434', platform: 'darwin', makeImage: make });
  assert.equal(missing.code, 2); assert.match(missing.message, /Missing: bin, llm/);
  assert.equal(drawn, false); assert.equal(linux.report, undefined);
});

test('flow: RAM other than 16 GB is noted in the output and recorded in the report', async () => {
  const r = await measureImageLane({
    mac: { ...mac, ramGb: 24 }, setup, base: 'http://127.0.0.1:11434', platform: 'darwin', memLevel: () => 45, swapUsedMb: () => 0,
    fetchImpl: fakeOllama([]).fetchImpl, makeImage: async () => ({ ok: true, ms: 70_000, file: '/pics/x.png' }), sampleMs: 1000, sleep,
  });
  assert.equal(r.report.host.ramGb, 24); assert.ok(r.lines.some((l) => /24 GB RAM, not 16 GB/.test(l)));
});

test('the command line: defaults, --out, --prompt, --host and --help', () => {
  assert.deepEqual(parseArgs([]), { help: false, prompt: 'a poster for taco night', out: null, host: 'http://127.0.0.1:11434' });
  assert.deepEqual(parseArgs(['--out', '/tmp/x.json', '--prompt', 'a cat', '--host', 'http://127.0.0.1:11437/']), { help: false, prompt: 'a cat', out: '/tmp/x.json', host: 'http://127.0.0.1:11437' });
  assert.equal(parseArgs(['--help']).help, true);
});

test('samples: the lowest free memory reading; null readings are skipped', () => {
  assert.deepEqual(summarizeSamples([42, null, 31, undefined, 38]), { n: 5, minFreePct: 31 });
  assert.deepEqual(summarizeSamples([]), { n: 0, minFreePct: null });
  assert.deepEqual(summarizeSamples([null]), { n: 1, minFreePct: null });
});
