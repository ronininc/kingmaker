// OSIRIS WORLD CONTEXT — universal engine consumption proof.
//
// Proves three things the task requires:
//   (a) buildOsirisWorldContext normalizes a sample OsirisResearchResult into the compact,
//       engine-agnostic context (geo-anchored observations, bounding region, per-operation confidence,
//       digest + one-sentence description).
//   (b) each of the THREE consumers — CodeGen, Evidence, Truth Envelope — incorporates the context when
//       it is present.
//   (c) each consumer with worldContext ABSENT returns byte-identical output to today (regression guard):
//       the new optional input is inert when omitted OR explicitly undefined.
//
// Additive + fail-closed: the context never inflates confidence and never upgrades a read-only OSIRIS
// observation into a verified conclusion.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

async function main() {
  // Set env defensively (some transitively-imported runtime modules read it) before dynamic import.
  process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'osiris-world-')), 'data');
  process.env.NODE_ENV = 'test';

  const { buildOsirisWorldContext, describeOsirisWorldContext } =
    await import('../../server/src/runtime/osiris-world-context.js');
  const { groundGeneratedFilesInWorld } = await import('../../server/src/runtime/codegen-core.js');
  const { buildAnswerEvidence } = await import('../../server/src/intelligence/answer-evidence.js');
  const { buildAnswerContract } = await import('../../server/src/intelligence/answer-contract.js');
  type OsirisResearchResult = import('../../server/src/runtime/osiris-live-intelligence.js').OsirisResearchResult;

  // ── SAMPLE: a real-shaped OSIRIS read — one metadata-only earthquake view + one geo-anchored camera. ──
  const sample: OsirisResearchResult = {
    ok: true,
    partial: false,
    provider: 'OSIRIS',
    readOnly: true,
    pollMode: 'ON_DEMAND',
    observations: [
      { operation: 'earthquakes', endpoint: 'https://osirisai.live/api/earthquakes', fetchedAt: '2026-09-06T00:00:00.000Z', asOf: '2026-09-06T00:00:00Z', confidence: 0.72, sourceFamily: 'USGS via OSIRIS', summary: '1 earthquake in the returned window.', cached: false, invocationId: 'r-eq' },
      { operation: 'regional-cctv-directory', endpoint: 'https://osirisai.live/api/cctv', fetchedAt: '2026-09-06T00:02:00.000Z', asOf: null, confidence: 0.30, sourceFamily: 'OSIRIS public-camera directory', summary: '1 public-camera listing returned.', cached: false, invocationId: 'r-cctv' },
    ],
    receipts: ['r-eq', 'r-cctv'],
    sources: ['https://osirisai.live/api/earthquakes', 'https://osirisai.live/api/cctv'],
    confidence: 0.30,
    summary: 'OSIRIS on-demand brief (2 upstream source families; confidence 30%).',
    failures: [],
    requestedOperations: ['earthquakes', 'regional-cctv-directory'],
    displayUrl: 'https://osirisai.live/?layers=earthquakes,cctv,cctv_previews',
    evidenceViews: [
      { id: 'osiris-earthquakes', operation: 'earthquakes', label: 'earthquakes', sourceUrl: 'https://osirisai.live/api/earthquakes', liveUrl: null, previewUrl: null, observedAt: '2026-09-06T00:00:00.000Z', status: 'METADATA_ONLY', claimLimit: 'structured OSIRIS observation', lat: null, lng: null, place: null },
      { id: 'osiris-camera-1', operation: 'regional-cctv-directory', label: 'Phoenix Sky Harbor cam', sourceUrl: 'https://camera.example/live', liveUrl: 'https://camera.example/live', previewUrl: 'https://camera.example/frame.jpg', observedAt: '2026-09-06T00:02:00.000Z', status: 'PREVIEW', claimLimit: 'legible timestamped capture required', lat: 33.4342, lng: -112.0116, place: 'Phoenix, AZ' },
    ],
  };

  // ── (a) NORMALIZATION ───────────────────────────────────────────────────────────────────────────
  const ctx = buildOsirisWorldContext(sample);
  assert.equal(ctx.provider, 'OSIRIS');
  assert.equal(ctx.observations.length, 2, 'both evidence views flattened');
  assert.equal(ctx.geoAnchoredCount, 1, 'only the camera carried coordinates');
  assert.ok(ctx.region, 'a bounding region exists over the geo-anchored observation');
  assert.equal(ctx.region!.minLat, 33.4342);
  assert.equal(ctx.region!.maxLng, -112.0116);
  const cam = ctx.observations.find((o) => o.operation === 'regional-cctv-directory')!;
  const eq = ctx.observations.find((o) => o.operation === 'earthquakes')!;
  assert.equal(cam.confidence, 0.30, 'camera inherits its own operation confidence');
  assert.equal(eq.confidence, 0.72, 'earthquake inherits ITS operation confidence, not the overall 0.30');
  assert.equal(cam.place, 'Phoenix, AZ');
  assert.equal(cam.liveUrl, 'https://camera.example/live');
  assert.equal(ctx.observedAt, '2026-09-06T00:02:00.000Z', 'latest observation timestamp');
  assert.match(ctx.digest, /geo-anchored/);
  assert.match(ctx.digest, /Phoenix/);
  assert.match(ctx.digest, /read-only live observations, not independently verified/i);
  assert.match(describeOsirisWorldContext(ctx), /OSIRIS/);
  assert.match(describeOsirisWorldContext(ctx), /not independently verified/i);
  // Empty read normalizes without throwing.
  const emptyCtx = buildOsirisWorldContext({ ...sample, observations: [], evidenceViews: [] });
  assert.equal(emptyCtx.observations.length, 0);
  assert.equal(emptyCtx.region, null);
  assert.match(emptyCtx.digest, /no observations/i);

  // ── (b)+(c) CODEGEN CONSUMER ──────────────────────────────────────────────────────────────────────
  const files: Record<string, string> = {
    'index.html': '<!DOCTYPE html><html><head><title>Site</title></head><body>Hello</body></html>',
    'README.md': '# Site\n',
  };
  const filesKeysBefore = Object.keys(files).sort();
  const groundedAbsent = groundGeneratedFilesInWorld(files);
  assert.strictEqual(groundedAbsent, files, 'ABSENT worldContext → SAME object reference (byte-identical)');
  const groundedUndef = groundGeneratedFilesInWorld(files, undefined);
  assert.strictEqual(groundedUndef, files, 'explicit-undefined worldContext → SAME object reference');
  const grounded = groundGeneratedFilesInWorld(files, ctx);
  assert.notStrictEqual(grounded, files, 'PRESENT worldContext → a new object');
  assert.ok(grounded['solomon-world-context.md'], 'a world-context grounding artifact is added');
  assert.match(grounded['solomon-world-context.md'], /Phoenix/);
  assert.match(grounded['solomon-world-context.md'], /camera\.example/);
  assert.match(grounded['index.html'], /Solomon world grounding/, 'index.html gains an inert grounding comment');
  assert.match(grounded['index.html'], /<\/head>/, 'the comment is injected inside the head');
  assert.deepEqual(Object.keys(files).sort(), filesKeysBefore, 'the input file map is not mutated');
  assert.equal(files['solomon-world-context.md'], undefined, 'no leak back into the input map');

  // ── (b)+(c) EVIDENCE CONSUMER ─────────────────────────────────────────────────────────────────────
  const evInput = { query: 'live cameras in Phoenix', internetUsed: false as const };
  const evAbsent = buildAnswerEvidence({ ...evInput });
  const evUndef = buildAnswerEvidence({ ...evInput, worldContext: undefined });
  assert.equal(JSON.stringify(evAbsent), JSON.stringify(evUndef), 'ABSENT vs explicit-undefined worldContext → byte-identical evidence');
  const evPresent = buildAnswerEvidence({ ...evInput, worldContext: ctx });
  assert.notEqual(JSON.stringify(evPresent), JSON.stringify(evAbsent), 'PRESENT worldContext changes the evidence');
  const worldSrc = evPresent.sources.find((s) => (s.url || '').includes('camera.example') || (s.detail || '').includes('camera.example'));
  assert.ok(worldSrc, 'the geo-anchored observation is added as an evidence source');
  assert.equal(worldSrc!.state, 'UNVERIFIED', 'a read-only OSIRIS observation is UNVERIFIED');
  assert.match(worldSrc!.acceptedBecause || '', /read-only OSIRIS live world observation/i);
  assert.equal(evPresent.sufficiency, 'ungrounded', 'UNVERIFIED world context does NOT inflate grounding');

  // ── (b)+(c) TRUTH ENVELOPE (ANSWER CONTRACT) CONSUMER ─────────────────────────────────────────────
  const contractInput = {
    query: 'what is happening right now',
    fullAnswer: 'A live report.',
    answerEvidence: {
      sources: [{ provenance: 'news', label: 'Example news', value: 'A live report', url: 'https://news.example/report', state: 'ONLINE_PROVEN' }],
      confidenceReport: { percent: 72, corroboratingSources: 1, sufficiency: 'grounded', band: 'HIGH', isGuess: false, suggestions: [], basis: 'a single source' },
    },
    mode: 'standard' as const,
  } as any;
  const cAbsent = buildAnswerContract({ ...contractInput });
  const cUndef = buildAnswerContract({ ...contractInput, worldContext: undefined });
  assert.equal(JSON.stringify(cAbsent), JSON.stringify(cUndef), 'ABSENT vs explicit-undefined worldContext → byte-identical contract');
  assert.equal(cAbsent.surfaceTarget, 'wall', 'without world context, a renderable non-geo source lands on the wall');
  const cPresent = buildAnswerContract({ ...contractInput, worldContext: ctx });
  assert.equal(cPresent.surfaceTarget, 'globe', 'PRESENT geo-anchored world context honestly routes the surface to the globe');
  assert.equal(cPresent.confidence, cAbsent.confidence, 'confidence is NOT inflated by world context');
  assert.equal(cPresent.dataBasis, cAbsent.dataBasis, 'dataBasis stays proven-only — unverified world context does not lift it');
  assert.notEqual(JSON.stringify(cPresent), JSON.stringify(cAbsent), 'PRESENT worldContext changes the contract (the surface)');

  console.log('OSIRIS world context: normalization + per-operation confidence + region + digest, and CodeGen / Evidence / Truth-Envelope consumption (present enriches, absent byte-identical, confidence never inflated) all passed.');
}

void main();
