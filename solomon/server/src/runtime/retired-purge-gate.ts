// RETIRED-PURGE GATE — the one irreversible act in the knowledge base, and the
// only one I will not take on your word alone.
//
// Everything else here is reversible. A retired document is moved, not deleted; a
// wrong reading is corrected by saying so; a bad build is rebuilt. Emptying the
// retired folder is the single operation with no path back, and it is therefore
// the single operation gated on a deliberate physical act rather than a spoken
// one.
//
// ── WHY VOICE MUST NOT REACH THIS ────────────────────────────────────────────
//
// Voice runs the whole of the rest of Solomon, by design. It must not run this,
// for three reasons that all point the same way:
//
//   AMBIENT      the microphone is open in a room with other people in it, and
//                "yeah delete all that" is a sentence humans say to each other.
//   RECOGNITION  STT is good, not perfect. A misheard destructive command has no
//                undo, so the cost of its rare error is unbounded.
//   SPOOFABLE    a voice is playable from a speaker. Every other command being
//                spoofable costs a wrong action that can be reversed; this one
//                costs a library.
//
// The clap gate already established the principle: a physical gesture is what
// opens recording, because a spoken wake word could be triggered by the room.
// Same reasoning, sharper stakes.
//
// ── WHAT THIS ACTUALLY PROVES, AND WHAT IT DOES NOT ──────────────────────────
//
// A server cannot verify that a human touched a mouse. Claiming otherwise would
// be exactly the kind of unearned assurance this codebase keeps finding in
// itself. What is genuinely verified here is:
//
//   1. the request declares the SETTINGS_UI origin, and voice or scheduled
//      origins are refused outright rather than scored down;
//   2. a challenge phrase issued FRESH, seconds earlier, was typed back exactly —
//      which ambient speech cannot produce and a replayed recording cannot know;
//   3. the retired folder still contains exactly what the operator was shown when
//      they were asked.
//
// The remaining link — that the settings surface is not reachable from the voice
// path — is the DESKTOP's obligation and is stated here so it cannot be assumed:
// nothing in this module can enforce it, and a caller that wires voice into the
// settings origin defeats the gate entirely.
//
// ── AND THE MANIFEST IS BOUND ────────────────────────────────────────────────
//
// The challenge carries a hash of exactly which files were listed. If the folder
// changed between the operator being shown three files and confirming — a
// maintenance pass ran, another window retired forty more — the token is void and
// they are asked again with the new list.
//
// Consent given to a list is consent to THAT list. Carrying it forward to a
// larger one is how a confirmation dialog becomes a rubber stamp.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { retiredDir } from './monthly-maintenance.js';

/** Where a purge request came from. Only one of these may proceed. */
export type PurgeOrigin = 'SETTINGS_UI' | 'VOICE' | 'SCHEDULED' | 'API';

/** Short. Long enough to be deliberate, short enough to be typed without irritation. */
export const CHALLENGE_TTL_MS = 120_000;

export interface RetiredFile {
  name: string;
  sizeBytes: number;
  retiredAt: string;
}

export interface PurgeChallenge {
  challengeId: string;
  /** Typed back verbatim. Fresh each time, so it cannot be muscle memory. */
  phrase: string;
  files: RetiredFile[];
  manifestHash: string;
  issuedAt: string;
  expiresAt: string;
  /** Shown next to the confirm control. */
  warning: string;
}

export interface PurgeResult {
  purged: boolean;
  deleted: number;
  reason: string;
  /** Set when a fresh challenge is needed — expired, or the folder changed. */
  reissue?: PurgeChallenge;
}

