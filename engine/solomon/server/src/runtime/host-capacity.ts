import { totalmem } from 'node:os';

// ---------------------------------------------------------------------------
// Host-capacity primitives — the single source of truth for "how much model can
// this box hold". Kept in a leaf module (only depends on node:os) so BOTH the
// selection orchestrator and the local-provider live lanes can import the same
// fit math without a circular import. Re-exported from
// sovereign-ollama-orchestrator.ts so existing importers are unchanged.
//
// Compaction doctrine: Solomon must run on EVERY machine, so it fits the model
// to the host's memory instead of forcing an oversized model that swaps and
// crashes the box. Selection never returns a model whose 4-bit footprint exceeds
// the host's safe budget — the model is sized down (a smaller owned model / more
// aggressive quant), never feature-cut. Elasticity is the mirror image: a bigger
// box's larger budget lets a bigger model through with ZERO code change.
// ---------------------------------------------------------------------------

/** Approx. 4-bit-quant memory footprint (GB) for a model tag, from its parameter count. */
export function estimateModelFootprintGb(modelTag: string): number {
  const lower = modelTag.toLowerCase();
  // A numeric size in the tag wins (qwen2.5-coder:7b, seed-coder:8b, qwen3-coder:30b).
  const match = lower.match(/(\d+(?:\.\d+)?)\s*b(?:[-:]|$)/);
  // Size-less tags (qwen3-coder:latest, bare seed-coder) must resolve to their real
  // family size — otherwise a blanket default lets a too-big model be selected onto a
  // host that cannot hold it (a crash). Owned families are mapped to their known size.
  const params = match ? Number(match[1])
    : /qwen3-coder/.test(lower) ? 30
    : /seed-coder/.test(lower) ? 8
    : /granite-code/.test(lower) ? 8
    : /qwen2\.5-coder/.test(lower) ? 7
    : NaN;
  if (!Number.isFinite(params)) return 4.5; // truly unknown → assume a mid model, conservative
  // 4-bit weights ≈ 0.6 GB per billion params, plus ~0.5 GB runtime + KV headroom.
  return params * 0.6 + 0.5;
}

/** Safe model-weight budget (GB) for a host, reserving ~4 GB for the OS and other apps. */
export function hostModelBudgetGb(totalMemoryGb: number): number {
  return Math.max(1.5, totalMemoryGb - 4);
}

/** Detected host memory (GB); defaults to a conservative 8 GB if detection fails. */
export function detectHostMemoryGb(): number {
  try {
    const bytes = totalmem();
    return Number.isFinite(bytes) && bytes > 0 ? bytes / 1e9 : 8;
  } catch {
    return 8;
  }
}

/** Runtime headroom (GB) added on top of a model's on-disk blob for KV cache + context. */
export const RUNTIME_OVERHEAD_GB = 1.0;

/**
 * A model's real memory footprint (GB): the Ollama-reported on-disk blob plus
 * runtime/KV headroom when known, otherwise the parameter-count estimate. This is
 * the number both the "does it fit" and the "which is largest" comparisons use, so
 * they never disagree about a model's size.
 */
export function modelFootprintGb(modelTag: string, reportedBytes?: number): number {
  return typeof reportedBytes === 'number' && reportedBytes > 0
    ? reportedBytes / 1e9 + RUNTIME_OVERHEAD_GB
    : estimateModelFootprintGb(modelTag);
}

/**
 * Whether a model fits this host's safe memory budget. When Ollama reports the
 * model's real on-disk size (bytes), that is authoritative (blob + runtime
 * headroom); otherwise fall back to the parameter-count estimate.
 */
export function modelFitsHost(modelTag: string, totalMemoryGb: number, reportedBytes?: number): boolean {
  return modelFootprintGb(modelTag, reportedBytes) <= hostModelBudgetGb(totalMemoryGb);
}
