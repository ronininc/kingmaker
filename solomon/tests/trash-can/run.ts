#!/usr/bin/env tsx
// THE TRASH CAN, AND THE ONE THING VOICE MAY NOT DO.
//
// Everything else in I am reversible or spoken. Emptying the trash is
// neither: it is the single operation with no path back, so it is the single
// operation that requires a deliberate physical act.
//
// The tests that matter are the refusals. A gate that opens correctly and a gate
// that never closes look identical from the happy path.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  listRetired, requestPurge, confirmPurge, manifestHash, resetPurgeChallenges,
  CHALLENGE_TTL_MS,
} from '../../server/src/runtime/retired-purge-gate.js';
import { retiredDir } from '../../server/src/runtime/monthly-maintenance.js';

const T0 = 1_800_000_000_000;

async function main(): Promise<void> {
  let passed = 0;
  const tmp = mkdtempSync(join(tmpdir(), 'solomon-trash-'));
  const corpus = join(tmp, 'corpus');
  const env = { ...process.env, HOME: tmp, SOLOMON_CORPUS_DIR: corpus };
  const bin = retiredDir(env);

  const fill = (names: string[]) => {
    rmSync(bin, { recursive: true, force: true });
    mkdirSync(bin, { recursive: true });
    for (const n of names) writeFileSync(join(bin, n), `contents of ${n}`, 'utf8');
  };

  // TC-01: An empty bin says so rather than offering a confirmation for nothing.
  resetPurgeChallenges();
  mkdirSync(corpus, { recursive: true });
  assert.deepEqual(listRetired(env), []);
  const empty = requestPurge(env, T0);
  assert.equal(empty.files.length, 0);
  assert.match(empty.warning, /already empty/i);
  console.log('PASS TC-01 an empty trash offers nothing to confirm');
  passed += 1;

  // TC-02: The challenge shows exactly what will go, and what to type.
  fill(['old-notes.txt', 'duplicate.txt', 'rejected.md']);
  const challenge = requestPurge(env, T0);
  assert.equal(challenge.files.length, 3);
  assert.match(challenge.phrase, /^\w+ \w+$/, `two words: ${challenge.phrase}`);
  assert.match(challenge.warning, /permanently/i);
  console.log(`PASS TC-02 the challenge lists 3 files and asks for "${challenge.phrase}"`);
  passed += 1;

  // TC-03: THE ONE THAT MATTERS. Voice cannot empty the trash. Not scored down,
  // not low-confidence — refused, because the channel is not permitted to ask.
  const spoken = confirmPurge({ challengeId: challenge.challengeId, typedPhrase: challenge.phrase, origin: 'VOICE', env, now: T0 });
  assert.equal(spoken.purged, false);
  assert.equal(spoken.deleted, 0);
  assert.match(spoken.reason, /will not empty the retired folder from a voice command/i);
  assert.equal(readdirSync(bin).length, 3, 'and nothing was touched');
  console.log('PASS TC-03 a correct phrase from VOICE is refused outright');
  passed += 1;

  // TC-04: A scheduled job cannot either — no unattended path exists to this.
  const scheduled = confirmPurge({ challengeId: challenge.challengeId, typedPhrase: challenge.phrase, origin: 'SCHEDULED', env, now: T0 });
  assert.equal(scheduled.purged, false);
  assert.match(scheduled.reason, /only be confirmed from Settings/i);
  console.log('PASS TC-04 a scheduled caller cannot empty the trash');
  passed += 1;

  // TC-05: A plain API call is refused as well — the origin must be the settings
  // surface, and everything else defaults closed.
  const api = confirmPurge({ challengeId: challenge.challengeId, typedPhrase: challenge.phrase, origin: 'API', env, now: T0 });
  assert.equal(api.purged, false);
  console.log('PASS TC-05 an unattributed API call is refused');
  passed += 1;

  // TC-06: The wrong phrase deletes nothing, and the challenge is BURNED — a
  // challenge that survives a failed attempt is one that can be guessed at.
  const wrong = confirmPurge({ challengeId: challenge.challengeId, typedPhrase: 'not the phrase', origin: 'SETTINGS_UI', env, now: T0 });
  assert.equal(wrong.purged, false);
  assert.match(wrong.reason, /does not match/i);
  assert.ok(wrong.reissue, 'a fresh challenge comes back so the operator is not stuck');
  assert.equal(readdirSync(bin).length, 3);

  const reused = confirmPurge({ challengeId: challenge.challengeId, typedPhrase: challenge.phrase, origin: 'SETTINGS_UI', env, now: T0 });
  assert.equal(reused.purged, false, 'the burned challenge cannot be retried with the right phrase');
  console.log('PASS TC-06 a wrong phrase deletes nothing and burns the challenge');
  passed += 1;

  // TC-07: An expired challenge is refused. Confirmation is a moment, not a
  // standing permission left open on a screen.
  resetPurgeChallenges();
  const stale = requestPurge(env, T0);
  const tooLate = confirmPurge({
    challengeId: stale.challengeId, typedPhrase: stale.phrase, origin: 'SETTINGS_UI',
    env, now: T0 + CHALLENGE_TTL_MS + 1,
  });
  assert.equal(tooLate.purged, false);
  assert.match(tooLate.reason, /expired/i);
  console.log('PASS TC-07 a confirmation left sitting expires rather than standing open');
  passed += 1;

  // TC-08: CONSENT IS TO A LIST, NOT TO A FOLDER. If the contents changed between
  // being shown and being confirmed, the token is void — carrying it forward is
  // how a confirmation becomes a rubber stamp.
  resetPurgeChallenges();
  const shown = requestPurge(env, T0);
  assert.equal(shown.files.length, 3);
  writeFileSync(join(bin, 'arrived-later.txt'), 'a maintenance pass ran while the dialog was open', 'utf8');
  const changed = confirmPurge({ challengeId: shown.challengeId, typedPhrase: shown.phrase, origin: 'SETTINGS_UI', env, now: T0 });
  assert.equal(changed.purged, false);
  assert.match(changed.reason, /changed since I showed it to you/i);
  assert.equal(changed.reissue!.files.length, 4, 'and the new list is offered');
  assert.equal(readdirSync(bin).length, 4, 'nothing deleted');
  console.log('PASS TC-08 consent to 3 files is not consent to the 4 that arrived after');
  passed += 1;

  // TC-09: The manifest is content-bound, not just a count — a file swapped for
  // one of a different size invalidates it.
  const a = manifestHash([{ name: 'x', sizeBytes: 10, retiredAt: 'now' }]);
  const b = manifestHash([{ name: 'x', sizeBytes: 11, retiredAt: 'now' }]);
  const c = manifestHash([{ name: 'y', sizeBytes: 10, retiredAt: 'now' }]);
  assert.notEqual(a, b, 'a size change invalidates');
  assert.notEqual(a, c, 'a name change invalidates');
  assert.equal(a, manifestHash([{ name: 'x', sizeBytes: 10, retiredAt: 'different time' }]), 'but the timestamp does not');
  console.log('PASS TC-09 the manifest binds name and size, not the listing time');
  passed += 1;

  // TC-10: THE HAPPY PATH. Typed correctly, from Settings, in time — it goes.
  resetPurgeChallenges();
  fill(['one.txt', 'two.txt']);
  const good = requestPurge(env, T0);
  const done = confirmPurge({ challengeId: good.challengeId, typedPhrase: good.phrase, origin: 'SETTINGS_UI', env, now: T0 });
  assert.equal(done.purged, true, done.reason);
  assert.equal(done.deleted, 2);
  assert.equal(readdirSync(bin).length, 0);
  console.log(`PASS TC-10 typed correctly from Settings, the trash empties: ${done.reason}`);
  passed += 1;

  // TC-11: Case and surrounding whitespace are forgiven — the gate is against
  // accident and ambient speech, not against people who type in capitals.
  resetPurgeChallenges();
  fill(['three.txt']);
  const casual = requestPurge(env, T0);
  const forgiving = confirmPurge({
    challengeId: casual.challengeId, typedPhrase: `  ${casual.phrase.toUpperCase()}  `,
    origin: 'SETTINGS_UI', env, now: T0,
  });
  assert.equal(forgiving.purged, true, forgiving.reason);
  console.log('PASS TC-11 capitals and stray spaces are forgiven; the gate is against accident');
  passed += 1;

  // TC-12: A fabricated challenge id gets nowhere.
  resetPurgeChallenges();
  fill(['four.txt']);
  const forged = confirmPurge({ challengeId: 'deadbeefdeadbeef', typedPhrase: 'ember harbour', origin: 'SETTINGS_UI', env, now: T0 });
  assert.equal(forged.purged, false);
  assert.match(forged.reason, /not one I issued/i);
  assert.equal(readdirSync(bin).length, 1);
  console.log('PASS TC-12 an invented challenge id deletes nothing');
  passed += 1;

  // TC-13: Phrases are fresh each time, so they cannot become muscle memory.
  resetPurgeChallenges();
  const phrases = new Set(Array.from({ length: 12 }, () => requestPurge(env, T0).phrase));
  assert.ok(phrases.size > 1, 'the phrase varies between challenges');
  for (const p of phrases) {
    const [x, y] = p.split(' ');
    assert.notEqual(x, y, `the two words differ: ${p}`);
  }
  console.log(`PASS TC-13 phrases are fresh and never a repeated word (${phrases.size} distinct in 12)`);
  passed += 1;

  rmSync(tmp, { recursive: true, force: true });
  console.log(`\ntrash-can ${passed}/13`);
  if (passed !== 13) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
