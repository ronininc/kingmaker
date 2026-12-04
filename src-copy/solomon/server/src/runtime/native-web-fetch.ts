// NATIVE WEB FETCH — Solomon reading the open web with its own capability.
//
// Until now the research lane could only reach wikipedia.org. This module lets
// Solomon fetch an arbitrary page so it can study a service it has been asked to
// mimic, ground code generation in real documentation, and research honestly.
//
// ── WHY THIS IS THE MOST DANGEROUS MODULE IN THE RUNTIME ──────────────────────
//
// The URL handed to this fetcher is attacker-influenceable. It may come from a
// page I was told to study, from a link inside that page, or from a search
// result. Meanwhile Solomon runs its OWN governance API on loopback (:3001/:3011)
// holding connector OAuth credentials and the governance database.
//
// So a fetcher that can be steered at 127.0.0.1 does not "read a website" — it
// reads Solomon's own internals and hands them back inside an answer. That is
// Server-Side Request Forgery, and it is the whole threat model here.
//
// The existing governedFetch() does NOT defend against this. assertInternetAllowed()
// returns EARLY for local targets (internet-governance.ts) because isLocalTarget()
// exists to decide "does this call need internet permission?", not "is this call
// safe?". A loopback URL therefore skips the permission check entirely. Nothing
// re-validates redirects either, and global fetch follows them by default.
// This module does not extend that path; it replaces it for external reads.
//
// ── THE DEFENCE ───────────────────────────────────────────────────────────────
//
// Blocklisting hostname STRINGS cannot work. "localhost", "127.0.0.1",
// "0x7f000001", "2130706433", "0177.0.0.1", "::ffff:127.0.0.1" and an
// attacker-owned domain with an A record pointing at 127.0.0.1 all reach the same
// place, and only the last one is even visible after DNS. So:
//
//   1. Resolve the hostname ourselves, and classify the RESOLVED IP. Every
//      encoding trick collapses at this point, because getaddrinfo normalises
//      them all to the same address before we judge it.
//   2. PIN the connection to the exact address we validated. Checking an address
//      and then letting the socket re-resolve is DNS rebinding: the attacker
//      answers public on the first lookup and private on the second. Pinning is
//      the only robust fix in Node — validation alone is theatre.
//   3. Re-run 1 and 2 on EVERY redirect hop. A public URL that 301s to loopback
//      is the single most common real-world SSRF bypass.
//   4. Refuse to send anything outward. Inbound-only is doctrine: no cookies, no
//      auth headers, no Referer, and the URL itself is scanned for customer data
//      before it leaves.
//
// Everything above is decided by PURE functions so each bypass can be tested
// without touching a network.

import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { pinnedRequestAttempt, DEFAULT_SHORT_IDLE_MS, DEFAULT_MAX_EDGES, orderEdges, noteEdgeStall, noteEdgeHealthy } from './pinned-http.js';
import { assertResearchEgressClean } from './egress-firewall.js';
import { assertInternetAllowed } from './internet-governance.js';
import { getNetworkPolicyMode, describeNetworkPolicy } from './network-policy.js';

export type FetchBlockCode =
  | 'URL_UNPARSEABLE'
  | 'SCHEME_NOT_ALLOWED'
  | 'CREDENTIALS_IN_URL'
  | 'PORT_NOT_ALLOWED'
  | 'PRIVATE_ADDRESS'
  | 'DNS_FAILED'
  | 'REDIRECT_LIMIT'
  | 'REDIRECT_MISSING_LOCATION'
  | 'CREDENTIALED_CROSS_ORIGIN_REDIRECT'
  | 'CONTENT_TYPE_REJECTED'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'TRANSPORT_FAILED'
  | 'INTERNET_DISABLED'
  | 'EGRESS_REFUSED'
  | 'HTTP_ERROR';

export interface FetchBlocked {
  ok: false;
  code: FetchBlockCode;
  reason: string;
  /** The URL that was refused, for the audit trail. */
  url: string;
  /** The HTTP status, when there was one. A 429 means "back off"; a 404 does
   *  not, and conflating them demotes a good provider for the wrong reason. */
  status?: number;
}

