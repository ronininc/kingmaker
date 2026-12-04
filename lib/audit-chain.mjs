// lib/audit-chain.mjs — K Office Slice 3: the office-ledger → audit-chain fold-in
// (docs/AUTONOMY-LOOP-SPEC.md build order step 3). The office ledger (office-ledger.jsonl) is the
// append-only record of the office's life — mints, revocations, refusals, job outcomes, proposals
// and their spoken outcomes. The ledger alone is a list; the audit chain is what makes the list
// provable. Folding walks the ledger in order and writes one chain entry per event, where each
// entry commits to TWO things: the SHA-256 of the ledger line's exact bytes, and the hash of the
// previous chain entry. After folding, the record proves itself:
//
//   • MUTATION — edit any folded ledger line and its byte hash no longer matches its chain entry;
//     verify names the exact line where the record broke.
//   • REORDER — swap two lines and the first swapped line's hash mismatches its entry.
//   • GAP / TRUNCATION — a chain longer than the ledger, or a chain entry whose sequence or
//     previous-hash link is off, fails at the point of the break.
//   • COMPLETENESS — verify also demands the chain cover EVERY ledger event: an unfolded tail
//     is reported as unfolded, never silently passed over, so "the chain verifies" always means
//     "the whole office record, exactly once each, in order."
//
// Folding is INCREMENTAL: the chain's own length is the resume offset. A second fold over an
// unchanged ledger appends nothing; events appended after a fold fold on the next pass, exactly
// once. Folding NEVER writes to the ledger — the ledger stays the office's one record, the chain
// its proof. Neither file is a gate: like the ledger itself, this module is evidence machinery.
//
// Layout (inside the office store dir, beside the ledger):
//   office-ledger.jsonl — the office ledger (lib/k-office.mjs + lib/runner.mjs write it)
//   audit-chain.jsonl   — one entry per folded event:
//     { schema, seq, ledger, eventHash, prev, hash, at }
//     seq/ledger: the 0-based position (chain position == ledger line number, by construction)
//     eventHash:    sha256 of the ledger line's raw bytes (no trailing newline)
//     prev:         the previous entry's hash (GENESIS for seq 0)
//     hash:         sha256(`${prev}\n${seq}\n${eventHash}`)

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const AUDIT_CHAIN_SCHEMA = 'kingmaker.k-office/audit-chain/1';
export const GENESIS_HASH = '0'.repeat(64);

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const entryHash = (prev, seq, eventHash) => sha256(`${prev}\n${seq}\n${eventHash}`);

/** The fold-in's files inside an office store dir. */
export function auditChainPaths(dir) {
  return Object.freeze({
    ledgerFile: join(dir, 'office-ledger.jsonl'),
    chainFile: join(dir, 'audit-chain.jsonl'),
  });
}

/** Ledger lines as raw text — the chain commits to bytes, so nothing is parsed or reserialized. */
function ledgerLines(dir) {
  const { ledgerFile } = auditChainPaths(dir);
  if (!existsSync(ledgerFile)) return [];
  const text = readFileSync(ledgerFile, 'utf8');
  if (!text) return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop(); // the trailing newline of the last append
  return lines;
}

/** Chain entries, parsed. An unparsable line comes back as { corruptAt } — verify's problem to name. */
function chainEntries(dir) {
  const { chainFile } = auditChainPaths(dir);
  if (!existsSync(chainFile)) return [];
  const text = readFileSync(chainFile, 'utf8');
  if (!text) return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, i) => {
    try { return JSON.parse(line); } catch { return { corruptAt: i }; }
  });
}

/**
 * Fold the office ledger into the audit chain, resuming from the last folded offset. Returns
 * { folded, chainLength, ledgerEvents, head } — `folded` is how many events this pass appended
 * (0 on a re-fold of an unchanged ledger), `head` the chain's tip hash (GENESIS when empty).
 * Accepts the office store itself (anything carrying { dir, now }) or a bare dir: foldLedger(store)
 * and foldLedger({ dir }) are the same call. Refuses — throws — rather than fold onto a corrupt
 * chain or a ledger shorter than the chain: extending a broken proof would launder it.
 */
