import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import type { LookupFunction } from 'node:net';

// ── Shared DNS-pinned HTTP core ──────────────────────────────────────────────
//
// One place for the socket-level machinery that every governed egress lane needs:
// connect ONLY to a caller-validated address (so DNS can never be re-resolved to an
// internal target between the SSRF screen and the connect), a fresh single-use agent
// (no pooled socket to a since-changed host), TLS identity checked against the real
// hostname, never a redirect, a per-attempt inactivity timeout, a byte ceiling, and a
// completeness check so a body truncated mid-stream is never mistaken for a whole one.
//
// The SSRF *screen* stays with each caller (their address classifier differs); this
// module is handed addresses that are already validated public and only opens sockets.
// Callers: capability-skill-executor.nativeTransport and native-web-fetch.defaultTransport.

export interface PinnedAddress {
  address: string;
  family: number;
}

/**
 * A transport-level failure. `retryable` is true ONLY for a pre-response failure
 * (no response byte yet) that another edge might satisfy: a TTFB stall or a transient
 * socket error. A failure AFTER headers is never retryable — origin already saw the
 * request, so re-sending could double-apply a write. TLS/cert failures are never
 * retryable either: every anycast edge presents the same certificate.
 */
export class PinnedTransportError extends Error {
  readonly retryable: boolean;
  readonly code: string;
  constructor(code: string, retryable: boolean, message?: string) {
    super(message ?? MESSAGES[code] ?? code);
    this.name = 'PinnedTransportError';
    this.code = code;
    this.retryable = retryable;
  }
}

// Messages keep the keywords native-web-fetch's fetcher greps for (`timed out`/`abort`)
// so a timeout is still classified TIMEOUT rather than TRANSPORT_FAILED.
const MESSAGES: Record<string, string> = {
  TTFB_TIMEOUT: 'The request timed out before the first response byte arrived.',
  RESPONSE_STALLED: 'The response stalled and timed out before it completed.',
  DEADLINE_EXCEEDED: 'The request timed out: the total deadline was exceeded.',
  ABORTED: 'The request was aborted by the owning turn.',
  RESPONSE_INCOMPLETE: 'The connection closed before the response was complete — the body received is partial.',
  RESPONSE_ABORTED: 'The response connection was aborted before it completed.',
  NO_VALIDATED_ADDRESS: 'No validated address was available to connect to.',
};

// TLS certificate validation is deterministic per hostname — the same cert is served on
// every edge — so retrying a cert failure on another address only fails again. Classify
// them non-retryable so failover never wastes an edge on a hopeless retry.
const CERT_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'HOSTNAME_MISMATCH',
]);

export function isCertError(err: unknown): boolean {
  const code = (err as { code?: string } | null | undefined)?.code;
  return typeof code === 'string' && (CERT_ERROR_CODES.has(code) || code.startsWith('ERR_TLS'));
}

export interface PinnedAttemptOptions {
  url: URL;
  /** The pre-validated address the socket MUST connect to. */
  pinned: PinnedAddress;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** Inactivity (socket) timeout. Before the first response byte this IS the TTFB stall detector. */
  idleTimeoutMs: number;
  /** Optional hard total deadline; bounds a body that dribbles under the idle timer. */
  deadlineMs?: number;
  /** Response byte ceiling. On overflow the read stops and `truncated` is set; the attempt still resolves. */
  maxBytes: number;
}

export interface PinnedAttemptResult {
  status: number;
  headers: Record<string, string>;
  bodyBuffer: Buffer;
  truncated: boolean;
  byteLength: number;
}

/**
 * The socket `lookup` every pinned egress lane hands to http(s).request: it answers with ONLY the
 * one caller-validated address (so the hostname can never be re-resolved to a different — private —
 * target between the SSRF screen and the connect), in both of Node's call shapes (all:true wants an
 * array; bare wants address + family).
 *
 * The answer MUST be asynchronous, like dns.lookup's. Answered synchronously, the connect runs inside
 * net/tls.connect() before the agent hands the socket to the ClientRequest (which attaches its error
 * forwarding on a later tick), so a connect that fails IMMEDIATELY — EAFNOSUPPORT / ENETUNREACH /
 * EHOSTUNREACH dialling an IPv6 edge on a network with no IPv6 route, ENETUNREACH for a broadcast
 * target, EINVAL for a family/address mismatch — was emitted on the bare socket as an UNHANDLED
 * 'error' and killed the whole server process on the first factual question. Deferred past the
 * current tick, the same failure reaches the request's 'error' listener and becomes an ordinary,
 * retryable transport error. ONE implementation shared by every pinned lane (this module's
 * pinnedRequestAttempt, the evidence-screenshot precheck, the secure NIM code-egress transport),
 * so no lane can drift back to a synchronous answer.
 */
