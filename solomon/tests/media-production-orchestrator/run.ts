#!/usr/bin/env tsx
// Three engines, one request, one final render. These tests exercise the SEAM —
// that each engine can constrain the others — because a one-way pipeline fails
// silently and a silent failure is the thing this whole design is avoiding.

import assert from 'node:assert/strict';
import {
  fabricateControls, applyAdjustment, negotiate, openSession, adjustSession,
  accountFor, settledConstraints, GODOT_FORWARD_PLUS,
  type SceneSpec, type RendererCapability,
} from '../../server/src/runtime/media-production-orchestrator.js';

function scene(): SceneSpec {
  return {
    title: 'Rain-slick alley, low angle',
    logline: 'A figure waits under a failing neon sign.',
    beats: ['Sign flickers', 'Figure turns', 'Rain intensifies'],
    parameters: [
      { id: 'camera_distance', label: 'Camera distance', kind: 'NUMBER', value: 11.8, stage: 'CAMERA', min: 2, max: 40, step: 0.1, spokenAliases: ['closer', 'further back', 'pull back'] },
      { id: 'key_intensity', label: 'Key light', kind: 'NUMBER', value: 1250, stage: 'LIGHTING', min: 0, max: 5000, step: 50 },
      { id: 'rim_colour', label: 'Rim colour', kind: 'COLOR', value: '#f20638', stage: 'LIGHTING' },
      { id: 'surface', label: 'Ground surface', kind: 'CHOICE', value: 'wet asphalt', stage: 'MATERIAL', options: ['wet asphalt', 'dry concrete', 'cobblestone'] },
      { id: 'beat_count', label: 'Number of beats', kind: 'NUMBER', value: 3, stage: 'CONTENT', min: 1, max: 8, step: 1 },
    ],
    provenance: { camera_distance: 'DEFAULT', key_intensity: 'DEFAULT', rim_colour: 'SPOKEN', surface: 'SPOKEN', beat_count: 'DERIVED' },
  };
}

