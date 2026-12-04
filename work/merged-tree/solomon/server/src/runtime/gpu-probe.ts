import { execFileSync } from 'node:child_process';
import { platform as osPlatform, arch as osArch, totalmem } from 'node:os';

// Real GPU / VRAM detection. The worker previously hardcoded gpuKind to MPS-or-NONE by
// platform name alone — it never asked the hardware what GPU is actually present, so a
// Linux CUDA render box registered as gpuKind:NONE and was excluded from every GPU media
// tier. This probes the real device: nvidia-smi for CUDA VRAM on Linux/Windows, Apple
// Metal (MPS) over unified memory on darwin-arm64, and an honest NONE otherwise. It never
// fabricates a GPU — NONE on a no-GPU host is the correct, real answer.

const GIB = 1024 ** 3;

// The mesh's worker GPU kind (sovereign-video-engine.ts / distributed-worker-runtime.ts).
// MPS is Apple's Metal Performance Shaders lane.
export type WorkerGpuKind = 'MPS' | 'CUDA' | 'NONE';

export interface GpuProbe {
  gpuKind: WorkerGpuKind;
  gpuMemoryGb: number;
  /** How the value was obtained — for honest audit, never a guess dressed as a probe. */
  source: 'apple-metal' | 'nvidia-smi' | 'none';
  detail: string;
}

export interface GpuProbeDeps {
  platformName?: NodeJS.Platform;
  archName?: string;
  totalMemBytes?: number;
  /** Returns nvidia-smi stdout (VRAM per GPU, one MiB value per line), or throws if absent. */
  runNvidiaSmi?: () => string;
}

function defaultRunNvidiaSmi(): string {
  return execFileSync('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], {
    timeout: 4000,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).toString('utf8');
}

/**
 * Probe the real GPU. Pure over its injected deps so the CUDA / Apple / NONE branches are
 * all testable, and defaulting to the real host + real nvidia-smi in production.
 */
export function probeGpu(deps: GpuProbeDeps = {}): GpuProbe {
  const platformName = deps.platformName ?? osPlatform();
  const archName = deps.archName ?? osArch();
  const totalMemBytes = deps.totalMemBytes ?? totalmem();

  // Apple Silicon: Metal (MPS) runs over unified memory — a real capability, not a guess.
  if (platformName === 'darwin' && archName === 'arm64') {
    return {
      gpuKind: 'MPS',
      gpuMemoryGb: Number((totalMemBytes / GIB).toFixed(2)),
      source: 'apple-metal',
      detail: 'Apple Silicon Metal (MPS) over unified memory',
    };
  }

  // NVIDIA CUDA via nvidia-smi (Linux / Windows). Sums VRAM across all reported GPUs.
  const runNvidiaSmi = deps.runNvidiaSmi ?? defaultRunNvidiaSmi;
  try {
    const out = runNvidiaSmi();
    const totalMiB = String(out)
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .reduce((sum, n) => sum + n, 0);
    if (totalMiB > 0) {
      return {
        gpuKind: 'CUDA',
        gpuMemoryGb: Number((totalMiB / 1024).toFixed(2)),
        source: 'nvidia-smi',
        detail: `nvidia-smi reported ${totalMiB} MiB total VRAM`,
      };
    }
  } catch {
    /* nvidia-smi absent or no NVIDIA GPU — fall through to the honest NONE. */
  }

  return {
    gpuKind: 'NONE',
    gpuMemoryGb: 0,
    source: 'none',
    detail: 'No CUDA GPU (nvidia-smi absent or reported none) and not Apple Silicon',
  };
}

/** VRAM in bytes the media-tier logic should size against for this probe. */
export function gpuVramBytes(probe: GpuProbe): number {
  return Math.round(probe.gpuMemoryGb * GIB);
}
