// ASSISTANT IDENTITY — what it is called, and nothing else.
//
// The operator's rule: changing the wake word changes how the machine is
// ADDRESSED, everywhere, and changes nothing about what it does. If Yordi renames
// the wake word to "Mia", it thinks of itself as Mia while it works — same
// governance, same capabilities, same routing, same refusals.
//
// ── THE SEPARATION THAT MAKES THIS SAFE ──────────────────────────────────────
//
// A name and an identity are different things, and conflating them would be a
// real hole. The DISPLAY NAME is what the operator chose. The MACHINE KEY is
// "solomon" permanently — it is what audit records, governance decisions,
// capability ids and stored sessions are keyed on.
//
// If renaming moved the machine key, an operator could rename their way out of
// their own audit history: the trail before the rename would belong to a
// different machine. So the key never moves. You can call it anything; it still
// answers for everything it did.
//
// ── ENFORCED, NOT JUST INTENDED ──────────────────────────────────────────────
//
// This module exposes ONLY naming. There is deliberately no flag here that any
// behavioural code could branch on — no persona, no mode, no style. The only way
// to keep "the name never changes behaviour" true is to make it impossible to
// express, and a test asserts that a governed decision is byte-identical under
// two different names.
//
// ── AND THE WAKE WORD ACTUALLY CHANGES ───────────────────────────────────────
//
// resolveWakeSentinelConfig used to append the built-in aliases unconditionally,
// so setting a new wake phrase left it still answering to "solomon". That is not
// a rename, it is an additional name. Aliases are now DERIVED from whatever the
// operator chose.
//
// ── AND A CRM CAN LEND A NAME FOR A WHILE ────────────────────────────────────
//
// While docked into a CRM he answers to that CRM's assistant ("Mia"), as a lease
// (identity-lease.ts). The lease is a layer above the operator's own wake word,
// never a write to it: resolveAssistantIdentity() reads the active adoption first
// and the operator's own phrase underneath, so when the lease ends the own name is
// simply what is left. Same separation as above: the lease is a name only.

import { readFileSync } from 'node:fs';
import { currentAdoption } from './identity-lease.js';

/** Never changes. Audit, governance and storage are keyed on this. */
export const MACHINE_KEY = 'solomon';

/** What it is called when nobody has chosen otherwise. */
export const DEFAULT_NAME = 'Solomon';

const ADDRESS_PREFIXES = ['hey', 'ok', 'okay', 'yo', 'hi', 'hello'];

export interface AssistantIdentity {
  /** The name to use in every user-facing string. */
  name: string;
  /** The full wake phrase, e.g. "Hey Mia". */
  wakePhrase: string;
  /** Everything the wake detector should answer to, lowercased. */
  aliases: string[];
  /**
   * Stable forever. NOT the display name — this is what the machine is
   * accountable as, so a rename cannot orphan an audit trail.
   */
  machineKey: string;
  /** TRUE when the operator has renamed it. */
  renamed: boolean;
}

/**
 * Pull the bare name out of a wake phrase: "hey mia" -> "Mia". The prefix is
 * how you address someone, not part of their name.
 */
export function nameFromWakePhrase(phrase: string): string {
  const words = String(phrase ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  while (words.length > 1 && ADDRESS_PREFIXES.includes(words[0]!)) words.shift();
  const bare = words.join(' ').trim();
  if (!bare) return DEFAULT_NAME;
  return bare.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Every way the operator might address it, derived from the name they chose.
 * Deliberately does NOT retain the previous name: renaming to "Mia" and still
 * answering to "Solomon" is not a rename.
 */
export function aliasesFor(name: string): string[] {
  const bare = String(name ?? '').trim().toLowerCase();
  if (!bare) return [];
  return Array.from(new Set([bare, ...ADDRESS_PREFIXES.map((p) => `${p} ${bare}`)]));
}

/**
 * The operator's OWN wake phrase — the setting a lease never touches. The desktop
 * keeps it in its userData wake-word.txt and hands the backend that path
 * (SOLOMON_WAKE_WORD_PATH), read fresh so a change in Voice settings is seen at
 * once; SOLOMON_WAKE_PHRASE is the static fallback for a headless server.
 */
export function ownWakePhrase(env: NodeJS.ProcessEnv = process.env): string {
  const file = String(env.SOLOMON_WAKE_WORD_PATH ?? '').trim();
  if (file) {
    try { const phrase = readFileSync(file, 'utf8').trim().replace(/\s+/g, ' '); if (phrase) return phrase; } catch { /* not set yet */ }
  }
  return String(env.SOLOMON_WAKE_PHRASE ?? '').trim() || `Hey ${DEFAULT_NAME}`;
}

function identityFor(name: string, wakePhrase: string): AssistantIdentity {
  return {
    name,
    wakePhrase,
    aliases: aliasesFor(name),
    machineKey: MACHINE_KEY,
    renamed: name.toLowerCase() !== DEFAULT_NAME.toLowerCase(),
  };
}

/** Who it is by the operator's own choice, ignoring any lease. */
export function resolveOwnIdentity(env: NodeJS.ProcessEnv = process.env): AssistantIdentity {
  const phrase = ownWakePhrase(env);
  return identityFor(nameFromWakePhrase(phrase), phrase);
}

/**
 * Resolve who it currently is. Reads the wake phrase, because the wake word IS
 * the name — there is no second setting to keep in sync, and therefore no way
 * for the two to disagree. A CRM's lease, while active, is the name; the
 * operator's own phrase is what remains when it ends.
 */
export function resolveAssistantIdentity(env: NodeJS.ProcessEnv = process.env): AssistantIdentity {
  const adopted = currentAdoption();
  // The CRM's name as it gave it ("Mia", "McKenzie"), not re-cased.
  if (adopted) return identityFor(adopted.name, adopted.name);
  return resolveOwnIdentity(env);
}

/**
 * Substitute the current name into a template. Templates use {name} so a string
 * cannot accidentally hardcode "Solomon" and survive a rename — a literal in a
 * template is a bug this makes visible.
 */
export function addressed(template: string, identity: AssistantIdentity = resolveAssistantIdentity()): string {
  return String(template ?? '').replace(/\{name\}/g, identity.name);
}
