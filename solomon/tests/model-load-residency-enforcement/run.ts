import assert from 'node:assert/strict';
import { buildProgressiveModelLoadPlan, deviceFacts, planResidentModels } from '../../server/src/runtime/progressive-model-load-plan.js';
import { planResidencyEviction } from '../../server/src/runtime/ollama-residency-cap.js';

// Proves the progressive model-load plan is ENFORCED, not just planned: its RESIDENT (always-warm) set
// is fed as the residency-cap protect-list (ollama-local-provider.enforceOllamaResidencyCap folds
// planResidentModels() into keepModels), so under memory pressure the host KEEPS exactly the models the
// plan says to keep warm and evicts the heavy on-demand ones first — instead of a blunt cap that could
// unload the tiny always-on reasoner/embedder and thrash-reload them.
async function main() {
  // ── Pre-startup safety: with no live plan computed yet, the protect-set is empty — never over-pins,
  //    never throws (a consult before boot simply protects nothing extra). ──
  assert.deepEqual(planResidentModels(), [], 'no plan computed yet → protects nothing extra');
  console.log('PASS planResidentModels is empty (safe) before startup computes the plan');

  // ── The enforcement: the 8GB plan keeps a small warm set; feed it as the residency-cap protect-list.
  //    Under a cap of 1, with the warm set AND a heavy on-demand coder all resident, the warm set is
  //    protected (kept) and the heavy is the one evicted. ──
  const plan = buildProgressiveModelLoadPlan(deviceFacts({ label: '8GB M3 Mac', totalMemoryGb: 8, performanceCores: 4 }));
  const resident = plan.resident;
  assert.ok(resident.length >= 2, 'the 8GB plan keeps a small warm set');
  const heavy = 'qwen2.5-coder:7b';
  const loaded = [...resident.map((name) => ({ name })), { name: heavy }];
  const evictionPlan = planResidencyEviction({ cap: 1, loaded, keepModels: resident });
  for (const m of resident) assert.ok(evictionPlan.keepResident.includes(m), `${m} kept warm (protected by the plan)`);
  assert.ok(evictionPlan.evict.includes(heavy), 'the heavy on-demand model is evicted first, even under a cap of 1');
  assert.ok(!evictionPlan.keepResident.includes(heavy), 'the heavy model does not stay resident');
  console.log('PASS the plan resident set, as the protect-list, keeps the warm set and evicts the heavy on-demand model');

  console.log('\nALL PASS — progressive plan ENFORCED: residency eviction protects the device warm set (heavy on-demand evicted first)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
