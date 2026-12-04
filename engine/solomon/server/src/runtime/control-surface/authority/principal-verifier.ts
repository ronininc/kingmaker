// PRINCIPAL VERIFIER (WP1, contract cs-v2 §B2): the ONE answer to "who is speaking or typing on THIS
// request?". Every authority decision downstream (broker, gate, guard, legacy commit points) reads the
// Principal this module produces; nothing else may elevate a caller.
//
// Resolution order (first match wins):
//   (a) mode==='voice' OR an x-solomon-voice-attestation header → the solvox2 token is decoded and
//       re-checked (key, MAC, age, transcript binding, replay, then every owner re-check). The result is
//       owner_voice only when ALL hold; otherwise unverified_voice with the reason. A voice request is
//       NEVER elevated by the desktop nonce — rule (a) returns before (b) is consulted.
//   (b) text + x-solomon-desktop-nonce equal (timingSafeEqual) to SOLOMON_DESKTOP_CONTROL_NONCE + a
//       direct local peer (loopback socket, no relay header) → operator_typed/desktop_nonce.
//   (c) a real bearer session (resolveAuthenticatedSession — NEVER the sovereign loopback auto-session)
//       with role ROOT/OWNER/ADMIN/OPERATOR → operator_typed/bearer_session — but ONLY while the sovereign
//       loopback auto-session is OFF (hosted / SOLOMON_REQUIRE_LOGIN=1 / tests). While it is on, every
//       loopback caller is admitted as ROOT with no credentials and can therefore mint itself an OPERATOR
//       account (POST /api/auth/accounts), log in and present that real signed token; restricting the rule
//       to "non-direct" peers would not help either, because the same local program can re-send the token
//       with a forged relay header or via the LAN address. So in that runtime a bearer session is never
//       operator proof; only the per-launch desktop nonce (b) proves the operator's window.
//   (d) SOLOMON_CS_DEV_LOOPBACK_UI=1 + a direct-local text request → operator_typed/dev_loopback, with a
//       warning logged on EVERY use. The desktop never sets this.
//   (e) a direct local peer → local_process; anything else → none.
//
// The replay store is an LRU of consumed decisionIds (5000 entries, 10 minutes). consumeDecision(id) is
// true exactly once; a token whose decision was consumed verifies as unverified_voice/replayed.

import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import {
  ATTESTATION_MAX_AGE_MS, ATTESTATION_MAX_FUTURE_SKEW_MS, DESKTOP_NONCE_HEADER, ENV, OWNER_MIN_SPEECH_MS_DEFAULT,
  VOICE_ATTESTATION_HEADER, decodeVoiceAttestationToken, transcriptSha256,
  type Principal, type PrincipalKind, type PrincipalReason, type PrincipalVerifier, type VoiceAttestationPayload,
} from '../contracts.js';
import { isDirectLocalPeer } from '../../local-peer.js';
import { sovereignLocalRuntimeActive } from '../../sovereign-local-session.js';
import { resolveAuthenticatedSession, type AuthenticatedSession } from '../../../storage/auth-accounts.js';
import { logger } from '../../../utils/logging.js';

export const REPLAY_STORE_MAX_ENTRIES = 5000;
export const REPLAY_STORE_TTL_MS = 10 * 60 * 1000;
const OPERATOR_ROLES = new Set(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR']);

/** Enforcement is on in the desktop-launched runtime (attestation key or nonce set) or when forced. */
export function principalEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(String(env[ENV.voiceAttestationKey] ?? '').trim())
    || Boolean(String(env[ENV.desktopNonce] ?? '').trim())
    || env[ENV.enforce] === '1';
}

export interface PrincipalVerifierOptions {
  /** Read live on every call (tests flip env between requests). Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Bearer-session resolver. Defaults to the real signed-session store (never the sovereign auto-session). */
  resolveSession?: (token: string) => AuthenticatedSession | null;
  warn?: (message: string, meta?: Record<string, unknown>) => void;
  /** Whether the sovereign loopback auto-session (free local ROOT) is active. Defaults to the live runtime flag. */
  sovereignActive?: () => boolean;
}

/** Bounded LRU of consumed attestation decisionIds. */
export class DecisionReplayStore {
  private readonly consumed = new Map<string, number>();
  constructor(private readonly now: () => number, private readonly max = REPLAY_STORE_MAX_ENTRIES, private readonly ttlMs = REPLAY_STORE_TTL_MS) {}

