// A TYPED DEFERRAL from an open-gen executor.
//
// An executor that decides NOT to run — the heavy-job door refused it, a component it needs is absent — is not
// a failed render and must not be reported as one. It throws this instead of a plain Error, and the adapter
// (renderOpenGenImage) maps it to the OpenGenResult status it names:
//
//   CONFIG_HOLD  the job cannot run on this machine as configured (e.g. the heavy-job budget cannot fit it —
//                a bigger box or a smaller quant is needed); not retryable as-is;
//   BLOCKED      transient or missing-dependency deferral (memory pressure, the slot is shed or busy, ffmpeg
//                absent for an upscale) — honestly deferred, may succeed later.
//
// The reason always starts RENDER_EXECUTION_DEFERRED (never RENDER_FAILED), so every consumer's deferral
// classification — Titan's procedural fallback labelling included — reads it correctly.

export type OpenGenDeferralStatus = 'CONFIG_HOLD' | 'BLOCKED';

export class OpenGenExecutionDeferred extends Error {
  readonly code = 'RENDER_EXECUTION_DEFERRED' as const;

  constructor(
    readonly status: OpenGenDeferralStatus,
    detail: string,
    readonly missingConfig: string[] = [],
    readonly retryable = status !== 'CONFIG_HOLD',
  ) {
    super(`RENDER_EXECUTION_DEFERRED: ${detail}`);
    this.name = 'OpenGenExecutionDeferred';
  }
}

export function isOpenGenExecutionDeferred(error: unknown): error is OpenGenExecutionDeferred {
  return error instanceof OpenGenExecutionDeferred
    || (!!error && typeof error === 'object' && (error as { code?: unknown }).code === 'RENDER_EXECUTION_DEFERRED'
      && ['CONFIG_HOLD', 'BLOCKED'].includes(String((error as { status?: unknown }).status)));
}
