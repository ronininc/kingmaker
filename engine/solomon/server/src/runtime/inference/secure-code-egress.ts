// SECURE CODE-EGRESS ENVELOPE (#31) — the guarded lane that lets Solomon use a NIM cloud code model
// WITHOUT letting the code be rerouted, stolen, or corrupted in transit, and without ever losing the
// operator's request when something tampers with it.
//
// Honest scope (captured with the operator): the payload cannot be opaque END-TO-END to NIM — NIM must
// read the code to act on it. So "protection in transit" here is: (1) an EGRESS CLASSIFIER that refuses
// to send sensitive/proprietary code at all; (2) a socket PINNED to the pre-validated address + strict
// TLS + an optional SPKI pin, so a reroute/MITM is detected, not trusted; (3) an INTEGRITY check on the
// round-trip (host match, cert pin, response shape); (4) FAIL-CLOSED on any anomaly — abort, drop
// Solomon's own in-flight copy of the code ("detonate" our copy, never an offensive payload aimed at an
// interceptor), and raise a TAMPER REPORT; and (5) REPLAY-SAFETY — the call is side-effect-free until a
// verified response returns, and every outcome carries the same requestDigest, so the operator can retry
// the IDENTICAL request (same idempotency key) from before the NIM call. True opacity would require a
// self-hosted model rather than NVIDIA NIM.
//
// The envelope logic is transport-agnostic (inject a transport for hermetic tests); the default
// transport is a pinned HTTPS call to NIM.

import { createHash } from 'node:crypto';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { assessEgressSafety } from './egress-guard.js';
import { pinnedLookupFor, isIpv6KnownUnreachable, noteAddressFamilyFailure } from '../pinned-http.js';
import { isNimConfigured, getNimApiKey, getNimBaseUrl, getNimModel } from './nim-provider.js';

export interface SecureCodeEgressRequest {
  /** The code task / instruction. */
  instruction: string;
  /** Any existing code or context being sent along — classified for egress before it can leave. */
  code?: string;
  /** Stable per LOGICAL request. A replay after a tamper uses the SAME key, so the digest is identical. */
  idempotencyKey: string;
  timeoutMs?: number;
  maxTokens?: number;
  system?: string;
}

export interface TamperReport {
  detected: true;
  /** what tripped: 'endpoint-reroute' | 'spki-mismatch' | 'tls-untrusted' | 'response-corrupt' */
  signal: string;
  detail: string;
  at: string;
  requestDigest: string;
}

export type SecureCodeEgressOutcome =
  | { status: 'OK'; response: string; tier: 'nim'; requestDigest: string }
  | { status: 'HELD_LOCAL'; reason: string; requestDigest: string }
  | { status: 'TAMPER'; report: TamperReport; replayable: true; requestDigest: string }
  | { status: 'UNAVAILABLE'; reason: string; requestDigest: string };

export type SecureTransportResult =
  | { ok: true; status: number; body: string; peerHost: string; peerSpki?: string }
  | { ok: false; failureKind: 'tls' | 'network' | 'http'; error: string; status?: number };

export interface SecureTransportPayload {
  url: string;
  headers: Record<string, string>;
  body: string;
  expectedHost: string;
  timeoutMs: number;
}

export type SecureTransport = (payload: SecureTransportPayload) => Promise<SecureTransportResult>;

