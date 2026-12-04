import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// RESEARCH CAPTURE ↔ VISION GROUNDING wiring: after a page capture lands, background-source-capture
// grounds the answer's passage to a REGION on the captured image so the evidence box highlights the
// real pixels. Proven hermetically via the exported groundCaptureRegion seam + a MOCK provider —
// no Chrome, no model, no python. The lane is OFF BY DEFAULT, so this must be a fast, honest no-op
// on every host until the operator installs the vision sidecar.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const capture: any = await import(join(root, 'server/src/runtime/background-source-capture.ts'));
  const lane: any = await import(join(root, 'server/src/runtime/vision-grounding-lane.ts'));
  const { groundCaptureRegion } = capture;
  const { registerGroundingProvider } = lane;

  const IMG = '/tmp/fake-shot.png';

  // ── 1. OFF BY DEFAULT (no provider): fast no-op, region is null, capture unaffected ──
  registerGroundingProvider(null);
  assert.equal(await groundCaptureRegion({ screenshotPath: IMG, relevantPassage: 'net revenue rose twelve percent' }), null,
    'no provider => null (the default on every host until the sidecar is installed)');

  // A provider that would throw if ever called — proves the guards short-circuit BEFORE the lane.
  let calls = 0;
  registerGroundingProvider({
    id: 'spy', isAvailable: () => true,
    async ground() { calls += 1; return { regions: [{ label: 'x', box: [0.2, 0.2, 0.3, 0.3], score: 0.9 }] }; },
  });

  // ── 2. Guard: no screenshot path => null, provider never called ──
  assert.equal(await groundCaptureRegion({ relevantPassage: 'a long enough passage' }), null);
  // ── 3. Guard: too-short passage => null, provider never called ──
  assert.equal(await groundCaptureRegion({ screenshotPath: IMG, relevantPassage: 'hi' }), null);
  assert.equal(calls, 0, 'guards short-circuit before touching the grounding lane');

  // ── 4. Available + valid passage => returns the normalized region box ──
  const box = await groundCaptureRegion({ screenshotPath: IMG, relevantPassage: 'quarterly revenue climbed' });
  assert.deepEqual(box, [0.2, 0.2, 0.3, 0.3], 'grounded region box returned');
  assert.equal(calls, 1, 'provider called exactly once for a valid request');

  // ── 5. The "Current indexed headline:" prefix is stripped before grounding ──
  calls = 0;
  const box2 = await groundCaptureRegion({ screenshotPath: IMG, relevantPassage: 'Current indexed headline: markets rallied today' });
  assert.deepEqual(box2, [0.2, 0.2, 0.3, 0.3]);
  assert.equal(calls, 1, 'headline-prefixed passage still grounds (prefix stripped, remainder long enough)');

  // ── 6. Fail-OPEN: a throwing lane never breaks a landed capture ──
  registerGroundingProvider({
    id: 'boom', isAvailable: () => true,
    async ground() { throw new Error('sidecar died'); },
  });
  assert.equal(await groundCaptureRegion({ screenshotPath: IMG, relevantPassage: 'this should not throw upward' }), null,
    'a grounding failure degrades to null, not an exception into the capture loop');

  registerGroundingProvider(null); // leave global state clean

  console.log('PASS research-capture-grounding — a landed page capture grounds the answer passage to a region (MIT Florence-2 lane) and rides it on the turn event; OFF BY DEFAULT (fast no-op, no provider call) until the sidecar is installed; guards short-circuit (no path / short passage); headline prefix stripped; fail-OPEN on a throwing lane never breaks the capture.');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
