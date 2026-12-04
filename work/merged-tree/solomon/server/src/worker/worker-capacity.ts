// Hardware-derived worker concurrency. The worker's maxConcurrentJobs default was
// hardcoded to 1, so a 32-core/128GB render box executed heavy media/render jobs one
// at a time exactly like an 8GB laptop. Derive it from the host's cores AND memory so a
// bigger box runs more jobs automatically, while an 8GB box still serializes (heavy
// generative jobs each want ~2 cores and several GB, so RAM is usually the binding
// constraint). SOLOMON_WORKER_MAX_JOBS remains an explicit override.

const GIB = 1024 ** 3;
// A single heavy render/video job's rough resource appetite. Concurrency is bounded by
// whichever of cores/RAM is scarcer, so we never oversubscribe a small box into swap.
const CORES_PER_JOB = 2;
const GB_PER_JOB = 6;
const MAX_JOBS_CAP = 16; // backstop so a huge box does not spawn unbounded heavy jobs

/**
 * Derive the worker's max concurrent job count from the host. Pure/testable.
 *   • SOLOMON_WORKER_MAX_JOBS (>=1) always wins.
 *   • Otherwise: min(floor(cores/2), floor(RAM_GB/6)), clamped to [1, 16].
 * An 8GB / few-core box resolves to 1 (unchanged); a multi-core box with adequate RAM
 * resolves to > 1 automatically.
 */
export function deriveWorkerMaxConcurrentJobs(input: {
  cpuCores: number;
  totalMemoryBytes: number;
  override?: string | number | undefined;
}): number {
  const override = Number(input.override);
  if (Number.isFinite(override) && override >= 1) return Math.floor(override);

  const cores = Number.isFinite(input.cpuCores) && input.cpuCores >= 1 ? Math.floor(input.cpuCores) : 1;
  const gib = Number.isFinite(input.totalMemoryBytes) && input.totalMemoryBytes > 0 ? input.totalMemoryBytes / GIB : 0;

  const byCores = Math.floor(cores / CORES_PER_JOB);
  const byMem = Math.floor(gib / GB_PER_JOB);
  return Math.max(1, Math.min(byCores, byMem, MAX_JOBS_CAP));
}
