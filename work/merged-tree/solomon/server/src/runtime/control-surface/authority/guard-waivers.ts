// GUARD WAIVERS (WP1). Every route file that reads a client-asserted confirmation flag from the request
// body (body.confirmed, operatorConfirmed, voiceConfirmed, typedFallbackConfirmed) must either be mounted
// under a prefix the local-process mutation guard covers (GUARDED_MUTATION_PREFIXES + EXTRA_GUARDED_PREFIXES,
// mounted AFTER the guard in server/src/index.ts, or behind a prefix-scoped guard mounted immediately before a
// pre-auth mount), or be listed here with a written reason. The static
// inventory in tests/local-process-guard (LPG-02) enforces this list; an unlisted, unguarded reader FAILS it.

export interface GuardWaiver {
  /** Path relative to server/src/routes, e.g. 'merchant-ops.ts'. */
  routerFile: string;
  reason: string;
}

// merchant-ops.ts was waived until review round 4: it is now guarded by a prefix-scoped
// `app.use('/api/merchant-ops', localProcessMutationGuard)` placed immediately before its pre-auth mount in
// server/src/index.ts (LPG-02 recognises a prefix guard mounted before the router).
export const GUARD_WAIVERS: readonly GuardWaiver[] = Object.freeze([]);
