// Guided OWNER voice enrollment.
//
// Started ONLY from the authoritative window (install.mjs checks isAuthoritativeSender) — never
// from the voice path. While active, the orchestrator feeds the next push-to-talk utterances here
// as samples; they never become conversation turns.
//
// Five prompts are drawn from a bank of twenty phonetically rich, 2–3 second sentences (IEEE
// "Harvard" sentences, public domain). Each sample is checked, in order:
//   too_short                speech under 1500 ms
//   narration_overlap        captured while Solomon was audible
//   bad_embedding            no usable CAM++ vector (or a dimension change mid-enrollment)
//   wrong_phrase             word-set Jaccard < 0.6 against the current prompt
//   matches_self             cos >= 0.42 to Solomon's own TTS print, when one is known — or the
//                            caller (the orchestrator) reports the voice was identified as SOLOMON
//                            itself (identifiedAsSelf); this module never reads the routing registry
//   inconsistent_with_prior  cos < 0.40 to any previously accepted sample (a second voice)
// commit() needs >= 3 accepted samples (target 5), mean pairwise cos >= 0.55 and min >= 0.40,
// then seals the L2-normalized centroid through owner-print-store.mjs.
//
// Raw audio is never seen here; only embeddings, which are zero-filled on commit/cancel.

import { randomUUID } from 'node:crypto';
import { isFiniteVector, l2normalize, resolveOwnerThreshold } from './owner-print-store.mjs';
import { cosine } from './owner-voice-gate.mjs';

export const ENROLLMENT_PHRASE_BANK = Object.freeze([
  'The birch canoe slid on the smooth planks.',
  'Glue the sheet to the dark blue background.',
  'It is easy to tell the depth of a well.',
  'These days a chicken leg is a rare dish.',
  'Rice is often served in round bowls.',
  'The juice of lemons makes fine punch.',
  'The box was thrown beside the parked truck.',
  'The hogs were fed chopped corn and garbage.',
  'The small pup gnawed a hole in the sock.',
  'A large size in stockings is hard to sell.',
  'The boy was there when the sun rose.',
  'A rod is used to catch pink salmon.',
  'The source of the huge river is the clear spring.',
  'Kick the ball straight and follow through.',
  'Help the woman get back to her feet.',
  'A pot of tea helps to pass the evening.',
  'Smoky fires lack flame and heat.',
  'The soft cushion broke the man\'s fall.',
  'The salt breeze came across from the sea.',
  'The fish twisted and turned on the bent hook.',
]);

export const ENROLLMENT_LIMITS = Object.freeze({
  prompts: 5,
  minAccepted: 3,
  targetSamples: 5,
  minSpeechMs: 1500,
  jaccardMin: 0.6,
  selfCosMax: 0.42,
  priorCosMin: 0.40,
  meanPairwiseMin: 0.55,
  minPairwiseMin: 0.40,
  idleTimeoutMs: 5 * 60 * 1000,
});