/** What is currently in the bin. */
export function listRetired(env: NodeJS.ProcessEnv = process.env): RetiredFile[] {
  const dir = retiredDir(env);
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .map((name) => {
        try {
          const stat = statSync(join(dir, name));
          return { name, sizeBytes: stat.size, retiredAt: stat.mtime.toISOString() };
        } catch {
          return null;
        }
      })
      .filter((f): f is RetiredFile => f !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Binds a consent to the exact set of files it was given for. */
export function manifestHash(files: RetiredFile[]): string {
  const canonical = files.map((f) => `${f.name}:${f.sizeBytes}`).sort().join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * The phrase the operator types back.
 *
 * Random rather than fixed. A constant phrase becomes something the hands learn
 * to type without the mind arriving, which is the failure mode of every "type
 * DELETE to confirm" dialog ever shipped. Two short words are enough to force
 * reading it.
 */
function freshPhrase(): string {
  const words = ['ember', 'harbour', 'anvil', 'lantern', 'cobalt', 'thistle', 'meridian', 'quarry', 'sable', 'tundra', 'vellum', 'wick'];
  const pick = () => words[randomBytes(1)[0]! % words.length]!;
  let a = pick();
  let b = pick();
  // Two DIFFERENT words: "ember ember" reads as a stutter and gets mistyped,
  // which turns a safety gate into an annoyance and teaches people to resent it.
  while (b === a) b = pick();
  return `${a} ${b}`;
}

const pending = new Map<string, PurgeChallenge>();

/**
 * Ask for confirmation. Returns what will be destroyed and the phrase to type.
 *
 * Issued regardless of origin — SHOWING the operator what is in the bin is a read
 * and is safe from anywhere. Only the confirmation is gated, which is the right
 * place for the gate: voice may perfectly well ask "what is in the retired
 * folder", and should get an answer.
 */
export function requestPurge(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): PurgeChallenge {
  const files = listRetired(env);
  const challenge: PurgeChallenge = {
    challengeId: randomBytes(9).toString('hex'),
    phrase: freshPhrase(),
    files,
    manifestHash: manifestHash(files),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CHALLENGE_TTL_MS).toISOString(),
    warning: files.length === 0
      ? 'The retired folder is already empty.'
      : `This deletes ${files.length} file(s) permanently. Until you do, they can be moved back — after this they are gone.`,
  };
  pending.set(challenge.challengeId, challenge);
  // Expired challenges are dropped as they are noticed rather than on a timer.
  for (const [id, c] of pending) {
    if (Date.parse(c.expiresAt) < now) pending.delete(id);
  }
  return challenge;
}

export interface ConfirmInput {
  challengeId: string;
  /** Exactly as issued. Compared verbatim after trimming. */
  typedPhrase: string;
  origin: PurgeOrigin;
  env?: NodeJS.ProcessEnv;
  now?: number;
}

/**
 * Confirm and delete.
 *
 * Every refusal path returns a REASON the operator can act on, because a gate
 * that says only "denied" is one people work around rather than with.
 */
export function confirmPurge(input: ConfirmInput): PurgeResult {
  const env = input.env ?? process.env;
  const now = input.now ?? Date.now();

  // ORIGIN FIRST, and refused outright rather than weighed. A destructive act
  // arriving from the voice path is not a low-confidence request to be scored —
  // it is a request from a channel that is not permitted to make it.
  if (input.origin !== 'SETTINGS_UI') {
    return {
      purged: false,
      deleted: 0,
      reason: input.origin === 'VOICE'
        ? 'I will not empty the retired folder from a voice command. It is the one thing here with no undo, so it needs you to do it by hand in Settings.'
        : `Emptying the retired folder can only be confirmed from Settings, not from ${input.origin.toLowerCase()}.`,
    };
  }

  const challenge = pending.get(String(input.challengeId ?? ''));
  if (!challenge) {
    return { purged: false, deleted: 0, reason: 'That confirmation is not one I issued, or it has already been used.', reissue: requestPurge(env, now) };
  }

  // SINGLE USE, consumed on the first attempt whatever the outcome. A challenge
  // that survives a failed attempt is one that can be guessed at.
  pending.delete(challenge.challengeId);

  if (Date.parse(challenge.expiresAt) < now) {
    return { purged: false, deleted: 0, reason: 'That confirmation expired. Here is a fresh one.', reissue: requestPurge(env, now) };
  }

  if (String(input.typedPhrase ?? '').trim().toLowerCase() !== challenge.phrase.toLowerCase()) {
    return { purged: false, deleted: 0, reason: 'That phrase does not match. Nothing was deleted.', reissue: requestPurge(env, now) };
  }

  // THE FOLDER MUST STILL BE WHAT THEY WERE SHOWN. Consent to three files is not
  // consent to forty that arrived while the dialog was open.
  const current = listRetired(env);
  if (manifestHash(current) !== challenge.manifestHash) {
    return {
      purged: false,
      deleted: 0,
      reason: 'The retired folder changed since I showed it to you, so I have stopped. Here is what is in it now.',
      reissue: requestPurge(env, now),
    };
  }

  if (current.length === 0) {
    return { purged: false, deleted: 0, reason: 'The retired folder is already empty.' };
  }

  const dir = retiredDir(env);
  let deleted = 0;
  const failures: string[] = [];
  for (const file of current) {
    try {
      rmSync(join(dir, file.name), { recursive: true, force: true });
      deleted += 1;
    } catch (error) {
      failures.push(`${file.name} (${error instanceof Error ? error.message : 'unknown error'})`);
    }
  }

  return {
    purged: deleted > 0,
    deleted,
    reason: failures.length === 0
      ? `Deleted ${deleted} retired file(s) permanently.`
      : `Deleted ${deleted}; could not remove ${failures.length}: ${failures.join(', ')}.`,
  };
}

/** Test seam. */
export function resetPurgeChallenges(): void { pending.clear(); }
