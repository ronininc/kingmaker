// LIVE-WEB CONTROL BRIDGE — the backend's half of the server ↔ desktop transport for the 'live-web' tool
// provider (desktop/live-web-control.mjs is the other half).
//
// Direction: the desktop shell (Electron MAIN, never the renderer) opens ONE SSE stream to its own backend,
// GET /api/live-web-control/shell/requests, proving itself with the per-launch SOLOMON_LIVE_WEB_CONTROL_TOKEN
// that only desktop main holds (it minted it and put it in our environment; child processes never inherit it —
// child-env-secret-scrub). The backend proves ITSELF back: the stream answers the desktop's fresh challenge with
// HMAC(token, challenge), so the desktop acts only for the backend it launched. Requests flow down the stream;
// results come back on POST /shell/result (same token). Loopback peers only. Unset token → every shell route is
// closed (fail closed; no dev bypass), and the provider reports the desktop as not connected.
//
// The bridge itself decides nothing about risk: the provider is reached only through the ToolGate (approval,
// effect model, audit). This module is a request/response correlator with a timeout.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const LIVE_WEB_TOKEN_ENV = 'SOLOMON_LIVE_WEB_CONTROL_TOKEN';
export const LIVE_WEB_TOKEN_HEADER = 'x-solomon-live-web-token';
export const LIVE_WEB_CHALLENGE_HEADER = 'x-solomon-live-web-challenge';
export const LIVE_WEB_PROOF_HEADER = 'x-solomon-live-web-proof';
export const LIVE_WEB_DEFAULT_TIMEOUT_MS = 12_000;

export type LiveWebOp = 'status' | 'snapshot' | 'click' | 'fill' | 'scroll' | 'press';
export interface LiveWebRequest { requestId: string; op: LiveWebOp; args: Record<string, unknown> }
export type LiveWebResult = Record<string, unknown> & { ok: boolean; reason?: string };

/** What the provider needs (injectable in tests). */
export interface LiveWebTransport {
  connected(): boolean;
  request(op: LiveWebOp, args: Record<string, unknown>, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<LiveWebResult>;
}

export function liveWebShellToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const t = String(env[LIVE_WEB_TOKEN_ENV] ?? '').trim();
  return t.length >= 32 ? t : null;
}

export function liveWebShellTokenValid(presented: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const expected = liveWebShellToken(env);
  const got = String(presented ?? '').trim();
  if (!expected || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** HMAC(token, challenge) — byte-identical to desktop/live-web-control.mjs liveWebShellProof. */
export function liveWebShellProof(token: string, challenge: string): string {
  return createHmac('sha256', String(token)).update(`live-web-control:${String(challenge)}`).digest('hex');
}

export function isLoopbackPeer(address: string | undefined | null): boolean {
  const a = String(address ?? '').toLowerCase();
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(a) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(a);
}

type Sender = (request: LiveWebRequest) => void;

/** The in-process bridge: at most one live desktop subscriber (the newest wins), pending requests by id. */
export class LiveWebControlBridge implements LiveWebTransport {
  private sender: Sender | null = null;
  private pending = new Map<string, { resolve: (r: LiveWebResult) => void; timer: ReturnType<typeof setTimeout> }>();

  connected(): boolean { return this.sender !== null; }

  /** Called by the shell route for an authenticated stream. Returns the unsubscribe. */
  subscribe(send: Sender): () => void {
    this.sender = send;
    return () => {
      if (this.sender !== send) return;
      this.sender = null;
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, reason: 'DESKTOP_DISCONNECTED' }); this.pending.delete(id); }
    };
  }

  /** A result posted by the shell. False for an unknown / already-answered / expired id. */
  resolve(requestId: string, result: unknown): boolean {
    const p = this.pending.get(String(requestId ?? ''));
    if (!p) return false;
    this.pending.delete(String(requestId));
    clearTimeout(p.timer);
    const r = result && typeof result === 'object' && !Array.isArray(result) ? result as LiveWebResult : { ok: false, reason: 'DESKTOP_BAD_RESULT' };
    p.resolve({ ...r, ok: r.ok === true });
    return true;
  }

  request(op: LiveWebOp, args: Record<string, unknown>, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<LiveWebResult> {
    const send = this.sender;
    if (!send) return Promise.resolve({ ok: false, reason: 'DESKTOP_NOT_CONNECTED' });
    if (opts.signal?.aborted) return Promise.resolve({ ok: false, reason: 'ABORTED' });
    const requestId = `lwc_${randomBytes(12).toString('hex')}`;
    return new Promise<LiveWebResult>((resolve) => {
      const timer = setTimeout(() => { if (this.pending.delete(requestId)) resolve({ ok: false, reason: 'DESKTOP_TIMEOUT' }); }, Math.max(200, opts.timeoutMs ?? LIVE_WEB_DEFAULT_TIMEOUT_MS));
      (timer as { unref?: () => void }).unref?.();
      this.pending.set(requestId, { resolve, timer });
      try { send({ requestId, op, args }); } catch { this.pending.delete(requestId); clearTimeout(timer); resolve({ ok: false, reason: 'DESKTOP_SEND_FAILED' }); }
    });
  }
}

let shared: LiveWebControlBridge | null = null;
/** The process-wide bridge the route and the registered provider share. */
export function liveWebControlBridge(): LiveWebControlBridge {
  if (!shared) shared = new LiveWebControlBridge();
  return shared;
}
