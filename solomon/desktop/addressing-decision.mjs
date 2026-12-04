// Addressing decision — "am I being spoken to right now?"
//
// Fuses weighted, time-limited evidence from MANY signal sources into one decision.
// Design contract (the operator's requirement):
//   * HELPERS, NOT GATEWAYS. The voice wake word alone ALWAYS engages. Extra signals
//     (a clap, gaze, a gesture, conversational context) only ADD confidence — they can
//     never be required, and their absence never blocks a response.
//   * GRACEFUL DEGRADATION. An unavailable source (no camera, detector off) simply
//     contributes nothing. There is no code path where a missing helper stops the
//     wake word from working.
//   * NO SPURIOUS ENGAGEMENT. Helpers on their own stay below threshold, so ambient
//     events never wake Solomon; only the wake word — or enough corroborating evidence
//     (e.g. a deliberate double-clap) — crosses the line.
// Fully local, in-memory, no retention.

/**
 * @param {object} [opts]
 * @param {number} [opts.threshold] cumulative-evidence bar to be "addressed" (default 1.0)
 * @param {Record<string, number>} [opts.weights] per-source max weight
 * @param {() => number} [opts.now] clock (injectable for tests)
 */
export function createAddressingDecision(opts = {}) {
  const now = opts.now || (() => Date.now());
  const threshold = opts.threshold ?? 1.0;
  // wake_word alone >= threshold (sufficient). Every other source is a helper whose
  // single contribution is below threshold, so it cannot engage on its own.
  const WEIGHTS = Object.assign({
    wake_word: 1.0,        // the reliable summon — sufficient by itself
    acoustic_clap: 0.45,     // helper only: television, dishes, doors, and speech transients must
                             // never seize the command channel from one pulse.
    acoustic_clap_pair: 1.0, // a pattern-validated double clap is deliberate enough to summon or
                             // finish a session without requiring spoken wake words.
    directed_context: 0.35, // recent interaction / app focus / open follow-up window
    gaze: 0.4,             // camera — looking at the device
    gesture: 0.4,          // camera — a wave / summon gesture
  }, opts.weights || {});

  const sources = new Map();  // id -> { available: boolean }
  let evidence = [];          // { id, weight, expiresAt }

  const ensure = (id) => { let s = sources.get(id); if (!s) { s = { available: true }; sources.set(id, s); } return s; };
  function registerSource(id, available = true) { ensure(id).available = !!available; }
  function setAvailable(id, available) { ensure(id).available = !!available; }
  function prune() { const t = now(); if (evidence.length) evidence = evidence.filter((e) => e.expiresAt > t); }

  /** A source reports it observed its signal. Ignored (gracefully) if unavailable. */
  function observe(id, { confidence = 1, ttlMs = 1600 } = {}) {
    const src = ensure(id);
    if (!src.available) return { accepted: false, reason: 'source_unavailable' };
    const w = (WEIGHTS[id] ?? 0) * Math.max(0, Math.min(1, confidence));
    if (!(w > 0)) return { accepted: false, reason: 'zero_weight' };
    evidence.push({ id, weight: w, expiresAt: now() + ttlMs });
    return { accepted: true, weight: w };
  }

  /** Decide without consuming evidence. */
  function evaluate() {
    prune();
    let score = 0; let wakePresent = false; const contributors = {};
    for (const e of evidence) {
      score += e.weight;
      contributors[e.id] = Math.round(((contributors[e.id] || 0) + e.weight) * 100) / 100;
      if (e.id === 'wake_word') wakePresent = true;
    }
    // The voice wake word ALWAYS engages — it can never be gated by a missing helper.
    const addressed = wakePresent || score >= threshold;
    return { addressed, score: Math.round(score * 100) / 100, threshold, wakePresent, contributors };
  }

  /** Decide AND reset the window (call when a turn is driven). */
  function consume() { const d = evaluate(); evidence = []; return d; }
  function clear() { evidence = []; }
  function status() { prune(); const s = {}; for (const [k, v] of sources) s[k] = v.available; return { sources: s, activeEvidence: evidence.length, threshold }; }

  return { registerSource, setAvailable, observe, evaluate, consume, clear, status, weights: WEIGHTS };
}

