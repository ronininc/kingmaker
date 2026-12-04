// RAM tiers — the ONE place the install scripts decide what fits a machine's memory.
//
// `npm run setup` (scripts/fresh-clone-setup.mjs) picks its local-model tier with modelsForRam,
// `npm run provision` (scripts/solomon-provision-all.mjs) picks its engine bundles with bundlesForRam,
// and `npm run solomon:bootstrap-northstar-tools` asks ramTierAtLeast whether an optional helper model
// fits. Change a threshold here and all three move together; never re-type them in a caller.

import { totalmem } from 'node:os';

/** Installed RAM rounded to whole GB, the figure every tier decision uses. */
export function detectRamGb() {
  return Math.round(totalmem() / (1024 ** 3));
}

/** Tier ids, smallest first. `modelsForRam(ramGb).id` is always one of these. */
export const RAM_TIER_IDS = ['floor', 'small', 'mid', 'large'];

// ── Device → local-model tier (contract C3). The 8 GB floor holds the reflex model, qwen3:1.7b (the Goose
//    default and the decision-summary model; on the floor the server loads it only when measured memory
//    allows — server/src/runtime/floor-model-load-guard.ts) and a small coder; bigger machines add
//    progressively larger models. SOLOMON_SETUP_MODELS="a,b,c" overrides the set.
export function modelsForRam(ramGb) {
  // The coder is qwen2.5-coder:1.5b (Apache-2.0), not granite-code:3b: Homebrew's Ollama service runs a q8_0 KV cache,
  // which granite-code:3b (key head size 80) cannot load (see QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS in the server).
  const base = ['qwen3:0.6b', 'qwen3:1.7b', 'qwen2.5-coder:1.5b'];
  if (ramGb >= 48) return { id: 'large', tier: 'large (48 GB+)', models: [...base, 'qwen3:14b', 'qwen2.5-coder:7b'] };
  if (ramGb >= 24) return { id: 'mid', tier: 'mid (24 GB+)', models: [...base, 'qwen3:8b', 'qwen2.5-coder:7b'] };
  if (ramGb >= 12) return { id: 'small', tier: 'small (12 GB+)', models: [...base, 'llama3.2:3b'] };
  return { id: 'floor', tier: '8 GB floor', models: base };
}

/** The display label of a tier id (e.g. 'small' → 'small (12 GB+)'). */
export function ramTierLabel(id) {
  return { floor: '8 GB floor', small: 'small (12 GB+)', mid: 'mid (24 GB+)', large: 'large (48 GB+)' }[id] ?? String(id);
}

/** True when a machine with `ramGb` is on tier `minTierId` or a larger one. */
export function ramTierAtLeast(ramGb, minTierId) {
  const need = RAM_TIER_IDS.indexOf(minTierId);
  if (need < 0) throw new Error(`unknown RAM tier '${minTierId}' — valid: ${RAM_TIER_IDS.join(', ')}`);
  return RAM_TIER_IDS.indexOf(modelsForRam(ramGb).id) >= need;
}

// ── `--full` engine bundles by RAM (npm run provision).
export function bundlesForRam(ramGb) {
  if (ramGb < 12) return ['voice'];                        // 8GB floor: voice fits; rest degrades to external/HOLD
  if (ramGb < 24) return ['voice', 'agent'];
  if (ramGb < 48) return ['voice', 'agent', 'media'];
  return ['voice', 'agent', 'media', 'geo'];               // 48GB+: everything, Solomon at full strength
}