export interface FetchedPage {
  ok: true;
  /** The URL finally fetched, after any redirects. */
  url: string;
  /** The URL originally requested. */
  requestedUrl: string;
  status: number;
  contentType: string;
  /** Raw body text, capped at the byte limit. */
  body: string;
  /** TRUE when the body hit the size cap and was cut short. */
  truncated: boolean;
  /** Every hop taken, for evidence. */
  redirectChain: string[];
  /** The validated IP actually connected to, for the audit trail. */
  resolvedIp: string;
  byteLength: number;
  /** Raw response bytes — present ONLY when the request set `binary: true` (the binary lane,
   *  fetchPublicBytes). The textual `body` is then the lossy utf8 view and should be ignored. */
  bytes?: Uint8Array;
}

export type FetchOutcome = FetchedPage | FetchBlocked;

// ── Address classification ───────────────────────────────────────────────────

export type AddressClass =
  | 'PUBLIC'
  | 'LOOPBACK'
  | 'PRIVATE'
  | 'LINK_LOCAL'
  | 'CLOUD_METADATA'
  | 'CGNAT'
  | 'MULTICAST'
  | 'RESERVED'
  | 'UNSPECIFIED'
  | 'NOT_AN_IP';

/** IPv4 dotted-quad → 32-bit integer, or null when not a plain IPv4 literal. */
function ipv4ToInt(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function inRange(value: number, cidrBase: string, bits: number): boolean {
  const base = ipv4ToInt(cidrBase);
  if (base === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) >>> 0 === (base & mask) >>> 0;
}

function classifyIpv4(ip: string): AddressClass {
  const value = ipv4ToInt(ip);
  if (value === null) return 'NOT_AN_IP';
  // Order matters: metadata is inside link-local, and must be named specifically
  // because it is the highest-value target in the whole range.
  if (ip === '169.254.169.254') return 'CLOUD_METADATA';
  if (inRange(value, '0.0.0.0', 8)) return 'UNSPECIFIED';
  if (inRange(value, '127.0.0.0', 8)) return 'LOOPBACK';
  if (inRange(value, '10.0.0.0', 8)) return 'PRIVATE';
  if (inRange(value, '172.16.0.0', 12)) return 'PRIVATE';
  if (inRange(value, '192.168.0.0', 16)) return 'PRIVATE';
  if (inRange(value, '169.254.0.0', 16)) return 'LINK_LOCAL';
  if (inRange(value, '100.64.0.0', 10)) return 'CGNAT';
  if (inRange(value, '224.0.0.0', 4)) return 'MULTICAST';
  // Reserved / documentation / benchmarking ranges. None of these are a real
  // website, so allowing them only creates surface.
  if (inRange(value, '192.0.0.0', 24)) return 'RESERVED';
  if (inRange(value, '192.0.2.0', 24)) return 'RESERVED';
  if (inRange(value, '192.88.99.0', 24)) return 'RESERVED';
  if (inRange(value, '198.18.0.0', 15)) return 'RESERVED';
  if (inRange(value, '198.51.100.0', 24)) return 'RESERVED';
  if (inRange(value, '203.0.113.0', 24)) return 'RESERVED';
  if (inRange(value, '240.0.0.0', 4)) return 'RESERVED';
  return 'PUBLIC';
}

/** Expand an IPv6 literal to its eight 16-bit groups. */
function ipv6Groups(ip: string): number[] | null {
  if (isIP(ip) !== 6) return null;
  let text = ip.split('%')[0]!; // strip any zone index
  // An IPv4-mapped tail (::ffff:127.0.0.1) is handled by the caller; here we
  // convert it so the numeric form still parses.
  const v4Tail = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4Tail) {
    const v4 = ipv4ToInt(v4Tail[1]!);
    if (v4 === null) return null;
    const hi = (v4 >>> 16) & 0xffff;
    const lo = v4 & 0xffff;
    text = `${text.slice(0, v4Tail.index)}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const tailParts = tail ? tail.split(':').filter(Boolean) : [];
  if (text.includes('::')) {
    const fill = 8 - headParts.length - tailParts.length;
    if (fill < 0) return null;
    const groups = [...headParts, ...Array(fill).fill('0'), ...tailParts];
    return groups.map((g) => parseInt(g, 16) & 0xffff);
  }
  if (headParts.length !== 8) return null;
  return headParts.map((g) => parseInt(g, 16) & 0xffff);
}

function classifyIpv6(ip: string): AddressClass {
  const groups = ipv6Groups(ip);
  if (!groups) return 'NOT_AN_IP';
  // IPv4-mapped (::ffff:a.b.c.d) reaches the IPv4 destination, so it MUST be
  // judged as that IPv4 address. Missing this is a classic bypass.
  const isV4Mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (isV4Mapped) {
    const v4 = `${(groups[6]! >>> 8) & 0xff}.${groups[6]! & 0xff}.${(groups[7]! >>> 8) & 0xff}.${groups[7]! & 0xff}`;
    return classifyIpv4(v4);
  }
  const allZero = groups.every((g) => g === 0);
  if (allZero) return 'UNSPECIFIED';
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return 'LOOPBACK';
  const first = groups[0]!;

  // TRANSITION RANGES. These EMBED an IPv4 address and route to it, so judging
  // them by their IPv6 prefix alone reads 2002:7f00:0001:: as a public address
  // when it reaches 127.0.0.1. Each must be resolved to the IPv4 it carries.
  const embedded = (hi: number, lo: number) => `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;

  // 6to4 (2002::/16): the IPv4 sits in the next 32 bits.
  if (first === 0x2002) return classifyIpv4(embedded(groups[1]!, groups[2]!));

  // IPv4-compatible (::a.b.c.d) — deprecated, but still routes to the IPv4.
  // ::1 and :: are already handled above, so anything left here is an address.
  if (groups.slice(0, 6).every((g) => g === 0)) return classifyIpv4(embedded(groups[6]!, groups[7]!));

  // Teredo / ISATAP (2001:0000::/32). The embedded client address is obfuscated,
  // and no legitimate website lives here, so the whole range is refused rather
  // than de-obfuscated.
  if (first === 0x2001 && groups[1] === 0x0000) return 'RESERVED';

  if ((first & 0xfe00) === 0xfc00) return 'PRIVATE';      // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return 'LINK_LOCAL';   // fe80::/10
  if ((first & 0xff00) === 0xff00) return 'MULTICAST';    // ff00::/8
  if (first === 0x2001 && groups[1] === 0x0db8) return 'RESERVED'; // 2001:db8::/32 docs
  if (first === 0x0064 && groups[1] === 0xff9b) return 'RESERVED'; // 64:ff9b::/96 NAT64
  if (first === 0x0100 && groups.slice(1, 4).every((g) => g === 0)) return 'RESERVED'; // 100::/64 discard
  return 'PUBLIC';
}

/**
 * Classify a literal IP address. Anything that is not PUBLIC must never be
 * fetched — it is either Solomon itself, the local network, or a range that
 * cannot host a legitimate public website.
 */
export function classifyAddress(ip: string): AddressClass {
  const version = isIP(ip);
  if (version === 4) return classifyIpv4(ip);
  if (version === 6) return classifyIpv6(ip);
  return 'NOT_AN_IP';
}

export function isFetchableAddress(ip: string): boolean {
  return classifyAddress(ip) === 'PUBLIC';
}

// ── URL screening ────────────────────────────────────────────────────────────

/** Only real web schemes. file:, data:, blob:, gopher:, ftp: are all refused. */
const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

/**
 * Ports that serve the public web. Restricting these stops the fetcher being
 * used to sweep internal services on odd ports even if an address slipped past.
 */
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

export interface ScreenedUrl { ok: true; url: URL }

/**
 * Screen a URL's SHAPE, before any DNS. Pure and side-effect free.
 */
export function screenUrl(raw: string): ScreenedUrl | FetchBlocked {
  const text = String(raw ?? '').trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, code: 'URL_UNPARSEABLE', reason: 'The URL could not be parsed.', url: text };
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    return {
      ok: false,
      code: 'SCHEME_NOT_ALLOWED',
      reason: `Scheme "${url.protocol}" is not fetchable. Only http and https are allowed — file, data, blob, ftp and gopher can reach local resources or bypass transport checks entirely.`,
      url: text,
    };
  }
  // http://user:pass@host is both a credential leak and a well-known way to make
  // a URL LOOK like it points somewhere it does not.
  if (url.username || url.password) {
    return {
      ok: false,
      code: 'CREDENTIALS_IN_URL',
      reason: 'The URL carries embedded credentials. Credentials are never sent outward, and userinfo is commonly used to disguise the real host.',
      url: text,
    };
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    return {
      ok: false,
      code: 'PORT_NOT_ALLOWED',
      reason: `Port ${port} is not a public web port. Fetching arbitrary ports would let a crafted link probe internal services.`,
      url: text,
    };
  }
  return { ok: true, url };
}

