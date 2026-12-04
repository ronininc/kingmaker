// ── Mesh LAN transport primitives — the secure-link building blocks the K↔S channel uses ─────────────
// What remains after the compute-offload mesh was removed (operator doctrine 2026-09-25: Solomon is keyed
// to the device it is installed on; no job is ever sent to another device to compute). governed-ks-channel
// (the Solomon ↔ Kingmaker control/alert contract) still crosses devices, and it is built from these:
// bounded JSON bodies, typed HTTP errors, sliding-window + concurrency limiters, X25519 id / nonce
// validation, peer-fingerprint PINNING (memory or file-backed), and HMAC proofs-of-possession for the
// pairing handshake. Doctrine unchanged: don't trust the transport — own the crypto (mesh-secure-link).
import http from 'node:http';
import { createHash, createHmac, createPublicKey, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const HANDSHAKE_TTL_MS = 30_000;                  // F4/F5: a pending challenge must complete within this window
export const HANDSHAKE_RATE_MAX = 20;                    // F6: bounded handshake attempts per IP per window (anti-flood)
export const HANDSHAKE_RATE_WINDOW_MS = 60_000;

export class BodyTooLargeError extends Error {}
export class InvalidJsonError extends Error {}
export class RateLimitError extends Error {}
export class ConcurrencyLimitError extends Error {}

/** Reads a request body up to `maxBytes`, rejecting oversized/non-JSON/malformed bodies. Bounded by the
 *  running byte total per chunk — NOT by a (possibly absent or lying) Content-Length header, so it is
 *  safe against chunked transfer and oversized-declared/undersized-actual mismatches. */
export function readJsonBounded(req: http.IncomingMessage, maxBytes: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] ?? '');
    if (ct && !ct.toLowerCase().includes('application/json')) {
      reject(new InvalidJsonError('content-type must be application/json'));
      return;
    }
    let total = 0;
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (err?: Error, val?: any): void => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(val);
    };
    req.on('data', (c: Buffer) => {
      total += c.length;
      // Reject as soon as the ceiling is crossed WITHOUT destroying the socket here: destroying while the
      // client may still be mid-upload tends to surface as a raw connection reset (ECONNRESET) instead of
      // a clean 413 response. The caller sends the error response first, then closes the connection.
      if (total > maxBytes) { finish(new BodyTooLargeError(`request body exceeds the ${maxBytes} byte ceiling`)); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.length === 0) { finish(undefined, {}); return; }
      try { finish(undefined, JSON.parse(raw)); } catch { finish(new InvalidJsonError('malformed JSON body')); }
    });
    req.on('error', (e) => finish(e as Error));
    req.on('aborted', () => finish(new Error('request aborted by client')));
  });
}
export function sendJson(res: http.ServerResponse, code: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const s = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}
export function statusForError(e: unknown): number {
  if (e instanceof BodyTooLargeError) return 413;
  if (e instanceof InvalidJsonError) return 400;
  if (e instanceof RateLimitError) return 429;
  if (e instanceof ConcurrencyLimitError) return 429;
  return 400;
}
export async function postJson(url: string, body: unknown, timeoutMs = 30_000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`mesh peer responded ${resp.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  } finally { clearTimeout(timer); }
}

/** F6: a small sliding-window rate limiter — bounds handshake attempts per source key (e.g. remote IP). */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  allow(key: string, nowMs: number = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    if (arr.length >= this.max) { this.hits.set(key, arr); return false; }
    arr.push(nowMs);
    this.hits.set(key, arr);
    return true;
  }
}
/** F6: bounds how many computes a single (claimed, pre-auth) peer id may have in flight at once. */
export class ConcurrencyLimiter {
  private inFlight = new Map<string, number>();
  constructor(private readonly max: number) {}
  tryEnter(key: string): boolean {
    const n = this.inFlight.get(key) ?? 0;
    if (n >= this.max) return false;
    this.inFlight.set(key, n + 1);
    return true;
  }
  leave(key: string): void {
    const n = this.inFlight.get(key) ?? 0;
    this.inFlight.set(key, Math.max(0, n - 1));
  }
}

// ── F5: full public-key validation — replaces the old `length >= 16` check ──────────────────────
/** True only when idHex decodes as a genuine X25519 SPKI DER public key (not merely "long enough"). */
export function isValidX25519IdHex(idHex: unknown): idHex is string {
  if (typeof idHex !== 'string' || idHex.length === 0 || idHex.length > 512) return false;
  if (!/^[0-9a-f]+$/i.test(idHex) || idHex.length % 2 !== 0) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(idHex, 'hex'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'x25519';
  } catch { return false; }
}
export function isHexNonce(v: unknown, byteLen = 16): v is string {
  return typeof v === 'string' && v.length === byteLen * 2 && /^[0-9a-f]+$/i.test(v);
}

// ── F5: pinned-fingerprint persistence — a paired peer's identity may not silently change ───────
export interface PeerPinStore {
  get(): string | null;
  set(idHex: string): void;
  /** Explicit, audited re-pair: clears the pinned fingerprint so a NEW identity may pin fresh. */
  repair(): void;
}
export function createMemoryPeerPinStore(initial: string | null = null): PeerPinStore {
  let pinned = initial;
  return { get: () => pinned, set: (idHex) => { pinned = idHex; }, repair: () => { pinned = null; } };
}
/** Durable pin storage — the approved fingerprint survives process restarts. */
export function createFilePeerPinStore(path: string): PeerPinStore {
  const load = (): string | null => {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { pinnedIdHex?: string | null };
      return typeof raw.pinnedIdHex === 'string' ? raw.pinnedIdHex : null;
    } catch { return null; }
  };
  const save = (idHex: string | null): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify({ pinnedIdHex: idHex, at: new Date().toISOString() }));
    renameSync(tmp, path);
  };
  return { get: load, set: (idHex) => save(idHex), repair: () => save(null) };
}

export class PeerIdentityChangedError extends Error {}

/** Pin-check: a first successful pairing pins (TOFU); a later handshake from a DIFFERENT id is a hard
 *  reject until an explicit, audited `store.repair()` clears the pin (F5). */
export function enforcePin(store: PeerPinStore, candidateIdHex: string, onLog: (m: string) => void, who: string): void {
  const pinned = store.get();
  if (pinned && pinned !== candidateIdHex) {
    onLog(`${who}: SECURITY — peer presented ${candidateIdHex.slice(0, 12)}… but the pinned fingerprint is ${pinned.slice(0, 12)}… — rejecting until an audited re-pair`);
    throw new PeerIdentityChangedError(`${who}: peer identity changed since pairing; call store.repair() (an audited re-pair) before accepting a new fingerprint`);
  }
  if (!pinned) { store.set(candidateIdHex); onLog(`${who}: pinned peer fingerprint ${candidateIdHex.slice(0, 12)}… (first successful pairing)`); }
}

// ── F4/F5: challenge-response pairing. The pre-shared joinToken NEVER crosses the wire — only ─────
// role-labeled, transcript-bound HMAC proofs of possession do. Each proof commits to BOTH sides' ids
// AND both sides' single-use nonces, so a captured proof cannot be replayed for a different pairing,
// and giving the proof a role label ('HOST' vs 'WORKER') stops a captured proof from one role being
// replayed as the other (a role-swap attack).
export function hmacProofHex(joinToken: string, role: string, parts: string[]): string {
  return createHmac('sha256', joinToken).update(role).update('|').update(parts.join('|')).digest('hex');
}
export function proofMatches(expectedHex: string, gotHex: unknown): boolean {
  if (typeof gotHex !== 'string' || !/^[0-9a-f]+$/i.test(gotHex)) return false;
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(gotHex, 'hex');
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}
