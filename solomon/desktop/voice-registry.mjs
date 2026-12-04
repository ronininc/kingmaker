// VOICE REGISTRY — who is speaking, so Solomon routes to the right person.
//
// ── ROUTING, NEVER PERMISSION ────────────────────────────────────────────────
//
// This is the operator's locked rule and it is enforced structurally, not by
// convention: Solomon's speaker identification is PERSONALISE-ONLY and never
// gates an action. The fail-closed authorization gate belongs to Kingmaker, and
// it does not live here.
//
// So this module answers exactly one question — WHOSE VOICE IS THIS — and there
// is no `allowed`, `permitted`, `role` or `trusted` field anywhere in it. A
// caller cannot use it to decide whether someone MAY do something, because it
// has nothing to consult. An unregistered person is UNKNOWN, not forbidden;
// what a caller does with that is a routing decision, and refusing to act on
// unrecognised audio is noise rejection, not authorization.
//
// If a permission model is ever wanted it must be built elsewhere and it must
// not read this file, or the distinction dies quietly.
//
// ── WHY IT EXISTS: FIRST-VOICE-WINS WAS THE BUG ──────────────────────────────
//
// The session gate enrolled whoever spoke first as the addressed speaker. That
// is fine until the first voice is not a person: Kokoro plays through afplay,
// Chromium's echo canceller has no reference for another process's audio, and
// the pre-roll keeps buffering while Solomon talks. So the first voiceprint of a
// session could be Solomon's own, after which the human is rejected as an
// unrelated voice for the rest of it.
//
// Blocking enrolment during narration closed the hole. This closes the CLASS:
// with known voices registered up front there is no guessing from the first
// utterance at all.
//
// ── SELF IS A REGISTERED VOICE ───────────────────────────────────────────────
//
// The neat part. Solomon's own synthesised voice is registered as kind 'SELF',
// so an echo is recognised BY IDENTITY and rejected explicitly — rather than
// being caught incidentally because Kokoro happens to sound unlike the operator.
// That incidental protection was real but nobody chose it, and anything nobody
// chose can be tuned away by accident.
//
// ── VOICEPRINTS ARE BIOMETRIC DATA ───────────────────────────────────────────
//
// They live in ONE local file, they are never sent anywhere, and forget() really
// deletes. A registry that can be added to but not emptied is a liability
// dressed as a feature.

import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** PERSON = someone Solomon converses with. SELF = Solomon's own synthesised voice. */
export const VOICE_KINDS = ['PERSON', 'SELF'];

/**
 * Cosine at or above this is the same voice.
 *
 * 0.5 matches the session gate, measured on the vendored CAM++ model where
 * same-speaker runs ~0.7-0.9 and unrelated voices ~0.0-0.35.
 */
export const MATCH_THRESHOLD = 0.5;

/**
 * SELF is matched at a LOWER bar than a person, on purpose.
 *
 * The costs are asymmetric. Failing to recognise the echo means Solomon may act
 * on its own words; over-recognising it means one human sentence is ignored and
 * they repeat it. The cheap failure is the one to prefer, and a synthesised
 * voice is far more consistent utterance-to-utterance than a human one, so a
 * lower bar here does not cost much precision.
 */
export const SELF_MATCH_THRESHOLD = 0.42;

/** How many samples a calibration should collect before it is worth trusting. */
export const CALIBRATION_SAMPLES = 3;

function registryPath(env = process.env) {
  return env.SOLOMON_VOICE_REGISTRY
    ?? join(env.HOME ?? '/tmp', '.solomon', 'voice-registry.json');
}

function l2(v) {
  let s = 0;
  for (let i = 0; i < v.length; i += 1) s += v[i] * v[i];
  return Math.sqrt(s) || 1;
}

/** Cosine between a stored centroid and a fresh embedding. */
function cosine(centroid, embedding) {
  const n = l2(centroid);
  let s = 0;
  for (let i = 0; i < centroid.length && i < embedding.length; i += 1) s += (centroid[i] / n) * embedding[i];
  return s;
}

