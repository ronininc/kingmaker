// Which Ollama models `npm run solomon:bootstrap-northstar-tools` pulls on this machine (M10).
//
// The North-Star helpers used to pull every model whatever the RAM. On the 8 GB floor that is more than
// the tier budget `npm run setup` keeps to, so each model now names the smallest RAM tier it fits, and the
// tier comes from the SAME shared thresholds setup and provision use (./solomon-ram-tiers.mjs).
// SOLOMON_NORTHSTAR_FORCE_MODELS=1 pulls every model anyway (install-time only; the runtime switch for the
// guarded qwen3:1.7b load on 8 GB is SOLOMON_QWEN17_ALWAYS, read by the server, never by this plan).

import { modelsForRam, ramTierAtLeast, ramTierLabel } from './solomon-ram-tiers.mjs';

/** Every North-Star model and the smallest RAM tier it is pulled on. */
export const NORTHSTAR_MODELS = [
  // The reflex model: it is part of setup's own 8 GB floor tier.
  { model: 'qwen3:0.6b', minTier: 'floor', role: 'reflex / routing' },
  // Goose's default and the decision-summary lane. Pulled on the 8 GB floor too: ~1.4 GB on disk never
  // throttles a Mac — LOADING it does, so on the floor the server admits each load only with measured
  // headroom, no memory pressure and a free heavy-job budget, and otherwise uses qwen3:0.6b
  // (server/src/runtime/floor-model-load-guard.ts). It is also part of setup's tier set (modelsForRam).
  { model: 'qwen3:1.7b', minTier: 'floor', role: 'Goose agent default + decision summaries' },
  // The lightweight multimodal / build lane; not in the 8 GB floor budget.
  { model: 'qwen3.5:2b', minTier: 'small', role: 'lightweight vision / build' },
];

export const NORTHSTAR_FORCE_ENV = 'SOLOMON_NORTHSTAR_FORCE_MODELS';
/** The server's runtime switch for the guarded qwen3:1.7b load on the floor tier (not read here). */
export const QWEN17_RUNTIME_ENV = 'SOLOMON_QWEN17_ALWAYS';

/**
 * The model plan for a machine with `ramGb` of RAM. `notes` says how a pulled model is used on this tier
 * (on the floor: qwen3:1.7b is loaded only when memory allows).
 * @returns {{ ramGb: number, tier: string, forced: boolean, pull: string[], skipped: {model: string, minTier: string, message: string}[], notes: string[] }}
 */
export function northstarModelPlan(ramGb, env = process.env) {
  const tier = modelsForRam(ramGb).tier;
  const forced = String(env[NORTHSTAR_FORCE_ENV] ?? '').trim() === '1';
  const pull = [];
  const skipped = [];
  for (const entry of NORTHSTAR_MODELS) {
    if (forced || ramTierAtLeast(ramGb, entry.minTier)) { pull.push(entry.model); continue; }
    skipped.push({
      model: entry.model,
      minTier: ramTierLabel(entry.minTier),
      message: `skipping ${entry.model} (${entry.role}): it needs the ${ramTierLabel(entry.minTier)} RAM tier and this machine `
        + `(${ramGb} GB) is on the ${tier} tier. Until it is pulled, the ${entry.role} lane has no local model. `
        + `To pull it anyway: ${NORTHSTAR_FORCE_ENV}=1 npm run solomon:bootstrap-northstar-tools`,
    });
  }
  const notes = [];
  if (pull.includes('qwen3:1.7b') && !ramTierAtLeast(ramGb, 'small')) {
    notes.push(`qwen3:1.7b is pulled on the ${tier} tier, but Solomon loads it only when there is room: enough measured free `
      + 'memory for it plus a safety margin, no macOS memory pressure or growing swap, and no other heavy job running. '
      + `Otherwise that turn uses qwen3:0.6b and logs why. ${QWEN17_RUNTIME_ENV}=1 always loads it; ${QWEN17_RUNTIME_ENV}=0 never does.`);
  }
  return { ramGb, tier, forced, pull, skipped, notes };
}