export interface SecureCodeEgressDeps {
  transport?: SecureTransport;
  classifyEgress?: (text: string) => { safe: boolean; reason?: string };
  nimConfigured?: () => boolean;
  apiKey?: () => string;
  baseUrl?: () => string;
  model?: () => string;
  /** Optional SPKI (base64 sha256 of the server public key) pin. When set, a mismatch is a tamper. */
  spkiPin?: string;
  now?: () => string;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_TOKENS = 2_048;

function digestOf(req: SecureCodeEgressRequest): string {
  // Stable across replays: same logical request → same digest, so a retry is provably identical.
  return createHash('sha256')
    .update(JSON.stringify({ i: req.instruction ?? '', c: req.code ?? '', k: req.idempotencyKey ?? '', s: req.system ?? '' }))
    .digest('hex')
    .slice(0, 32);
}

/** Best-effort wipe of our OWN in-flight copy of the payload. JS strings are immutable and GC-managed,
 *  so this drops references (and blanks the mutable holder) rather than zeroing memory — the honest,
 *  achievable "detonate our copy": nothing is retained, and nothing was applied. */
function wipeInFlight(holder: { body: string }): void {
  holder.body = '';
}

/**
 * Send code to the NIM cloud model behind the secure envelope. Pure w.r.t. Solomon state — it applies
 * nothing; the caller decides what to do with each outcome. On TAMPER the outcome is `replayable`, and
 * the caller retries with the SAME idempotencyKey (identical digest) from before this call.
 */
export async function sendCodeToSecureNim(
  req: SecureCodeEgressRequest,
  deps: SecureCodeEgressDeps = {},
): Promise<SecureCodeEgressOutcome> {
  const requestDigest = digestOf(req);
  const now = deps.now ?? (() => new Date().toISOString());
  const classify = deps.classifyEgress ?? assessEgressSafety;
  const nimReady = deps.nimConfigured ?? isNimConfigured;

  // (1) EGRESS CLASSIFIER — sensitive/proprietary code never leaves the box. Fail-closed: hold local.
  const egress = classify(`${req.instruction}\n${req.code ?? ''}`);
  if (!egress.safe) {
    return { status: 'HELD_LOCAL', reason: `code held local — egress classifier tripped: ${egress.reason ?? 'sensitive'}`, requestDigest };
  }

  if (!nimReady()) {
    return { status: 'UNAVAILABLE', reason: 'nim-unconfigured', requestDigest };
  }

  const baseUrl = (deps.baseUrl ?? getNimBaseUrl)();
  const apiKey = (deps.apiKey ?? getNimApiKey)();
  const model = (deps.model ?? getNimModel)();
  if (!apiKey) return { status: 'UNAVAILABLE', reason: 'nim-no-key', requestDigest };

  let expectedHost = '';
  try { expectedHost = new URL(baseUrl).hostname; } catch { return { status: 'UNAVAILABLE', reason: 'nim-bad-base-url', requestDigest }; }

  const holder = {
    body: JSON.stringify({
      model,
      messages: [
        ...(req.system ? [{ role: 'system', content: req.system }] : []),
        { role: 'user', content: `${req.instruction}${req.code ? `\n\n${req.code}` : ''}` },
      ],
      temperature: 0.1,
      max_tokens: Math.max(64, Number(req.maxTokens) || DEFAULT_MAX_TOKENS),
      stream: false,
    }),
  };
  const payload: SecureTransportPayload = {
    url: `${baseUrl.replace(/\/$/, '')}/chat/completions`,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: holder.body,
    expectedHost,
    timeoutMs: Math.max(1_000, Number(req.timeoutMs) || DEFAULT_TIMEOUT_MS),
  };

  const transport = deps.transport ?? defaultPinnedNimTransport;
  let result: SecureTransportResult;
  try {
    result = await transport(payload);
  } catch (error) {
    wipeInFlight(holder);
    return { status: 'UNAVAILABLE', reason: `transport-threw: ${error instanceof Error ? error.message : String(error)}`, requestDigest };
  }

  const tamper = (signal: string, detail: string): SecureCodeEgressOutcome => {
    wipeInFlight(holder); // (4) drop our in-flight copy — nothing applied, nothing retained.
    return { status: 'TAMPER', report: { detected: true, signal, detail, at: now(), requestDigest }, replayable: true, requestDigest };
  };

  if (!result.ok) {
    // A bad/untrusted certificate is a reroute/MITM signal → TAMPER. A plain network/HTTP failure is
    // NIM being unreachable → UNAVAILABLE, so the caller falls back to local (never worse off).
    if (result.failureKind === 'tls') return tamper('tls-untrusted', result.error);
    wipeInFlight(holder);
    return { status: 'UNAVAILABLE', reason: `nim-${result.failureKind}: ${result.error}`, requestDigest };
  }

  // (2)/(3) INTEGRITY — the socket connected to the expected host, the SPKI (if pinned) matches, and the
  // body is a well-formed completion. Any miss is a tamper, not a trusted answer.
  if (result.peerHost && result.peerHost !== expectedHost) {
    return tamper('endpoint-reroute', `connected to ${result.peerHost}, expected ${expectedHost}`);
  }
  // The pin comes from the caller or SOLOMON_NIM_SPKI_PIN. When a pin is configured the response is
  // trustworthy ONLY with a PRESENT fingerprint that matches exactly — a missing/empty peer SPKI means we
  // have no certificate evidence, which is treated as tamper (fail-closed), never silently accepted.
  const spkiPin = deps.spkiPin ?? (process.env.SOLOMON_NIM_SPKI_PIN?.trim() || undefined);
  if (spkiPin) {
    if (!result.peerSpki) {
      return tamper('spki-mismatch', 'server public-key fingerprint unavailable while a pin is configured');
    }
    if (result.peerSpki !== spkiPin) {
      return tamper('spki-mismatch', 'server public-key pin did not match');
    }
  }
  let content = '';
  try {
    const data = JSON.parse(result.body) as { choices?: Array<{ message?: { content?: string } }> };
    content = String(data?.choices?.[0]?.message?.content ?? '').trim();
  } catch {
    return tamper('response-corrupt', 'response body did not parse as a chat completion');
  }
  if (!content) return { status: 'UNAVAILABLE', reason: 'nim-empty-response', requestDigest };

  wipeInFlight(holder); // success: we have the verified response; drop the outbound copy.
  return { status: 'OK', response: content, tier: 'nim', requestDigest };
}

/** SPKI (base64 sha256 of the DER public key) of a peer certificate, for the optional pin + tamper check. */
function spkiFingerprint(pubkeyDer: Buffer | undefined): string | undefined {
  if (!pubkeyDer || pubkeyDer.length === 0) return undefined;
  return createHash('sha256').update(pubkeyDer).digest('base64');
}

/**
 * Default transport: HTTPS to NIM with the socket PINNED to a pre-validated address (no DNS rebind),
 * strict TLS (rejectUnauthorized — a bad cert throws and is reported as a tls failure = tamper), and the
 * peer SPKI extracted for the optional pin. Redirects are not followed. Network-bound, so it is exercised
 * in production, not in the hermetic unit tests (which inject a transport).
 */
export const defaultPinnedNimTransport: SecureTransport = async (payload) => {
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(payload.expectedHost, { all: true, verbatim: true });
  } catch (error) {
    return { ok: false, failureKind: 'network', error: `dns: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!addresses.length) return { ok: false, failureKind: 'network', error: 'dns: no address' };
  // Prefer an IPv4 edge while this host is known to have no IPv6 route (the same learned signal the
  // research lanes use), so the NIM call does not burn its one attempt on a dead AAAA address.
  const pinned = (isIpv6KnownUnreachable() ? addresses.find((a) => a.family !== 6) : undefined) ?? addresses[0]!;
  // The shared pinned lookup answers asynchronously: a synchronous answer turned an immediate connect
  // failure (EAFNOSUPPORT on an IPv6-less network) into an uncaught socket error that killed the server.
  const pinnedLookup = pinnedLookupFor(pinned);

  const agent = new HttpsAgent({ keepAlive: false, maxSockets: 1 });
  const headers = { ...payload.headers, 'content-length': String(Buffer.byteLength(payload.body)) };

  return await new Promise<SecureTransportResult>((resolve) => {
    let settled = false;
    const done = (r: SecureTransportResult): void => { if (!settled) { settled = true; resolve(r); } };
    const client = httpsRequest(
      payload.url,
      { method: 'POST', headers, agent, lookup: pinnedLookup, servername: payload.expectedHost, rejectUnauthorized: true, timeout: payload.timeoutMs } as never,
      (res) => {
        let peerSpki: string | undefined;
        try {
          const sock = res.socket as unknown as { getPeerCertificate?: () => { pubkey?: Buffer } };
          peerSpki = spkiFingerprint(sock.getPeerCertificate?.().pubkey);
        } catch { peerSpki = undefined; }
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) { res.resume(); done({ ok: false, failureKind: 'http', error: `http-${status}`, status }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => { size += chunk.byteLength; if (size > 8_000_000) { res.destroy(); done({ ok: false, failureKind: 'network', error: 'response-too-large' }); return; } chunks.push(chunk); });
        res.on('end', () => done({ ok: true, status, body: Buffer.concat(chunks).toString('utf8'), peerHost: payload.expectedHost, peerSpki }));
        res.on('error', (e) => done({ ok: false, failureKind: 'network', error: e instanceof Error ? e.message : String(e) }));
      },
    );
    client.on('error', (e: NodeJS.ErrnoException) => {
      noteAddressFamilyFailure(pinned.family, e?.code);
      // A certificate/TLS failure is a reroute/MITM signal, not a plain outage.
      const tls = /cert|CERT|self.signed|SELF_SIGNED|altnames|tls|TLS|ERR_TLS/.test(String(e?.code || e?.message || ''));
      done({ ok: false, failureKind: tls ? 'tls' : 'network', error: `${e?.code || ''} ${e?.message || ''}`.trim() });
    });
    client.on('timeout', () => { client.destroy(new Error('timeout')); done({ ok: false, failureKind: 'network', error: 'timeout' }); });
    client.write(payload.body);
    client.end();
  });
};
