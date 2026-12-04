import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// VISION GROUNDING LANE — the license-clean (MIT Florence-2) replacement for the outcome of the
// non-commercial nvidia/LocateAnything-3B. Proven hermetically with a MOCK provider: the lane is
// seam-first, so single-pass multi-region grounding, defensive sanitization, fail-OPEN (absent /
// throwing provider) and fail-CLOSED (bad request) are all verified with ZERO model / python.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const lane: any = await import(join(root, 'server/src/runtime/vision-grounding-lane.ts'));
  const consumers: any = await import(join(root, 'server/src/runtime/vision-grounding-consumers.ts'));
  const {
    groundRegions, registerGroundingProvider, isGroundingAvailable, sanitizeRegions,
  } = lane;
  const { associateResearchRegion, placeRenderTargets, groundUiElement, regionCenter } = consumers;

  const IMG = { imageBase64: 'AAECAw==' };

  // ── 1. Fail-OPEN with no provider: honest, empty, never a fabricated box ──
  registerGroundingProvider(null);
  assert.equal(await isGroundingAvailable(), false, 'no provider => unavailable');
  let r = await groundRegions({ ...IMG, query: 'the Send button', task: 'phrase-grounding' });
  assert.equal(r.available, false);
  assert.deepEqual(r.regions, []);
  assert.match(r.reason, /vision_grounding_unavailable/, 'unavailable reason is truthful');

  // ── 2. Fail-CLOSED on a bad request: structured reason, provider NEVER called ──
  let providerCalls = 0;
  registerGroundingProvider({
    id: 'mock', isAvailable: () => true,
    async ground() { providerCalls += 1; return { regions: [] }; },
  });
  for (const bad of [
    { task: 'phrase-grounding' },                                   // no image
    { ...IMG, task: 'nope' },                                       // unknown task
    { ...IMG, task: 'phrase-grounding' },                          // task needs query, none
    { imagePath: '/a.png', imageBase64: 'AA==', task: 'region-caption' }, // BOTH image sources
  ] as any[]) {
    const res = await groundRegions(bad);
    assert.equal(res.available, false, `bad request rejected: ${JSON.stringify(bad)}`);
    assert.match(res.reason, /invalid_request/, 'bad request => invalid_request reason');
  }
  assert.equal(providerCalls, 0, 'fail-closed must not call the provider');
  // ocr-region is QUERYLESS — a missing query must NOT be an invalid_request (it should reach the
  // provider, which here is present and returns []).
  const ocr = await groundRegions({ ...IMG, task: 'ocr-region' } as any);
  assert.ok(!/invalid_request/.test(ocr.reason ?? ''), 'ocr-region without a query is valid (queryless task)');
  assert.equal(providerCalls, 1, 'a valid queryless ocr-region request reaches the provider');
  providerCalls = 0;

  // ── 3. Single-pass MULTI-region (the parallel-box outcome): one call returns them all ──
  registerGroundingProvider({
    id: 'mock', isAvailable: () => true,
    async ground() {
      // deliberately out of score order + one malformed + one zero-area + one out-of-range
      return { regions: [
        { label: 'button', box: [0.10, 0.20, 0.30, 0.10], score: 0.7 },
        { label: 'field', box: [0.50, 0.50, 0.20, 0.20], score: 0.95 },
        { label: 'bad', box: [0.1, 0.1, 'x', 0.1], score: 0.9 },      // malformed -> dropped
        { label: 'zero', box: [0.1, 0.1, 0, 0.1], score: 0.9 },       // zero area -> dropped
        { label: 'overflow', box: [0.9, 0.9, 0.5, 0.5], score: 0.3 }, // clamped to fit frame
      ] };
    },
  });
  assert.equal(await isGroundingAvailable(), true);
  r = await groundRegions({ ...IMG, query: 'controls', task: 'open-vocab-detection' });
  assert.equal(r.available, true);
  assert.equal(r.provider, 'mock');
  assert.equal(r.regions.length, 3, 'malformed + zero-area dropped, 3 valid remain');
  assert.equal(r.regions[0].label, 'field', 'sorted score-descending (0.95 first)');
  assert.equal(r.regions[1].label, 'button');
  // overflow box clamped inside 0..1
  const of = r.regions.find((x: any) => x.label === 'overflow');
  assert.ok(of.box[0] + of.box[2] <= 1 + 1e-9 && of.box[1] + of.box[3] <= 1 + 1e-9, 'box clamped to frame');
  assert.ok(typeof r.latencyMs === 'number' && r.latencyMs >= 0);

  // ── 4. Fail-OPEN when the provider THROWS: honest, empty, reason carries the failure ──
  registerGroundingProvider({
    id: 'boom', isAvailable: () => true,
    async ground() { throw new Error('sidecar exploded'); },
  });
  r = await groundRegions({ ...IMG, query: 'x', task: 'phrase-grounding' });
  assert.equal(r.available, false);
  assert.deepEqual(r.regions, []);
  assert.match(r.reason, /vision_grounding_failed.*sidecar exploded/);

  // ── 5. sanitizeRegions is pure + defensive (the contract every consumer trusts) ──
  assert.deepEqual(sanitizeRegions('not-an-array'), []);
  assert.deepEqual(sanitizeRegions([{ box: [0, 0, 2, 2], score: 5 }]), [
    { label: 'region', box: [0, 0, 1, 1], score: 1 },
  ], 'clamps coords + score, default label');
  assert.equal(sanitizeRegions([
    { box: [0, 0, 0.1, 0.1], score: 0.1 }, { box: [0, 0, 0.2, 0.2], score: 0.2 },
    { box: [0, 0, 0.3, 0.3], score: 0.3 },
  ], 2).length, 2, 'maxRegions cap honored');

  // ── 6. Consumers return the shared GroundedTarget + correct center math ──
  registerGroundingProvider({
    id: 'mock', isAvailable: () => true,
    async ground() { return { regions: [{ label: 'the Send button', box: [0.4, 0.4, 0.2, 0.2], score: 0.9 }] }; },
  });
  const ui = await groundUiElement({ ...IMG, description: 'the Send button' });
  assert.equal(ui.available, true);
  assert.equal(ui.best.label, 'the Send button');
  assert.deepEqual(regionCenter(ui.best), [0.5, 0.5], 'center = box origin + half extent');
  const research = await associateResearchRegion({ ...IMG, passage: 'net revenue rose 12%' });
  assert.equal(research.available, true);
  assert.ok(research.best && research.regions.length >= 1);
  const map = await placeRenderTargets({ ...IMG, classes: 'stadium, river' });
  assert.equal(map.available, true);

  // consumers fail open too
  registerGroundingProvider(null);
  const gone = await groundUiElement({ ...IMG, description: 'anything' });
  assert.equal(gone.available, false);
  assert.equal(gone.best, null);
  assert.deepEqual(gone.regions, []);

  console.log('PASS vision-grounding-lane — single-pass multi-region grounding (the MIT Florence-2 parallel-box outcome, not the non-commercial LocateAnything-3B); defensive sanitize (clamp/drop/cap/sort); fail-OPEN on absent+throwing provider; fail-CLOSED on bad request (provider never called); 3 consumers (research / maps-render / ghost-os) share one normalized region contract + center math.');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
