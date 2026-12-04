#!/usr/bin/env tsx
/**
 * MODEL MEMORY — size local models to where they actually live on THIS host (device-keyed doctrine)
 *
 * Fit math assumed unified memory (system RAM − OS reserve). On a discrete GPU that picks models that
 * cannot fit in VRAM, so Ollama spills them onto the CPU. model-memory.ts gives every fit check the right
 * figure; the capacity plan serializes heavy engines on a single GPU that a model and a Cycles render
 * would share. Simulated hardware — no GPU needed to prove it.
 *
 *   MM-01  8 GB Mac (unified): unchanged — system RAM, same budget as before
 *   MM-02  tower, 128 GB RAM + 24 GB NVIDIA: budget is VRAM − reserve (22.5 GB), not ~124 GB
 *   MM-03  on that tower the largest model that FITS THE GPU is chosen, not the 70B that fits RAM
 *   MM-04  CPU-only Linux box: system RAM (there is no VRAM to size to)
 *   MM-05  tower capacity plan: residency ceiling under the card's VRAM; heavy engines serialized (<48 GB)
 *   MM-06  a 48 GB card may run heavy engines concurrently; the Mac's plan inputs are unchanged
 *   MM-07  context window scales with model memory (VRAM), so the KV cache cannot blow the card
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/model-memory/run.ts
 */
import assert from 'node:assert/strict';
import { modelMemoryFrom } from '../../server/src/runtime/model-memory.js';
import { pickBestGeneralModel, hostDerivedNumCtx } from '../../server/src/runtime/ollama-local-provider.js';
import { buildRuntimeCapacityPlan, capacityInputsFor } from '../../server/src/runtime/runtime-capacity-plan.js';
import { hostModelBudgetGb } from '../../server/src/runtime/host-capacity.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

const GIB = 1024 ** 3;
const mac8 = modelMemoryFrom({ systemRamGb: 8 * GIB / 1e9, gpu: { present: true, vendor: 'Apple', name: 'Apple M3', api: 'metal', vramGB: null, unified: true } });
const tower = modelMemoryFrom({ systemRamGb: 128 * GIB / 1e9, gpu: { present: true, vendor: 'NVIDIA', name: 'NVIDIA GeForce RTX 4090', api: 'cuda', vramGB: 24, unified: false } });
const workstation = modelMemoryFrom({ systemRamGb: 256 * GIB / 1e9, gpu: { present: true, vendor: 'NVIDIA', name: 'NVIDIA RTX 6000 Ada', api: 'cuda', vramGB: 48, unified: false } });
const cpuOnly = modelMemoryFrom({ systemRamGb: 32 * GIB / 1e9, gpu: { present: false, vendor: 'none', name: 'none', api: 'none', vramGB: null, unified: false } });

check('MM-01 8 GB Mac: unified, unchanged budget',
  mac8.kind === 'UNIFIED' && mac8.hostEquivalentGb === 8 * GIB / 1e9 && mac8.budgetGb === hostModelBudgetGb(8 * GIB / 1e9));

check('MM-02 tower: budget is the card (22.5 GB), not system RAM',
  tower.kind === 'DISCRETE_GPU' && tower.vramGb === 24 && Math.abs(tower.budgetGb - 22.5) < 1e-9 && hostModelBudgetGb(tower.systemRamGb) > 120,
  JSON.stringify(tower));

// Real on-disk sizes (bytes) as Ollama reports them for 4-bit weights.
const installed = ['llama3.3:70b', 'qwen3:32b', 'qwen3:8b', 'qwen3:0.6b'];
const sizes = { 'llama3.3:70b': 42.5e9, 'qwen3:32b': 20.2e9, 'qwen3:8b': 5.2e9, 'qwen3:0.6b': 0.52e9 };
const oldPick = pickBestGeneralModel(installed, { hostMemoryGb: tower.systemRamGb, sizes });
const newPick = pickBestGeneralModel(installed, { hostMemoryGb: tower.hostEquivalentGb, sizes });
check('MM-03 tower picks the largest model that fits the GPU (was: one that only fits RAM)',
  oldPick === 'llama3.3:70b' && newPick === 'qwen3:32b', JSON.stringify({ oldPick, newPick }));

check('MM-04 CPU-only box sizes to system RAM', cpuOnly.kind === 'SYSTEM_RAM' && cpuOnly.hostEquivalentGb === 32 * GIB / 1e9);

const models = [{ name: 'qwen3:32b', sizeBytes: 20.2e9 }, { name: 'llama3.3:70b', sizeBytes: 42.5e9 }];
const towerPlan = buildRuntimeCapacityPlan(capacityInputsFor(tower, 128 * GIB, 16, models));
check('MM-05 tower plan: ceiling under the card, heavy engines one at a time',
  towerPlan.maxResidentModelBytes < 24 * GIB && towerPlan.executionMode === 'SERIALIZED_HEAVY_ENGINES' && towerPlan.selectedModel === 'qwen3:32b',
  JSON.stringify({ ceilingGiB: (towerPlan.maxResidentModelBytes / GIB).toFixed(2), mode: towerPlan.executionMode, sel: towerPlan.selectedModel }));

const wsPlan = buildRuntimeCapacityPlan(capacityInputsFor(workstation, 256 * GIB, 32, models));
const macInputs = capacityInputsFor(mac8, 8 * GIB, 8, []);
check('MM-06 48 GB card may run engines concurrently; Mac plan inputs unchanged',
  wsPlan.executionMode === 'BOUNDED_CONCURRENT' && macInputs.totalMemoryBytes === 8 * GIB && !('serializeHeavyEngines' in macInputs));

delete process.env.SOLOMON_OLLAMA_NUM_CTX;
check('MM-07 context window follows model memory (VRAM), not RAM',
  hostDerivedNumCtx(tower.hostEquivalentGb) === 16384 && hostDerivedNumCtx(tower.systemRamGb) === 65536 && hostDerivedNumCtx(mac8.hostEquivalentGb) === 4096);

console.log(`\nmodel-memory: ${passed}/7 PASS`);
