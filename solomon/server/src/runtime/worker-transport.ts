// ── Worker response transport (size-capped read) ───────────────────────────────────────────────
// Defense-in-depth for the coordinator reading a worker node's HTTP response. A worker job envelope
// is small metadata + artifact REFERENCES (uris/hashes), never bulk media — so a response larger
// than the cap is a protocol violation or a compromised/hostile worker trying to blow up coordinator
// memory via response.json(). Every worker-call seam reads through this ONE helper instead of calling
// response.json() directly, so the cap is enforced uniformly in a single place.
//
// A Content-Length check alone is not enough (a hostile worker can omit it or lie), so this both
// fast-rejects a declared oversize AND caps the actual bytes read from the stream, aborting mid-read.
// It stays tolerant of empty/non-JSON bodies (returns {}), matching the prior `.catch(() => ({}))`
// behavior, but THROWS on oversize because that is an attack/violation, not a value to accept.

const DEFAULT_MAX_WORKER_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB — far above any legitimate envelope

export const MAX_WORKER_RESPONSE_BYTES = (() => {
  const override = Number(process.env.SOLOMON_WORKER_MAX_RESPONSE_BYTES);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_MAX_WORKER_RESPONSE_BYTES;
})();

export class WorkerResponseTooLargeError extends Error {
  constructor(observed: number, max: number) {
    super(`WORKER_RESPONSE_TOO_LARGE:${observed}>${max}`);
    this.name = 'WorkerResponseTooLargeError';
  }
}

function parseOrEmpty(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Read a worker HTTP response body as JSON with a hard size cap. Throws WorkerResponseTooLargeError
 * if the declared or actual body exceeds `maxBytes`; returns {} for empty/non-JSON bodies.
 */
export async function readCappedWorkerJson(response: Response, maxBytes: number = MAX_WORKER_RESPONSE_BYTES): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new WorkerResponseTooLargeError(declared, maxBytes);

  const body = response.body;
  if (!body) {
    // A null body means an EMPTY response: undici gives every body-bearing response a non-null
    // ReadableStream, so any real payload takes the bounded streamed path below. Return {} rather
    // than buffering via response.text() — that leaves this reader with NO unbounded path anywhere,
    // symmetric with the streamed cap.
    return {};
  }

  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* best-effort abort */ }
        throw new WorkerResponseTooLargeError(total, maxBytes);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return parseOrEmpty(Buffer.concat(chunks).toString('utf8'));
}
