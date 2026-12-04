// test/audit-chain.test.mjs — the office-ledger → audit-chain fold-in (lib/audit-chain.mjs;
// autonomy spec Slice 3, build order step 3). The invariants under test: folding folds every ledger
// event exactly once, in order; the chain then VERIFIES intact and complete against the ledger;
// a ledger line mutated after folding fails verification naming that line; a reorder fails at the
// first swapped line; folding is incremental — a re-fold is a no-op, and events appended after a
// fold fold on the next pass exactly once.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { auditChainPaths, foldLedger, GENESIS_HASH, verifyChain } from '../lib/audit-chain.mjs';
import { openOfficeStore } from '../lib/k-office.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

/** A store with real office events on its ledger: two mints and a revoke = three lines. */
const seededStore = () => {
  const dir = join(tmp('k-office-chain-'), 'office');
  const store = openOfficeStore(dir);
  const t1 = store.mint({ seatId: 'build-desk', capabilities: ['build:propose'], mintedBy: 'kingmaker' });
  store.mint({ seatId: 'research-desk', capabilities: ['research:read'], mintedBy: 'kingmaker' });
  const jti = JSON.parse(Buffer.from(t1.split('.')[0], 'base64url').toString('utf8')).jti;
  store.revoke(jti);
  return { dir, store };
};

const ledgerText = (dir) => readFileSync(auditChainPaths(dir).ledgerFile, 'utf8');
const chainText = (dir) => readFileSync(auditChainPaths(dir).chainFile, 'utf8');

test('fold a ledger, and the chain verifies intact and complete against it', () => {
  const { dir, store } = seededStore();
  const before = verifyChain(dir);
  assert.equal(before.ok, false, 'an unfolded ledger does not verify complete');
  assert.equal(before.intact, true, 'an empty chain is intact — it is the completeness that is missing');
  assert.equal(before.entries, 0);
  assert.equal(before.ledgerEvents, 3);

  const result = foldLedger(store);
  assert.deepEqual([result.folded, result.chainLength, result.ledgerEvents], [3, 3, 3]);
  assert.notEqual(result.head, GENESIS_HASH);

  const after = verifyChain(store);
  assert.equal(after.ok, true);
  assert.deepEqual([after.intact, after.complete, after.entries, after.ledgerEvents], [true, true, 3, 3]);
  assert.equal(after.head, result.head, 'verify recomputes the same head the fold reported');

  const entries = chainText(dir).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(entries.map((e) => e.seq), [0, 1, 2], 'one entry per event, in order');
  assert.equal(entries[0].prev, GENESIS_HASH, 'the chain roots at the genesis hash');
  assert.equal(entries[1].prev, entries[0].hash, 'each entry commits to the previous entry hash');
});

test('tamper a ledger line after folding, and verify fails naming that line', () => {
  const { dir } = seededStore();
  foldLedger(dir);
  assert.equal(verifyChain(dir).ok, true);

  const lines = ledgerText(dir).trim().split('\n');
  const event = JSON.parse(lines[1]);
  event.seat = 'fabrication-desk'; // history, quietly rewritten
  lines[1] = JSON.stringify(event);
  writeFileSync(auditChainPaths(dir).ledgerFile, `${lines.join('\n')}\n`);

  const verdict = verifyChain(dir);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.at, 1, 'the failure names the tampered line, not a shrug');
  assert.match(verdict.reason, /ledger line 1 .*mutated or reordered/);
});

test('reorder two folded ledger lines, and verify fails at the first swapped line', () => {
  const { dir } = seededStore();
  foldLedger(dir);
  const lines = ledgerText(dir).trim().split('\n');
  [lines[0], lines[2]] = [lines[2], lines[0]];
  writeFileSync(auditChainPaths(dir).ledgerFile, `${lines.join('\n')}\n`);

  const verdict = verifyChain(dir);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.at, 0, 'the swap is caught where the order first breaks');
});

test('fold twice, and the second fold is a no-op', () => {
  const { dir, store } = seededStore();
  foldLedger(store);
  const chainBefore = chainText(dir);
  const second = foldLedger(store);
  assert.equal(second.folded, 0, 'nothing re-folds');
  assert.equal(second.chainLength, 3);
  assert.equal(chainText(dir), chainBefore, 'the chain file is byte-identical after a re-fold');
  assert.equal(verifyChain(dir).ok, true);
});

test('a ledger event appended after folding folds on the next pass, exactly once', () => {
  const { dir, store } = seededStore();
  foldLedger(store);
  store.mint({ seatId: 'documents-clerk', capabilities: ['documents:write'], mintedBy: 'kingmaker' });
  store.ledger({ type: 'job-done', job: 'dir-inventory-1' }); // a runner-style event on the same ledger

  const interim = verifyChain(dir);
  assert.equal(interim.ok, false, 'unfolded events make the chain incomplete, never silently passed');
  assert.equal(interim.at, 3);
  assert.match(interim.reason, /2 event\(s\) are not folded yet/);

  const result = foldLedger(store);
  assert.deepEqual([result.folded, result.chainLength, result.ledgerEvents], [2, 5, 5], 'only the two new events fold');
  assert.equal(verifyChain(dir).ok, true);
  assert.equal(foldLedger(store).folded, 0, 'and once folded, they never fold again');
});

test('a truncated ledger fails, and folding refuses to launder it', () => {
  const { dir } = seededStore();
  foldLedger(dir);
  const lines = ledgerText(dir).trim().split('\n');
  writeFileSync(auditChainPaths(dir).ledgerFile, `${lines.slice(0, 2).join('\n')}\n`);

  const verdict = verifyChain(dir);
  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /truncated/);
  assert.throws(() => foldLedger(dir), /refusing to fold/);
});

test('an empty office folds to an empty, verifying chain', () => {
  const dir = join(tmp('k-office-chain-'), 'office');
  const result = foldLedger(dir);
  assert.deepEqual([result.folded, result.chainLength, result.head], [0, 0, GENESIS_HASH]);
  assert.equal(existsSync(auditChainPaths(dir).chainFile), false, 'nothing to fold, nothing written');
  assert.equal(verifyChain(dir).ok, true);
});