export function pinnedLookupFor(pinned: PinnedAddress): LookupFunction {
  const answer = { address: pinned.address, family: pinned.family };
  return ((
    _hostname: string,
    optionsOrCallback: { all?: boolean } | number | ((...args: unknown[]) => void) | undefined,
    maybeCallback?: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void,
  ) => {
    const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback) as
      (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void;
    const all = typeof optionsOrCallback === 'object' && optionsOrCallback !== null && optionsOrCallback.all === true;
    setImmediate(() => {
      if (all) callback(null, [{ ...answer }]);
      else callback(null, answer.address, answer.family);
    });
  }) as unknown as LookupFunction;
}

/**
 * One pinned attempt against a single validated address. Rejects with a
 * PinnedTransportError whose `.retryable` tells the failover driver whether another
 * edge is worth trying. Oversized bodies resolve with `truncated:true` (the caller
 * decides whether that is an error); an incomplete body rejects (never a silent partial).
 */
export function pinnedRequestAttempt(opts: PinnedAttemptOptions): Promise<PinnedAttemptResult> {
  return new Promise<PinnedAttemptResult>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new PinnedTransportError('ABORTED', false));
      return;
    }
    const isHttps = opts.url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const agent = isHttps
      ? new HttpsAgent({ keepAlive: false, maxSockets: 1 })
      : new HttpAgent({ keepAlive: false, maxSockets: 1 });
    // Answers ONLY the one validated address (DNS rebinding impossible), and asynchronously — see
    // pinnedLookupFor for why a synchronous answer crashed the whole server process.
    const pinnedLookup = pinnedLookupFor(opts.pinned);

    let responded = false;
    let settled = false;
    let truncated = false;
    let statusCode = 0;
    let outHeaders: Record<string, string> = {};
    const chunks: Buffer[] = [];
    let size = 0;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const onAbort = () => fail(new PinnedTransportError('ABORTED', false));
    function cleanup(): void {
      opts.signal?.removeEventListener('abort', onAbort);
      if (deadline) clearTimeout(deadline);
    }
    function fail(err: PinnedTransportError): void {
      if (settled) return;
      settled = true;
      cleanup();
      client.destroy();
      reject(err);
    }
    function succeed(): void {
      if (settled) return;
      settled = true;
      cleanup();
      const bodyBuffer = Buffer.concat(chunks);
      resolve({ status: statusCode, headers: outHeaders, bodyBuffer, truncated, byteLength: bodyBuffer.length });
    }

    const headers = { ...opts.headers };
    if (opts.body !== undefined) headers['content-length'] = String(Buffer.byteLength(opts.body));

    const client = requestFn(
      opts.url,
      {
        method: opts.method,
        headers,
        agent,
        lookup: pinnedLookup,
        // TLS identity is still checked against the real hostname, not the pinned IP.
        servername: opts.url.hostname,
        rejectUnauthorized: true,
        // Never auto-follow: a 3xx Location could point inward and the caller re-screens each hop.
        timeout: opts.idleTimeoutMs,
      } as never,
      (res) => {
        responded = true;
        statusCode = Number(res.statusCode ?? 0);
        outHeaders = {};
        for (const [k, v] of Object.entries(res.headers)) outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
        // Over the ceiling, keep the FIRST maxBytes and stop — whether the server declared its length or
        // streamed it. This used to return an EMPTY body whenever content-length was declared over the cap:
        // every Wikipedia article above 2 MB (the Empire State Building's is 2.1 MB) read as ok-but-blank,
        // so the most authoritative page for a famous subject was the one never read. `truncated` still
        // reports the cut, so a caller that needs the whole payload (the binary lane) still refuses it.
        res.on('data', (chunk: Buffer) => {
          const room = opts.maxBytes - size;
          size += chunk.byteLength;
          if (chunk.byteLength > room) {
            if (room > 0) chunks.push(chunk.subarray(0, room));
            truncated = true;
            res.destroy();
            succeed();
            return;
          }
          chunks.push(chunk);
        });
        const complete = (): void => {
          if (settled) return;
          // res.complete is false when the connection died mid-body; returning that as a
          // success would hand the caller a partial payload as if it were whole.
          if (!res.complete && !truncated) {
            fail(new PinnedTransportError('RESPONSE_INCOMPLETE', false));
            return;
          }
          succeed();
        };
        res.on('end', complete);
        res.on('close', complete);
        res.on('aborted', () => { if (!truncated) fail(new PinnedTransportError('RESPONSE_ABORTED', false)); });
        res.on('error', (error: Error & { code?: string }) => fail(new PinnedTransportError(error.code ?? 'RESPONSE_ERROR', false, error.message)));
      },
    );
    // Node's socket `timeout` is an INACTIVITY timer. Before any response byte it is the
    // TTFB stall (retry the next edge); after headers it is a broken/slow body on a request
    // origin already saw (fail fast, never re-send).
    client.on('timeout', () => fail(new PinnedTransportError(responded ? 'RESPONSE_STALLED' : 'TTFB_TIMEOUT', !responded)));
    const onTransportError = (error: Error & { code?: string }): void => {
      if (isCertError(error)) { fail(new PinnedTransportError(error.code ?? 'TLS_CERT_ERROR', false, error.message)); return; }
      // An edge whose connect failed because this host cannot route its address family at all
      // (no IPv6 route/stack) teaches orderEdges to try the other family first next time.
      if (!responded) noteAddressFamilyFailure(opts.pinned.family, error.code);
      fail(new PinnedTransportError(error.code ?? 'SOCKET_ERROR', !responded, error.message));
    };
    client.on('error', onTransportError);
    // Defence in depth: the socket's own errors are funnelled into the same settle-once handler, so a
    // socket error raised while the ClientRequest is not forwarding (before it adopts the socket, or
    // after it has released it) is still a handled rejection — never an uncaught 'error' event that
    // takes the server down. fail() is idempotent, so the usual double delivery is harmless.
    client.on('socket', (socket) => { socket.on('error', onTransportError); });
    if (opts.deadlineMs !== undefined) {
      deadline = setTimeout(() => fail(new PinnedTransportError(responded ? 'RESPONSE_STALLED' : 'DEADLINE_EXCEEDED', false)), opts.deadlineMs);
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (opts.body !== undefined) client.write(opts.body);
    client.end();
  });
}

