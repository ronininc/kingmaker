#!/usr/bin/env tsx
// SESSION-LOAD-EVICTION — /conversation/turn accepts a caller-provided conversation id, so the sessions map
// grew one PERMANENT entry per distinct (tenant+session) key for the process lifetime. Prove the global LRU
// backstop bounds it. FAILS on the old code: without eviction k0 stays resident, so
// computeSessionLoad('k0').turnsInWindow is 1, not 0. (TTL is deliberately NOT observable via
// computeSessionLoad — an idle-past-window session already computes to zeros — so LRU is the assertable one.)
import assert from 'node:assert/strict';
import { recordTurn, computeSessionLoad, __resetSessionLoad } from '../../server/src/runtime/perception/session-load-tracker.js';

const MAX_SESSIONS = 5_000; // must match the source const
__resetSessionLoad();
const now = 1_000_000;
// Insert MAX_SESSIONS + 1 distinct keys, all at the SAME fresh clock (no TTL eviction) → LRU drops oldest (k0).
for (let i = 0; i <= MAX_SESSIONS; i += 1) recordTurn({ key: `k${i}`, highStakes: false, now });

assert.equal(computeSessionLoad('k0', now).turnsInWindow, 0, 'SLE-01 the oldest key is LRU-evicted once the map exceeds MAX_SESSIONS');
assert.equal(computeSessionLoad(`k${MAX_SESSIONS}`, now).turnsInWindow, 1, 'SLE-02 a recent key is retained with its load intact');
console.log('PASS SLE-01/02 session-key map bounded by the global LRU backstop');
console.log('=== SESSION-LOAD-EVICTION: PASS ===');
