// READING LEASE — "read it to me" for a cited article, in the reply voice, start to finish.
//
// Renderer narration lines (solomon:voice:speak-text) speak ONLY while the voice is awake (HOT_WINDOW;
// operator 2026-09-27: Solomon must never read data aloud for a turn the operator never made). An article
// is read in many chunks over minutes, long after the follow-up window closes, so without this every chunk
// after the first ~10 s was "shown, not spoken". A lease is that one exception, and it is opened only by
// the operator:
//   * a CLICK on the reader's "Read it to me" (or Enter on a typed "read it to me") — main's own observed
//     input gesture, consumed once (the same single-use gate links use; a voice transcript voids it), or
//   * a SPOKEN "read it to me" that the evidence board claimed (handle 'evidence-read') — a wake-accepted
//     voice command from the operator, picked up by the renderer within VOICE_LEASE_PICKUP_MS.
// It covers ONE reading. It ends on the operator's stop (reader Stop, "stop reading", the spoken stop /
// barge-in, mute), on ANY new voice transcript, and after READING_LEASE_MAX_MS. It does not let a line
// talk over a voice turn: a leased chunk waits (event-driven) until the voice turn is done speaking.
// It gates nothing else — money, sends, connector writes and private-data gates never consult it.

import { randomBytes } from 'node:crypto';

export const READING_LEASE_MAX_MS = 60 * 60_000;
export const VOICE_LEASE_PICKUP_MS = 15_000;
export const READING_IDLE_STATES = Object.freeze(['ARMED_LOCAL', 'HOT_WINDOW', 'STANDBY', 'DEGRADED']);

export function createReadingLease({ now = () => Date.now(), newId = () => randomBytes(8).toString('hex') } = {}) {
  let lease = null; // { id, origin: 'click' | 'voice', openedAt, pickedUp }
  const voiceWaiters = new Set();
  const idleWaiters = new Set();
  const active = () => {
    if (lease && now() - lease.openedAt > READING_LEASE_MAX_MS) lease = null;
    return lease;
  };
  const freshVoice = () => {
    const l = active();
    return l && l.origin === 'voice' && !l.pickedUp && now() - l.openedAt <= VOICE_LEASE_PICKUP_MS ? l : null;
  };
  return {
    /** The board claimed a spoken "read it to me": hold a lease for the renderer to pick up. */
    openForVoiceCommand() {
      lease = { id: newId(), origin: 'voice', openedAt: now(), pickedUp: false };
      for (const wake of voiceWaiters) wake();
      voiceWaiters.clear();
      return lease.id;
    },
    /** A voice lease the renderer may take (once). */
    takeVoiceLease() {
      const l = freshVoice();
      if (!l) return null;
      l.pickedUp = true;
      return { ok: true, readingId: l.id, origin: 'voice' };
    },
    /** Wait (event-driven, bounded) for the claim that opens a voice lease. */
    waitForVoiceLease(timeoutMs) {
      if (freshVoice()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const wake = () => { clearTimeout(timer); voiceWaiters.delete(wake); resolve(!!freshVoice()); };
        const timer = setTimeout(() => { voiceWaiters.delete(wake); resolve(false); }, Math.max(0, Number(timeoutMs) || 0));
        voiceWaiters.add(wake);
      });
    },
    /** Open a lease on a consumed operator gesture ({ok, reason} from the link gate). */
    beginWithGesture(gesture) {
      if (!gesture || gesture.ok !== true) return { ok: false, reason: String(gesture?.reason || 'NO_OPERATOR_GESTURE') };
      lease = { id: newId(), origin: 'click', openedAt: now(), pickedUp: true };
      return { ok: true, readingId: lease.id, origin: 'click' };
    },
    /** TRUE while `id` is the live lease. */
    holds(id) {
      const l = active();
      return !!l && typeof id === 'string' && id.length > 0 && l.id === id;
    },
    /** End the lease (stop, transcript, mute, done). Returns whether one was live. */
    end() {
      const had = !!active();
      lease = null;
      for (const wake of idleWaiters) wake();
      return had;
    },
    current() { return active() ? { ...lease } : null; },
    /** Voice pipeline transition (orchestrator onEvent): wakes leased chunks waiting for the voice to be free. */
    noteVoiceState(state) {
      if (!READING_IDLE_STATES.includes(String(state || ''))) return;
      for (const wake of idleWaiters) wake();
    },
    /**
     * Resolve true once the voice pipeline is free to speak a leased chunk (an idle state), false on timeout
     * or when the lease ends meanwhile. Event-driven: no polling.
     */
    waitForSpeechIdle(getState, timeoutMs) {
      const idle = () => { const s = getState(); return !s || READING_IDLE_STATES.includes(String(s)); };
      if (idle()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const wake = () => {
          if (!active()) { done(false); return; }
          if (idle()) done(true);
        };
        const done = (value) => { clearTimeout(timer); idleWaiters.delete(wake); resolve(value); };
        const timer = setTimeout(() => done(idle()), Math.max(0, Number(timeoutMs) || 0));
        idleWaiters.add(wake);
      });
    },
  };
}
