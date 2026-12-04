export const APPLE_SILICON_CAPACITY_VERSION = 'solomon-apple-silicon-capacity-v1' as const;

export interface LocalModelCandidate { name: string; sizeBytes: number }

export interface AppleSiliconCapacityPlan {
  schemaVersion: typeof APPLE_SILICON_CAPACITY_VERSION;
  totalMemoryBytes: number;
  performanceCores: number;
  llamaThreads: number;
  executionMode: 'SERIALIZED_HEAVY_ENGINES' | 'BOUNDED_CONCURRENT';
  mlockAllowed: false;
  maxResidentModelBytes: number;
  selectedModel: string | null;
  rejectedModels: Array<{ name: string; reason: string }>;
  heavyEngineMutex: Array<'LOCAL_MODEL' | 'BLENDER' | 'GODOT_IMPORT'>;
}

export function buildAppleSiliconCapacityPlan(input: {
  totalMemoryBytes: number;
  performanceCores: number;
  models: LocalModelCandidate[];
  /** Force heavy engines to run one at a time regardless of memory — e.g. a single discrete GPU whose
   *  VRAM both a resident model and a Blender Cycles render would compete for. */
  serializeHeavyEngines?: boolean;
}): AppleSiliconCapacityPlan {
  if (!Number.isFinite(input.totalMemoryBytes) || input.totalMemoryBytes < 4 * 1024 ** 3) throw new Error('totalMemoryBytes is invalid');
  if (!Number.isInteger(input.performanceCores) || input.performanceCores < 1) throw new Error('performanceCores is invalid');
  const serialized = input.serializeHeavyEngines === true || input.totalMemoryBytes < 24 * 1024 ** 3;
  // Leave the OS/runtime at least 3 GiB and a bounded engine workspace. This is
  // a residency ceiling, not a promise that every model under it will be fast.
  const reserve = serialized ? 4 * 1024 ** 3 : 8 * 1024 ** 3;
  const maxResidentModelBytes = Math.max(512 * 1024 ** 2, input.totalMemoryBytes - reserve);
  const eligible = input.models
    .filter((model) => Number.isFinite(model.sizeBytes) && model.sizeBytes > 0 && model.sizeBytes <= maxResidentModelBytes)
    .sort((left, right) => right.sizeBytes - left.sizeBytes);
  const selectedModel = eligible[0]?.name ?? null;
  return {
    schemaVersion: APPLE_SILICON_CAPACITY_VERSION,
    totalMemoryBytes: input.totalMemoryBytes,
    performanceCores: input.performanceCores,
    llamaThreads: input.performanceCores,
    executionMode: serialized ? 'SERIALIZED_HEAVY_ENGINES' : 'BOUNDED_CONCURRENT',
    mlockAllowed: false,
    maxResidentModelBytes,
    selectedModel,
    rejectedModels: input.models
      .filter((model) => model.sizeBytes > maxResidentModelBytes)
      .map((model) => ({ name: model.name, reason: `MODEL_${model.sizeBytes}_EXCEEDS_RESIDENCY_CEILING_${maxResidentModelBytes}` })),
    heavyEngineMutex: ['LOCAL_MODEL', 'BLENDER', 'GODOT_IMPORT'],
  };
}
