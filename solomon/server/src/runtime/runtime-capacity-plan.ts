import { cpus, totalmem } from 'node:os';
import { detectModelMemory, type ModelMemory } from './model-memory.js';
import { buildAppleSiliconCapacityPlan, type AppleSiliconCapacityPlan, type LocalModelCandidate } from './apple-silicon-capacity.js';
import { getOllamaLocalProviderStatus } from './ollama-local-provider.js';

// ---------------------------------------------------------------------------
// LIVE wiring for the capacity planner.
//
// buildAppleSiliconCapacityPlan() picks the largest fitting model, flips the heavy-
// engine execution mode SERIALIZED -> BOUNDED_CONCURRENT at 24 GB, and derives the
// llama thread count and residency ceiling from host memory. It had ZERO live callers
// (only a unit test), so none of those hardware-elastic values reached the running
// server. This module builds the plan from the REAL host (os.totalmem + os.cpus) and
// the LIVE installed Ollama models (with their real on-disk sizes), caches it, and
// exposes it so startup and the runtime lanes consult ONE plan instead of re-deriving.
// ---------------------------------------------------------------------------

const GIB = 1024 ** 3;

let cachedPlan: AppleSiliconCapacityPlan | null = null;

/** Physical/performance core estimate. cpus() reports logical cores; that is the
 *  honest upper bound for llama threads and is what the planner consumes. */
export function detectPerformanceCores(): number {
  try {
    const n = cpus().length;
    return Number.isInteger(n) && n >= 1 ? n : 1;
  } catch {
    return 1;
  }
}

/**
 * Build the runtime capacity plan from real host facts and a supplied model set.
 * Pure and testable: callers inject totalMemoryBytes / performanceCores / models so
 * the elastic behaviour can be proven with faked hardware. The planner requires
 * >= 4 GiB; a genuinely tiny host is clamped to the 4 GiB floor so the plan still
 * builds (the small-hardware path is never removed).
 */
export function buildRuntimeCapacityPlan(input: {
  totalMemoryBytes: number;
  performanceCores: number;
  models: LocalModelCandidate[];
  serializeHeavyEngines?: boolean;
}): AppleSiliconCapacityPlan {
  const totalMemoryBytes = Math.max(4 * GIB, Number.isFinite(input.totalMemoryBytes) ? input.totalMemoryBytes : 4 * GIB);
  const performanceCores = Math.max(1, Number.isInteger(input.performanceCores) ? input.performanceCores : 1);
  return buildAppleSiliconCapacityPlan({ totalMemoryBytes, performanceCores, models: input.models, serializeHeavyEngines: input.serializeHeavyEngines });
}

/** Map Ollama's live status into the planner's model-candidate shape (real on-disk bytes). */
export function modelCandidatesFromStatus(models: string[], sizes: Record<string, number> = {}): LocalModelCandidate[] {
  return (models || [])
    .map((name) => ({ name, sizeBytes: Number(sizes[name]) }))
    .filter((m) => m.name && Number.isFinite(m.sizeBytes) && m.sizeBytes > 0);
}

/**
 * Compute (and cache) the live runtime capacity plan: real host memory + cores, live
 * installed Ollama models. Bounded — never throws; if Ollama is unreachable the plan is
 * still built from host facts with an empty model set (selectedModel null).
 */
export async function computeRuntimeCapacityPlan(options: { refresh?: boolean; timeoutMs?: number } = {}): Promise<AppleSiliconCapacityPlan> {
  if (cachedPlan && !options.refresh) return cachedPlan;
  let models: LocalModelCandidate[] = [];
  try {
    const status = await getOllamaLocalProviderStatus({ timeoutMs: options.timeoutMs ?? 1500 });
    models = modelCandidatesFromStatus(status.models, status.modelSizes ?? {});
  } catch { /* Ollama unavailable — the plan is still valid from host facts alone. */ }
  cachedPlan = buildRuntimeCapacityPlan(capacityInputsFor(detectModelMemory(), totalmem(), detectPerformanceCores(), models));
  return cachedPlan;
}

/**
 * The planner's inputs for THIS host. Unified memory / CPU-only: real system memory (unchanged). A discrete
 * GPU: the model residency ceiling is VRAM-based (the planner's reserve then leaves room on the card), and a
 * single GPU under 48 GB serializes heavy engines — a resident model and a Cycles render would otherwise
 * fight over the same VRAM, whatever the system RAM.
 */
export function capacityInputsFor(memory: ModelMemory, systemBytes: number, performanceCores: number, models: LocalModelCandidate[]) {
  if (memory.kind !== 'DISCRETE_GPU') return { totalMemoryBytes: systemBytes, performanceCores, models };
  return {
    totalMemoryBytes: Math.round(memory.hostEquivalentGb * 1e9),
    performanceCores,
    models,
    serializeHeavyEngines: (memory.vramGb ?? 0) < 48,
  };
}

/** The last computed plan, or null if startup has not computed one yet. */
export function getRuntimeCapacityPlan(): AppleSiliconCapacityPlan | null {
  return cachedPlan;
}

/** Number of llama threads the plan authorizes — driven by the host's core count. */
export function planLlamaThreads(): number | undefined {
  return cachedPlan?.llamaThreads;
}

/** Compact, log-friendly view of the plan's hardware-elastic decisions. */
export function summarizeCapacityPlan(plan: AppleSiliconCapacityPlan) {
  return {
    executionMode: plan.executionMode,
    totalMemoryGb: Number((plan.totalMemoryBytes / GIB).toFixed(1)),
    maxResidentModelGb: Number((plan.maxResidentModelBytes / GIB).toFixed(2)),
    llamaThreads: plan.llamaThreads,
    selectedModel: plan.selectedModel,
    rejectedModels: plan.rejectedModels.length,
    heavyEngineMutex: plan.heavyEngineMutex,
  };
}