// Transient (clap/snap) onset detector over the live mic RMS. A clap is a sharp
// broadband spike well above the ambient floor with a fast rise. Pure + stateful so
// it can be unit-tested; fed one frame RMS at a time. HELPER-only: a single clap is
// below the addressing threshold, so a stray clap never engages — a deliberate
// double-clap does.
export function createClapDetector(opts = {}) {
  const riseFactor = opts.riseFactor ?? 4.0;        // spike must be >= this * ambient baseline
  const absFloor = opts.absFloor ?? 0.05;           // and above an absolute floor (ignore quiet rooms)
  const baselineAlpha = opts.baselineAlpha ?? 0.05; // slow EMA tracking the ambient level
  const refractoryMs = opts.refractoryMs ?? 140;    // min gap so one clap isn't double-counted
  const baseline0 = opts.baseline ?? 0.01;
  // Double-clap PAIR pattern (the DEFAULT summon — the wake word is the backup).
  // A deliberate clap-clap has human spacing and matched loudness; ambient
  // double-transients (keyboard, dishes, doors) rarely satisfy all three gates.
  const pairMinMs = opts.pairMinMs ?? 180;          // too close = one smeared transient
  const pairMaxMs = opts.pairMaxMs ?? 900;          // too far = unrelated noises
  const pairRatioMax = opts.pairRatioMax ?? 3.5;    // loudness of the two claps must be comparable
  // RMS alone cannot distinguish a sharp consonant from a clap at the instant of
  // attack. A real clap is a short pulse that falls back toward the room floor;
  // speech normally continues into a vowel. Delay acceptance until that decay is
  // observed so the first syllable of "Hey Solomon" cannot open a clap session.
  const maxPulseMs = opts.maxPulseMs ?? 180;
  let baseline = baseline0; let prev = 0; let lastMs = -1e9; let lastRms = 0;
  let candidate = null; let rejectedUntilQuiet = false;

  /** Feed one frame's RMS + timestamp. Returns { clap, pair } — `pair` marks the
   * completion of a valid double-clap pattern (the engage gesture). */
  function push(rms, tMs) {
    const quietBar = Math.max(baseline * 2.5, absFloor * 0.75);
    if (rejectedUntilQuiet) {
      if (rms <= quietBar) rejectedUntilQuiet = false;
      baseline = baseline + baselineAlpha * (rms - baseline);
      prev = rms;
      return { clap: false, pair: false };
    }

    if (candidate) {
      candidate.peak = Math.max(candidate.peak, rms);
      const elapsed = tMs - candidate.startedAt;
      if (elapsed > maxPulseMs) {
        candidate = null;
        rejectedUntilQuiet = rms > quietBar;
        baseline = baseline + baselineAlpha * (rms - baseline);
        prev = rms;
        return { clap: false, pair: false };
      }
      if (rms <= quietBar) {
        const confirmedAt = candidate.startedAt;
        const confirmedRms = candidate.peak;
        candidate = null;
        let pair = false;
        const gap = confirmedAt - lastMs;
        const ratio = lastRms > 0 ? Math.max(confirmedRms, lastRms) / Math.min(confirmedRms, lastRms) : Infinity;
        if (gap >= pairMinMs && gap <= pairMaxMs && ratio <= pairRatioMax) { pair = true; lastMs = -1e9; lastRms = 0; }
        else { lastMs = confirmedAt; lastRms = confirmedRms; }
        baseline = baseline + baselineAlpha * (rms - baseline);
        prev = rms;
        return { clap: true, pair };
      }
      prev = rms;
      return { clap: false, pair: false };
    }

    // Attack must rise from NEAR-QUIET: claps cut through silence; speech transients
    // ride on ongoing voice energy and stay ineligible.
    const isSpike = rms > absFloor && rms > baseline * riseFactor && rms > prev && prev < Math.max(baseline * 2.5, absFloor);
    let clap = false; let pair = false;
    if (isSpike && (tMs - lastMs) > refractoryMs) {
      candidate = { startedAt: tMs, peak: rms };
    }
    if (!isSpike) baseline = baseline + baselineAlpha * (rms - baseline); // don't let claps inflate the floor
    prev = rms;
    return { clap, pair };
  }
  function reset() { baseline = baseline0; prev = 0; lastMs = -1e9; lastRms = 0; candidate = null; rejectedUntilQuiet = false; }
  return { push, reset };
}
