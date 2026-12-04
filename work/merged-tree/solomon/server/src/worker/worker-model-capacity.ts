// The sovereign worker's per-model capacity gate: the memory and free-disk minimums a node must meet before it
// may acquire (and so later run) a model. Factored out of legacyAcquireModel so the SIGNED acquisition path
// (worker-model-acquisition.ts) runs exactly the same gate before it downloads anything — a node that cannot
// run ltx-video (64 GB) never pulls its weights, whichever path the model arrives by.
//
// Pure (the caller supplies the node's memory + free disk), so the proof can drive it with an 8 GB node.

export interface ModelCapacityRequirement {
  minimumMemoryGb: number;
  minimumDiskGb: number;
}

export interface NodeCapacity {
  memoryGb: number;
  freeDiskGb: number;
}

/** The per-model minimums (unchanged from the legacy acquirer's table). */
export function modelCapacityRequirement(model: string): ModelCapacityRequirement {
  const minimumMemoryGb = model === 'ltx-video' ? 64
    : model === 'ltx-video-2b-distilled' ? 32
      : model === 'cogvideox-fun' || model === 'wan-vace-14b' ? 24
        : model === 'ltx-video-2b-quantized' ? 8
          : 12;
  const minimumDiskGb = model === 'ltx-video-2b-quantized' ? 9 : model === 'ltx-video-2b-distilled' ? 30 : model === 'ltx-video' ? 55 : 20;
  return { minimumMemoryGb, minimumDiskGb };
}

function capacityRejected(message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = 'MODEL_CAPACITY_REJECTED';
  return error;
}

/** Throws MODEL_CAPACITY_REJECTED (message keeps the legacy `MODEL_CAPACITY_REJECTED:<model>:...` shape). */
export function assertModelCapacity(model: string, node: NodeCapacity): void {
  const need = modelCapacityRequirement(model);
  if (node.memoryGb < need.minimumMemoryGb) throw capacityRejected(`MODEL_CAPACITY_REJECTED:${model}:requires-${need.minimumMemoryGb}GB-memory:node-has-${node.memoryGb.toFixed(1)}GB`);
  if (node.freeDiskGb < need.minimumDiskGb) throw capacityRejected(`MODEL_CAPACITY_REJECTED:${model}:requires-${need.minimumDiskGb}GB-free:node-has-${node.freeDiskGb.toFixed(1)}GB`);
}
