// IDENTITY LEASE — a borrowed name, on a timer (README Amendment IV).
//
// Solomon docks into the operator's CRMs as their assistant's brain. Each CRM names its own assistant (Orosolu
// CRM's is "Mia"), and while he is docked he answers to that name: the CRM's dock client on this Mac POSTs
// /api/identity/wake-word with a lease and renews it every few minutes while it stays docked. This module is
// that adoption. Any CRM can lend a name; nothing here knows about a particular one.
//
// ── A LAYER, NEVER AN OVERWRITE ──────────────────────────────────────────────
// The operator's own wake word (assistant-identity.ownWakePhrase: the desktop's wake-word.txt) is never written
// here. An adoption sits above it with an expiry. When it ends — DELETE, the lease running out because the Mac
// died mid-dock, or the spotter refusing the name — the operator's own name is simply what is left.
//
// ── A NAME, NEVER AN AUTHORITY ───────────────────────────────────────────────
// Amendment IV: the wake word is identity, not function. Nothing here is read by governance, routing,
// permissions or the operator-voice gate. A lease carries a name, who lent it and when it ends: no role, no
// scope, no capability. Adopting "Mia" changes what he is called and nothing he may do.
//
// ── REFUSE, DON'T KEEP THE OLD ONE ───────────────────────────────────────────
// A name the wake model cannot hear is refused before it is adopted, by the same keyword compiler the desktop
// writes the spotter's keyword file with (desktop/wake-keywords.mjs), over the model's own sentencepiece scores
// when the desktop handed us the model dir. If the desktop's spotter still cannot load it, the desktop reports
// that; the lease ends and the name stays refused for this run, so the next renewal gets the same clear error
// instead of a silent adopt-and-revert loop.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWakeKeywordLines, parseSentencepiecePieces, parseTokenMap, parseVocab } from '../../../desktop/wake-keywords.mjs';

export const WAKE_NAME_MAX = 40;
export const DEFAULT_LEASE_S = 900;
export const MIN_LEASE_S = 1;
/** A dead Mac reverts within an hour at worst, whatever a client asks for. */
export const MAX_LEASE_S = 3600;

const SUMMON_WORDS = new Set(['hey', 'hi', 'ok', 'okay', 'yo', 'hello']);

export interface Adoption {
  /** The name as the CRM gave it ("Mia"). Display and self-reference use this. */
  name: string;
  /** Who lent it, from the FIRST adopt ("docked into Orosolu CRM as its assistant"). Renewals keep it. */
  source: string;
  user: string;
  leaseS: number;
  adoptedAt: number;
  renewedAt: number;
  expiresAt: number;
}

export type SpotterState = 'compiled' | 'loaded' | 'failed';

/** What the desktop's wake spotter did with the active name. */
export interface SpotterReport {
  name: string;
  state: SpotterState;
  reason: string | null;
  controls: string[];
  omitted: string[];
  at: number;
}

export type LeaseEndReason = 'released' | 'lease_expired' | 'spotter_refused' | 'replaced';

export interface LeaseEnd { name: string; source: string; reason: LeaseEndReason; at: number }

export class IdentityLeaseError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

// ── name validation ─────────────────────────────────────────────────────────

/**
 * A speakable name: letters, with spaces, apostrophes, hyphens or periods between them, 1–40 characters. A
 * leading summon word is how you address someone, not part of their name ("Hey Mia" → "Mia"). The wake model
 * hears English letters, so a name whose letters have no A–Z base (after folding accents) is refused here with
 * the reason, rather than compiled to a keyword that is not the name.
 */
