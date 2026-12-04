// armor-native served-ledger battery — F2 (Codex review 2026-10-26).
// Proves claimServed FAILS CLOSED on a corrupt served ledger: the claim
// is refused, the damaged ledger is preserved byte-for-byte (renamed
// aside, never overwritten), a quarantine tombstone keeps every later
// claim refused until the owner reconciles, and the happy path
// (first claim ok, verbatim replay refused) is unchanged. The claim
// write is atomic (temp + fsync + rename): no .tmp-* litter remains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claimServed, armorDir } from '../lib/armor-native.mjs';

const mkState = () => fs.mkdtempSync(path.join(os.tmpdir(), 'armor-native-f2-'));
const frame = (canary) => ({ canary, sender_sign_fp: 'test-sender', expiry: null });
const servedPath = (state) => path.join(armorDir(state), 'served-ledger.jsonl');

test('happy path: first claim ok, replay refused, no temp litter', () => {
  const state = mkState();
  assert.equal(claimServed(state, frame('canary-a')), true);
  assert.throws(() => claimServed(state, frame('canary-a')), /already served/);
  assert.equal(claimServed(state, frame('canary-b')), true);
  const files = fs.readdirSync(armorDir(state));
  assert.ok(!files.some((f) => f.includes('.tmp-')), `temp litter: ${files}`);
  const lines = fs.readFileSync(servedPath(state), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((e) => e.canary).sort(), ['canary-a', 'canary-b']);
});

test('corrupt served ledger: claim refused, ledger preserved, quarantine holds', () => {
  const state = mkState();
  assert.equal(claimServed(state, frame('canary-a')), true);
  // Corrupt the ledger: a truncated final line, as a crash mid-write
  // (the pre-fix non-atomic write) would leave it.
  const damaged = fs.readFileSync(servedPath(state), 'utf8') + '{"canary":"canary-x","until":"2099-01-01T00:00:00.000Z"';
  fs.writeFileSync(servedPath(state), damaged);
  // The claim that used to fail OPEN (fresh [] → accept + overwrite):
  assert.throws(() => claimServed(state, frame('canary-x')), /served ledger corrupt.*claim refused/);
  // The damaged ledger is preserved byte-for-byte, renamed aside…
  const dir = armorDir(state);
  const preserved = fs.readdirSync(dir).find((f) => f.startsWith('served-ledger.jsonl.corrupt-'));
  assert.ok(preserved, `no preserved ledger in ${fs.readdirSync(dir)}`);
  assert.equal(fs.readFileSync(path.join(dir, preserved), 'utf8'), damaged);
  // …never overwritten at the original path (it was moved, not rewritten)…
  assert.ok(!fs.existsSync(servedPath(state)), 'corrupt ledger still at original path / was rewritten');
  // …and the tombstone keeps later claims refused (no silent fresh start),
  // including a replay of a canary served BEFORE the corruption.
  assert.ok(fs.existsSync(path.join(dir, 'served-ledger.quarantined')));
  assert.throws(() => claimServed(state, frame('canary-a')), /quarantined.*claim refused/);
  assert.throws(() => claimServed(state, frame('canary-new')), /quarantined.*claim refused/);
  // Owner reconciliation: remove the tombstone → claims resume, and the
  // preserved file is still intact for the record.
  fs.rmSync(path.join(dir, 'served-ledger.quarantined'));
  assert.equal(claimServed(state, frame('canary-new')), true);
  assert.equal(fs.readFileSync(path.join(dir, preserved), 'utf8'), damaged);
});
