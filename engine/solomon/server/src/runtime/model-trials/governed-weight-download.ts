// MODEL TRIALS — download one weight file through the governed egress path, straight to disk.
//
// No second road to the internet: this calls fetchPublicPage, so the operator's Online Mode switch, the SSRF
// screen on every hop, the DNS pin, https-only redirects, the cross-origin credential rule and the egress scan
// all apply exactly as for any research read. The ONLY difference is the transport: instead of buffering the
// body in memory (2 MB cap — a 1 GB weight would exhaust an 8 GB Mac), it streams a 2xx body into a `.part`
// file while hashing it, over the same pinned socket core (pinnedLookupFor: the socket can only reach the
// address that passed the screen).
//
// The result is trusted only when the streamed sha256 equals the expected one AND the size matches. Anything
// else — a short body, a different hash, an over-size body, a compressed body — removes the `.part` (our own
// incomplete download, never the operator's data) and returns the reason. Nothing partial is ever renamed into
// place.

import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { dirname } from 'node:path';
import { fetchPublicPage, type Resolver, type Transport, type TransportResponse } from '../native-web-fetch.js';
import { PinnedTransportError, isCertError, pinnedLookupFor } from '../pinned-http.js';

export interface WeightDownloadInput {
  url: string;
  destPath: string;
  expectedSha256: string;
  expectedBytes: number;
  reason?: string;
  signal?: AbortSignal;
  /** Called with bytes received so far (throttled by the caller if it wants). */
  onProgress?: (received: number, total: number) => void;
  /** No body data for this long after the response started → the download fails (default 60 s). */
  bodyIdleMs?: number;
  /** Tests: a fake resolver/transport. `transportFactory` gets the same (partPath, state) the real one writes to. */
  deps?: { resolver?: Resolver; transportFactory?: typeof streamingFileTransport; skipPermissionCheck?: boolean };
}

export type WeightDownloadResult =
  | { ok: true; path: string; bytes: number; sha256: string; finalUrl: string; redirectChain: string[]; durationMs: number }
  | { ok: false; code: string; reason: string };

export interface StreamState { sha256: string | null; bytes: number }

/** A Transport that writes a 2xx body to `partPath` (hashing as it goes) and returns no body in memory. */
export function streamingFileTransport(partPath: string, state: StreamState, opts: { maxBytes: number; bodyIdleMs: number; onProgress?: (n: number) => void }): Transport {
  return (req) => new Promise<TransportResponse>((resolve, reject) => {
    if (req.signal?.aborted) { reject(new PinnedTransportError('ABORTED', false)); return; }
    const isHttps = req.url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const agent = isHttps ? new HttpsAgent({ keepAlive: false, maxSockets: 1 }) : new HttpAgent({ keepAlive: false, maxSockets: 1 });
    let responded = false;
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let file: ReturnType<typeof createWriteStream> | null = null;

    const onAbort = () => fail(new PinnedTransportError('ABORTED', false));
    function cleanup(): void {
      req.signal?.removeEventListener('abort', onAbort);
      if (deadline) clearTimeout(deadline);
    }
    function fail(err: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      client.destroy();
      if (file) file.destroy();
      reject(err);
    }
    function done(res: TransportResponse): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    }

    const client = requestFn(req.url, {
      method: 'GET',
      headers: req.headers,
      agent,
      lookup: pinnedLookupFor({ address: req.pinnedAddress, family: req.pinnedFamily }),
      servername: req.url.hostname,
      rejectUnauthorized: true,
      timeout: req.idleTimeoutMs ?? req.policy.timeoutMs,
    } as never, (res) => {
      responded = true;
      const status = Number(res.statusCode ?? 0);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      const empty = { status, headers, body: '', bodyBuffer: Buffer.alloc(0), truncated: false, byteLength: 0 };
      if (status < 200 || status >= 300) {
        // A redirect or an error: nothing is written; the fetcher re-screens a redirect from the top.
        res.resume();
        res.on('end', () => done(empty));
        res.on('close', () => done(empty));
        return;
      }
      client.setTimeout(opts.bodyIdleMs);
      mkdirSync(dirname(partPath), { recursive: true });
      file = createWriteStream(partPath, { flags: 'w', mode: 0o600 });
      const hash = createHash('sha256');
      let received = 0;
      let truncated = false;
      file.on('error', (e) => fail(e));
      res.on('data', (chunk: Buffer) => {
        received += chunk.byteLength;
        if (received > opts.maxBytes) {
          truncated = true;
          res.destroy();
          file!.end(() => done({ ...empty, truncated: true, byteLength: received }));
          return;
        }
        hash.update(chunk);
        if (!file!.write(chunk)) { res.pause(); file!.once('drain', () => res.resume()); }
        opts.onProgress?.(received);
      });
      res.on('end', () => {
        if (settled || truncated) return;
        if (!res.complete) { fail(new PinnedTransportError('RESPONSE_INCOMPLETE', false)); return; }
        file!.end(() => {
          state.sha256 = hash.digest('hex');
          state.bytes = received;
          done({ ...empty, byteLength: received });
        });
      });
      res.on('aborted', () => { if (!truncated) fail(new PinnedTransportError('RESPONSE_ABORTED', false)); });
      res.on('error', (e: Error & { code?: string }) => fail(new PinnedTransportError(e.code ?? 'RESPONSE_ERROR', false, e.message)));
    });
    client.on('timeout', () => fail(new PinnedTransportError(responded ? 'RESPONSE_STALLED' : 'TTFB_TIMEOUT', !responded)));
    const onError = (e: Error & { code?: string }) => {
      if (isCertError(e)) { fail(new PinnedTransportError(e.code ?? 'TLS_CERT_ERROR', false, e.message)); return; }
      fail(new PinnedTransportError(e.code ?? 'SOCKET_ERROR', !responded, e.message));
    };
    client.on('error', onError);
    client.on('socket', (socket) => { socket.on('error', onError); });
    if (req.deadlineMs !== undefined) deadline = setTimeout(() => fail(new PinnedTransportError(responded ? 'RESPONSE_STALLED' : 'DEADLINE_EXCEEDED', false)), req.deadlineMs);
    if (req.signal) req.signal.addEventListener('abort', onAbort, { once: true });
    client.end();
  });
}

