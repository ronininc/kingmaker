// OWNER VOICE GATE — the per-utterance owner decision (contract cs-v2, B2 / E5).
//
// This is the ONLY desktop component that decides whether an utterance is the enrolled owner's
// live voice. It reuses the SAME CAM++ embedding the speaker sidecar computed for the utterance
// (no second model pass) and compares it with the SEALED owner centroid (owner-print-store.mjs).
//
// It is deliberately separate from routing:
//   * desktop/speaker-consistency.mjs keeps the session's conversation isolated (routing only);
//   * the speaker ROUTING registry answers "whose voice is this" for personalization (routing only,
//     and its header forbids any permission model from reading it — nothing here does);
//   * THIS gate answers "is this the enrolled OWNER, speaking live, right now" — the co-factor the
//     server's PrincipalVerifier needs before an utterance may commit anything (founder decision FD-1).
//
// It NEVER enrolls anyone. There is no write path in this module: an unknown voice, however often
// it speaks, stays `owner_mismatch`. Enrollment happens only through the guided enrollment module, started
// from the authoritative window's Settings UI, never from the voice path.
//
// Decision order (first match wins):
//   not enrolled                      → owner_not_enrolled
//   invalid embedding                 → embedding_unavailable
//   selfSimilarity >= 0.42            → self_echo                 (Solomon's own TTS anti-print)
//   speechMs < min (700 ms default)   → too_short
//   captured during narration/overlap → captured_during_narration
//   pad === 'FAIL'                    → pad_fail                  (no PAD model yet: 'UNAVAILABLE')
//   cos(embedding, centroid) >= thr   → owner_match
//   otherwise                         → owner_mismatch
//
// Similarities are rounded to 3 decimals BEFORE comparison, so the verdict, the value attested in
// the solvox2 token and the server's re-check (similarity >= threshold) can never disagree.

import { isFiniteVector, resolveOwnerThreshold } from './owner-print-store.mjs';

export const SELF_ECHO_THRESHOLD = 0.42;
export const OWNER_MIN_SPEECH_MS_DEFAULT = 700;

export function resolveOwnerMinSpeechMs(env = process.env) {
  const raw = env?.SOLOMON_OWNER_MIN_SPEECH_MS;
  const n = raw === undefined || raw === null || String(raw).trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : OWNER_MIN_SPEECH_MS_DEFAULT;
}

function round3(x) { return Math.round(x * 1000) / 1000; }

export function cosine(a, b) {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d > 0 ? dot / d : 0;
}

/**
 * @param {{ store: { current(): object|null, status?(): object }, env?: object, getSelfPrint?: () => number[]|null }} opts
 */
export function createOwnerVoiceGate({ store, env = process.env, getSelfPrint } = {}) {
  if (!store || typeof store.current !== 'function') throw new Error('OWNER_GATE_STORE_REQUIRED');

  function thresholdFor(record) {
    // An explicit env override wins (clamped in resolveOwnerThreshold); otherwise the threshold
    // sealed at enrollment time.
    const envSet = env && env.SOLOMON_OWNER_VOICE_THRESHOLD !== undefined && String(env.SOLOMON_OWNER_VOICE_THRESHOLD).trim() !== '';
    if (envSet || !record) return resolveOwnerThreshold(env);
    return resolveOwnerThreshold({ SOLOMON_OWNER_VOICE_THRESHOLD: String(record.threshold) });
  }

  /**
   * @param {{ embedding: number[]|null, speechMs?: number|null, capturedDuringNarration?: boolean,
   *           playbackOverlap?: 'NONE'|'OVERLAP'|'UNKNOWN', pad?: 'PASS'|'FAIL'|'UNAVAILABLE' }} input
   * @returns {{ ownerMatch: boolean, reason: string, similarity: number|null, selfSimilarity: number|null,
   *             threshold: number, ownerEnrollmentId: string|null }}
   */
  function evaluate({ embedding, speechMs, capturedDuringNarration, playbackOverlap, pad } = {}) {
    let record = null;
    try { record = store.current(); } catch { record = null; }
    const threshold = thresholdFor(record);
    const out = (reason, similarity = null, selfSimilarity = null) => ({
      ownerMatch: reason === 'owner_match',
      reason,
      similarity,
      selfSimilarity,
      threshold,
      ownerEnrollmentId: record ? record.ownerEnrollmentId : null,
    });
    if (!record || !isFiniteVector(record.centroid)) return out('owner_not_enrolled');
    if (!isFiniteVector(embedding, record.centroid.length)) return out('embedding_unavailable');

    const similarity = round3(cosine(embedding, record.centroid));
    let selfPrint = null;
    try { selfPrint = record.selfPrint || (typeof getSelfPrint === 'function' ? getSelfPrint() : null); } catch { selfPrint = null; }
    const selfSimilarity = isFiniteVector(selfPrint, embedding.length) ? round3(cosine(embedding, selfPrint)) : null;

    if (selfSimilarity !== null && selfSimilarity >= SELF_ECHO_THRESHOLD) return out('self_echo', similarity, selfSimilarity);
    const ms = Number(speechMs);
    if (!Number.isFinite(ms) || ms < resolveOwnerMinSpeechMs(env)) return out('too_short', similarity, selfSimilarity);
    if (capturedDuringNarration === true || playbackOverlap === 'OVERLAP') return out('captured_during_narration', similarity, selfSimilarity);
    if (pad === 'FAIL') return out('pad_fail', similarity, selfSimilarity);
    if (similarity >= threshold) return out('owner_match', similarity, selfSimilarity);
    return out('owner_mismatch', similarity, selfSimilarity);
  }

  return { evaluate };
}