/**
 * Judge a set of resolved addresses. ALL must be public: if a hostname resolves
 * to both a public and a private address, honouring it would let an attacker
 * pick which one the socket uses. Fail closed on the whole name.
 */
export function screenResolvedAddresses(
  hostname: string,
  addresses: Array<{ address: string; family: number }>,
): { ok: true; pinned: { address: string; family: number } } | FetchBlocked {
  if (!addresses.length) {
    return { ok: false, code: 'DNS_FAILED', reason: `"${hostname}" did not resolve to any address.`, url: hostname };
  }
  for (const entry of addresses) {
    const verdict = classifyAddress(entry.address);
    if (verdict !== 'PUBLIC') {
      return {
        ok: false,
        code: 'PRIVATE_ADDRESS',
        reason: `"${hostname}" resolves to ${entry.address}, which is ${verdict}. Fetching it would point Solomon at itself or the local network rather than the public web.`,
        url: hostname,
      };
    }
  }
  return { ok: true, pinned: addresses[0]! };
}

// ── Policy ───────────────────────────────────────────────────────────────────

export interface FetchPolicy {
  maxBytes: number;
  maxRedirects: number;
  timeoutMs: number;
  userAgent: string;
}

/**
 * Deliberately modest limits. This runs on an 8GB machine, and a fetcher is the
 * easiest way to exhaust a box with a slow or endless response.
 */
