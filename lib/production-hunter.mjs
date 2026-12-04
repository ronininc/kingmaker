// lib/production-hunter.mjs — THE PRODUCTION HUNTER BINDING (Phase 2 PROVE, owner ruling
// 2026-11-05 16:06 MST: "if they aren't proven, prove them").
//
// Before this module the request path's hunter was a SEAM WITH NOTHING BEHIND IT in
// production: lib/request-path.mjs accepted an injected `hunt(task, identity)` and the
// only hunter ever wired was the task-identity proof's instrumented stand-in (counters,
// no bytes). The pull machinery itself was already real and proven — lib/brain-puller.mjs
// pullPortion(), driven by `kingmaker models library portion` and proven live against
// the real private Brain Library repo in commit 5251d1f — but no production code path
// from a DIFFERENT task-identity verdict ever reached it.
//
// This module is that binding. createProductionHunter() returns a hunt function with the
// seam's exact signature; on a DIFFERENT verdict it:
//   1. resolves the brain that will serve the task's role for this machine's profile
//      class from the live catalog (the class's role pick — the same pick the socket
//      dispatches to),
//   2. pulls a bounded PORTION of that brain's first weights part through the real
//      puller — portion pull through the authenticated access layer
//      (lib/brain-library.mjs libraryReleaseAssets → asset API → signed URL → range
//      fetch), the identical code path as the proven item-2 leg,
//   3. reports what actually moved: bytes, SHA-256 of the received bytes, and the
//      puller's own verification state (a lone portion is UNVERIFIED unless the caller
//      supplies a check — the puller states this honestly and so does this binding).
//
// Honest edges, by construction:
//   • A pointer pick (no weights hosted in the library) pulls NOTHING and says so —
//     there is nothing in the repo to pull portions from; the brain is fetched from its
//     source by `models library pull`, which is not the hunter's channel.
//   • A pull failure (including GitHub 429, which the puller surfaces as RATE_LIMITED
//     and never retries) is reported in the hunt envelope, never thrown through the
//     request path: the socket may still serve the task from an installed brain. The
//     envelope's `pulled` flag is the truth either way.
//   • Within one hunter instance a portion already pulled is not pulled again (the
//     hunt-once law at portion granularity): a repeat hunt for the same brain/portion
//     answers from the instance cache with bytesMoved 0. Across processes the corpus
//     is the cache — a SAME verdict never reaches the hunter at all.
//
// createProductionRequestPath() is the production wiring of lib/request-path.mjs: same
// createRequestPath, with this hunter as the default `hunt`. Tests and proofs may still
// inject their own seam; production entry points (the console's `kingmaker task` surface
// in lib/bench-cli.mjs) use this factory, so the default path an operator runs is the
// real puller, never the stand-in.

import { pullPortion } from './brain-puller.mjs';
import { createRequestPath } from './request-path.mjs';

/** How much of the serving brain a fresh hunt pulls: one bounded portion, not a brain. */
export const DEFAULT_PORTION_BYTES = 1_048_576; // 1 MiB

/**
 * Pure: the hunter's target for a task — the catalog model picked for the task's role
 * in the machine's profile class. → { tag, model } | { tag: null, model: null }.
 */
export function hunterTarget(library, { profileClass = 24, role = 'writer' } = {}) {
  const cls = (library?.classes ?? []).find((c) => c.class === profileClass) ?? null;
  const tag = cls?.roles?.[role] ?? cls?.roles?.writer ?? null;
  const model = tag ? (library?.models ?? []).find((m) => m.tag === tag) ?? null : null;
  return { tag, model };
}

/**
 * Build the production hunter.
 *   library:       a parsed library.json (read through the access layer by the caller).
 *   profileClass:  this machine's class (its role picks are the hunt targets).
 *   portionBytes:  the bounded portion size per hunt (default 1 MiB).
 *   pullImpl:      the puller seam (default: the real pullPortion) — injectable for tests.
 *   pullOpts:      passed through to the puller (token / env / fetchImpl for the
 *                  authenticated access layer; in production the token resolves from
 *                  the environment via lib/brain-library.mjs libraryToken()).
 * → async hunt(task, identity) → envelope:
 *   { fired: true, via: 'production-puller', slug, part, start, length, bytesMoved,
 *     sha256, verification, cached }            — a portion really moved (or was cached)
 *   { fired: true, via: 'production-puller', pulled: false, reason } — nothing moved,
 *     and the reason says why (pointer pick, no pick, pull failure with its code).
 */
export function createProductionHunter({ library, profileClass = 24, portionBytes = DEFAULT_PORTION_BYTES, pullImpl = pullPortion, pullOpts = {} } = {}) {
  if (!library || !Array.isArray(library.models)) throw new Error('production-hunter: a parsed library.json is required');
  const cache = new Map(); // `${slug}|${part}|${start}|${length}` → pulled summary

  async function hunt(task, identity) {
    const role = task?.role ?? 'writer';
    const { tag, model } = hunterTarget(library, { profileClass, role });
    const base = { fired: true, via: 'production-puller', role, forFingerprint: identity?.fingerprint ?? null };
    if (!model) return { ...base, pulled: false, reason: `no catalog pick for role "${role}" in class ${profileClass} — nothing to hunt` };
    if (!model.weights?.parts?.length) {
      return { ...base, pulled: false, slug: model.slug, reason: `${tag} is a pointer model (no weights hosted in the Brain Library) — nothing to pull portions from` };
    }
    const part = model.weights.parts[0];
    const length = Math.min(portionBytes, part.size);
    const key = `${model.slug}|${part.name}|0|${length}`;
    const hit = cache.get(key);
    if (hit) return { ...base, ...hit, cached: true, bytesMoved: 0 };
    try {
      const r = await pullImpl(model, { part: 0, start: 0, length }, pullOpts);
      const summary = {
        pulled: true, slug: r.slug, part: r.part, start: r.start, length: r.length,
        bytesMoved: r.bytesMoved, sha256: r.sha256, verification: r.verification, cached: false,
      };
      cache.set(key, summary);
      return { ...base, ...summary };
    } catch (e) {
      // A 429 is a hard stop for the GitHub lane (the puller never retries it); every
      // pull failure lands here as data, with its code, and dispatch proceeds.
      return { ...base, pulled: false, slug: model.slug, reason: `portion pull failed: ${String(e?.message ?? e).slice(0, 200)}`, code: e?.code ?? null };
    }
  }

  return hunt;
}

/**
 * The production request path: createRequestPath with the production hunter wired as
 * the default seam. An explicitly passed `hunt` still wins (tests, proofs); passing
 * `hunt: null` explicitly keeps the no-hunter posture, honestly reported by the path.
 */
export function createProductionRequestPath({ socket, corpus = null, hunt, library, profileClass = 24, portionBytes, pullOpts = {}, sessionId } = {}) {
  const theHunt = hunt === undefined
    ? createProductionHunter({ library, profileClass, portionBytes, pullOpts })
    : hunt;
  return createRequestPath({ socket, corpus, hunt: theHunt, sessionId });
}
