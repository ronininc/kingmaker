// Production hunter binding (lib/production-hunter.mjs) — the seam in lib/request-path.mjs
// wired to the REAL puller (lib/brain-puller.mjs pullPortion). The pull leg here runs
// pullPortion itself against a local fixture GitHub (asset API 302 → signed URL →
// Range-aware host, the brain-puller.test.mjs pattern): the bytes that move are real
// range fetches through the production code path; only the host is local. The LIVE leg
// against the real private repo is scripts/task-identity-live-proof.mjs (proof output in
// proof/task-identity-live-proof-output.txt).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createProductionHunter, createProductionRequestPath, hunterTarget } from '../lib/production-hunter.mjs';
import { sha256OfBytes } from '../lib/brain-puller.mjs';

// A deterministic 400,000-byte "part" standing in for the serving brain's first part.
const PART = Buffer.alloc(400_000);
for (let i = 0; i < PART.length; i += 1) PART[i] = (i * 17 + 3) % 241;
const PART_SHA = createHash('sha256').update(PART).digest('hex');

let server, base, rangeRequests = 0, rangeBytes = 0;
before(async () => {
  server = createServer((req, res) => {
    if (req.url.startsWith('/repos/')) {
      // The release lookup (libraryReleaseAssets shape): one asset, the fixture part.
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ assets: [{ name: 'brain.gguf.part-000', url: `${base}/asset` }] }));
      return;
    }
    if (req.url === '/asset') { res.writeHead(302, { location: `${base}/signed` }); res.end(); return; }
    if (req.url === '/signed') {
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
      if (!m) { res.writeHead(400); res.end(); return; }
      rangeRequests += 1;
      const [s, e] = [Number(m[1]), Number(m[2])];
      rangeBytes += e - s + 1;
      res.writeHead(206, { 'content-range': `bytes ${s}-${e}/${PART.length}`, 'content-length': e - s + 1 });
      res.end(PART.subarray(s, e + 1));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// pullPortion resolves the release through libraryReleaseAssets, which builds its URL
// from LIBRARY_API — the fixture intercepts at fetchImpl: GitHub API calls are answered
// by the local server, everything else goes to the real fetch against the local server.
const fixtureFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.github.com/')) return fetch(`${base}/repos/lookup`, opts);
  return fetch(url, opts);
};

const LIB = {
  schema: 'kingmaker.brain-library/1',
  classes: [{ class: 24, roles: { writer: 'serve:8b', coder: 'pointer:7b' } }],
  models: [
    {
      tag: 'serve:8b', slug: 'serve-8b', status: 'pick', kind: 'abliterated', license: 'apache-2.0',
      weights: { release: 'model-serve-8b', sha256: 'a'.repeat(64), parts: [{ name: 'brain.gguf.part-000', size: PART.length, sha256: PART_SHA }] },
    },
    { tag: 'pointer:7b', slug: 'pointer-7b', status: 'pick', kind: 'stock', license: 'mit', weights: null },
  ],
  bigOptions: [],
};

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };

test('hunterTarget: the role pick for the profile class is the hunt target', () => {
  assert.equal(hunterTarget(LIB, { profileClass: 24, role: 'writer' }).model.slug, 'serve-8b');
  assert.equal(hunterTarget(LIB, { profileClass: 24, role: 'coder' }).model.slug, 'pointer-7b');
  assert.equal(hunterTarget(LIB, { profileClass: 99, role: 'writer' }).model, null);
});

