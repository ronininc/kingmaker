// ── HOME-BASE ACCESS — reach the home base from your other devices, without offloading anything ──────
//
// Doctrine (operator, 2026-09-25): Solomon is keyed to the device it is installed on and uses only that
// device's compute. Every other device is a SCREEN that streams the home base (HB) — it runs no model and
// holds no compute role. This module owns the two things that makes safe:
//
//   1. THE LINK — which path your devices use to reach the HB:
//        PRIVATE    a private encrypted network (Tailscale: `tailscale serve` → this server). Nothing is
//                   exposed to the public internet. The DEFAULT whenever it is configured.
//        CLOUDFLARE a Cloudflare Tunnel hostname (cloudflared → this server), behind Cloudflare Access.
//                   The FALLBACK when the private network is not configured.
//        LOCAL_ONLY neither — the HB is only usable at the desk.
//      The link carries traffic; it never grants trust. Both links re-open remote callers from 127.0.0.1,
//      and local-peer.ts makes sure a relayed caller is never mistaken for the owner at the desk.
//
//   2. PAIRING — what grants trust. A one-time code is minted ONLY for a direct local peer (you, at the
//      HB). The device that redeems it becomes a revocable, long-lived owner session (a paired device).
//      Every remote device must be paired, whichever link it uses.

import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export type HomeBaseLinkMode = 'PRIVATE' | 'CLOUDFLARE' | 'LOCAL_ONLY';

export interface HomeBaseLink {
  mode: HomeBaseLinkMode;
  /** The URL your devices open (null at LOCAL_ONLY). */
  remoteUrl: string | null;
  /** Plain-language status for the console. */
  detail: string;
  /** What is configured, independently of which one is active — so the console can say "fallback ready". */
  privateConfigured: boolean;
  cloudflareConfigured: boolean;
}

/** Probe results, injectable so the resolution is testable without Tailscale or cloudflared installed. */
export interface LinkProbes {
  /** `tailscale serve status --json` output, or null when Tailscale is absent / not logged in / not serving. */
  tailscaleServeStatus: () => unknown | null;
  /** The Cloudflare Tunnel public hostname configured for this HB, or null. */
  cloudflareHostname: () => string | null;
}

function run(cmd: string, args: string[]): string | null {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}

export const defaultLinkProbes: LinkProbes = {
  tailscaleServeStatus: () => {
    const out = run('tailscale', ['serve', 'status', '--json']);
    if (!out) return null;
    try { return JSON.parse(out); } catch { return null; }
  },
  cloudflareHostname: () => (process.env.SOLOMON_CF_TUNNEL_HOSTNAME ?? '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') || null,
};

/**
 * Find the HTTPS name Tailscale serves THIS server under. `tailscale serve status --json` maps
 * "<machine>.<tailnet>.ts.net:443" → handlers → { Proxy: "http://127.0.0.1:<port>" }. Only a serve entry
 * that proxies to this server's port counts — a tailnet serving something else is not a link to Solomon.
 */
export function tailscaleServeUrlFor(status: unknown, port: number): string | null {
  const web = (status as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | null)?.Web;
  if (!web || typeof web !== 'object') return null;
  for (const [hostPort, cfg] of Object.entries(web)) {
    for (const handler of Object.values(cfg?.Handlers ?? {})) {
      const proxy = String(handler?.Proxy ?? '');
      const m = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)\/?$/i.exec(proxy);
      if (m && Number(m[1]) === port) {
        const [host, p] = hostPort.split(':');
        return `https://${host}${p && p !== '443' ? `:${p}` : ''}`;
      }
    }
  }
  return null;
}

/** Which link is active: PRIVATE when configured (default), else CLOUDFLARE (fallback), else LOCAL_ONLY. */
export function resolveHomeBaseLink(port: number, probes: LinkProbes = defaultLinkProbes): HomeBaseLink {
  const privateUrl = tailscaleServeUrlFor(probes.tailscaleServeStatus(), port);
  const cfHost = probes.cloudflareHostname();
  const base = { privateConfigured: Boolean(privateUrl), cloudflareConfigured: Boolean(cfHost) };
  if (privateUrl) {
    return { ...base, mode: 'PRIVATE', remoteUrl: privateUrl, detail: `Private network (Tailscale). Only your enrolled devices can reach it${cfHost ? '; Cloudflare Tunnel is configured as the fallback' : ''}.` };
  }
  if (cfHost) {
    return { ...base, mode: 'CLOUDFLARE', remoteUrl: `https://${cfHost}`, detail: 'Cloudflare Tunnel (fallback — the private network is not configured). Keep Cloudflare Access in front of it.' };
  }
  return { ...base, mode: 'LOCAL_ONLY', remoteUrl: null, detail: 'Only usable at home base. Set up the private network (Tailscale) to use it from your other devices.' };
}

// ── Pairing codes ────────────────────────────────────────────────────────────────────────────────────

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_REDEEM_ATTEMPTS = 8; // wrong guesses allowed across ALL live codes before they are all burned
// No 0/O/1/I/L — read aloud or typed on a phone without ambiguity.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface LiveCode { hash: string; expiresAtMs: number }
let live: LiveCode[] = [];
let failedAttempts = 0;

const hashCode = (code: string) => createHash('sha256').update(code.replace(/[^A-Z0-9]/gi, '').toUpperCase()).digest('hex');

/** Mint a one-time pairing code. The CALLER must have verified a direct local peer (the route does). */
export function mintPairingCode(nowMs = Date.now()): { code: string; expiresAt: string } {
  live = live.filter((c) => c.expiresAtMs > nowMs);
  const raw = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
  live.push({ hash: hashCode(code), expiresAtMs: nowMs + CODE_TTL_MS });
  failedAttempts = 0;
  return { code, expiresAt: new Date(nowMs + CODE_TTL_MS).toISOString() };
}

export type RedeemResult = { ok: true } | { ok: false; code: 'INVALID_CODE' | 'LOCKED_OUT' };

/**
 * Spend a pairing code. Single-use; expired codes never match. After MAX_REDEEM_ATTEMPTS wrong guesses
 * every live code is burned, so a code cannot be brute-forced through the tunnel — mint a new one at the HB.
 */
export function redeemPairingCode(code: string, nowMs = Date.now()): RedeemResult {
  live = live.filter((c) => c.expiresAtMs > nowMs);
  if (failedAttempts >= MAX_REDEEM_ATTEMPTS) return { ok: false, code: 'LOCKED_OUT' };
  const h = hashCode(String(code ?? ''));
  const idx = live.findIndex((c) => c.hash === h);
  if (idx < 0) {
    failedAttempts += 1;
    if (failedAttempts >= MAX_REDEEM_ATTEMPTS) live = [];
    return { ok: false, code: failedAttempts >= MAX_REDEEM_ATTEMPTS ? 'LOCKED_OUT' : 'INVALID_CODE' };
  }
  live.splice(idx, 1);
  return { ok: true };
}

/** Test hook. */
export function __resetPairingCodes(): void { live = []; failedAttempts = 0; }