export function validateWakeName(raw: unknown): { ok: true; name: string } | { ok: false; code: string; detail: string } {
  if (typeof raw !== 'string') return { ok: false, code: 'wake_word_required', detail: 'wake_word must be a string: the name he should answer to' };
  let words = raw.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && SUMMON_WORDS.has(words[0]!.toLowerCase().replace(/[^a-z]/g, ''))) words = words.slice(1);
  const name = words.join(' ');
  if (name.length < 1 || name.length > WAKE_NAME_MAX) {
    return { ok: false, code: 'wake_word_length', detail: `a wake word is 1–${WAKE_NAME_MAX} characters; got ${name.length}` };
  }
  if (!/^\p{L}[\p{L}\p{M}]*(?:(?:\. |[' .-])\p{L}[\p{L}\p{M}]*)*\.?$/u.test(name)) {
    return { ok: false, code: 'wake_word_not_speakable', detail: `"${name}" is not a speakable name: letters, with single spaces, apostrophes or hyphens between them` };
  }
  if (/[^A-Za-z' .-]/.test(name.normalize('NFD').replace(/\p{M}+/gu, ''))) {
    return { ok: false, code: 'wake_word_untokenizable', detail: `the wake model hears the letters A–Z; "${name}" has letters it cannot represent` };
  }
  if (words.every((w) => SUMMON_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')))) {
    return { ok: false, code: 'wake_word_reserved', detail: `"${name}" is a greeting, not a name: it would wake him on every "${name.toLowerCase()}"` };
  }
  return { ok: true, name };
}

// ── the keyword pre-check (same compiler as the desktop's keyword file) ───────

export interface ServerWakeVocabs {
  map: Map<string, string>;
  vocab: Set<string>;
  pieces: Map<string, number>;
  /** 'model' = the spotter's own bpe.model (exact); 'token-map' = the shipped word→tokens map; 'none' = cannot check. */
  source: 'model' | 'token-map' | 'none';
}

let vocabCache: { key: string; vocabs: ServerWakeVocabs } | null = null;

function tokenMapCandidates(env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  const explicit = String(env.SOLOMON_WAKE_TOKEN_MAP ?? '').trim();
  if (explicit) out.push(explicit);
  try { out.push(fileURLToPath(new URL('../../voice-sidecar/wake-token-map.tsv', import.meta.url))); } catch { /* bundled */ }
  out.push(join(process.cwd(), 'voice-sidecar', 'wake-token-map.tsv'), join(process.cwd(), 'server', 'voice-sidecar', 'wake-token-map.tsv'));
  return out;
}

/**
 * The vocabulary the spotter tokenizes with. The desktop passes SOLOMON_WAKE_MODEL_DIR (the pinned KWS model the
 * spotter loads), whose bpe.model gives the exact sentencepiece answer for any name; a dev checkout falls back
 * to the shipped wake-token-map.tsv. With neither, the check is skipped honestly (source 'none') and the
 * desktop's own compile — the one that writes the keyword file — is the refusal.
 */
export function loadServerWakeVocabs(env: NodeJS.ProcessEnv = process.env): ServerWakeVocabs {
  const modelDir = String(env.SOLOMON_WAKE_MODEL_DIR ?? '').trim();
  const mapPath = tokenMapCandidates(env).find((p) => existsSync(p)) ?? '';
  const key = `${modelDir}|${mapPath}`;
  if (vocabCache?.key === key) return vocabCache.vocabs;
  let vocabs: ServerWakeVocabs = { map: new Map(), vocab: new Set(), pieces: new Map(), source: 'none' };
  try {
    if (modelDir && existsSync(join(modelDir, 'bpe.model'))) {
      const pieces = parseSentencepiecePieces(readFileSync(join(modelDir, 'bpe.model')));
      const vocab = existsSync(join(modelDir, 'tokens.txt')) ? parseVocab(readFileSync(join(modelDir, 'tokens.txt'), 'utf8')) : new Set(pieces.keys());
      if (pieces.size) vocabs = { map: new Map(), vocab, pieces, source: 'model' };
    }
  } catch { /* fall through to the token map */ }
  if (vocabs.source === 'none' && mapPath) {
    try {
      const map = parseTokenMap(readFileSync(mapPath, 'utf8'));
      const vocab = new Set<string>();
      for (const tokens of map.values()) for (const t of tokens.split(/\s+/)) if (t) vocab.add(t);
      if (map.size) vocabs = { map, vocab, pieces: new Map(), source: 'token-map' };
    } catch { /* nothing to check with */ }
  }
  vocabCache = { key, vocabs };
  return vocabs;
}

export interface KeywordPrecheck {
  ok: boolean; checked: boolean; source: ServerWakeVocabs['source']; tokens: string | null; controls: string[]; omitted: string[];
  /**
   * Under 3 keyword tokens or 4 letters — the line the operator's own Voice setting refuses as TOO_SHORT. A lent name
   * is the CRM's to choose, so it is adopted, but flagged: on the pinned KWS model (2026-10-06, 14 macOS `say` voices ×
   * 3 room conditions, tests/identity-wake-word-lease/short-name-kws.ts) "Mia" woke 14/42 alone, 12/42 as "Mia, stop",
   * 23/42 as "Hey Mia, what time is it" — and no per-keyword setting raised that without new false wakes.
   */
  short: boolean;
}

/** Would the spotter's keyword file for this name have a wake line? Same compiler the desktop writes it with. */
export function precheckWakeKeyword(name: string, vocabs: ServerWakeVocabs = loadServerWakeVocabs()): KeywordPrecheck {
  const letters = name.normalize('NFD').replace(/[^A-Za-z]/g, '').length;
  if (vocabs.source === 'none') return { ok: true, checked: false, source: 'none', tokens: null, controls: [], omitted: [], short: letters < 4 };
  const built = buildWakeKeywordLines(name, vocabs);
  const tokens = built.lines[0]?.tokens ?? null;
  return {
    ok: built.ok,
    checked: true,
    source: vocabs.source,
    tokens,
    controls: built.lines.slice(1).map((l) => l.id),
    omitted: built.omitted.map((o) => `${o.id}:${o.reason}`),
    short: letters < 4 || (tokens ? tokens.split(/\s+/).length < 3 : false),
  };
}

// ── the lease ───────────────────────────────────────────────────────────────

interface LeaseState {
  adoption: Adoption | null;
  spotter: SpotterReport | null;
  lastEnd: LeaseEnd | null;
  /** Names the spotter could not load this run (lower-cased) → why. Not persisted: a model update may fix them. */
  refused: Map<string, string>;
}

let state: LeaseState | null = null;
let now: () => number = () => Date.now();
let dataDirOverride: string | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const keyOf = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

function leaseFile(): string {
  const root = dataDirOverride ?? (String(process.env.SOLOMON_DATA_DIR ?? '').trim() || join(process.cwd(), 'data'));
  return join(root, 'identity', 'wake-word-lease.json');
}

function isAdoption(value: unknown): value is Adoption {
  const a = value as Adoption;
  return Boolean(a) && typeof a.name === 'string' && typeof a.source === 'string' && typeof a.user === 'string'
    && [a.leaseS, a.adoptedAt, a.renewedAt, a.expiresAt].every((n) => Number.isFinite(n));
}

function load(): LeaseState {
  if (state) return state;
  state = { adoption: null, spotter: null, lastEnd: null, refused: new Map() };
  try {
    const parsed = JSON.parse(readFileSync(leaseFile(), 'utf8')) as { adoption?: unknown };
    // A lease survives a server restart (the dock keeps renewing it), but never past its expiry.
    if (isAdoption(parsed.adoption) && parsed.adoption.expiresAt > now()) state.adoption = parsed.adoption;
  } catch { /* no lease on disk */ }
  scheduleExpiry();
  return state;
}

function persist(): void {
  const file = leaseFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ adoption: state?.adoption ?? null }, null, 2));
    renameSync(tmp, file);
  } catch { /* the in-memory lease still holds; a restart only loses an unsaved renewal */ }
}