function validEmbedding(v) {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Open the registry.
 *
 * A corrupt file yields an EMPTY registry rather than a partial one. Half a
 * voiceprint is not a weaker match, it is a wrong one — and a wrong identity
 * routes the operator's words to the wrong place silently.
 */
export function createVoiceRegistry(opts = {}) {
  const env = opts.env ?? process.env;
  const path = opts.path ?? registryPath(env);
  const now = opts.now ?? (() => new Date().toISOString());

  /** @type {{id:string,label:string,kind:string,centroid:number[],samples:number,dim:number,registeredAt:string,updatedAt:string}[]} */
  let entries = [];
  let loaded = false;

  function load() {
    if (loaded) return;
    loaded = true;
    if (!existsSync(path)) return;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      const list = Array.isArray(raw?.voices) ? raw.voices : [];
      entries = list.filter((e) => e?.id && e?.label && VOICE_KINDS.includes(e.kind) && validEmbedding(e.centroid));
    } catch {
      entries = [];
    }
  }

  function persist() {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ version: 1, voices: entries }), 'utf8');
    } catch { /* a registry that cannot be written must not break the turn */ }
  }

  return {
    get path() { return path; },

    /** Labels and counts only. Raw voiceprints never leave this module. */
    list() {
      load();
      return entries.map((e) => ({
        id: e.id, label: e.label, kind: e.kind, samples: e.samples, dim: e.dim,
        registeredAt: e.registeredAt, updatedAt: e.updatedAt,
      }));
    },

    get size() { load(); return entries.length; },
    get hasSelf() { load(); return entries.some((e) => e.kind === 'SELF'); },

    /**
     * Register a voice from calibration samples.
     *
     * Takes SEVERAL embeddings rather than one: a single utterance carries that
     * moment's mood, distance and background, and a centroid of a few is what
     * makes the match hold on a different day. Fewer than CALIBRATION_SAMPLES is
     * accepted but reported as `provisional`, because refusing outright would
     * mean a failed calibration leaves the operator with nothing at all.
     */
    register({ label, kind = 'PERSON', embeddings = [] } = {}) {
      load();
      const name = String(label ?? '').trim();
      if (!name) return { ok: false, reason: 'a voice needs a label' };
      if (!VOICE_KINDS.includes(kind)) return { ok: false, reason: `unknown kind ${kind}` };

      const usable = (embeddings ?? []).filter(validEmbedding);
      if (usable.length === 0) return { ok: false, reason: 'no usable voiceprint in the calibration samples' };

      const dim = usable[0].length;
      const consistent = usable.filter((e) => e.length === dim);
      if (consistent.length !== usable.length) {
        // Mixed dimensions mean two different embedding models produced these.
        // Averaging them yields a centroid that matches neither.
        return { ok: false, reason: 'calibration samples have different dimensions — they came from different models' };
      }

      const centroid = new Array(dim).fill(0);
      for (const e of consistent) for (let i = 0; i < dim; i += 1) centroid[i] += e[i];

      const at = now();
      const existing = entries.find((e) => e.label === name && e.kind === kind);
      if (existing) {
        // Re-calibrating REPLACES rather than blends. Someone re-runs calibration
        // because the old print was wrong — folding the bad one into the new one
        // preserves exactly the problem they were trying to fix.
        existing.centroid = centroid;
        existing.samples = consistent.length;
        existing.dim = dim;
        existing.updatedAt = at;
        persist();
        return { ok: true, id: existing.id, samples: consistent.length, provisional: consistent.length < CALIBRATION_SAMPLES, replaced: true };
      }

      const id = `${kind.toLowerCase()}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${entries.length + 1}`;
      entries.push({ id, label: name, kind, centroid, samples: consistent.length, dim, registeredAt: at, updatedAt: at });
      persist();
      return { ok: true, id, samples: consistent.length, provisional: consistent.length < CALIBRATION_SAMPLES, replaced: false };
    },

    /**
     * WHOSE VOICE IS THIS.
     *
     * Returns a match or UNKNOWN. Deliberately NOT a decision: there is no
     * `accepted` field, because that would be the caller outsourcing a routing
     * judgement to a module whose only job is recognition.
     *
     * SELF is checked FIRST and at its own threshold. If Solomon's own voice is
     * even plausibly present, that reading should win — a human sentence lost to
     * over-caution is repeated; a machine sentence taken as human is acted on.
     */
    identify(embedding) {
      load();
      if (!validEmbedding(embedding)) {
        return { kind: 'UNKNOWN', label: null, id: null, similarity: null, reason: 'no usable voiceprint' };
      }
      const scored = entries
        .filter((e) => e.dim === embedding.length)
        .map((e) => ({ entry: e, similarity: cosine(e.centroid, embedding) }));

      const self = scored.filter((s) => s.entry.kind === 'SELF').sort((a, b) => b.similarity - a.similarity)[0];
      if (self && self.similarity >= SELF_MATCH_THRESHOLD) {
        return { kind: 'SELF', label: self.entry.label, id: self.entry.id, similarity: self.similarity, reason: 'solomon_own_voice' };
      }

      const person = scored.filter((s) => s.entry.kind === 'PERSON').sort((a, b) => b.similarity - a.similarity)[0];
      if (person && person.similarity >= MATCH_THRESHOLD) {
        return { kind: 'PERSON', label: person.entry.label, id: person.entry.id, similarity: person.similarity, reason: 'registered_voice' };
      }

      return {
        kind: 'UNKNOWN', label: null, id: null,
        similarity: person ? person.similarity : (self ? self.similarity : null),
        // UNKNOWN is not a refusal. It says only that nobody registered matches.
        reason: entries.length === 0 ? 'no_voices_registered' : 'no_registered_voice_matched',
      };
    },

    /**
     * Fold a confirmed utterance into a registered voice.
     *
     * Only ever called for a voice already matched, so it strengthens a print
     * rather than drifting it toward whoever spoke last. A registry that learns
     * from unmatched audio slowly becomes a registry of the room.
     */
    reinforce(id, embedding) {
      load();
      const entry = entries.find((e) => e.id === id);
      if (!entry || !validEmbedding(embedding) || embedding.length !== entry.dim) return false;
      for (let i = 0; i < entry.dim; i += 1) entry.centroid[i] += embedding[i];
      entry.samples += 1;
      entry.updatedAt = now();
      persist();
      return true;
    },

    /** Delete one voice. Biometric data the operator cannot remove is a liability. */
    forget(id) {
      load();
      const before = entries.length;
      entries = entries.filter((e) => e.id !== id);
      if (entries.length !== before) { persist(); return true; }
      return false;
    },

    /** Delete everything, including the file. */
    forgetAll() {
      load();
      entries = [];
      try { rmSync(path, { force: true }); } catch { /* ignore */ }
      return true;
    },
  };
}