/** Short per-attempt time-to-first-byte budget for non-final edges. */
export const DEFAULT_SHORT_IDLE_MS = 6_000;
/** Cap on how many resolved edges a single fetch will try, so a many-IP host stays bounded. */
export const DEFAULT_MAX_EDGES = 3;

// ── Deterministic edge rotation (issue #201) ─────────────────────────────────
// Addresses arrive in resolver order (verbatim, no rotation), so on a host with >2 IPs a
// persistently-bad first-ordered edge is retried on EVERY call — wasting the short TTFB budget —
// and healthy later edges may never be reached under the total budget. orderEdges() reorders the
// ALREADY-SCREENED set (every address is validated-public before it gets here, so reordering never
// weakens the SSRF screen) two ways: a per-host ROUND-ROBIN start so calls don't all begin on the
// same edge, then a stable de-prioritization of any edge that stalled recently, so a known-bad edge
// stops costing the TTFB budget on the next calls. Deterministic (round-robin, not random) so it is
// unit-testable. Callers still slice to maxEdges AFTER ordering, so a de-prioritized edge on a
// >maxEdges host correctly drops out of the tried set. (Address-family handling: see below.)
const edgeRoundRobin = new Map<string, number>();
const edgeStalledUntil = new Map<string, number>();
const EDGE_STALL_TTL_MS = 60_000;
// Bound the process-global rotation state on a long-running resident server that fetches arbitrary
// research/gateway hostnames: expired stall marks are swept lazily, and either map is cleared if it
// ever exceeds the cap (round-robin/stall state is a best-effort heuristic — resetting it is safe).
const EDGE_STATE_MAX = 4096;
const stallKey = (hostname: string, address: string): string => `${hostname}|${address}`;

