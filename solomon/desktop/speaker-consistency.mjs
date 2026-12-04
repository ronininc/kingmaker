// Session speaker-consistency gate — the noise / unrelated-voice rejection intelligence.
//
// After a double-clap opens a session and the addressed speaker's first utterance enrolls their
// voiceprint, every subsequent utterance in that session is checked against it. A matching voice
// continues; an UNRELATED voice — another person in the room, or a voice coming from a TV/radio —
// is rejected, so Solomon acts ONLY on the person it is actually in a session with. Non-speech
// (TV static, music, odd sounds) is already dropped upstream by the Silero VAD gate; this layer
// handles the harder case of real SPEECH from the wrong source.
//
// ROUTING ISOLATION IS SEPARATE FROM COMMIT AUTHORITY. This gate answers one question: does
// THIS AUDIO belong to the conversation this session is having (vs. a second meeting, a TV, an
// echo)? Its `accepted` decides which conversation an utterance joins and whether it inherits
// room context — never whether anyone may DO something. Commit authority is a different module
// with a different reference: desktop/owner-voice/owner-voice-gate.mjs compares the same embedding
// with the SEALED, deliberately enrolled owner print, and the server's PrincipalVerifier re-checks
// that attested verdict before anything commits (founder decision FD-1, docs/SOLOMON_OWNER_VOICE_GATE.md).
// Nothing here is read for permission, and nothing here can make a voice the owner.
//
// OWNER SEED. When the owner gate verifies the owner, the orchestrator calls seed(embedding): the
// session re-anchors on the owner's voice (a stranger who woke Solomon first can no longer lock
// the owner out), and an UNKNOWN voice never replaces that seed — not by speaking first, and not
// after reset(). clearOwnerSeed() drops it (the owner was forgotten / is no longer enrolled).
//
// Production voice sessions can select `missingEmbeddingPolicy: 'reject'` so a missing voiceprint
// cannot merge a second meeting or television speech into the addressed conversation. Non-strict/
// test callers retain the explicit 'accept' degradation policy. Every decision carries `accepted`.
//
// The reference is a running CENTROID of the accepted voiceprints, so it grows more robust as the
// addressed speaker keeps talking (and it stays session-scoped — reset() clears it on session end).

function norm(v) {
  let s = 0;
  for (let i = 0; i < v.length; i += 1) s += v[i] * v[i];
  return Math.sqrt(s) || 1;
}
function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

/**
 * @param {object} [opts]
 * @param {number} [opts.acceptThreshold=0.5] cosine >= this ⇒ same (addressed) speaker.
 *   Same-session same-mic same-speaker cosine runs ~0.7-0.9; unrelated voices ~0.0-0.35
 *   (measured on the vendored CAM++ model), so 0.5 separates with margin. Tunable in live QA.
 */