function words(text) {
  return new Set(String(text ?? '').toLowerCase().normalize('NFKC')
    .replace(/[’`]/g, "'").replace(/'/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter(Boolean));
}

export function phraseJaccard(a, b) {
  const A = words(a); const B = words(b);
  if (A.size === 0 && B.size === 0) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}

export function pairwiseStats(vectors) {
  const sims = [];
  for (let i = 0; i < vectors.length; i += 1) for (let j = i + 1; j < vectors.length; j += 1) sims.push(cosine(vectors[i], vectors[j]));
  if (sims.length === 0) return { mean: null, min: null, pairs: 0 };
  return { mean: sims.reduce((s, x) => s + x, 0) / sims.length, min: Math.min(...sims), pairs: sims.length };
}

function pickPrompts(random, n) {
  const bank = ENROLLMENT_PHRASE_BANK.slice();
  for (let i = bank.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.max(0, Math.min(0.999999, random())) * (i + 1));
    [bank[i], bank[j]] = [bank[j], bank[i]];
  }
  return bank.slice(0, n);
}

/**
 * @param {{ store: object, embeddingModelId?: string, getSelfPrint?: () => number[]|null,
 *           env?: object, random?: () => number, now?: () => number, onChange?: (progress: object) => void }} opts
 */
export function createOwnerEnrollment({ store, embeddingModelId, getSelfPrint, env = process.env, random = Math.random, now = Date.now, onChange } = {}) {
  if (!store || typeof store.save !== 'function') throw new Error('ENROLLMENT_STORE_REQUIRED');
  let session = null; // { id, prompts, samples: number[][], startedAt, lastActivityAt, lastResult }

  const notify = () => { try { onChange?.(progress()); } catch { /* presentation only */ } };

  function wipe() {
    if (session) for (const s of session.samples) s.fill?.(0);
    session = null;
  }

  function expired() {
    return !!session && now() - session.lastActivityAt > ENROLLMENT_LIMITS.idleTimeoutMs;
  }

  function isActive() {
    if (session && expired()) { wipe(); notify(); }
    return session !== null;
  }

  function start({ prompts } = {}) {
    wipe();
    const chosen = Array.isArray(prompts) && prompts.length === ENROLLMENT_LIMITS.prompts && prompts.every((p) => ENROLLMENT_PHRASE_BANK.includes(p))
      ? prompts.slice()
      : pickPrompts(random, ENROLLMENT_LIMITS.prompts);
    session = { id: `enr_${randomUUID()}`, prompts: chosen, samples: [], startedAt: now(), lastActivityAt: now(), lastResult: null };
    notify();
    return progress();
  }

  function currentPrompt() {
    if (!session) return null;
    return session.prompts[Math.min(session.samples.length, session.prompts.length - 1)];
  }

  function reject(reason) {
    session.lastResult = { accepted: false, reason };
    session.lastActivityAt = now();
    notify();
    return { accepted: false, reason };
  }

  /**
   * @param {{ embedding: number[]|null, speechMs: number, capturedDuringNarration?: boolean, transcript?: string,
   *           identifiedAsSelf?: boolean }} sample
   */
  function addSample({ embedding, speechMs, capturedDuringNarration, transcript, identifiedAsSelf } = {}) {
    if (!isActive()) return { accepted: false, reason: 'not_enrolling' };
    if (session.samples.length >= ENROLLMENT_LIMITS.targetSamples) return reject('enrollment_full');
    const ms = Number(speechMs);
    if (!Number.isFinite(ms) || ms < ENROLLMENT_LIMITS.minSpeechMs) return reject('too_short');
    if (capturedDuringNarration === true) return reject('narration_overlap');
    const dim = session.samples.length ? session.samples[0].length : undefined;
    if (!isFiniteVector(embedding, dim)) return reject('bad_embedding');
    const prompt = currentPrompt();
    if (phraseJaccard(transcript, prompt) < ENROLLMENT_LIMITS.jaccardMin) return reject('wrong_phrase');
    const vec = l2normalize(embedding);
    let selfPrint = null;
    try { selfPrint = typeof getSelfPrint === 'function' ? getSelfPrint() : null; } catch { selfPrint = null; }
    if (identifiedAsSelf === true) return reject('matches_self');
    if (isFiniteVector(selfPrint, vec.length) && cosine(vec, selfPrint) >= ENROLLMENT_LIMITS.selfCosMax) return reject('matches_self');
    for (const prior of session.samples) {
      if (cosine(vec, prior) < ENROLLMENT_LIMITS.priorCosMin) return reject('inconsistent_with_prior');
    }
    session.samples.push(vec);
    session.lastResult = { accepted: true, reason: null };
    session.lastActivityAt = now();
    notify();
    return { accepted: true, reason: null };
  }

  function commit() {
    if (!isActive()) return { ok: false, reason: 'not_enrolling' };
    const n = session.samples.length;
    if (n < ENROLLMENT_LIMITS.minAccepted) return { ok: false, reason: 'too_few_samples', accepted: n, required: ENROLLMENT_LIMITS.minAccepted };
    const stats = pairwiseStats(session.samples);
    if (stats.mean < ENROLLMENT_LIMITS.meanPairwiseMin || stats.min < ENROLLMENT_LIMITS.minPairwiseMin) {
      return { ok: false, reason: 'incoherent_samples', meanPairwise: Math.round(stats.mean * 1000) / 1000, minPairwise: Math.round(stats.min * 1000) / 1000 };
    }
    const dim = session.samples[0].length;
    const sum = new Array(dim).fill(0);
    for (const s of session.samples) for (let i = 0; i < dim; i += 1) sum[i] += s[i];
    let selfPrint = null;
    try { selfPrint = typeof getSelfPrint === 'function' ? getSelfPrint() : null; } catch { selfPrint = null; }
    let status;
    try {
      status = store.save({
        centroid: l2normalize(sum),
        sampleCount: n,
        enrolledAt: new Date(now()).toISOString(),
        threshold: resolveOwnerThreshold(env),
        selfPrint: isFiniteVector(selfPrint, dim) ? selfPrint : null,
        // A getter (install.mjs) yields the model identity CURRENT at commit — label plus the loaded
        // model file's digest once the speaker sidecar has reported it.
        embeddingModelId: typeof embeddingModelId === 'function' ? embeddingModelId() : embeddingModelId,
      });
    } catch (e) {
      // SEALING_UNAVAILABLE and friends: nothing was written. Keep the session so the UI can show why.
      return { ok: false, reason: e && e.code ? e.code : 'save_failed' };
    } finally { sum.fill(0); }
    wipe();
    notify();
    return { ok: true, status, sampleCount: n, meanPairwise: Math.round(stats.mean * 1000) / 1000, minPairwise: Math.round(stats.min * 1000) / 1000 };
  }

  function cancel() {
    const was = session !== null;
    wipe();
    if (was) notify();
    return { ok: true, cancelled: was };
  }

  function progress() {
    const active = session !== null && !expired();
    if (!active) return { active: false, prompts: [], currentPromptIndex: null, currentPrompt: null, accepted: 0, target: ENROLLMENT_LIMITS.targetSamples, minRequired: ENROLLMENT_LIMITS.minAccepted, canCommit: false, lastResult: null };
    const accepted = session.samples.length;
    return {
      active: true,
      prompts: session.prompts.slice(),
      currentPromptIndex: Math.min(accepted, session.prompts.length - 1),
      currentPrompt: accepted >= ENROLLMENT_LIMITS.targetSamples ? null : currentPrompt(),
      accepted,
      target: ENROLLMENT_LIMITS.targetSamples,
      minRequired: ENROLLMENT_LIMITS.minAccepted,
      canCommit: accepted >= ENROLLMENT_LIMITS.minAccepted,
      lastResult: session.lastResult ? { ...session.lastResult } : null,
    };
  }

  return {
    get active() { return isActive(); },
    start, addSample, commit, cancel, progress,
  };
}