function removePart(path: string): void {
  try { rmSync(path, { force: true }); } catch { /* already gone */ }
}

/** Download one weight file through the governed egress path; trusted only on an exact sha256 + size match. */
export async function downloadWeightGoverned(input: WeightDownloadInput): Promise<WeightDownloadResult> {
  const expected = input.expectedSha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) return { ok: false, code: 'NO_EXPECTED_HASH', reason: 'no sha256 to verify against, so nothing was downloaded' };
  if (!(input.expectedBytes > 0)) return { ok: false, code: 'NO_EXPECTED_SIZE', reason: 'no declared size to verify against, so nothing was downloaded' };
  const partPath = `${input.destPath}.part`;
  const state: StreamState = { sha256: null, bytes: 0 };
  const started = Date.now();
  // Generous but bounded: at least 10 minutes, or ~1.5 MB/s for the declared size.
  const timeoutMs = Math.max(10 * 60_000, Math.ceil(input.expectedBytes / 1_500_000) * 1_000);
  const maxBytes = input.expectedBytes; // one byte over the declared size is already wrong
  const transport = (input.deps?.transportFactory ?? streamingFileTransport)(partPath, state, {
    maxBytes, bodyIdleMs: input.bodyIdleMs ?? 60_000, onProgress: (n) => input.onProgress?.(n, input.expectedBytes),
  });
  removePart(partPath);
  const outcome = await fetchPublicPage(input.url, {
    binary: true,
    reason: input.reason ?? 'model trial weight download',
    signal: input.signal,
    resolver: input.deps?.resolver,
    transport,
    skipPermissionCheck: input.deps?.skipPermissionCheck,
    headers: { accept: 'application/octet-stream' },
    policy: { maxBytes, timeoutMs, maxRedirects: 5 },
  });
  if (!outcome.ok) { removePart(partPath); return { ok: false, code: outcome.code, reason: outcome.reason }; }
  if (outcome.truncated) { removePart(partPath); return { ok: false, code: 'OVERSIZE', reason: `the server sent more than the declared ${input.expectedBytes.toLocaleString('en-US')} bytes; the download was stopped and removed` }; }
  if (state.sha256 === null) { removePart(partPath); return { ok: false, code: 'NO_BODY', reason: 'no body was received' }; }
  if (state.bytes !== input.expectedBytes) { removePart(partPath); return { ok: false, code: 'SIZE_MISMATCH', reason: `received ${state.bytes.toLocaleString('en-US')} bytes, expected ${input.expectedBytes.toLocaleString('en-US')}; removed` }; }
  if (state.sha256 !== expected) { removePart(partPath); return { ok: false, code: 'SHA256_MISMATCH', reason: `the bytes hash to ${state.sha256.slice(0, 16)}…, not the expected ${expected.slice(0, 16)}…; removed and never loaded` }; }
  try {
    if (statSync(partPath).size !== input.expectedBytes) { removePart(partPath); return { ok: false, code: 'SIZE_MISMATCH', reason: 'the file on disk is not the size that was hashed; removed' }; }
    renameSync(partPath, input.destPath);
  } catch (error) {
    removePart(partPath);
    return { ok: false, code: 'WRITE_FAILED', reason: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, path: input.destPath, bytes: state.bytes, sha256: state.sha256, finalUrl: outcome.url, redirectChain: outcome.redirectChain, durationMs: Date.now() - started };
}