export function createSpeakerConsistencyGate(opts = {}) {
  const acceptThreshold = opts.acceptThreshold ?? 0.5;
  const missingEmbeddingPolicy = opts.missingEmbeddingPolicy === 'reject' ? 'reject' : 'accept';
  let sum = null;   // elementwise sum of accepted (L2-normalized) voiceprints — centroid direction
  let count = 0;
  let ownerSeed = null; // the last owner-verified embedding; survives reset(), never replaced by an unknown voice
  let ownerSeeded = false; // true while the session centroid is anchored on the owner

  return {
    get enrolled() { return sum !== null; },
    get accepted() { return count; },
    get acceptThreshold() { return acceptThreshold; },
    get ownerSeeded() { return ownerSeeded; },

    /**
     * Anchor the session on an OWNER-VERIFIED embedding (called only after the owner gate matched).
     * Re-anchors a session a different voice had enrolled; accumulates when it is already the owner's.
     */
    seed(embedding) {
      if (!Array.isArray(embedding) || embedding.length === 0 || embedding.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return false;
      ownerSeed = embedding.slice();
      if (ownerSeeded && sum !== null) {
        const n = norm(sum);
        let sim = 0;
        for (let i = 0; i < sum.length && i < embedding.length; i += 1) sim += (sum[i] / n) * embedding[i];
        if (sim >= acceptThreshold) {
          for (let i = 0; i < sum.length && i < embedding.length; i += 1) sum[i] += embedding[i];
          count += 1;
          return true;
        }
      }
      sum = embedding.slice();
      count = 1;
      ownerSeeded = true;
      return true;
    },

    /** Forget the owner anchor (owner forgotten / not enrolled). The session centroid is left alone. */
    clearOwnerSeed() {
      if (ownerSeed) ownerSeed.fill(0);
      ownerSeed = null;
      ownerSeeded = false;
    },

    // Read-only comparison used by the streaming orchestrator to keep only the
    // addressed speaker's time slices before STT. It deliberately does not update
    // the centroid; the ordinary evaluate() call remains the single commit point.
    similarity(embedding) {
      if (sum === null || !Array.isArray(embedding) || embedding.length === 0) return null;
      const n = norm(sum);
      let score = 0;
      for (let i = 0; i < sum.length && i < embedding.length; i += 1) score += (sum[i] / n) * embedding[i];
      return score;
    },

    /**
     * Evaluate one utterance voiceprint against the session's addressed speaker.
     * @param {number[]|null} embedding L2-normalized speaker embedding (or null on failure).
     * @param {object} [context]
     * @param {boolean} [context.capturedDuringNarration=false] TRUE when any of this
     *   utterance's audio was buffered while Solomon was audible in the room.
     * @param {{identify:(e:number[])=>{kind:string,label:string|null,similarity:number|null}}} [context.registry]
     *   Optional voice registry. ROUTING ONLY — it answers whose voice this is, never
     *   whether they are allowed to do anything. See voice-registry.mjs.
     * @returns {{accepted:boolean, enrolled:boolean, similarity:number|null, reason:string, speaker?:string|null}}
     */
    evaluate(embedding, context = {}) {
      const capturedDuringNarration = context.capturedDuringNarration === true;
      const registry = context.registry ?? null;
      // A production session rejects uncertainty here; an explicitly non-strict caller can
      // degrade open. Either result is labelled so telemetry never confuses it with a match.
      if (!Array.isArray(embedding) || embedding.length === 0 || embedding.some((x) => typeof x !== 'number' || Number.isNaN(x))) {
        return missingEmbeddingPolicy === 'reject'
          ? { accepted: false, enrolled: false, similarity: null, reason: 'embedding_unavailable' }
          : { accepted: true, enrolled: false, similarity: null, reason: 'no_embedding_degraded_open' };
      }
      // ── THE REGISTRY ANSWERS FIRST, WHEN THERE IS ONE ──────────────────────
      //
      // A registered voice is recognised rather than guessed at, which removes
      // first-voice-wins entirely: the session no longer has to assume whoever
      // spoke first is the person it is talking to.
      //
      // SELF is the case this was built for. Solomon's own synthesised voice is
      // registered, so an echo is rejected BY IDENTITY — explicitly, with its own
      // reason — instead of being caught incidentally because Kokoro happens to
      // sound unlike the operator. That incidental protection was real, but nobody
      // chose it, and anything nobody chose can be tuned away by accident.
      //
      // ROUTING, NOT PERMISSION. A recognised person is the addressed speaker; an
      // UNKNOWN one is not refused here, it simply falls through to the ordinary
      // session-scoped behaviour below. There is no allow-list in this path.
      if (registry && typeof registry.identify === 'function') {
        let identity = null;
        // A registry failure must degrade to the old behaviour, never break the turn.
        try { identity = registry.identify(embedding); } catch { identity = null; }

        if (identity && identity.kind === 'SELF') {
          return {
            accepted: false,
            enrolled: false,
            similarity: identity.similarity ?? null,
            reason: 'solomon_own_voice',
            speaker: identity.label ?? 'Solomon',
          };
        }

        if (identity && identity.kind === 'PERSON') {
          // A known person may open a session even mid-narration: they are not a
          // guess that could be the echo, they are a match against a print
          // registered before any of this started.
          if (sum === null) {
            sum = embedding.slice();
            count = 1;
            return { accepted: true, enrolled: true, similarity: identity.similarity ?? 1, reason: 'registered_speaker', speaker: identity.label };
          }
          // Mid-session, still check they are the one THIS session is with — a
          // second registered person in the room is a different conversation.
          const nReg = norm(sum);
          let simReg = 0;
          for (let i = 0; i < sum.length && i < embedding.length; i += 1) simReg += (sum[i] / nReg) * embedding[i];
          if (simReg >= acceptThreshold) {
            for (let i = 0; i < sum.length && i < embedding.length; i += 1) sum[i] += embedding[i];
            count += 1;
            return { accepted: true, enrolled: false, similarity: simReg, reason: 'addressed_speaker', speaker: identity.label };
          }
          return { accepted: false, enrolled: false, similarity: simReg, reason: 'different_registered_speaker', speaker: identity.label };
        }
      }

      // ── NEVER ENROLL FROM AUDIO CAPTURED WHILE SOLOMON WAS AUDIBLE ──────────
      //
      // Kokoro plays through `afplay`, a separate process. Chromium's echo
      // canceller only cancels what Chromium itself renders, so it has no
      // reference for Solomon's own voice and cannot remove it — the mic hears
      // it through the speakers. The orchestrator's pre-roll deliberately keeps
      // buffering during SPEAKING so a barge-in's first words are in hand, which
      // means a capture's opening frames can contain Solomon talking.
      //
      // Enrolling from that is not a degraded outcome, it is a POISONED SESSION:
      // Solomon's voice becomes the addressed speaker and the actual human is
      // rejected as 'unrelated_voice' until the session ends. The wake-word
      // self-trigger suppression does not cover this, because a barge-in
      // interrupt reaches capture by design, and a first turn whose speaker
      // probe failed under the 'accept' policy leaves the session UNENROLLED —
      // so the first voiceprint that ever lands can be the echo.
      //
      // Deliberately conservative: the flag stays set for the whole pre-roll even
      // if the narration frames were later shifted out. A false "contaminated"
      // costs the operator one repeated sentence; a false "clean" costs them the
      // rest of the session.
      if (sum === null && capturedDuringNarration) {
        return {
          accepted: false,
          enrolled: false,
          similarity: null,
          reason: 'enrollment_blocked_during_narration',
        };
      }
      // First voice in the session = the addressed speaker (they opened it with the clap). Enroll.
      if (sum === null) {
        sum = embedding.slice();
        count = 1;
        return { accepted: true, enrolled: true, similarity: 1, reason: 'enrolled_addressed_speaker' };
      }
      // ONCE ENROLLED, narration-overlapped audio is evaluated normally. That is
      // what keeps barge-in working: the addressed speaker still matches their own
      // centroid while Solomon is talking, and Solomon's voice does not.
      // Cosine vs the running centroid (both directions L2-normalized).
      const n = norm(sum);
      let sim = 0;
      for (let i = 0; i < sum.length && i < embedding.length; i += 1) sim += (sum[i] / n) * embedding[i];
      const accepted = sim >= acceptThreshold;
      if (accepted) {
        for (let i = 0; i < sum.length && i < embedding.length; i += 1) sum[i] += embedding[i];
        count += 1;
      }
      return { accepted, enrolled: false, similarity: sim, reason: accepted ? 'addressed_speaker' : 'unrelated_voice' };
    },

    /** Clear the enrolled speaker — call on session end (endClapSession). An owner seed survives:
     *  the next session starts anchored on the owner, so no unknown voice can enroll first. */
    reset() {
      if (ownerSeed) { sum = ownerSeed.slice(); count = 1; ownerSeeded = true; return; }
      sum = null; count = 0; ownerSeeded = false;
    },
  };
}