export const DEFAULT_POLICY: FetchPolicy = {
  maxBytes: 2_000_000,
  maxRedirects: 5,
  timeoutMs: 15_000,
  userAgent: 'Solomon-Research/1.0 (governed inbound-only reader)',
};

const TEXTUAL_CONTENT = /^(?:text\/|application\/(?:json|xml|xhtml\+xml|rss\+xml|atom\+xml|javascript|x-javascript))/i;

export function isTextualContentType(contentType: string): boolean {
  return TEXTUAL_CONTENT.test(String(contentType ?? '').split(';')[0]!.trim());
}

// ── Transport ────────────────────────────────────────────────────────────────

export interface TransportRequest {
  url: URL;
  /** The pre-validated address the socket MUST connect to. */
  pinnedAddress: string;
  pinnedFamily: number;
  headers: Record<string, string>;
  policy: FetchPolicy;
  /** HTTP method. Defaults to GET; POST is the only other permitted verb and is
   *  used solely by the JSON lane (fetchPublicJson) for keyed factual APIs. */
  method?: 'GET' | 'POST';
  /** Request body, sent verbatim on a POST. Already egress-scanned by the caller. */
  body?: string;
  /** Cancels the actual socket when the owning Solomon turn is abandoned. */
  signal?: AbortSignal;
  /** Per-attempt inactivity timeout, set by the fetcher's edge-failover loop. Absent → policy.timeoutMs. */
  idleTimeoutMs?: number;
  /** Per-attempt hard deadline, set by the fetcher's edge-failover loop. Absent → policy.timeoutMs. */
  deadlineMs?: number;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** The raw response bytes, for the binary lane (fetchPublicBytes). Optional so a mocked transport
   *  that only sets `body` still satisfies the type; the default transport always provides it. */
  bodyBuffer?: Buffer;
  truncated: boolean;
  byteLength: number;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export const defaultResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    // A literal IP still goes through classification; dns.lookup returns it as-is.
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses.map((a) => ({ address: a.address, family: a.family })));
    });
  });

/**
 * The real transport, over the shared DNS-pinned core (pinned-http.ts). The security
 * is unchanged: the socket connects ONLY to the pre-validated `pinnedAddress` (no DNS
 * rebinding), TLS identity is checked against the real hostname, a fresh single-use
 * agent is used, and redirects are NOT followed here — the caller re-screens every hop.
 * The core adds a completeness guard so a body truncated mid-stream is never returned as
 * a whole one. `idleTimeoutMs`/`deadlineMs` are supplied per edge by the fetcher's
 * failover loop; absent (single-address or injected callers) they fall back to the
 * policy timeout, so single-address behaviour is byte-for-byte unchanged.
 */
