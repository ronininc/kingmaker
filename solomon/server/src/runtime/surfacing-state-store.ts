// SURFACING STATE, PERSISTED — so I do not repeat myself after a restart.
//
// SurfacingState lived in memory. Restart the app and it forgot every subject it
// had already raised, so the operator heard the same remark again — and being told
// something twice is the fastest way to stop listening to an assistant. The
// suppression window is only a real promise if it survives the process.
//
// ── A FILE, NOT THE GOVERNED LEDGER ──────────────────────────────────────────
//
// This is not audit data. It is "have I already said this" and "did the operator
// tell me to be quiet". Writing it through withGovernedMutation would cost a
// Merkle-root update per remark — measured at 46ms — to protect something whose
// worst-case tampering outcome is Solomon repeating a sentence.
//
// The audit trail records what Solomon SAID. This records what it should not say
// again, and those are different problems.

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createSurfacingState, RATE_WINDOW_MS, REPEAT_SUPPRESSION_MS, type SurfacingState } from '../intelligence/proactive-surfacing.js';

// Per-user: os.homedir() is the real profile on Windows too (HOME is unset there; the old '/tmp' fallback
// meant a machine-wide C:\tmp\.solomon).
function statePath(): string {
  return process.env.SOLOMON_SURFACING_STATE
    ?? join(process.env.HOME || homedir(), '.solomon', 'surfacing-state.json');
}

interface Persisted {
  said: Array<[string, number]>;
  recent: number[];
  muted: boolean;
}

let cached: SurfacingState | null = null;

/** Load once, then keep in memory — every observation reads this. */
export function loadSurfacingState(now: number = Date.now()): SurfacingState {
  if (cached) return cached;
  const path = statePath();
  if (!existsSync(path)) { cached = createSurfacingState(); return cached; }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Persisted;
    cached = {
      // EXPIRED ENTRIES ARE DROPPED ON LOAD. A suppression that outlived its
      // window is not a suppression; carrying it forward would silence a remark
      // that has become worth making again.
      said: new Map((raw.said ?? []).filter(([, at]) => now - at < REPEAT_SUPPRESSION_MS)),
      recent: (raw.recent ?? []).filter((at) => now - at < RATE_WINDOW_MS),
      muted: raw.muted === true,
    };
  } catch {
    // A corrupt file must not silence Solomon permanently, and must not be
    // treated as "muted: true" by accident.
    cached = createSurfacingState();
  }
  return cached;
}

export function saveSurfacingState(state: SurfacingState): void {
  const path = statePath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const payload: Persisted = { said: [...state.said.entries()], recent: state.recent, muted: state.muted };
    // [4.3] Atomic (tmp + rename), like session-store: a truncated write must not silently reset the state.
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    renameSync(tmp, path);
  } catch { /* a failure to remember must never break the turn that produced it */ }
}

/** Test seam. */
export function resetSurfacingStateCache(): void { cached = null; }