function pruneEdgeState(now: number): void {
  for (const [k, until] of edgeStalledUntil) if (until <= now) edgeStalledUntil.delete(k);
  if (edgeStalledUntil.size > EDGE_STATE_MAX) edgeStalledUntil.clear();
  if (edgeRoundRobin.size > EDGE_STATE_MAX) edgeRoundRobin.clear();
}

// ── Address-family reachability (IPv4-only networks) ─────────────────────────
// A dual-stack host (Wikipedia, Google, most CDNs) resolves to A AND AAAA edges. On a network with no
// IPv6 route — common on home routers, VPNs and this kind of container — every AAAA edge fails at
// connect (EAFNOSUPPORT / ENETUNREACH / EHOSTUNREACH / EADDRNOTAVAIL). That failure is handled and
// retryable (pinnedLookupFor), but two things kept it expensive: the round-robin start made every
// other call begin on the dead family, and a >maxEdges host could hand the failover loop a slice that
// held ONLY AAAA edges, so the fetch failed although a working A edge existed. So orderEdges also
//   (a) INTERLEAVES the families after the rotation (RFC 8305 §4, as Happy Eyeballs does), so any
//       tried slice of two or more edges holds both families when both exist; and
//   (b) once an IPv6 connect has failed with one of those "this host cannot route IPv6" codes, puts
//       the IPv4 edges first for a while (never drops the IPv6 ones: a network can gain IPv6 later,
//       and the mark expires). Only IPv6 is ever marked: an unreachable IPv4 target (a blackholed or
//       broadcast address) is a property of that address, not of this host's stack.
const FAMILY_UNREACHABLE_CODES = new Set(['EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL']);
const FAMILY_UNREACHABLE_TTL_MS = 5 * 60_000;
let ipv6UnreachableUntil = 0;

/** Record a pre-response connect failure's code for its address family (see the block comment above). */
export function noteAddressFamilyFailure(family: number, code: string | undefined, now: number = Date.now()): void {
  if (family === 6 && typeof code === 'string' && FAMILY_UNREACHABLE_CODES.has(code)) ipv6UnreachableUntil = now + FAMILY_UNREACHABLE_TTL_MS;
}

/** True while this host has recently shown it cannot route IPv6 at all. */
export function isIpv6KnownUnreachable(now: number = Date.now()): boolean {
  return ipv6UnreachableUntil > now;
}

/** TEST ONLY: forget the learned family reachability. */
export function __resetAddressFamilyReachabilityForTests(): void {
  ipv6UnreachableUntil = 0;
}

/** Alternate address families, keeping each family's relative order and starting with the first edge's family. */
function interleaveFamilies(edges: PinnedAddress[]): PinnedAddress[] {
  if (edges.length <= 1) return edges.slice();
  const firstFamily = edges[0]!.family;
  const same = edges.filter((e) => e.family === firstFamily);
  const other = edges.filter((e) => e.family !== firstFamily);
  if (!other.length) return edges.slice();
  const out: PinnedAddress[] = [];
  for (let k = 0; k < Math.max(same.length, other.length); k++) {
    if (k < same.length) out.push(same[k]!);
    if (k < other.length) out.push(other[k]!);
  }
  return out;
}

/** Reorder a validated address set: per-host round-robin start with the address families interleaved,
 *  then recently-stalled edges last, then — only while IPv6 is known unreachable — IPv4 edges first. */
export function orderEdges(hostname: string, addresses: PinnedAddress[], now: number = Date.now()): PinnedAddress[] {
  const n = addresses.length;
  if (n <= 1) return addresses.slice();
  pruneEdgeState(now);
  // 1. Round-robin start offset (advances once per multi-edge call), families interleaved from there.
  const start = (edgeRoundRobin.get(hostname) ?? 0) % n;
  edgeRoundRobin.set(hostname, start + 1);
  const rotated: PinnedAddress[] = [];
  for (let k = 0; k < n; k++) rotated.push(addresses[(start + k) % n]!);
  const interleaved = interleaveFamilies(rotated);
  // 2. Stable partition: edges not currently in the stall window first, recently-stalled last.
  const healthy: PinnedAddress[] = [];
  const stalled: PinnedAddress[] = [];
  for (const a of interleaved) {
    const until = edgeStalledUntil.get(stallKey(hostname, a.address));
    if (until && until > now) stalled.push(a); else healthy.push(a);
  }
  const ordered = healthy.concat(stalled);
  // 3. A host that cannot route IPv6 tries its IPv4 edges first (stable; nothing is dropped).
  if (!isIpv6KnownUnreachable(now)) return ordered;
  return ordered.filter((a) => a.family !== 6).concat(ordered.filter((a) => a.family === 6));
}