export const defaultTransport: Transport = (req) => {
  const method = req.method ?? 'GET';
  return pinnedRequestAttempt({
    url: req.url,
    pinned: { address: req.pinnedAddress, family: req.pinnedFamily },
    method,
    headers: req.headers,
    // POST is only reached by the keyed JSON lane; GET writes no body. An empty POST body
    // still sends content-length: 0 (the core adds it whenever body is defined).
    body: method === 'POST' ? (req.body ?? '') : undefined,
    signal: req.signal,
    idleTimeoutMs: req.idleTimeoutMs ?? req.policy.timeoutMs,
    deadlineMs: req.deadlineMs ?? req.policy.timeoutMs,
    maxBytes: req.policy.maxBytes,
  }).then((r) => ({
    status: r.status,
    headers: r.headers,
    body: r.bodyBuffer.toString('utf8'),
    bodyBuffer: r.bodyBuffer,
    truncated: r.truncated,
    byteLength: r.byteLength,
  }));
};

// ── The fetcher ──────────────────────────────────────────────────────────────

export interface FetchOptions {
  policy?: Partial<FetchPolicy>;
  resolver?: Resolver;
  transport?: Transport;
  /** Reason recorded in the audit trail. */
  reason?: string;
  /** Propagated to DNS/fetch boundaries so a timed-out turn stops network work. */
  signal?: AbortSignal;
  /**
   * Skips the operator's Online Mode check. ONLY for tests that inject a fake
   * transport and therefore touch no network at all.
   */
  skipPermissionCheck?: boolean;
  /** HTTP method. Defaults to GET; POST is used only by the keyed JSON lane. */
  method?: 'GET' | 'POST';
  /** Request body for a POST. Egress-scanned before it leaves, same as the URL. */
  body?: string;
  /** Extra request headers merged over the anonymous inbound-only defaults
   *  (e.g. `content-type: application/json` for a JSON POST). */
  headers?: Record<string, string>;
  /** Binary lane: keep the raw response bytes (in `bytes`) and DON'T reject a non-textual content type.
   *  All SSRF/DNS-pin/redirect/egress/size governance is identical to a text fetch. Used by the binary
   *  reader fetchPublicBytes (e.g. 3D-Tiles b3dm content over the governed egress lane). A truncated
   *  binary body (over maxBytes) is still returned with truncated:true so the caller can refuse it. */
  binary?: boolean;
}

/**
 * Header names that carry a secret. A request bearing one of these is authorized for the
 * origin the caller aimed it at, and NOTHING else — so it must not be replayed across a
 * redirect to a different origin.
 */
const SENSITIVE_HEADER_NAMES = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'apikey']);

function headerCarriesCredential(name: string): boolean {
  const n = name.toLowerCase();
  if (SENSITIVE_HEADER_NAMES.has(n)) return true;
  // Erring broad is the fail-closed choice: a false positive only refuses a cross-origin
  // redirect, while a miss would leak the secret to an attacker-chosen host.
  return n.includes('api-key') || n.includes('apikey') || n.includes('token') || n.includes('secret') || n.includes('auth');
}

/**
 * TRUE when a request carries a credential outward: a POST body (the keyed JSON lane puts the
 * provider API key — e.g. SOLOMON_TAVILY_API_KEY — inside that body) or a sensitive auth header.
 * Such a request must never have its body/headers forwarded to a different origin by an
 * attacker-controlled redirect.
 */
function requestCarriesCredential(options: FetchOptions): boolean {
  if (options.body) return true;
  return Object.keys(options.headers ?? {}).some(headerCarriesCredential);
}

/**
 * Fetch a public web page, or refuse with a stated reason. A blocked or failed
 * fetch is RETURNED, never thrown — a caller must be able to tell "the page said
 * X" from "I could not read the page", and an exception encourages swallowing
 * that distinction.
 *
 * The one deliberate exception: an attempt to send customer data outward throws.
 * That is a programming error in the caller, not a fetch outcome, and it should
 * be impossible to handle by accident.
 */
