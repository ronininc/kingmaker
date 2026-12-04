// SESSION-LOAD TRACKER — the live counter that feeds the SESSION_LOAD channel of the
// advisory intent-fusion spine (intent-fusion.ts). It answers, per working session:
// how many turns in the recent window, how many were high-stakes, and how long the
// operator has been going without a break.
//
// IN-MEMORY ONLY, on purpose. Load is a property of the CURRENT working session — a
// process restart legitimately means "fresh start, no accumulated load", so there is
// nothing to persist. Keyed per (tenant+session). Every function is guarded so it can
// NEVER throw into the turn that calls it, and a clock is injectable so it is
// deterministically testable.
//
// TWO CLOCKS, ONE STATE. Turn/high-stakes COUNTS are windowed to the last 30 minutes
// (recent density). The CONTINUOUS-STRETCH clock is tracked SEPARATELY and is NOT
// window-pruned — a 90-minute unbroken stretch must remain visible to the break-reminder,
// which the 30-minute count window would otherwise erase. A gap longer than BREAK_GAP_MS
// counts as a real break and restarts the stretch.

import type { SessionLoad } from './intent-fusion.js';

export interface RecordTurnInput {
  /** Stable per-session key, e.g. `${tenantId}␟${sessionId}`. */
  key: string;
  /** Whether this turn was a high-stakes/confirmation-required decision. */
  highStakes: boolean;
  /** Injected clock for tests; defaults to now. */
  now?: number;
}

interface TurnMark { ts: number; highStakes: boolean }
interface SessionState { marks: TurnMark[]; stretchStartTs: number; lastTs: number }

const WINDOW_MS = 30 * 60_000;   // rolling window for turnsInWindow / highStakesInWindow
const BREAK_GAP_MS = 8 * 60_000; // a gap longer than this ends the continuous stretch
const MAX_MARKS = 200;           // per-session backstop against unbounded growth
// GLOBAL backstops against unbounded KEY growth. /conversation/turn accepts a caller-provided conversation
// id, so the number of distinct (tenant+session) keys is attacker-influenced and otherwise grows for the
// process lifetime. IDLE_TTL_MS stays >= WINDOW_MS so eviction never changes a still-active session's result
// (an idle-past-window session already computes to zeros); MAX_SESSIONS is a hard LRU ceiling on keys.
const IDLE_TTL_MS = 2 * 60 * 60_000; // evict sessions idle longer than this (TTL backstop)
const MAX_SESSIONS = 5_000;          // evict least-recently-updated beyond this (LRU backstop)

const sessions = new Map<string, SessionState>();

function pruneMarks(marks: TurnMark[], now: number): TurnMark[] {
  return marks.filter((m) => now - m.ts <= WINDOW_MS).slice(-MAX_MARKS);
}

// Evict idle (TTL) and overflow (LRU) sessions. `sessions` is kept in least-recently-updated ->
// most-recently-updated order (recordTurn re-inserts each touched key at the tail), so the stalest entries
// sit at the head: the TTL sweep walks from the head and stops at the first live entry; the LRU loop only
// runs when over the cap.
function evictStaleAndOverflow(now: number): void {
  for (const [key, state] of sessions) {
    if (now - state.lastTs > IDLE_TTL_MS) sessions.delete(key);
    else break; // head is live => everything behind it is at least as fresh
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
}

/** Record one completed turn against a session. Never throws. */
export function recordTurn(input: RecordTurnInput): void {
  try {
    const now = typeof input.now === 'number' ? input.now : Date.now();
    const key = String(input.key || '').trim();
    if (!key) return;
    const highStakes = !!input.highStakes;
    const existing = sessions.get(key);
    if (!existing) {
      // Fresh insert lands at the tail (most-recently-updated) by Map ordering.
      sessions.set(key, { marks: [{ ts: now, highStakes }], stretchStartTs: now, lastTs: now });
    } else {
      // A long idle gap since the previous turn is a real break — restart the stretch clock.
      if (now - existing.lastTs > BREAK_GAP_MS) existing.stretchStartTs = now;
      existing.lastTs = now;
      existing.marks.push({ ts: now, highStakes });
      existing.marks = pruneMarks(existing.marks, now);
      // Re-insert at the tail so Map iteration order tracks recency for the LRU backstop.
      sessions.delete(key);
      sessions.set(key, existing);
    }
    evictStaleAndOverflow(now);
  } catch { /* a load-counter failure must never break the turn */ }
}

/** Compute the current SessionLoad for a key. Returns zeros for an unknown session. */
export function computeSessionLoad(key: string, now: number = Date.now()): SessionLoad {
  const windowMinutes = WINDOW_MS / 60_000;
  const state = sessions.get(String(key || '').trim());
  if (!state) return { turnsInWindow: 0, windowMinutes, highStakesInWindow: 0, continuousMinutes: 0 };
  const inWindow = state.marks.filter((m) => now - m.ts <= WINDOW_MS);
  // If the operator has been idle longer than a break, the continuous stretch has ended.
  const continuousMinutes = now - state.lastTs > BREAK_GAP_MS
    ? 0
    : Math.max(0, (now - state.stretchStartTs) / 60_000);
  return {
    turnsInWindow: inWindow.length,
    windowMinutes,
    highStakesInWindow: inWindow.filter((m) => m.highStakes).length,
    continuousMinutes,
  };
}

/** Test hook: clear all tracked sessions. */
export function __resetSessionLoad(): void { sessions.clear(); }