async function main(): Promise<void> {
  let passed = 0;

  // MPO-01: Fabrication builds controls FROM the script, inventing nothing.
  const surface = fabricateControls(scene());
  assert.equal(surface.controls.length, 5);
  const cam = surface.controls.find((c) => c.parameterId === 'camera_distance')!;
  assert.deepEqual(cam.bounds, { min: 2, max: 40, step: 0.1, options: undefined, maxLength: undefined });
  assert.equal(fabricateControls({ ...scene(), parameters: [] }).controls.length, 0);
  assert.match(fabricateControls({ ...scene(), parameters: [] }).reason, /nothing to control/i);
  console.log('PASS MPO-01 Fabrication builds controls from the script\'s own declarations, and offers none when there are none');
  passed += 1;

  // MPO-02: live vs rebuild is decided by what the change touches, which is what
  // makes iteration cheap.
  assert.equal(cam.liveAdjustable, true, 'a camera move must not need a re-render');
  assert.equal(surface.controls.find((c) => c.parameterId === 'beat_count')!.liveAdjustable, false, 'changing what exists needs a rebuild');
  assert.ok(surface.groups.some((g) => g.stage === 'CAMERA'));
  console.log('PASS MPO-02 camera/light/material changes are live; changing what EXISTS needs a rebuild');
  passed += 1;

  // MPO-03: adjustments validate against the parameter's own bounds, with no
  // render — finding out by rendering costs the render this design avoids.
  const s = scene();
  const good = applyAdjustment(s, 'camera_distance', 8.4);
  assert.equal(good.applied, true);
  if (good.applied) {
    assert.equal(good.spec.parameters[0]!.value, 8.4);
    assert.equal(good.requiresRebuild, false);
    assert.equal(s.parameters[0]!.value, 11.8, 'the original spec must not be mutated');
  }
  const tooFar = applyAdjustment(s, 'camera_distance', 400);
  assert.equal(tooFar.applied, false);
  if (!tooFar.applied) { assert.equal(tooFar.code, 'OUT_OF_BOUNDS'); assert.match(tooFar.reason, /cannot go above 40/); }
  assert.equal((applyAdjustment(s, 'surface', 'lava') as { applied: false; code: string }).code, 'NOT_AN_OPTION');
  assert.equal((applyAdjustment(s, 'rim_colour', 'red') as { applied: false; code: string }).code, 'WRONG_TYPE');
  assert.equal((applyAdjustment(s, 'nope', 1) as { applied: false; code: string }).code, 'UNKNOWN_PARAMETER');
  console.log('PASS MPO-03 adjustments are validated against declared bounds with no render, and reject precisely');
  passed += 1;

  // MPO-04: an operator's deliberate choice becomes SPOKEN provenance, so a
  // later default can never quietly overwrite it.
  const chosen = applyAdjustment(scene(), 'key_intensity', 400);
  assert.equal(chosen.applied, true);
  if (chosen.applied) assert.equal(chosen.spec.provenance.key_intensity, 'SPOKEN');
  console.log('PASS MPO-04 an operator\'s deliberate value is marked SPOKEN and cannot be overwritten by a default');
  passed += 1;

  // ── THE FEEDBACK LOOP — the part that makes this a system, not a pipeline ──

  // MPO-05: Titan constrains Fabrication. A parameter the renderer cannot honour
  // is withdrawn BEFORE a control exists, so the operator never turns a knob
  // that does nothing.
  const withBlur: SceneSpec = {
    ...scene(),
    parameters: [
      ...scene().parameters,
      { id: 'motion_blur', label: 'Motion blur', kind: 'NUMBER', value: 0.5, stage: 'CAMERA', min: 0, max: 1, step: 0.05 },
    ],
  };
  const negotiated = negotiate(withBlur, GODOT_FORWARD_PLUS);
  assert.ok(negotiated.withdrawn.includes('motion_blur'));
  assert.ok(!negotiated.spec.parameters.some((p) => p.id === 'motion_blur'));
  assert.equal(fabricateControls(negotiated.spec).controls.some((c) => c.parameterId === 'motion_blur'), false);
  const defect = negotiated.defects.find((d) => d.parameterId === 'motion_blur')!;
  assert.equal(defect.code, 'UNRENDERABLE');
  assert.match(defect.reason, /knob that does nothing/i);
  console.log('PASS MPO-05 Titan withdraws what it cannot render, so no control is ever built for it');
  passed += 1;

  // MPO-06: Fabrication constrains CodeGen. A parameter that cannot produce a
  // bounded control is a SCRIPT defect, reported back rather than absorbed.
  const sloppy: SceneSpec = {
    ...scene(),
    parameters: [
      { id: 'exposure', label: 'Exposure', kind: 'NUMBER', value: 1, stage: 'LIGHTING' },
      { id: 'lens', label: 'Lens', kind: 'CHOICE', value: '50mm', stage: 'CAMERA', options: [] },
      { id: 'exposure', label: 'Exposure again', kind: 'NUMBER', value: 2, stage: 'LIGHTING', min: 0, max: 4 },
    ],
    provenance: {},
  };
  const fed = negotiate(sloppy, GODOT_FORWARD_PLUS);
  assert.equal(fed.spec.parameters.length, 0, 'nothing unbounded should survive into a control surface');
  const codes = fed.defects.map((d) => d.code).sort();
  assert.deepEqual(codes, ['DUPLICATE_ID', 'NO_BOUNDS', 'NO_OPTIONS']);
  assert.match(fed.defects.find((d) => d.code === 'NO_BOUNDS')!.reason, /CodeGen must declare the range/);
  console.log('PASS MPO-06 unbounded, empty and duplicate declarations go back to CodeGen as script defects');
  passed += 1;

  // MPO-07: a capability with fewer stages withdraws whole categories — proving
  // the negotiation is driven by the backend, not by a hardcoded list.
  const stills: RendererCapability = { backend: 'still-only', stages: ['CAMERA', 'LIGHTING'], unsupportedParameters: [], reason: 'Stills only.' };
  const narrowed = negotiate(scene(), stills);
  assert.ok(narrowed.withdrawn.includes('surface') && narrowed.withdrawn.includes('beat_count'));
  assert.ok(narrowed.spec.parameters.every((p) => p.stage === 'CAMERA' || p.stage === 'LIGHTING'));
  console.log('PASS MPO-07 a different backend withdraws different parameters — negotiation follows the renderer');
  passed += 1;

  // MPO-08: THE COMPUTE ARGUMENT, in numbers. Eight rounds of notes cost zero
  // renders instead of eight.
  const session = openSession('make me the alley shot', negotiate(scene(), GODOT_FORWARD_PLUS).spec, () => new Date('2026-07-25T00:00:00Z'));
  for (const [id, v] of [['camera_distance', 9.2], ['camera_distance', 7.5], ['key_intensity', 900],
                          ['rim_colour', '#22d3ee'], ['surface', 'cobblestone'], ['key_intensity', 1100],
                          ['camera_distance', 8.1], ['rim_colour', '#f97316']] as Array<[string, number | string]>) {
    assert.equal(adjustSession(session, id, v).applied, true, `${id} -> ${v} should apply`);
  }
  const cost = accountFor(session);
  assert.equal(cost.adjustments, 8);
  assert.equal(cost.rendersAvoided, 8);
  assert.equal(cost.rendersPaid, 0, 'nothing has been rendered yet, so nothing is claimed');
  assert.match(cost.statement, /cost none/);
  console.log(`PASS MPO-08 ${cost.adjustments} rounds of notes cost 0 renders instead of ${cost.adjustments}`);
  passed += 1;

  // MPO-09: the accounting cannot claim a saving that did not happen, and cannot
  // claim a render that produced no artifact.
  const untouched = openSession('one shot, no notes', scene(), () => new Date('2026-07-25T00:00:00Z'));
  assert.equal(accountFor(untouched).rendersAvoided, 0);
  assert.match(accountFor(untouched).statement, /nothing was avoided/i);
  assert.equal(accountFor(session).rendersPaid, 0, 'rendersPaid must follow a real artifact path, not intent');
  session.finalArtifactPath = '/tmp/final.mp4';
  assert.equal(accountFor(session).rendersPaid, 1);
  console.log('PASS MPO-09 the accounting claims no saving that did not happen and no render without an artifact');
  passed += 1;

  // MPO-10: the loop closes. What the operator settled becomes constraints for
  // the next generation, deduplicated to the final value.
  const carried = settledConstraints(session);
  assert.equal(carried.length, 4, 'four distinct parameters were touched, not eight');
  assert.equal(carried.find((c) => c.parameterId === 'camera_distance')!.value, 8.1, 'the LAST value settled, not the first');
  assert.equal(carried.find((c) => c.parameterId === 'rim_colour')!.value, '#f97316');
  assert.match(carried[0]!.reason, /Carry it forward/);
  console.log('PASS MPO-10 settled decisions carry forward to the next scene, at their final values');
  passed += 1;

  console.log(`media production orchestrator PASS (${passed}/10)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