export async function fetchPublicPage(rawUrl: string, options: FetchOptions = {}): Promise<FetchOutcome> {
  const policy: FetchPolicy = { ...DEFAULT_POLICY, ...(options.policy ?? {}) };
  const resolver = options.resolver ?? defaultResolver;
  const transport = options.transport ?? defaultTransport;

  const requestedUrl = String(rawUrl ?? '').trim();
  if (options.signal?.aborted) {
    return { ok: false, code: 'TIMEOUT', reason: 'The owning turn was already cancelled.', url: requestedUrl };
  }

  // The operator's Online Mode switch governs this lane too. Building a second
  // road to the internet that ignores the owner's own posture would defeat the
  // point of having the switch.
  if (options.skipPermissionCheck !== true) {
    // NETWORK POSTURE FIRST. This module opens a DIRECT outbound socket; under
    // SAFE_LOCAL / OFFLINE the boundary forbids exactly that, so it must refuse
    // here — otherwise SAFE_LOCAL's "no direct outbound" guarantee is false. The
    // caller (e.g. captureSource / the inquiry pipeline) already routes to the
    // local boundary in those modes; a refusal here fails closed if one slips
    // through. Local targets never reach this module — assertInternetAllowed
    // short-circuits them — so this only gates genuine outbound reads.
    const mode = getNetworkPolicyMode();
    if (mode !== 'STANDARD') {
      return {
        ok: false,
        code: 'INTERNET_DISABLED',
        reason: `FAIL_CLOSED: direct outbound web fetch is blocked in ${describeNetworkPolicy(mode)}. This lane opens a direct socket, which ${mode} does not permit; retrieval must go through the local boundary instead.`,
        url: requestedUrl,
      };
    }
    try {
      assertInternetAllowed(requestedUrl, options.reason ?? 'native web fetch');
    } catch (error) {
      return {
        ok: false,
        code: 'INTERNET_DISABLED',
        reason: error instanceof Error ? error.message : String(error),
        url: requestedUrl,
      };
    }
  }

  const redirectChain: string[] = [];
  let current = requestedUrl;
  // A keyed request (a POST body carrying the provider API key, or a sensitive auth header) is
  // authorized ONLY for the origin the caller aimed it at. The redirect loop below refuses to
  // replay it across origins. Computed once — the body/headers do not change between hops.
  const keyed = requestCarriesCredential(options);

  for (let hop = 0; hop <= policy.maxRedirects; hop += 1) {
    if (options.signal?.aborted) {
      return { ok: false, code: 'TIMEOUT', reason: 'The owning turn cancelled this fetch.', url: current };
    }
    // 1. Shape. Re-run on every hop: a redirect to file:// or to a credentialed
    //    URL is just as dangerous as an initial one.
    const screened = screenUrl(current);
    if (!screened.ok) return screened;
    const url = screened.url;

    // 2. INBOUND-ONLY. The URL + body Solomon CONSTRUCTS travel outward, so the
    //    caller's own request is scanned for customer data before it leaves — a
    //    caller trying to exfiltrate through a query string is a bug to surface.
    //    Scanned on hop 0 ONLY: a redirect target (hop > 0) is chosen by the
    //    REMOTE server, not by Solomon. A Luhn-shaped session token the server
    //    puts in its own Location URL (e.g. Google's `dsh=…` login redirect) is
    //    INBOUND data, not Solomon egressing customer PII — re-scanning it only
    //    false-positives on server session tokens while adding zero exfil
    //    protection: Solomon controls exactly hop 0's URL and body, and a
    //    credentialed cross-origin redirect is refused outright below (so a body
    //    is never forwarded to a new origin unscanned). SSRF screening (step 1)
    //    still runs on EVERY hop, unchanged.
    if (hop === 0) {
      assertResearchEgressClean('search', url.toString(), { reason: options.reason ?? 'native web fetch' });
      // A POST body also travels outward, so it clears the SAME customer-data scan
      // as the URL. The Tavily key + factual question in the body are not customer
      // PII, so this passes — but the scan is the invariant, not the exemption.
      if (options.body) assertResearchEgressClean('search', options.body, { reason: options.reason ?? 'native web fetch' });
    }

    // 3. Resolve and classify. Every encoding trick collapses here.
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await resolver(url.hostname);
    } catch (error) {
      return {
        ok: false,
        code: 'DNS_FAILED',
        reason: `Could not resolve "${url.hostname}": ${error instanceof Error ? error.message : String(error)}`,
        url: current,
      };
    }
    if (options.signal?.aborted) {
      return { ok: false, code: 'TIMEOUT', reason: 'The owning turn cancelled this fetch after DNS resolution.', url: current };
    }
    const addressVerdict = screenResolvedAddresses(url.hostname, addresses);
    if (!addressVerdict.ok) return { ...addressVerdict, url: current };

    // 4. Fetch, pinned to a validated address — failing over across the resolved edges when
    //    one accepts the connection then stalls before responding (an intermittent anycast
    //    TTFB stall). EVERY address here already passed screenResolvedAddresses, which fails
    //    closed on ANY private one, so each is safe to pin. A pre-response stall on an edge
    //    moves to the next; a response, a cert failure, or a post-header failure stops. The
    //    LAST edge keeps the whole remaining budget so a legitimately slow-but-progressing
    //    endpoint still completes, while earlier edges get a short TTFB timeout to leave a
    //    stalled edge quickly.
    const requestHeaders = {
      // Minimal and anonymous. No cookies, no auth, no Referer: nothing about
      // the operator or the business leaves on a research read.
      'user-agent': policy.userAgent,
      accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
      'accept-language': 'en',
      // identity encoding sidesteps decompression bombs entirely.
      'accept-encoding': 'identity',
      // Caller-supplied headers (e.g. content-type) merge over the defaults.
      ...(options.headers ?? {}),
    };
    // Rotate + de-prioritize recently-stalled edges (issue #201) BEFORE the maxEdges slice, so a
    // persistently-bad first-ordered edge stops costing the TTFB budget on every call. Every address
    // already passed screenResolvedAddresses, so reordering the set never weakens the SSRF screen.
    const edges = orderEdges(url.hostname, addresses).slice(0, DEFAULT_MAX_EDGES);
    const fetchStartedAt = Date.now();
    let response: TransportResponse | undefined;
    let usedAddress = addressVerdict.pinned.address;
    let transportError: unknown;
    for (let i = 0; i < edges.length; i += 1) {
      if (options.signal?.aborted) { transportError = new Error('The owning turn aborted this fetch.'); break; }
      const isLast = i === edges.length - 1;
      const remaining = policy.timeoutMs - (Date.now() - fetchStartedAt);
      if (remaining <= 0) { transportError = new Error('The fetch timed out before any edge responded.'); break; }
      try {
        response = await transport({
          url,
          pinnedAddress: edges[i]!.address,
          pinnedFamily: edges[i]!.family,
          headers: requestHeaders,
          method: options.method ?? 'GET',
          body: options.body,
          policy,
          signal: options.signal,
          idleTimeoutMs: isLast ? remaining : Math.min(DEFAULT_SHORT_IDLE_MS, remaining),
          deadlineMs: remaining,
        });
        usedAddress = edges[i]!.address;
        noteEdgeHealthy(url.hostname, edges[i]!.address);
        transportError = undefined;
        break;
      } catch (error) {
        transportError = error;
        // Only a pre-response stall/transient failure is worth another edge; the shared
        // transport tags those `retryable`. Anything else (cert failure, a failure after
        // headers, the last edge) stops here.
        if (!(error as { retryable?: boolean } | null)?.retryable || isLast) break;
        // Remember this edge stalled so the next call de-prioritizes it.
        noteEdgeStall(url.hostname, edges[i]!.address);
      }
    }
    if (response === undefined) {
      const message = transportError instanceof Error ? transportError.message : String(transportError);
      const timedOut = /timed out|ETIMEDOUT|abort/i.test(message);
      return {
        ok: false,
        code: timedOut ? 'TIMEOUT' : 'TRANSPORT_FAILED',
        reason: `Fetching ${url.toString()} failed: ${message}`,
        url: current,
      };
    }

    // 5. Redirects, re-validated from the top of this loop.
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers['location'];
      if (!location) {
        return { ok: false, code: 'REDIRECT_MISSING_LOCATION', reason: `${url.toString()} returned ${response.status} with no Location header.`, url: current };
      }
      if (hop >= policy.maxRedirects) {
        return { ok: false, code: 'REDIRECT_LIMIT', reason: `More than ${policy.maxRedirects} redirects from ${requestedUrl}. A redirect loop is refused rather than followed.`, url: current };
      }
      const next = new URL(location, url);
      // A redirect from https to http silently drops the transport security the
      // first hop established. Refuse rather than downgrade quietly.
      if (url.protocol === 'https:' && next.protocol === 'http:') {
        return {
          ok: false,
          code: 'SCHEME_NOT_ALLOWED',
          reason: `${url.toString()} redirected to plaintext HTTP (${next.toString()}). A secure request is not silently downgraded.`,
          url: current,
        };
      }
      // Credential safety on redirect: a keyed request replays its POST body and headers on the
      // next hop, so following a redirect to a DIFFERENT origin would hand the provider credential
      // (SOLOMON_TAVILY_API_KEY in the body, or an auth header) to a host that merely passed the
      // SSRF checks — being publicly addressable does not make it the credential's intended
      // recipient. Refuse rather than forward; this fails closed. Same-origin redirects keep the
      // body/headers, so an ordinary provider-internal 3xx still works.
      if (keyed && next.origin !== url.origin) {
        return {
          ok: false,
          code: 'CREDENTIALED_CROSS_ORIGIN_REDIRECT',
          reason: `${url.toString()} redirected a credentialed request to a different origin (${next.origin}). The credential is scoped to ${url.origin} and is not forwarded across origins, so this redirect is refused rather than followed.`,
          url: current,
        };
      }
      redirectChain.push(url.toString());
      current = next.toString();
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      return { ok: false, code: 'HTTP_ERROR', reason: `${url.toString()} returned HTTP ${response.status}.`, url: current, status: response.status };
    }

    const encoding = String(response.headers['content-encoding'] ?? '').trim().toLowerCase();
    if (encoding && encoding !== 'identity') {
      // identity was requested; a server that compressed anyway returns bytes
      // this module does not decompress. Returning them as text would be garbage.
      return {
        ok: false,
        code: 'CONTENT_TYPE_REJECTED',
        reason: `${url.toString()} responded with content-encoding "${encoding}" despite an identity request. Compressed bodies are not decoded here, so the content cannot be read.`,
        url: current,
      };
    }

    const contentType = response.headers['content-type'] ?? '';
    // The binary lane deliberately accepts non-textual bodies (b3dm/glb/etc.); the text lane refuses
    // them so a caller never mistakes a binary blob for readable page text.
    if (!options.binary && !isTextualContentType(contentType)) {
      return {
        ok: false,
        code: 'CONTENT_TYPE_REJECTED',
        reason: `${url.toString()} returned "${contentType || 'no content type'}", which is not readable text. Binary payloads are not fetched.`,
        url: current,
      };
    }

    return {
      ok: true,
      url: url.toString(),
      requestedUrl,
      status: response.status,
      contentType,
      body: response.body,
      truncated: response.truncated,
      redirectChain,
      resolvedIp: usedAddress,
      byteLength: response.byteLength,
      ...(options.binary ? { bytes: response.bodyBuffer ? new Uint8Array(response.bodyBuffer) : new Uint8Array(0) } : {}),
    };
  }

  return { ok: false, code: 'REDIRECT_LIMIT', reason: `More than ${policy.maxRedirects} redirects from ${requestedUrl}.`, url: current };
}

