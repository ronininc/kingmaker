import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the render-uplift decision layer: given a target fidelity and the 8 GB M3 host, it routes
// LOCAL vs cloud HANDOFF vs BLOCKED honestly, never labels a draft as parity, flags the money egress
// for a cloud call, and picks the right render engine (Blender for photoreal, Godot for realtime).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { planRenderFidelity } = await import(join(root, 'server/src/runtime/render-fidelity-planner.ts'));
  const host = { os: 'darwin' as const, arch: 'arm64' as const, ramGb: 8 };

  // 1. DRAFT on 8 GB with TripoSR acquired → LOCAL (sovereign), flagged underpowered, no egress.
  const draft = planRenderFidelity({ target: 'DRAFT', input: 'image', host, availableLocalModels: ['triposr'] });
  assert.equal(draft.route, 'LOCAL');
  assert.equal(draft.meshProvider?.id, 'triposr');
  assert.equal(draft.underpowered, true, 'TripoSR wants 16 GB — runs on 8 GB but thrashes');
  assert.equal(draft.moneyEgress, false);
  assert.doesNotMatch(draft.honestLabel, /parity/i, 'a draft is never labelled parity');
  console.log('PASS DRAFT routes local+sovereign on 8 GB, honestly flagged underpowered');

  // 2. PARITY (Tripo-3.1 bar) on 8 GB with NO cloud key → BLOCKED, names the unlock, offers a real draft.
  const blocked = planRenderFidelity({ target: 'PARITY', input: 'image', host, availableLocalModels: ['triposr'] });
  assert.equal(blocked.route, 'BLOCKED', 'no local tier-5 exists on 8 GB — parity cannot be faked');
  assert.equal(blocked.meshProvider, null);
  assert.ok(blocked.unlocks.includes('tripo_api_key') && blocked.unlocks.length >= 1, 'names the exact key to supply');
  assert.match(blocked.honestLabel, /not reachable/i);
  assert.match(blocked.honestLabel, /DRAFT.*preview/i, 'still offers the local draft as a preview');
  console.log('PASS PARITY on 8 GB is honestly BLOCKED (names the key), never faked — draft offered');

  // 3. PARITY with the Tripo key sealed → cloud HANDOFF at tier 5, money egress flagged for confirm.
  const handoff = planRenderFidelity({ target: 'PARITY', input: 'image', host, availableKeys: ['tripo_api_key'], photoreal: true });
  assert.equal(handoff.route, 'HANDOFF');
  assert.equal(handoff.meshProvider?.kind, 'cloud');
  assert.equal(handoff.meshProvider?.qualityTier, 5);
  assert.equal(handoff.moneyEgress, true, 'a cloud call is metered — needs operator confirm');
  console.log('PASS PARITY with a key → cloud handoff at tier 5, money egress flagged');

  // 4. Photoreal picks Blender (Cycles, local, fits 8 GB); realtime picks a local realtime engine.
  assert.equal(handoff.renderEngine?.id, 'blender', 'photoreal render → Blender Cycles, local on 8 GB');
  const realtime = planRenderFidelity({ target: 'DRAFT', input: 'image', host, availableLocalModels: ['triposr'], photoreal: false });
  assert.equal(realtime.renderEngine?.kind, 'local');
  assert.ok(['godot', 'three-webgpu'].includes(realtime.renderEngine?.id ?? ''), 'realtime → a local realtime engine');
  console.log('PASS render engine picked by need — Blender for photoreal, local realtime for draft');

  console.log('\nALL PASS — Titan render-uplift: honest per-request routing, draft never faked as parity, heavy tiers hand off');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
