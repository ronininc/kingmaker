// VOICE TURN LEDGER — the server's read of desktop/voice-turns.jsonl (one line per spoken turn,
// written by the Electron main process's voice-turn recorder).
//
// This is the REAL record of whether voice works: a turn that completed was heard, transcribed,
// answered and spoken. The self-assessment reads it so a stale or mis-built desktop snapshot can
// never claim "no live voice turn recorded" while the operator has been talking to Solomon all day.
//
// The path comes ONLY from SOLOMON_VOICE_TURNS_PATH (the desktop sets it when it spawns the backend).
// No guessing at a user-data directory: an unset path means "not supplied", never "zero turns".
// Read on demand (the operator asked "what's broken"); nothing here polls.

import { existsSync, readFileSync, statSync } from 'node:fs';

export interface VoiceTurnTally {
  path: string;
  /** decisive turns considered (the most recent `window` completed/failed) */
  total: number;
  completed: number;
  failed: number;
  aborted: number;
  lastCompletedAt: string | null;
  lastOutcome: string | null;
}

export const VOICE_TURN_WINDOW = 50;

export function voiceTurnsPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env.SOLOMON_VOICE_TURNS_PATH ?? '').trim();
  return raw || null;
}

/** Tally the most recent `window` turns from a voice-turns.jsonl body (tolerates a torn last line). */
export function tallyVoiceTurns(text: string, path = '', window = VOICE_TURN_WINDOW): VoiceTurnTally {
  const records: Array<Record<string, unknown>> = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') records.push(r as Record<string, unknown>); } catch { /* torn line */ }
  }
  // The window is over DECISIVE turns (answered or failed). An aborted turn is a wake with no command
  // after it — room noise, not evidence either way — so a burst of them must not push real completed
  // turns out of the window. Aborted turns are still counted, for the record.
  const outcomeOf = (r: Record<string, unknown>) => String(r.outcome ?? '').toLowerCase();
  const aborted = records.filter((r) => outcomeOf(r) === 'aborted').length;
  const decisive = records.filter((r) => ['completed', 'failed', 'stalled'].includes(outcomeOf(r)));
  const recent = window > 0 ? decisive.slice(-window) : decisive;
  const lastOutcome = records.length ? outcomeOf(records[records.length - 1]) || null : null;
  let completed = 0; let failed = 0; let lastCompletedAt: string | null = null;
  for (const r of recent) {
    const outcome = outcomeOf(r);
    if (outcome === 'completed') {
      completed += 1;
      const at = typeof r.startedAt === 'string' ? r.startedAt : (Number.isFinite(Number(r.startedAtMs)) ? new Date(Number(r.startedAtMs)).toISOString() : null);
      if (at) lastCompletedAt = at;
    } else failed += 1;
  }
  return { path, total: recent.length, completed, failed, aborted, lastCompletedAt, lastOutcome };
}

let cache: { path: string; mtimeMs: number; size: number; tally: VoiceTurnTally } | null = null;

/** The tally for the configured ledger, or null when no ledger path is supplied / the file is absent. */
export function readVoiceTurnTally(env: NodeJS.ProcessEnv = process.env, window = VOICE_TURN_WINDOW): VoiceTurnTally | null {
  const path = voiceTurnsPath(env);
  if (!path || !existsSync(path)) return null;
  try {
    const st = statSync(path);
    if (cache && cache.path === path && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.tally;
    const tally = tallyVoiceTurns(readFileSync(path, 'utf8'), path, window);
    cache = { path, mtimeMs: st.mtimeMs, size: st.size, tally };
    return tally;
  } catch {
    return null;
  }
}