export function foldLedger(storeOrDir, { now } = {}) {
  const dir = typeof storeOrDir === 'string' ? storeOrDir : storeOrDir?.dir;
  if (!dir) throw new Error('foldLedger needs an office store or a store dir');
  const clock = now ?? (typeof storeOrDir === 'object' ? storeOrDir.now : undefined) ?? Date.now;

  const lines = ledgerLines(dir);
  const entries = chainEntries(dir);
  const corrupt = entries.findIndex((e) => e && 'corruptAt' in e);
  if (corrupt !== -1) throw new Error(`audit chain is corrupt at entry ${corrupt} — refusing to fold onto a broken chain`);
  if (entries.length > lines.length) {
    throw new Error(`ledger holds ${lines.length} events but the chain already folded ${entries.length} — the ledger was truncated or this chain belongs to another ledger; refusing to fold`);
  }

  const fresh = [];
  let prev = entries.length ? entries[entries.length - 1].hash : GENESIS_HASH;
  for (let seq = entries.length; seq < lines.length; seq++) {
    const eventHash = sha256(lines[seq]);
    const entry = {
      schema: AUDIT_CHAIN_SCHEMA, seq, ledger: seq,
      eventHash, prev, hash: entryHash(prev, seq, eventHash), at: clock(),
    };
    fresh.push(entry);
    prev = entry.hash;
  }
  if (fresh.length) {
    mkdirSync(dir, { recursive: true });
    appendFileSync(auditChainPaths(dir).chainFile, `${fresh.map((e) => JSON.stringify(e)).join('\n')}\n`);
  }
  return { folded: fresh.length, chainLength: entries.length + fresh.length, ledgerEvents: lines.length, head: prev };
}

/**
 * Verify the audit chain against the ledger. Proves the chain is INTACT (every entry's event hash
 * matches its ledger line's bytes, every previous-hash link holds, every entry hash recomputes,
 * sequences are gapless) and COMPLETE (the chain covers every ledger event exactly once — an
 * unfolded tail makes ok:false with the shortfall named). Returns
 * { ok, intact, complete, entries, ledgerEvents, head, at?, reason? } — on failure, `at` is the
 * 0-based position where the record broke and `reason` says how.
 */
export function verifyChain(storeOrDir) {
  const dir = typeof storeOrDir === 'string' ? storeOrDir : storeOrDir?.dir;
  if (!dir) throw new Error('verifyChain needs an office store or a store dir');
  const lines = ledgerLines(dir);
  const entries = chainEntries(dir);
  const fail = (at, reason, partial = {}) => ({
    ok: false, intact: false, complete: false, entries: entries.length, ledgerEvents: lines.length, head: null, at, reason, ...partial,
  });

  if (entries.length > lines.length) {
    return fail(lines.length, `the chain folded ${entries.length} events but the ledger holds only ${lines.length} — the ledger was truncated, or this chain belongs to another ledger`);
  }
  let prev = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || 'corruptAt' in entry) return fail(i, `chain entry ${i} is not readable JSON — the chain file itself is damaged`);
    if (entry.seq !== i || entry.ledger !== i) return fail(i, `chain entry at position ${i} carries seq ${entry.seq} — the chain has a gap or a reordered entry`);
    if (entry.prev !== prev) return fail(i, `chain entry ${i} does not commit to entry ${i - 1}'s hash — the chain link is broken`);
    const eventHash = sha256(lines[i]);
    if (entry.eventHash !== eventHash) return fail(i, `ledger line ${i} does not match its chain entry — the event was mutated or reordered after folding`);
    if (entry.hash !== entryHash(prev, i, eventHash)) return fail(i, `chain entry ${i}'s hash does not recompute — the entry itself was altered`);
    prev = entry.hash;
  }
  const complete = entries.length === lines.length;
  if (!complete) {
    return {
      ok: false, intact: true, complete: false,
      entries: entries.length, ledgerEvents: lines.length, head: prev,
      at: entries.length,
      reason: `the chain covers ${entries.length} of ${lines.length} ledger events — ${lines.length - entries.length} event(s) are not folded yet`,
    };
  }
  return { ok: true, intact: true, complete: true, entries: entries.length, ledgerEvents: lines.length, head: prev };
}