test('production hunter: a DIFFERENT task pulls a REAL portion through pullPortion (exact bytes, exact range)', async () => {
  rangeRequests = 0; rangeBytes = 0;
  const hunt = createProductionHunter({ library: LIB, profileClass: 24, portionBytes: 65_536, pullOpts: { token: 'fixture', fetchImpl: fixtureFetch } });
  const r = await hunt(TASK, { fingerprint: 'f'.repeat(64) });
  assert.equal(r.fired, true);
  assert.equal(r.via, 'production-puller');
  assert.equal(r.pulled, true);
  assert.equal(r.slug, 'serve-8b');
  assert.equal(r.bytesMoved, 65_536);
  assert.equal(r.sha256, sha256OfBytes(PART.subarray(0, 65_536)), 'the pulled bytes are the part\'s real first portion');
  assert.equal(r.verification, 'UNVERIFIED', 'a lone portion states its verification honestly');
  assert.equal(rangeRequests, 1, 'exactly one range request moved');
  assert.equal(rangeBytes, 65_536, 'exactly the portion moved — not the whole part');
  // A second hunt for the same brain/portion in this instance pulls nothing again.
  const again = await hunt({ text: 'Another new task for the same serving brain', role: 'writer' }, { fingerprint: 'e'.repeat(64) });
  assert.equal(again.cached, true);
  assert.equal(again.bytesMoved, 0);
  assert.equal(rangeRequests, 1);
});

test('production hunter: a pointer pick pulls nothing and says why; a pull failure is data, not a throw', async () => {
  const hunt = createProductionHunter({ library: LIB, profileClass: 24, pullOpts: { token: 'fixture', fetchImpl: fixtureFetch } });
  const pointer = await hunt({ text: 'Code something new', role: 'coder' }, { fingerprint: 'd'.repeat(64) });
  assert.equal(pointer.pulled, false);
  assert.match(pointer.reason, /pointer model/);

  const failing = createProductionHunter({
    library: LIB, profileClass: 24,
    pullImpl: async () => { throw Object.assign(new Error('GitHub answered 429 (asset API); hard stop, not retried'), { code: 'RATE_LIMITED' }); },
  });
  const r = await failing(TASK, { fingerprint: 'c'.repeat(64) });
  assert.equal(r.pulled, false);
  assert.equal(r.code, 'RATE_LIMITED');
  assert.match(r.reason, /429/);
});

test('production request path end-to-end: DIFFERENT pulls for real, the repeat serves warm with NO pull', async () => {
  rangeRequests = 0; rangeBytes = 0;
  const ollamaFetch = async () => {
    const body = { message: { content: 'a drawn answer' }, prompt_eval_count: 7, eval_count: 3 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const socketLib = {
    schema: 'kingmaker.brain-library/1',
    classes: [{ class: 24, roles: { writer: 'serve:8b' } }],
    models: [{ tag: 'serve:8b', status: 'pick', kind: 'stock', license: 'mit', weights: null }],
    bigOptions: [],
  };
  const socket = createBrainSocket({ library: socketLib, rackOptions: { env: {}, meter: () => {} }, installed: ['serve:8b'], fetchImpl: ollamaFetch });
  // No hunt passed: the factory wires the production hunter by default.
  const path = createProductionRequestPath({
    socket, corpus: createTaskCorpus({ file: ':memory:' }), library: LIB, profileClass: 24,
    portionBytes: 32_768, pullOpts: { token: 'fixture', fetchImpl: fixtureFetch },
  });
  const cold = await path.run(TASK);
  assert.equal(cold.ok, true);
  assert.equal(cold.identity.verdict, 'DIFFERENT');
  assert.equal(cold.huntFired, true);
  assert.equal(cold.hunt.via, 'production-puller');
  assert.equal(cold.hunt.pulled, true);
  assert.equal(cold.hunt.bytesMoved, 32_768);
  assert.equal(rangeBytes, 32_768);

  const warm = await path.run(TASK);
  assert.equal(warm.ok, true);
  assert.equal(warm.identity.verdict, 'SAME');
  assert.equal(warm.servedFrom, 'corpus');
  assert.equal(warm.huntFired, false);
  assert.equal(rangeBytes, 32_768, 'the warm repeat moved no further bytes — no pull');
  assert.equal(rangeRequests, 1);
});