/**
 * Collect calibration samples for one voice.
 *
 * A pure reducer so the flow is testable without a microphone: the caller feeds
 * embeddings as utterances arrive and this reports when there are enough. It
 * REJECTS a sample that does not resemble the ones already collected — if the
 * second calibration utterance is a different person (or the television), the
 * resulting centroid would match neither, and the operator would be left with a
 * registered voice that never matches anyone and no idea why.
 */
export function createCalibration(opts = {}) {
  const target = opts.samples ?? CALIBRATION_SAMPLES;
  const coherence = opts.coherence ?? 0.45;
  const collected = [];

  return {
    get collected() { return collected.length; },
    get remaining() { return Math.max(0, target - collected.length); },
    get complete() { return collected.length >= target; },
    get samples() { return collected.map((e) => e.slice()); },

    add(embedding) {
      if (!validEmbedding(embedding)) {
        return { accepted: false, reason: 'that utterance produced no usable voiceprint', remaining: Math.max(0, target - collected.length) };
      }
      if (collected.length > 0) {
        if (embedding.length !== collected[0].length) {
          return { accepted: false, reason: 'voiceprint dimension changed mid-calibration', remaining: Math.max(0, target - collected.length) };
        }
        const sum = new Array(collected[0].length).fill(0);
        for (const e of collected) for (let i = 0; i < sum.length; i += 1) sum[i] += e[i];
        const sim = cosine(sum, embedding);
        if (sim < coherence) {
          return {
            accepted: false,
            similarity: sim,
            reason: 'that did not sound like the same voice as the earlier samples',
            remaining: Math.max(0, target - collected.length),
          };
        }
      }
      collected.push(embedding.slice());
      return { accepted: true, remaining: Math.max(0, target - collected.length), complete: collected.length >= target };
    },

    reset() { collected.length = 0; },
  };
}