  private sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, at] of this.consumed) {
      if (at >= cutoff) break; // insertion-ordered: the rest are newer
      this.consumed.delete(id);
    }
    while (this.consumed.size > this.max) {
      const oldest = this.consumed.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.consumed.delete(oldest);
    }
  }

  has(id: string): boolean { this.sweep(); return this.consumed.has(id); }

  /** True exactly once per id (within the retention window). */
  consume(id: string): boolean {
    const key = String(id ?? '').trim();
    if (!key) return false;
    this.sweep();
    if (this.consumed.has(key)) return false;
    this.consumed.set(key, this.now());
    this.sweep();
    return true;
  }

  size(): number { this.sweep(); return this.consumed.size; }
}

function headerValue(req: Request, name: string): string {
  const raw = (req.headers ?? {})[name];
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return typeof raw === 'string' ? raw : '';
}

function bearerToken(req: Request): string | null {
  const auth = headerValue(req, 'authorization');
  if (!auth) return null;
  const [scheme, token] = auth.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer' || !token?.trim()) return null;
  return token.trim();
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export class DefaultPrincipalVerifier implements PrincipalVerifier {
  private readonly env: () => NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly resolveSession: (token: string) => AuthenticatedSession | null;
  private readonly warn: (message: string, meta?: Record<string, unknown>) => void;
  private readonly sovereignActive: () => boolean;
  readonly replay: DecisionReplayStore;
  /** decisionId → capturedAt (ms) of every utterance this verifier accepted as owner voice (bounded, like the
   *  replay store). The broker reads it so a spoken reply never resolves to a proposal created after it. */
  private readonly captured = new Map<string, number>();

  constructor(opts: PrincipalVerifierOptions = {}) {
    this.env = () => opts.env ?? process.env;
    this.now = opts.now ?? (() => Date.now());
    this.resolveSession = opts.resolveSession ?? ((token) => resolveAuthenticatedSession(token));
    this.warn = opts.warn ?? ((message, meta) => logger.warn('control-surface', message, meta));
    this.sovereignActive = opts.sovereignActive ?? (() => sovereignLocalRuntimeActive());
    this.replay = new DecisionReplayStore(this.now);
  }

  private base(kind: PrincipalKind, ids: { tenantId: string; userId: string }, reason: PrincipalReason, extra: Partial<Principal> = {}): Principal {
    return {
      kind,
      tenantId: ids.tenantId,
      userId: ids.userId,
      enforced: principalEnforced(this.env()),
      decisionId: null,
      utteranceId: null,
      transcriptSha256: null,
      similarity: null,
      speechMs: null,
      capturedDuringNarration: false,
      reason,
      verifiedAt: new Date(this.now()).toISOString(),
      ...extra,
    };
  }

  fromTurn(input: { req: Request; tenantId: string; userId: string; mode: 'voice' | 'text'; rawUserText: string }): Principal {
    const ids = { tenantId: input.tenantId, userId: input.userId };
    const attestation = headerValue(input.req, VOICE_ATTESTATION_HEADER).trim();
    // The RAW body.userText, before any transcript correction: that is exactly what the desktop signed.
    if (input.mode === 'voice' || attestation) return this.fromVoice(attestation, input.rawUserText, ids);
    return this.fromText(input.req, ids);
  }

  fromHttpRequest(req: Request, ids: { tenantId: string; userId: string }): Principal {
    const attestation = headerValue(req, VOICE_ATTESTATION_HEADER).trim();
    if (attestation) {
      // A voice attestation on a non-turn route binds to the body's userText (if any). A header that is not
      // bound to the exact text posted cannot elevate anything — transcript_mismatch, never the nonce.
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.userText === 'string' ? body.userText : '';
      return this.fromVoice(attestation, text, ids);
    }
    return this.fromText(req, ids);
  }

  consumeDecision(decisionId: string): boolean {
    return this.replay.consume(decisionId);
  }

  /** When the attested utterance behind an owner decision was captured, or null if this verifier never
   *  accepted it. */
  decisionCapturedAt(decisionId: string): number | null {
    const at = this.captured.get(String(decisionId ?? ''));
    if (typeof at !== 'number') return null;
    if (at < this.now() - REPLAY_STORE_TTL_MS) { this.captured.delete(String(decisionId)); return null; }
    return at;
  }

  private rememberCapture(decisionId: string | null, capturedAt: number): void {
    if (!decisionId) return;
    this.captured.delete(decisionId);
    this.captured.set(decisionId, capturedAt);
    while (this.captured.size > REPLAY_STORE_MAX_ENTRIES) {
      const oldest = this.captured.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.captured.delete(oldest);
    }
  }

  private fromText(req: Request, ids: { tenantId: string; userId: string }): Principal {
    const env = this.env();
    const direct = isDirectLocalPeer(req);
    // (b) the per-launch desktop nonce, only from a direct local peer.
    const expected = String(env[ENV.desktopNonce] ?? '').trim();
    const given = headerValue(req, DESKTOP_NONCE_HEADER).trim();
    if (expected && given && direct && safeEqual(given, expected)) return this.base('operator_typed', ids, 'desktop_nonce');
    // (c) a real bearer session — never the sovereign loopback auto-session, and never at all while that
    // auto-session is active (any local program can mint an OPERATOR account + token there for free).
    const token = bearerToken(req);
    let sovereign = false;
    try { sovereign = this.sovereignActive(); } catch { sovereign = true; }
    if (token && !sovereign) {
      let session: AuthenticatedSession | null = null;
      try { session = this.resolveSession(token); } catch { session = null; }
      if (session && OPERATOR_ROLES.has(String(session.account?.role ?? ''))) return this.base('operator_typed', ids, 'bearer_session');
    }
    // (d) dev-only loopback UI mode (never set by the desktop), warned on every use.
    if (env[ENV.devLoopbackUi] === '1' && direct) {
      this.warn('SOLOMON_CS_DEV_LOOPBACK_UI=1: treating a loopback text request as operator_typed (dev only — never ship this).', { path: req.path });
      return this.base('operator_typed', ids, 'dev_loopback');
    }
    // (e) loopback → local_process; anything else → none.
    if (direct) return this.base('local_process', ids, 'local_process');
    return this.base('none', ids, 'no_nonce');
  }

  private fromVoice(token: string, rawUserText: string, ids: { tenantId: string; userId: string }): Principal {
    if (!token) return this.base('unverified_voice', ids, 'no_attestation');
    const env = this.env();
    const decoded = decodeVoiceAttestationToken(token, String(env[ENV.voiceAttestationKey] ?? '').trim() || undefined);
    if (!decoded.ok) return this.base('unverified_voice', ids, decoded.reason);
    const payload: VoiceAttestationPayload = decoded.payload;
    const detail: Partial<Principal> = {
      decisionId: typeof payload.decisionId === 'string' ? payload.decisionId : null,
      utteranceId: typeof payload.utteranceId === 'string' ? payload.utteranceId : null,
      transcriptSha256: typeof payload.transcriptSha256 === 'string' ? payload.transcriptSha256 : null,
      similarity: typeof payload.similarity === 'number' ? payload.similarity : null,
      speechMs: typeof payload.speechMs === 'number' ? payload.speechMs : null,
      capturedDuringNarration: payload.capturedDuringNarration === true,
    };
    const capturedAt = Date.parse(String(payload.capturedAt ?? ''));
    const now = this.now();
    if (!Number.isFinite(capturedAt) || capturedAt < now - ATTESTATION_MAX_AGE_MS || capturedAt > now + ATTESTATION_MAX_FUTURE_SKEW_MS) {
      return this.base('unverified_voice', ids, 'stale', detail);
    }
    if (payload.transcriptSha256 !== transcriptSha256(rawUserText)) return this.base('unverified_voice', ids, 'transcript_mismatch', detail);
    if (this.replay.has(payload.decisionId)) return this.base('unverified_voice', ids, 'replayed', detail);

    // Every owner re-check — the desktop gate's verdict is re-derived here, never trusted as a bare flag.
    if (payload.ownerMatch !== true || payload.reason !== 'owner_match') {
      const reason: PrincipalReason = payload.reason && payload.reason !== 'owner_match' ? payload.reason : 'owner_mismatch';
      return this.base('unverified_voice', ids, reason, detail);
    }
    const threshold = typeof payload.threshold === 'number' && Number.isFinite(payload.threshold) ? payload.threshold : Number.POSITIVE_INFINITY;
    if (typeof payload.similarity !== 'number' || !(payload.similarity >= threshold)) return this.base('unverified_voice', ids, 'owner_mismatch', detail);
    const minSpeechRaw = Number(env[ENV.ownerMinSpeechMs]);
    const minSpeech = Number.isFinite(minSpeechRaw) && minSpeechRaw > 0 ? minSpeechRaw : OWNER_MIN_SPEECH_MS_DEFAULT;
    if (typeof payload.speechMs !== 'number' || payload.speechMs < minSpeech) return this.base('unverified_voice', ids, 'too_short', detail);
    if (payload.capturedDuringNarration === true) return this.base('unverified_voice', ids, 'captured_during_narration', detail);
    if (payload.pad === 'FAIL') return this.base('unverified_voice', ids, 'pad_fail', detail);
    if (payload.playbackOverlap === 'OVERLAP') return this.base('unverified_voice', ids, 'playback_overlap', detail);
    this.rememberCapture(detail.decisionId ?? null, capturedAt);
    return this.base('owner_voice', ids, 'owner_match', detail);
  }
}

export function createPrincipalVerifier(opts: PrincipalVerifierOptions = {}): DefaultPrincipalVerifier {
  return new DefaultPrincipalVerifier(opts);
}