export interface FetchJsonOptions {
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  reason?: string;
  signal?: AbortSignal;
}

/**
 * Fetch a JSON API through the SAME DNS-pinned, SSRF-guarded, egress-scanned path
 * as fetchPublicPage — the only difference is that a POST body is permitted (and
 * scanned). This exists so the factual-retrieval lane can call a keyed API like
 * Tavily without reimplementing DNS pinning or opening a raw fetch() bypass. Both
 * the URL and the body clear assertResearchEgressClean('search', …) before they
 * leave; the transport is pinned to the validated address exactly as for a GET.
 */
export function fetchPublicJson(rawUrl: string, options: FetchJsonOptions = {}): Promise<FetchOutcome> {
  return fetchPublicPage(rawUrl, {
    method: options.method ?? 'GET',
    body: options.body,
    headers: options.headers,
    reason: options.reason ?? 'factual retrieval',
    signal: options.signal,
  });
}

export interface FetchBytesOptions {
  reason?: string;
  signal?: AbortSignal;
  /** Raise the byte cap for a legitimately larger binary (e.g. a b3dm tile). A body over the cap comes
   *  back truncated:true; the caller must refuse it (a partial binary is not a usable mesh). */
  maxBytes?: number;
  resolver?: Resolver;
  transport?: Transport;
  skipPermissionCheck?: boolean;
}

/**
 * Fetch a BINARY resource (a 3D-Tiles b3dm/glb, an image, …) through the SAME DNS-pinned, SSRF-guarded,
 * redirect-governed, egress-scanned, Online-Mode-gated path as fetchPublicPage — the ONLY difference is
 * that the raw bytes are returned (in `bytes`) and a non-textual content type is accepted instead of
 * refused. No second road to the internet: binary egress gets the identical governance as text.
 */
export function fetchPublicBytes(rawUrl: string, options: FetchBytesOptions = {}): Promise<FetchOutcome> {
  return fetchPublicPage(rawUrl, {
    binary: true,
    reason: options.reason ?? 'binary resource fetch',
    signal: options.signal,
    resolver: options.resolver,
    transport: options.transport,
    skipPermissionCheck: options.skipPermissionCheck,
    policy: typeof options.maxBytes === 'number' ? { maxBytes: options.maxBytes } : undefined,
  });
}
