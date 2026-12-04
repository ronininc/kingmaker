// ── OLLAMA RESIDENCY CAP — honor OLLAMA_MAX_LOADED_MODELS on the SERVER ────────────
//
// The launcher (desktop/main.mjs) exports OLLAMA_MAX_LOADED_MODELS='1' so a
// desktop-spawned `ollama serve` keeps at most one model resident on the 8GB box.
// But when Solomon talks to an ALREADY-RUNNING Ollama (one the launcher did not
// spawn), that cap is only advisory — Ollama may already hold several models warm
// (each tier pins keep_alive:'30m'), and three coders + a vision + a conductor can
// blow the 8GB ceiling during sustained multi-engine tandem.
//
// This module is the SERVER-side honor of that same cap: a PURE decision function
// that, given the cap and the currently-resident models, returns which surplus
// models to unload — keeping the models we explicitly want warm (the always-on
// classifier) and, beyond those, the most-recently-used up to the cap. It adds a
// BOUND; it never adds egress, never changes model quality, and never unloads a
// protected model. The actual /api/ps + unload plumbing lives in
// ollama-local-provider.ts (enforceOllamaResidencyCap), which calls this planner.

/** One resident model as reported by Ollama's /api/ps, reduced to what the cap needs. */
export interface ResidentModel {
  /** The model name (e.g. "qwen3:0.6b"). */
  name: string;
  /**
   * A recency signal — larger = more recently used, so it is evicted LAST. Ollama's
   * /api/ps exposes `expires_at` (when keep_alive will release the model); a later
   * expiry means a more recent touch. Absent/equal values fall back to /api/ps order.
   */
  recency?: number;
}

export interface ResidencyEvictionPlan {
  /** Model names to unload now (keep_alive:0), in the order given. */
  evict: string[];
  /** Model names that remain resident after eviction. */
  keepResident: string[];
  /** The effective cap applied. */
  cap: number;
  /** True when a finite, positive cap was supplied; a no-op plan otherwise. */
  capActive: boolean;
}

/**
 * Parse OLLAMA_MAX_LOADED_MODELS into a finite positive integer cap, or null when
 * it is unset/blank/non-numeric/≤0 — in which case residency enforcement is a no-op
 * (the operator/launcher did not ask for a strict cap). Never throws.
 */
export function parseResidencyCap(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  const cap = Math.floor(n);
  return cap > 0 ? cap : null;
}

/**
 * Decide which resident models to unload so that no more than `cap` remain, always
 * protecting `keepModels` (matched by exact name) and, beyond those, retaining the
 * most-recently-used up to the cap. Pure and total:
 *   - cap null / ≤0            → capActive:false, evict [] (no-op; cap not requested).
 *   - resident count ≤ cap     → evict [] (already within budget).
 *   - a protected model        → never evicted, even if that pushes the kept set to
 *                                the cap (protection wins; we never evict what the
 *                                warm path just pinned as always-on).
 * Duplicate names are de-duplicated by first occurrence. Unknown keepModels are ignored.
 */
export function planResidencyEviction(args: {
  cap: number | null;
  loaded: ResidentModel[];
  keepModels?: string[];
}): ResidencyEvictionPlan {
  const cap = args.cap;
  const keep = new Set((args.keepModels ?? []).filter((m) => typeof m === 'string' && m.length > 0));

  // De-duplicate resident models by name, first occurrence wins.
  const seen = new Set<string>();
  const loaded: ResidentModel[] = [];
  for (const m of args.loaded) {
    if (!m || typeof m.name !== 'string' || m.name.length === 0) continue;
    if (seen.has(m.name)) continue;
    seen.add(m.name);
    loaded.push(m);
  }

  if (cap == null || cap <= 0) {
    return { evict: [], keepResident: loaded.map((m) => m.name), cap: cap ?? 0, capActive: false };
  }
  if (loaded.length <= cap) {
    return { evict: [], keepResident: loaded.map((m) => m.name), cap, capActive: true };
  }

  // Protected models are always kept and consume cap slots first.
  const protectedResident = loaded.filter((m) => keep.has(m.name));
  const unprotected = loaded.filter((m) => !keep.has(m.name));

  // Among the unprotected, keep the most-recently-used up to the remaining slots.
  // A stable sort by recency DESC (undefined recency sorts last / evicted first),
  // preserving /api/ps order for ties.
  const byRecency = unprotected
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const ra = a.m.recency ?? Number.NEGATIVE_INFINITY;
      const rb = b.m.recency ?? Number.NEGATIVE_INFINITY;
      if (ra !== rb) return rb - ra; // more recent first
      return a.i - b.i; // stable
    })
    .map((x) => x.m);

  const remainingSlots = Math.max(0, cap - protectedResident.length);
  const keepUnprotected = byRecency.slice(0, remainingSlots);
  const evictUnprotected = byRecency.slice(remainingSlots);

  const keepResident = [...protectedResident, ...keepUnprotected].map((m) => m.name);
  const evict = evictUnprotected.map((m) => m.name);

  return { evict, keepResident, cap, capActive: true };
}
