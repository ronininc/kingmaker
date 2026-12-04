// SESSION STORE — an interview survives the process, because the screen shows it.
//
// This was deliberately NOT built until now, and the reason it was withheld is
// the reason it is safe to build today.
//
// The objection to persistence was never that the work is not worth keeping. It
// was that Solomon would resume HOLDING BELIEFS THE OPERATOR COULD NOT SEE — a
// half-applied correction, an answer attached to a goal that had since moved —
// and that they would find out in the finished artifact. That is the same defect
// this runtime keeps turning up in itself: an approval recorded against an
// operator who never gave one, an ownership flag re-derived from text that had
// been sanitised. State nobody can look at.
//
// The evidence console removes the objection rather than mitigating it. A restored
// session is not resumed silently; it is put on screen as panes, with every value,
// its source, and every correction that moved the goal. There is no hidden state
// to resume into, because the state IS the display. That is what makes
// auto-restore the right call here and the wrong call in a system without the
// surface.
//
// ── AGE IS SHOWN, NOT ENFORCED ───────────────────────────────────────────────
//
// No expiry cutoff. A cutoff is an arbitrary number deciding on the operator's
// behalf that work is stale, and it gets it wrong in both directions — discarding
// a build resumed after a weekend, keeping one abandoned an hour ago.
//
// What is recorded instead is WHEN each part was established, so the pane can say
// "you told me this on Tuesday" and "I looked this up three weeks ago". An
// operator who can see the age of a value makes a better judgement about it than
// any threshold could, and the point of this surface is to let them.
//
// ── A FILE, NOT THE GOVERNED LEDGER ──────────────────────────────────────────
//
// Same judgement as the surfacing state. This is work-in-progress, not audit
// data; the Merkle cost per mutation buys nothing here. What Solomon eventually
// BUILDS goes through the governed path exactly as before.

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { ElicitationSession } from './elicitation-session.js';

export interface PersistedSession extends ElicitationSession {
  /** When this session was started, for the age shown on the pane. */
  startedAt: string;
  /** Last time anything moved. */
  touchedAt: string;
  /** When the research in `researched` was fetched. */
  researchedAt?: string;
}

// HOME is unset on Windows (USERPROFILE is); os.homedir() resolves the real per-user profile on every OS
// (and equals $HOME on macOS/Linux). The old fallback to /tmp put this under C:\tmp\.solomon on
// Windows — a machine-wide folder any account on the PC can read.
function storePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_SESSION_STORE
    ?? join(env.HOME || homedir(), '.solomon', 'elicitation-sessions.json');
}

let cache: Map<string, PersistedSession> | null = null;

/**
 * Load every held session.
 *
 * A corrupt file yields NO sessions rather than a partial one. Half a restored
 * interview is the worst of both outcomes: it looks resumable, and it is wrong in
 * ways the operator cannot see from the parts that survived.
 */
export function loadSessions(env: NodeJS.ProcessEnv = process.env): Map<string, PersistedSession> {
  if (cache) return cache;
  const path = storePath(env);
  if (!existsSync(path)) { cache = new Map(); return cache; }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as PersistedSession[];
    cache = new Map(
      (raw ?? [])
        // A session without a checklist cannot render a single card, so it cannot
        // be reviewed — which is the whole precondition for restoring it.
        .filter((s) => s?.sessionId && s?.checklist?.slots)
        .map((s) => [s.sessionId, normalise(s)]),
    );
  } catch {
    cache = new Map();
  }
  return cache;
}

/** Fill in anything an older stored shape is missing. */
function normalise(session: PersistedSession): PersistedSession {
  return {
    ...session,
    answers: session.answers ?? {},
    connected: session.connected ?? {},
    researched: session.researched ?? {},
    corrections: session.corrections ?? [],
    edits: session.edits ?? [],
    startedAt: session.startedAt ?? new Date().toISOString(),
    touchedAt: session.touchedAt ?? session.startedAt ?? new Date().toISOString(),
  };
}

export function saveSession(session: ElicitationSession, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()): void {
  const sessions = loadSessions(env);
  const existing = sessions.get(session.sessionId);
  const at = now().toISOString();
  sessions.set(session.sessionId, {
    ...session,
    startedAt: existing?.startedAt ?? at,
    touchedAt: at,
    researchedAt: existing?.researchedAt ?? at,
  });
  flush(env);
}

/** Research was refetched — record when, so its age is reported honestly. */
export function markResearched(sessionId: string, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()): void {
  const sessions = loadSessions(env);
  const session = sessions.get(sessionId);
  if (!session) return;
  session.researchedAt = now().toISOString();
  flush(env);
}

export function getSession(sessionId: string, env: NodeJS.ProcessEnv = process.env): PersistedSession | null {
  return loadSessions(env).get(sessionId) ?? null;
}

/**
 * The operator ended it, or threw it away after seeing it on screen.
 *
 * Discarding has to be as easy as resuming. A restored session the operator does
 * not want, which they cannot get rid of in one move, is worse than no
 * persistence — it makes the surface something to fight.
 */
export function discardSession(sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const sessions = loadSessions(env);
  const had = sessions.delete(sessionId);
  if (had) flush(env);
  return had;
}

/** Most recently touched first — what the console offers to pick back up. */
export function recentSessions(env: NodeJS.ProcessEnv = process.env, limit = 5): PersistedSession[] {
  return [...loadSessions(env).values()]
    .sort((a, b) => Date.parse(b.touchedAt) - Date.parse(a.touchedAt))
    .slice(0, Math.max(1, limit));
}

function flush(env: NodeJS.ProcessEnv): void {
  if (!cache) return;
  const path = storePath(env);
  try {
    mkdirSync(dirname(path), { recursive: true });
    // [4.3] Atomic: a crash or power loss mid-write used to leave a truncated file, and loadSessions
    // (deliberately) restores NOTHING from a corrupt file — every held session died with one bad write,
    // the restart-amnesia shape 0.4.2 showed. Write the tmp file, then rename over: the store on disk is
    // always the last complete one.
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify([...cache.values()]), 'utf8');
    renameSync(tmp, path);
  } catch { /* a failure to persist must never break the turn that produced it */ }
}

/** Test seam. */
export function resetSessionCache(): void { cache = null; }
