import assert from 'node:assert/strict';
import {
  buildProgressiveModelLoadPlan, deviceFacts, deviceFactsFromCapacityPlan, handoffAdviceFor,
  PROGRESSIVE_MODEL_LOAD_VERSION, type ProgressiveModelLoadPlan, type ModelRole,
} from '../../server/src/runtime/progressive-model-load-plan.js';

// Proves the per-device, per-ROLE progressive load + throttle plan that sits on top of the single-model
// capacity planner: every model role (reasoning/codegen/embeddings/rerank/stt/tts/image/video/3D) is
// classed RESIDENT (warm at boot) / ON_DEMAND (heavy slot) / HANDOFF (too big → cloud/mesh) per device,
// the profile GROWS from an 8GB M3 to a 24GB M5 from the SAME data, and the operator's "keep 3b" holds
// (codegen never auto-upgrades off qwen2.5-coder:3b; 7b is only ever an offered escalation).
const roleOf = (plan: ProgressiveModelLoadPlan, role: ModelRole) => plan.roles.find((r) => r.role === role)!;

async function main() {
  const m3 = buildProgressiveModelLoadPlan(deviceFacts({ label: '8GB M3 Mac', totalMemoryGb: 8, performanceCores: 4 }));
  const m5 = buildProgressiveModelLoadPlan(deviceFacts({ label: '24GB M5 Mac', totalMemoryGb: 24, performanceCores: 10 }));

  // ── 8GB M3: serialized, minimal warm set, media hands off, ONE heavy slot ──
  assert.equal(m3.device.executionMode, 'SERIALIZED_HEAVY_ENGINES');
  assert.equal(m3.heavyConcurrency, 1, 'a serialized device runs one heavy engine at a time');
  assert.equal(roleOf(m3, 'reasoning').loadClass, 'RESIDENT');
  assert.equal(roleOf(m3, 'reasoning').model, 'qwen3:0.6b', 'the micro reasoner stays pinned warm on 8GB');
  assert.equal(roleOf(m3, 'codegen').loadClass, 'ON_DEMAND', 'the coder loads into the single heavy slot');
  assert.equal(roleOf(m3, 'image').loadClass, 'HANDOFF', 'the image model is too big for 8GB → cloud/mesh');
  assert.equal(roleOf(m3, 'image').model, null, 'a handed-off role loads no local model');
  assert.equal(roleOf(m3, 'video').loadClass, 'HANDOFF');
  assert.ok(m3.residentUsedGb <= m3.residentBudgetGb, 'the resident set never exceeds its budget');
  console.log('PASS 8GB M3 — serialized, micro reasoner warm, coder on-demand, media handed off, one heavy slot');

  // ── 24GB M5: bounded-concurrent, more warm, media runs locally on-demand, >=2 heavy ──
  assert.equal(m5.device.executionMode, 'BOUNDED_CONCURRENT');
  assert.ok(m5.heavyConcurrency >= 2, 'a bounded device runs multiple heavy engines at once');
  assert.equal(roleOf(m5, 'image').loadClass, 'ON_DEMAND', 'image renders locally on 24GB (no handoff)');
  assert.equal(roleOf(m5, 'video').loadClass, 'ON_DEMAND');
  assert.equal(m5.handoff.length, 0, 'nothing is handed off on 24GB');
  assert.ok(m5.residentUsedGb <= m5.residentBudgetGb);
  console.log('PASS 24GB M5 — bounded-concurrent, media local on-demand, multiple heavy engines, nothing handed off');

  // ── Progressive: the plan GROWS with the device, from the same role ladders ──
  assert.ok(m5.perModelCeilingGb > m3.perModelCeilingGb, 'the per-model ceiling grows with memory');
  assert.ok(m5.resident.length > m3.resident.length, 'more models stay warm on the bigger box');
  assert.ok(m5.handoff.length < m3.handoff.length, 'fewer roles hand off on the bigger box');
  console.log('PASS progressive — the bigger device keeps more warm, hands off less, holds a larger per-model ceiling');

  // ── keep 3b: codegen defaults to 3b on BOTH tiers; 7b is an available escalation, never forced ──
  assert.equal(roleOf(m3, 'codegen').model, 'qwen2.5-coder:3b');
  assert.equal(roleOf(m5, 'codegen').model, 'qwen2.5-coder:3b', 'the coder is KEPT at 3b even on 24GB (never auto-upgraded)');
  assert.equal(roleOf(m5, 'codegen').escalation, 'qwen2.5-coder:7b', '7b is offered as an escalation, not selected');
  assert.equal(roleOf(m5, 'codegen').loadClass, 'RESIDENT', 'the kept 3b coder stays warm on the big box');
  console.log('PASS keep-3b — codegen stays qwen2.5-coder:3b on both devices; 7b is an offered escalation only');

  // ── invariants on every plan: one decision per role, valid class, no loaded model over the ceiling ──
  for (const plan of [m3, m5]) {
    assert.equal(plan.schemaVersion, PROGRESSIVE_MODEL_LOAD_VERSION);
    assert.equal(plan.roles.length, 9, 'every model role is planned');
    for (const r of plan.roles) {
      assert.ok(['RESIDENT', 'ON_DEMAND', 'HANDOFF'].includes(r.loadClass), `${r.role} has a valid load class`);
      if (r.loadClass !== 'HANDOFF') assert.ok(r.footprintGb <= plan.perModelCeilingGb, `${r.role} fits the per-model ceiling`);
    }
  }
  console.log('PASS invariants — 9 roles planned per device, valid classes, no loaded model over the ceiling');

  // ── mapping: a live AppleSiliconCapacityPlan feeds the planner with no re-derivation ──
  const facts = deviceFactsFromCapacityPlan({
    schemaVersion: 'solomon-apple-silicon-capacity-v1', totalMemoryBytes: 24 * 1024 ** 3, performanceCores: 10,
    llamaThreads: 10, executionMode: 'BOUNDED_CONCURRENT', mlockAllowed: false, maxResidentModelBytes: 16 * 1024 ** 3,
    selectedModel: null, rejectedModels: [], heavyEngineMutex: ['LOCAL_MODEL', 'BLENDER', 'GODOT_IMPORT'],
  }, '24GB M5 Mac');
  assert.equal(facts.executionMode, 'BOUNDED_CONCURRENT');
  assert.equal(facts.totalMemoryGb, 24);
  assert.ok(Math.abs(facts.maxResidentModelGb - 16) < 0.5, 'the residency ceiling carries through from the capacity plan');
  console.log('PASS capacity-plan mapping — live host facts feed the progressive planner without re-derivation');

  // ── handoff advice: a role that HANDS OFF gets device-aware "route to cloud/mesh" guidance (so the
  //    media capability lanes never advise installing weights on a box that cannot fit them); a role that
  //    loads locally gets null, so the lane keeps its normal remediation. ──
  assert.ok((handoffAdviceFor(roleOf(m3, 'image')) ?? '').includes('cloud/mesh'), '8GB image hands off → device-aware cloud/mesh advice');
  assert.ok((handoffAdviceFor(roleOf(m3, 'video')) ?? '').includes("'video'"), '8GB video handoff advice names the role');
  assert.equal(handoffAdviceFor(roleOf(m3, 'reasoning')), null, 'a resident role has no handoff advice (keeps normal path)');
  assert.equal(handoffAdviceFor(roleOf(m5, 'image')), null, 'on 24GB image loads locally — no handoff advice, normal remediation kept');
  console.log('PASS handoff advice — a handed-off role gets device-aware cloud/mesh guidance; a local role keeps normal advice');

  console.log('\nALL PASS — progressive per-role model-load + throttle plan grows 8GB M3 → 24GB M5 (keep 3b), from one data set');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
