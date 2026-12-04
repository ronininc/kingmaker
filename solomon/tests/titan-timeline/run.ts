#!/usr/bin/env tsx
/**
 * TITAN TIMELINE PROOF
 *
 * Proves the OTIO-like editorial spine:
 *   - fromDirectionManifest builds a video track of shots (gaps explicit) + audio tracks, every clip
 *     content-addressed (sha256) and honestly marked unrendered (sourceRef direction:shot/<id>);
 *   - hashTimeline is canonical (key order independent) and changes with any edit;
 *   - diffTimelines emits the expected minimal ops for hand-built edits (trim / insert / remove / move / replace);
 *   - ROUND-TRIP PROPERTY: applyOps(diffTimelines(a, b), a) ≡ b over 400 seeded random timeline pairs
 *     (including cross-track moves, added/removed/re-kinded/reordered tracks, metadata changes);
 *   - applyOps is pure and rejects ops that do not apply;
 *   - planTimelineClips runs each clip through planVideoProduction WITH the licence gate: LTX-Video
 *     (COMMERCIAL_RESTRICTED) is held without acknowledgement and READY with it; the injected executor
 *     only runs READY plans, its digests are validated, and rendered outputs are linked via replace ops.
 */
import assert from 'node:assert/strict';
import {
  TITAN_TIMELINE_SCHEMA, GAP_SHA256, fromDirectionManifest, diffTimelines, applyOps, hashTimeline, validateTimeline,
  timelineDurationMs, clipPlacements, planTimelineClips, type Timeline, type TimelineClip, type TimelineOp,
} from '../../server/src/runtime/titan-timeline.js';
import { canonicalJson } from '../../server/src/utils/canonical-json.js';
import { mulberry32 } from '../../server/src/runtime/procedural-image.js';
import type { MediaDirectionManifest } from '../../server/src/runtime/media-direction-control.js';
import type { VideoComputeNode } from '../../server/src/runtime/sovereign-video-engine.js';

let passed = 0;
const ok = (id: string, msg: string) => { console.log(`PASS ${id} ${msg}`); passed += 1; };
const hex = (seed: number) => { const r = mulberry32(seed); return Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join(''); };

const manifest: MediaDirectionManifest = {
  schemaVersion: 'solomon-media-direction-v1', title: 'Harbour at dusk',
  output: { kind: 'video', width: 1920, height: 1080, fps: 24, durationMs: 12_000, format: 'mp4' },
  references: [],
  shots: [
    { id: 's1', startMs: 0, endMs: 4000, description: 'wide establishing harbour', camera: { shotSize: 'wide', angle: 'eye', movement: 'static' }, performance: '', lighting: 'dusk', continuityKeys: [], referenceIds: [] },
    { id: 's2', startMs: 5000, endMs: 9000, description: 'close on the lighthouse', camera: { shotSize: 'close', angle: 'low', movement: 'push' }, performance: '', lighting: 'dusk', continuityKeys: [], referenceIds: [] },
    { id: 's3', startMs: 9000, endMs: 12000, description: 'boat leaves frame', camera: { shotSize: 'medium', angle: 'eye', movement: 'pan' }, performance: '', lighting: 'dusk', continuityKeys: [], referenceIds: [] },
  ],
  audioTracks: [{ id: 'amb', kind: 'ambience', startMs: 1000, endMs: 12000, description: 'gulls and water', referenceIds: [] }],
  continuity: { subjects: [], wardrobe: [], props: [], locations: [], voiceLocks: [] },
  negativeConstraints: [],
};