function emit(): void {
  for (const listener of listeners) { try { listener(); } catch { /* a listener never breaks the lease */ } }
}

function scheduleExpiry(): void {
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
  const adoption = state?.adoption;
  if (!adoption) return;
  // The timer only makes the revert prompt; currentAdoption() enforces the expiry on every read regardless.
  expiryTimer = setTimeout(() => { expiryTimer = null; currentAdoption(); }, Math.max(0, adoption.expiresAt - now()) + 5);
  expiryTimer.unref?.();
}

function end(reason: LeaseEndReason): Adoption | null {
  const s = load();
  const ended = s.adoption;
  if (!ended) return null;
  s.adoption = null;
  s.lastEnd = { name: ended.name, source: ended.source, reason, at: now() };
  if (s.spotter && keyOf(s.spotter.name) === keyOf(ended.name)) s.spotter = null;
  persist();
  scheduleExpiry();
  return ended;
}

/** The active adoption, or null. A lease past its expiry ends here, whether or not its timer has fired. */
export function currentAdoption(): Adoption | null {
  const s = load();
  if (s.adoption && s.adoption.expiresAt <= now()) { end('lease_expired'); emit(); }
  return s.adoption;
}

export function lastLeaseEnd(): LeaseEnd | null { return load().lastEnd; }
export function spotterReport(): SpotterReport | null { return load().spotter; }

