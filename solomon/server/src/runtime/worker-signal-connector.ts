// ── Worker→coordinator signal connector (agnostic) ─────────────────────────────────────────────
// The ONE place the main server drains sanitized signals off a worker's response envelope and
// routes each to its sink. It is kind-AGNOSTIC by construction: worker call sites hand it a raw
// response body and know nothing about what a signal means or where it goes; this module owns the
// entire `kind → sink` mapping. A worker node is isolated from the main governance/alert stores, so
// this connector — running on the main server — is what actually reaches those stores on its behalf.
//
// Adding a new worker signal class = one new `case` here. No new per-call-site wiring, no error-
// string parsing at the seams (which is exactly what this replaces).

import type { WorkerSignal } from '../../../contracts/worker-signal.js';
import { reportModelInfection } from './kingmaker-alert-broadcast.js';
import { logger } from '../utils/logging.js';

const MODEL_INFECTION_BOUNDARIES = new Set(['WEIGHTS', 'PROMPT_INJECTION', 'ACQUISITION', 'RUNTIME_DRIFT']);

/** Pull the sanitized signal array off any worker response body. Never throws; [] when absent. */
export function extractWorkerSignals(body: unknown): WorkerSignal[] {
  if (!body || typeof body !== 'object') return [];
  const raw = (body as { signals?: unknown }).signals;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is WorkerSignal => !!entry && typeof entry === 'object' && typeof (entry as { kind?: unknown }).kind === 'string',
  );
}

/**
 * Route each worker signal to its main-server sink. THE agnostic hop: worker call sites call this
 * (directly or via drainWorkerResponse) without knowing any kind's meaning. Never throws — a routing
 * fault must never break the job that carried the signal.
 */
export function routeWorkerSignals(signals: WorkerSignal[], ctx: { source: string; nodeId?: string }): void {
  for (const signal of signals) {
    try {
      switch (signal.kind) {
        case 'MODEL_INFECTION': {
          const attr = signal.attributes ?? {};
          const boundaryRaw = String(attr.boundary ?? 'ACQUISITION');
          const boundary = (MODEL_INFECTION_BOUNDARIES.has(boundaryRaw) ? boundaryRaw : 'ACQUISITION') as
            'WEIGHTS' | 'PROMPT_INJECTION' | 'ACQUISITION' | 'RUNTIME_DRIFT';
          reportModelInfection({
            boundary,
            status: String(attr.status ?? 'UNSAFE_FORMAT'),
            artifactClass: String(attr.artifactClass ?? 'worker-weight'),
            signals: Number.isFinite(Number(attr.signals)) ? Number(attr.signals) : 1,
            contained: signal.contained === true,
            detail: signal.detail,
          });
          break;
        }
        default:
          // Unknown kinds are surfaced, never silently dropped — that is how a new worker signal
          // class becomes visible before its router case is written.
          logger.warn('worker-signal-connector', 'Unrouted worker signal kind', { kind: String(signal.kind), source: ctx.source, nodeId: ctx.nodeId });
      }
    } catch {
      /* additive connector — a sink fault never affects the job the signal rode in on */
    }
  }
}

/** Success-path convenience: drain any signals off a response body and return the body unchanged. */
export function drainWorkerResponse<T>(body: T, ctx: { source: string; nodeId?: string }): T {
  routeWorkerSignals(extractWorkerSignals(body), ctx);
  return body;
}
