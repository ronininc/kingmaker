// solvox2 voice attestation — the desktop MINT side of contract cs-v2 (B5).
//
//   token = `solvox2.${base64url(utf8(canonicalJson(payload)))}.${hex(HMAC_SHA256(key, <that base64url string>))}`
//
// Sent by the live runner in header `x-solomon-voice-attestation` on POST /api/conversation/turn.
// The server (WP1 PrincipalVerifier) re-derives transcriptSha256 from the RAW body.userText, checks
// freshness, consumes decisionId once, and re-checks the owner fields. The desktop only ever states
// what its owner gate decided — it never asserts authority the gate did not grant.
//
// Byte-compatibility with the server is proven against the frozen golden vector
// (ATTESTATION_GOLDEN in server/src/runtime/control-surface/contracts.ts) by tests/owner-voice-gate.
//
// The payload is built from an explicit WHITELIST of contract fields, so nothing else (least of all
// an embedding or raw transcript) can ride along in a token.

import { createHmac, randomBytes } from 'node:crypto';
import { canonicalJson, transcriptSha256 } from './canonical.mjs';

export const VOICE_ATTESTATION_HEADER = 'x-solomon-voice-attestation';
export const VOICE_ATTESTATION_PREFIX = 'solvox2';

const REASONS = new Set(['owner_match', 'owner_mismatch', 'owner_not_enrolled', 'embedding_unavailable', 'too_short', 'captured_during_narration', 'self_echo', 'pad_fail']);
const PLAYBACK = new Set(['NONE', 'OVERLAP', 'UNKNOWN']);
const PAD = new Set(['PASS', 'FAIL', 'UNAVAILABLE']);
const DECISION_ID = /^dec_[0-9a-f]{32}$/;

export function isValidAttestationKey(keyHex) {
  return typeof keyHex === 'string' && /^[0-9a-f]{64}$/i.test(keyHex);
}

/** 'dec_' + 32 lowercase hex — unique per utterance; the server consumes it at most once per commit. */
export function newDecisionId() {
  return `dec_${randomBytes(16).toString('hex')}`;
}

export function round3(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 1000) / 1000;
}

function normalizePayload(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (p.v !== 1) throw new Error('ATTESTATION_BAD_VERSION');
  if (typeof p.decisionId !== 'string' || !DECISION_ID.test(p.decisionId)) throw new Error('ATTESTATION_BAD_DECISION_ID');
  if (typeof p.transcriptSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.transcriptSha256)) throw new Error('ATTESTATION_BAD_TRANSCRIPT_HASH');
  const reason = REASONS.has(p.reason) ? p.reason : 'embedding_unavailable';
  return {
    v: 1,
    decisionId: p.decisionId,
    utteranceId: String(p.utteranceId ?? ''),
    voiceSessionId: String(p.voiceSessionId ?? ''),
    transcriptSha256: p.transcriptSha256,
    // ownerMatch is only ever true together with reason 'owner_match'.
    ownerMatch: p.ownerMatch === true && reason === 'owner_match',
    ownerEnrollmentId: typeof p.ownerEnrollmentId === 'string' && p.ownerEnrollmentId ? p.ownerEnrollmentId : null,
    similarity: round3(p.similarity),
    threshold: round3(p.threshold) ?? 0,
    selfSimilarity: round3(p.selfSimilarity),
    speechMs: Math.max(0, Math.round(Number(p.speechMs) || 0)),
    capturedAt: typeof p.capturedAt === 'string' && p.capturedAt ? p.capturedAt : new Date().toISOString(),
    capturedDuringNarration: p.capturedDuringNarration === true,
    playbackOverlap: PLAYBACK.has(p.playbackOverlap) ? p.playbackOverlap : 'UNKNOWN',
    pad: PAD.has(p.pad) ? p.pad : 'UNAVAILABLE',
    reason,
  };
}

/**
 * Mint the solvox2 token for a contract payload. Throws on an invalid key or a malformed payload —
 * callers (install.mjs) turn that into `null`, i.e. no header, i.e. an unverified voice turn.
 */
export function mintVoiceAttestation(keyHex, payload) {
  if (!isValidAttestationKey(keyHex)) throw new Error('ATTESTATION_KEY_INVALID');
  const normalized = normalizePayload(payload);
  const b64 = Buffer.from(canonicalJson(normalized), 'utf8').toString('base64url');
  const mac = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(b64, 'utf8').digest('hex');
  return `${VOICE_ATTESTATION_PREFIX}.${b64}.${mac}`;
}

/**
 * Build a contract payload from one owner-gate decision and the EXACT text that will be POSTed as
 * body.userText. `transcript` is hashed here; it is never placed in the payload.
 */
export function buildVoiceAttestationPayload({
  decisionId = newDecisionId(), utteranceId, voiceSessionId, transcript, decision, speechMs,
  capturedAt, capturedDuringNarration, playbackOverlap, pad,
} = {}) {
  const d = decision && typeof decision === 'object' ? decision : {};
  return normalizePayload({
    v: 1,
    decisionId,
    utteranceId,
    voiceSessionId,
    transcriptSha256: transcriptSha256(transcript),
    ownerMatch: d.ownerMatch === true,
    ownerEnrollmentId: d.ownerEnrollmentId ?? null,
    similarity: d.similarity ?? null,
    threshold: d.threshold ?? 0,
    selfSimilarity: d.selfSimilarity ?? null,
    speechMs: speechMs ?? d.speechMs ?? 0,
    capturedAt,
    capturedDuringNarration: capturedDuringNarration === true || d.capturedDuringNarration === true,
    playbackOverlap: playbackOverlap ?? d.playbackOverlap ?? 'UNKNOWN',
    pad: pad ?? d.pad ?? 'UNAVAILABLE',
    reason: d.reason,
  });
}

/** Test/diagnostic helper: split a token without verifying it (the server owns verification). */
export function decodeAttestationPayloadUnverified(token) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || parts[0] !== VOICE_ATTESTATION_PREFIX) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}