async function main() {
  // TT-01 fromDirectionManifest
  const base = fromDirectionManifest(manifest);
  assert.deepEqual(validateTimeline(base), []);
  assert.equal(base.fps, 24);
  const v1 = base.tracks.find((t) => t.id === 'V1')!;
  assert.deepEqual(v1.clips.map((c) => c.id), ['shot-s1', 'gap-before-s2', 'shot-s2', 'shot-s3']);
  assert.equal(v1.clips[1].sha256, GAP_SHA256);
  assert.match(v1.clips[0].sourceRef, /^direction:shot\/s1$/, 'unrendered clips say so');
  assert.equal(v1.clips[0].metadata?.prompt, 'wide establishing harbour');
  const placements = clipPlacements(base).filter((p) => p.trackId === 'V1');
  assert.deepEqual(placements.map((p) => [p.startMs, p.endMs]), [[0, 4000], [4000, 5000], [5000, 9000], [9000, 12000]], 'record time reproduces the shot list');
  assert.equal(timelineDurationMs(base), 12_000);
  const amb = base.tracks.find((t) => t.id === 'A-amb')!;
  assert.equal(amb.kind, 'audio');
  assert.deepEqual(amb.clips.map((c) => c.outMs - c.inMs), [1000, 11000]);
  ok('TT-01', 'direction manifest → V1 shots (explicit gap) + audio track; placements reproduce shot timing');

  // TT-02 canonical hash
  const reordered = JSON.parse(JSON.stringify(base, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
  assert.equal(hashTimeline(reordered), hashTimeline(base), 'key order does not change the hash');
  assert.match(hashTimeline(base), /^[a-f0-9]{64}$/);
  ok('TT-02', 'hashTimeline is canonical-JSON sha256 (key-order independent)');

  // TT-03 expected ops for hand edits
  const b = JSON.parse(JSON.stringify(base)) as Timeline;
  const bv = b.tracks[0];
  bv.clips[2].outMs = 3000; // trim s2 by a second
  bv.clips.splice(1, 1); // remove the gap
  const s3 = bv.clips.pop()!;
  bv.clips.unshift(s3); // move s3 to the front
  bv.clips.push({ id: 'shot-s4', sourceRef: 'direction:shot/s4', sha256: hex(4), inMs: 0, outMs: 2000 });
  bv.clips[1] = { ...bv.clips[1], transition: { kind: 'dissolve', durationMs: 500 } }; // shot-s1 gets a dissolve
  const ops = diffTimelines(base, b);
  const kinds = ops.map((o) => `${o.op}:${'clipId' in o ? o.clipId : 'clip' in o ? (o.clip as TimelineClip).id : ''}`);
  assert.deepEqual(kinds, ['remove:gap-before-s2', 'replace:shot-s1', 'trim:shot-s2', 'move:shot-s3', 'insert:shot-s4']);
  assert.equal(canonicalJson(applyOps(ops, base)), canonicalJson(b));
  assert.notEqual(hashTimeline(b), hashTimeline(base));
  assert.deepEqual(diffTimelines(b, b), [], 'identical timelines diff to no ops');
  ok('TT-03', `hand edit diffs to exactly [${kinds.join(', ')}] and applies back to b`);

  // TT-04 ROUND-TRIP PROPERTY over random pairs
  const randomTimeline = (seed: number, pool: string[]): Timeline => {
    const r = mulberry32(seed);
    const trackIds = ['V1', 'V2', 'A1', 'A2', 'A3'].filter(() => r() < 0.7);
    if (!trackIds.length) trackIds.push('V1');
    for (let i = trackIds.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [trackIds[i], trackIds[j]] = [trackIds[j], trackIds[i]]; }
    const ids = pool.filter(() => r() < 0.6);
    const tracks = trackIds.map((id) => ({ id, kind: (r() < 0.5 ? 'video' : 'audio') as 'video' | 'audio', clips: [] as TimelineClip[] }));
    for (const id of ids) {
      const inMs = Math.floor(r() * 3) * 500;
      const clip: TimelineClip = { id, sourceRef: `media/${id}.mp4`, sha256: hex(Math.floor(r() * 3) + id.length * 7), inMs, outMs: inMs + 500 + Math.floor(r() * 4) * 250 };
      if (r() < 0.3) clip.transition = { kind: r() < 0.5 ? 'dissolve' : 'wipe', durationMs: 100 };
      if (r() < 0.2) clip.metadata = { prompt: `p${Math.floor(r() * 2)}` };
      tracks[Math.floor(r() * tracks.length)].clips.push(clip);
    }
    for (const t of tracks) for (let i = t.clips.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [t.clips[i], t.clips[j]] = [t.clips[j], t.clips[i]]; }
    return { schemaVersion: TITAN_TIMELINE_SCHEMA, name: r() < 0.5 ? 'cut-A' : 'cut-B', fps: r() < 0.5 ? 24 : 30, tracks };
  };
  const pool = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const opCounts: Record<string, number> = {};
  for (let i = 0; i < 400; i += 1) {
    const a = randomTimeline(1000 + i, pool);
    const bb = randomTimeline(5000 + i, pool);
    const d = diffTimelines(a, bb);
    for (const o of d) opCounts[o.op] = (opCounts[o.op] ?? 0) + 1;
    assert.equal(canonicalJson(applyOps(d, a)), canonicalJson(bb), `round-trip failed for pair ${i}`);
    assert.equal(hashTimeline(applyOps(d, a)), hashTimeline(bb));
  }
  for (const op of ['insert', 'remove', 'trim', 'move', 'replace', 'addTrack', 'removeTrack', 'reorderTracks', 'setMeta', 'setTrackKind']) assert.ok((opCounts[op] ?? 0) > 0, `property run exercised ${op}`);
  ok('TT-04', `apply(diff(a,b),a) ≡ b for 400 random pairs; exercised ${Object.entries(opCounts).map(([k, v]) => `${k}×${v}`).join(' ')}`);

  // TT-05 purity + invalid ops refused
  const snapshot = canonicalJson(base);
  applyOps(ops, base);
  assert.equal(canonicalJson(base), snapshot, 'applyOps never mutates its input');
  const bad: TimelineOp[][] = [
    [{ op: 'remove', trackId: 'V1', clipId: 'nope' }],
    [{ op: 'insert', trackId: 'V1', index: 0, clip: base.tracks[0].clips[0] }],
    [{ op: 'trim', trackId: 'V1', clipId: 'shot-s1', inMs: 500, outMs: 100 }],
    [{ op: 'removeTrack', trackId: 'V1' }],
    [{ op: 'insert', trackId: 'ZZ', index: 0, clip: { id: 'x', sourceRef: 'x', sha256: hex(1), inMs: 0, outMs: 1 } }],
  ];
  for (const b0 of bad) assert.throws(() => applyOps(b0, base), /TIMELINE_OP_/);
  assert.throws(() => diffTimelines(base, { ...base, fps: 0 }), /TIMELINE_INVALID/);
  ok('TT-05', 'applyOps is pure; non-applicable ops (missing clip, duplicate id, bad trim, non-empty track removal) are refused');

  // TT-06 planTimelineClips — licence gate + injected executor
  const node: VideoComputeNode = { nodeId: 'm3-8gb', platform: 'darwin', memoryGb: 8, gpuKind: 'MPS', installedAdapters: ['LTX_VIDEO'], materializedAdapters: ['LTX_VIDEO'] };
  let calls = 0;
  const executor = async (plan: any, clip: TimelineClip) => { calls += 1; return { outputRef: `renders/${clip.id}.mp4`, sha256: hex(100 + calls), profile: plan.modelProfile }; };
  const held = await planTimelineClips(base, { node, tenantId: 't', operatorId: 'op', executor });
  assert.equal(held.clips.length, 3, 'gaps and audio are not sent to the video engine');
  assert.ok(held.clips.every((c) => c.plan.state === 'CONFIG_HOLD' && (c.plan as any).reason === 'LICENCE_GATE_REFUSED'), 'LTX-Video is held without acknowledgement');
  assert.equal(calls, 0, 'the executor never runs on a held plan');
  assert.equal(held.renderedTimelineSha256, held.timelineSha256, 'nothing linked, cut unchanged');
  const ackd = await planTimelineClips(base, { node, tenantId: 't', operatorId: 'op', executor, licence: { commercialUse: true, acknowledgedConditions: true } });
  assert.equal(ackd.producedCount, 3);
  assert.ok(ackd.clips.every((c) => c.plan.state === 'READY' && (c.plan as any).modelProfile === 'ltx-video-2b-quantized'));
  assert.ok(ackd.clips.every((c) => c.plan.state === 'READY' && /"acknowledgedConditions":true/.test((c.plan as any).authorizationPayload)), 'acknowledgement is bound into the signed payload');
  assert.equal(ackd.linkOps.length, 3);
  const rendered = ackd.renderedTimeline.tracks[0].clips.filter((c) => c.sourceRef.startsWith('renders/'));
  assert.equal(rendered.length, 3);
  assert.equal(rendered[0].metadata?.renderedFrom, 'direction:shot/s1');
  assert.notEqual(ackd.renderedTimelineSha256, ackd.timelineSha256);
  assert.equal(canonicalJson(applyOps(diffTimelines(base, ackd.renderedTimeline), base)), canonicalJson(ackd.renderedTimeline));
  // no executor → planned only; malformed executor digest → rejected, not linked
  const plannedOnly = await planTimelineClips(base, { node, tenantId: 't', operatorId: 'op', licence: { commercialUse: true, acknowledgedConditions: true } });
  assert.equal(plannedOnly.producedCount, 0);
  const badExec = await planTimelineClips(base, { node, tenantId: 't', operatorId: 'op', licence: { commercialUse: true, acknowledgedConditions: true }, executor: async () => ({ outputRef: 'x.mp4', sha256: 'not-a-hash' }) });
  assert.equal(badExec.producedCount, 0);
  assert.ok(badExec.clips.every((c) => /EXECUTOR_OUTPUT_REJECTED/.test(c.failure ?? '')));
  // weights absent → honest NO_ADAPTER_WEIGHTS_MATERIALIZED hold even when acknowledged
  const noWeights = await planTimelineClips(base, { node: { ...node, materializedAdapters: [] }, tenantId: 't', operatorId: 'op', licence: { commercialUse: true, acknowledgedConditions: true }, executor });
  assert.ok(noWeights.clips.every((c) => (c.plan as any).reason === 'NO_ADAPTER_WEIGHTS_MATERIALIZED'));
  ok('TT-06', 'per-clip planVideoProduction: LTX held without licence acknowledgement, READY + executed + linked with it; bad executor output rejected');

  console.log(`TITAN_TIMELINE_PASS ${passed}/6`);
  if (passed !== 6) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