/** Remember that an edge stalled (retryable pre-response failure) so it is de-prioritized briefly. */
export function noteEdgeStall(hostname: string, address: string, now: number = Date.now()): void {
  edgeStalledUntil.set(stallKey(hostname, address), now + EDGE_STALL_TTL_MS);
}

/** Clear an edge's stall mark — it just served a response, so it is healthy again. */
export function noteEdgeHealthy(hostname: string, address: string): void {
  edgeStalledUntil.delete(stallKey(hostname, address));
}

export interface FailoverOptions {
  /** Pre-screened, all-public addresses in resolver order. */
  addresses: PinnedAddress[];
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  maxBytes: number;
  /** Short per-attempt TTFB timeout for every edge EXCEPT the last. */
  shortIdleMs?: number;
  /** Total wall-clock budget across all edges. The final edge may use whatever remains. */
  totalDeadlineMs: number;
  maxEdges?: number;
}

/**
 * Try the validated addresses in order until one answers. A pre-response stall on an
 * edge (TTFB timeout / transient socket error) fails over to the next; a response, a
 * cert failure, or a post-header failure stops immediately. The last edge is given the
 * whole remaining budget rather than the short TTFB timeout, so a legitimately slow but
 * progressing endpoint still completes instead of being falsely aborted by the short
 * timeout that only exists to move off a STALLED edge quickly.
 */
export async function pinnedFetchAcrossAddresses(opts: FailoverOptions): Promise<PinnedAttemptResult & { pinned: PinnedAddress }> {
  const shortIdleMs = opts.shortIdleMs ?? DEFAULT_SHORT_IDLE_MS;
  // Rotate + de-prioritize (issue #201) BEFORE the maxEdges slice, so a recently-stalled edge on a
  // >maxEdges host can fall out of the tried set instead of eating the budget first every call.
  const edges = orderEdges(opts.url.hostname, opts.addresses).slice(0, opts.maxEdges ?? DEFAULT_MAX_EDGES);
  if (!edges.length) throw new PinnedTransportError('NO_VALIDATED_ADDRESS', false);
  const startedAt = Date.now();
  let lastError: PinnedTransportError = new PinnedTransportError('NO_VALIDATED_ADDRESS', false);
  for (let i = 0; i < edges.length; i++) {
    if (opts.signal?.aborted) throw new PinnedTransportError('ABORTED', false);
    const isLast = i === edges.length - 1;
    const remaining = opts.totalDeadlineMs - (Date.now() - startedAt);
    if (remaining <= 0) throw new PinnedTransportError('DEADLINE_EXCEEDED', false);
    const idleTimeoutMs = isLast ? remaining : Math.min(shortIdleMs, remaining);
    try {
      const result = await pinnedRequestAttempt({
        url: opts.url,
        pinned: edges[i]!,
        method: opts.method,
        headers: opts.headers,
        body: opts.body,
        signal: opts.signal,
        idleTimeoutMs,
        deadlineMs: remaining,
        maxBytes: opts.maxBytes,
      });
      noteEdgeHealthy(opts.url.hostname, edges[i]!.address);
      return { ...result, pinned: edges[i]! };
    } catch (error) {
      lastError = error instanceof PinnedTransportError ? error : new PinnedTransportError('TRANSPORT_FAILED', false, error instanceof Error ? error.message : String(error));
      if (!lastError.retryable || isLast) throw lastError;
      // Pre-response stall/transient failure on this edge — remember it and fall through to the next.
      noteEdgeStall(opts.url.hostname, edges[i]!.address);
    }
  }
  throw lastError;
}