/** Called on every change: adopt, renew, release, expiry, spotter report. */
export function onIdentityLeaseChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function validateLeaseSeconds(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_LEASE_S;
  const n = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(n) || n < MIN_LEASE_S || n > MAX_LEASE_S) {
    throw new IdentityLeaseError('lease_s_out_of_range', 400, `lease_s is seconds between ${MIN_LEASE_S} and ${MAX_LEASE_S}`);
  }
  return Math.round(n);
}

export interface AdoptResult { adoption: Adoption; renewed: boolean; replaced: Adoption | null; precheck: KeywordPrecheck }

/**
 * Take a name for a lease, or renew it. The same name (any casing) only moves the expiry; the source it was first
 * lent by stays, so the operator keeps seeing which CRM it came from. A different name replaces the lease.
 */
export function adoptWakeWord(input: { wakeWord: unknown; source: string; user: string; leaseS: number }, vocabs?: ServerWakeVocabs): AdoptResult {
  const valid = validateWakeName(input.wakeWord);
  if (!valid.ok) throw new IdentityLeaseError(valid.code, valid.code === 'wake_word_untokenizable' ? 422 : 400, valid.detail);
  const s = load();
  const key = keyOf(valid.name);
  const refusedWhy = s.refused.get(key);
  if (refusedWhy) {
    throw new IdentityLeaseError('wake_word_untokenizable', 422, `the wake spotter could not load "${valid.name}" (${refusedWhy}); he keeps his own name`);
  }
  const precheck = precheckWakeKeyword(valid.name, vocabs);
  if (!precheck.ok) {
    throw new IdentityLeaseError('wake_word_untokenizable', 422, `the wake model cannot represent "${valid.name}" as a keyword; he keeps his own name`);
  }
  const at = now();
  const current = currentAdoption();
  if (current && keyOf(current.name) === key) {
    current.renewedAt = at;
    current.leaseS = input.leaseS;
    current.expiresAt = at + input.leaseS * 1000;
    current.user = input.user;
    persist(); scheduleExpiry(); emit();
    return { adoption: { ...current }, renewed: true, replaced: null, precheck };
  }
  const replaced = current ? end('replaced') : null;
  s.adoption = { name: valid.name, source: input.source, user: input.user, leaseS: input.leaseS, adoptedAt: at, renewedAt: at, expiresAt: at + input.leaseS * 1000 };
  s.spotter = null;
  persist(); scheduleExpiry(); emit();
  return { adoption: { ...s.adoption }, renewed: false, replaced, precheck };
}

/** End the adoption now (the dock left). Idempotent: with nothing adopted it ends nothing. */
export function releaseWakeWord(): Adoption | null {
  const ended = end('released');
  if (ended) emit();
  return ended;
}

/**
 * The desktop's report of what its wake spotter did with the active name. A failure for the adopted name ends the
 * lease (he goes back to his own name, which the spotter already knows) and refuses that name for this run.
 */
export function reportSpotter(input: Record<string, unknown>): SpotterReport {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, WAKE_NAME_MAX * 2) : '';
  const st = input.state;
  if (!name || (st !== 'compiled' && st !== 'loaded' && st !== 'failed')) {
    throw new IdentityLeaseError('spotter_report_invalid', 400, 'a spotter report is {name, state: compiled | loaded | failed, reason?}');
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8).map((x) => x.slice(0, 80)) : []);
  const report: SpotterReport = {
    name,
    state: st,
    reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 200) : null,
    controls: list(input.controls),
    omitted: list(input.omitted),
    at: now(),
  };
  const s = load();
  s.spotter = report;
  const adoption = currentAdoption();
  if (report.state === 'failed' && adoption && keyOf(adoption.name) === keyOf(report.name)) {
    s.refused.set(keyOf(report.name), report.reason ?? 'spotter_failed');
    end('spotter_refused');
    s.spotter = report;
  }
  emit();
  return report;
}

// ── test seams ──────────────────────────────────────────────────────────────

/** Tests only: a clock and a data dir, and a clean slate. */
export function configureIdentityLeaseForTest(options: { now?: () => number; dataDir?: string | null } = {}): void {
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
  now = options.now ?? (() => Date.now());
  dataDirOverride = options.dataDir ?? null;
  state = null;
  vocabCache = null;
}
