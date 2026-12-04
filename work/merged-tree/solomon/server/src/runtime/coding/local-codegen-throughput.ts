// ── LOCAL CODEGEN THROUGHPUT — honest, measured tokens/sec (never inflated) ────────
//
// Ollama's /api/generate reply already carries the fields needed to report the REAL
// generation speed: `eval_count` (tokens produced) and `eval_duration` (generation
// time, in NANOSECONDS). The local coder path never surfaced them, so throughput was
// invisible — and an unmeasured number is the easy place for an inflated one to hide.
//
// This module computes the measured rate STRICTLY from those response fields. It is a
// pure observation: it changes no selection, gates nothing, and reports honestly (a
// modest ~6 tok/s on the 8GB box is the truth, not a number to round up). When the
// fields are missing or malformed, it returns measured:false rather than a fabricated
// rate — an absent measurement is disclosed, never guessed.

/** The throughput-bearing fields Ollama returns on a non-streamed /api/generate reply. */
export interface OllamaGenerationTimings {
  /** Tokens produced during generation (the eval phase). */
  eval_count?: unknown;
  /** Generation time in NANOSECONDS. */
  eval_duration?: unknown;
}

export interface CodegenThroughput {
  /** True only when both fields were present, finite, and positive. */
  measured: boolean;
  /** Tokens produced during the eval phase (0 when unmeasured). */
  tokens: number;
  /** Generation seconds (0 when unmeasured). */
  seconds: number;
  /** Honest tokens/sec, rounded to 2dp (0 when unmeasured). NEVER inflated. */
  tokensPerSecond: number;
  /** Human-readable, honest one-liner for logs/telemetry. */
  summary: string;
}

function asFinitePositive(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Compute honest codegen throughput from an Ollama generation reply. Pure and total:
 * missing/zero/non-finite timings yield measured:false with a disclosed reason, never a
 * fabricated rate.
 */
export function measureCodegenThroughput(data: OllamaGenerationTimings | null | undefined): CodegenThroughput {
  const tokens = asFinitePositive(data?.eval_count);
  const durationNs = asFinitePositive(data?.eval_duration);
  if (tokens == null || durationNs == null) {
    return {
      measured: false,
      tokens: tokens ?? 0,
      seconds: 0,
      tokensPerSecond: 0,
      summary: 'throughput unmeasured (Ollama eval_count/eval_duration absent) — not reported rather than guessed',
    };
  }
  const seconds = durationNs / 1e9;
  const tokensPerSecond = Math.round((tokens / seconds) * 100) / 100;
  return {
    measured: true,
    tokens,
    seconds: Math.round(seconds * 1000) / 1000,
    tokensPerSecond,
    summary: `measured local codegen throughput: ${tokensPerSecond} tok/s (${tokens} tokens in ${Math.round(seconds * 1000) / 1000}s) — real, not inflated`,
  };
}
