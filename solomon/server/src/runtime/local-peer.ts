// ── DIRECT LOCAL PEER — the one answer to "is this caller physically on this machine?" ─────────────
//
// Solomon is keyed to the device it runs on, and several decisions trust "a loopback caller is the
// owner at the desk": sovereign ROOT admission with no password, local worker enrollment, loopback-only
// credential management, the approval identity. A loopback SOCKET is not enough for that: every
// remote-access path the home base uses — cloudflared (Cloudflare Tunnel) and `tailscale serve` —
// terminates the remote connection and re-opens it to Solomon FROM 127.0.0.1. Trusting the socket alone
// would admit anyone who reached the tunnel as ROOT.
//
// So a direct local peer is: a loopback socket AND no sign the request was relayed. Every relay the
// home base uses stamps at least one of these headers; a genuinely local client (the desktop shell, the
// Vite dev proxy, which does not add forwarding headers) sends none. The check fails CLOSED: a local
// client that happens to send one of these only loses the no-password shortcut and logs in normally —
// it can never gain trust by adding a header.

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Headers a relay adds. Presence of ANY means "this came through a proxy", whatever the socket says. */
export const RELAY_HEADERS = [
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via', 'true-client-ip',
  // Cloudflare Tunnel (cloudflared) / Cloudflare Access
  'cf-connecting-ip', 'cf-ray', 'cf-access-jwt-assertion', 'cf-access-authenticated-user-email', 'cdn-loop',
  // tailscale serve / funnel
  'tailscale-user-login', 'tailscale-user-name', 'tailscale-headers-info',
] as const;

interface PeerLike {
  socket?: { remoteAddress?: string | null } | null;
  headers?: Record<string, unknown> | null;
}

/** The kernel TCP peer is loopback. An EMPTY address is NOT loopback (SEC-002: never trust the unknown). */
export function isLoopbackSocket(req: PeerLike): boolean {
  return LOOPBACK.has(String(req.socket?.remoteAddress ?? '').toLowerCase());
}

/** The request carries a relay header — it was forwarded from somewhere else. */
export function relayedRequest(req: PeerLike): boolean {
  const headers = req.headers ?? {};
  return RELAY_HEADERS.some((name) => headers[name] !== undefined);
}

/** A caller physically on this machine: loopback socket AND not relayed. */
export function isDirectLocalPeer(req: PeerLike): boolean {
  return isLoopbackSocket(req) && !relayedRequest(req);
}
