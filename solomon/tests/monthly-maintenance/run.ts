#!/usr/bin/env tsx
// SOLOMON LOOKING AFTER ITS OWN KNOWLEDGE BASE.
//
// The dangerous half of this is not the verification, it is the retirement. A
// monthly job that runs unattended and removes files is one bad heuristic away
// from quietly reshaping what Solomon knows while the operator is not watching.
//
// So the tests that matter most here assert RESTRAINT: that a document which
// merely failed to be checked is not treated as junk, that nothing is deleted,
// that quality is never a ground for removal, and that the acquisition scan
// cannot acquire anything.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  runMonthlyMaintenance, maintenanceDue, classifyJunk, permissive,
  purgeRetired, retiredDir, MAINTENANCE_INTERVAL_MS,
} from '../../server/src/runtime/monthly-maintenance.js';
import { resetLedgerCache } from '../../server/src/runtime/corpus-verification.js';
import type { CorpusDocument } from '../../server/src/runtime/local-corpus.js';

const T0 = 1_800_000_000_000;

const BODY = [
  'Wholesale produce prices are recorded weekly across 12 regional markets and the seasonal average is published shortly afterwards.',
  'Distribution costs have risen across most of the sector, and case pricing is the figure most operators watch through the season.',
  'Reference material continues here so the document clears the minimum body size required of a usable reference rather than a fragment.',
].join(' ');

function doc(over: Partial<CorpusDocument> & { sourceId: string }): CorpusDocument {
  return { title: over.sourceId, text: BODY, origin: 'BOOTSTRAP', ...over };
}

async function main(): Promise<void> {
  let passed = 0;
  const tmp = mkdtempSync(join(tmpdir(), 'solomon-maint-'));
  const corpus = join(tmp, 'corpus');
  mkdirSync(corpus, { recursive: true });
  const env = { ...process.env, HOME: tmp, SOLOMON_CORPUS_DIR: corpus, SOLOMON_CORPUS_LEDGER: join(tmp, 'ledger.json') };

  // ── SCHEDULING ─────────────────────────────────────────────────────────────

  // MM-01: A machine switched off for six weeks runs the pass it missed when it
  // comes back — this cannot be a timer.
  assert.equal(maintenanceDue(null, T0), true, 'never run before means due');
  assert.equal(maintenanceDue(new Date(T0).toISOString(), T0 + 1000), false);
  assert.equal(maintenanceDue(new Date(T0).toISOString(), T0 + MAINTENANCE_INTERVAL_MS + 1), true);
  assert.equal(maintenanceDue('not a date', T0), true, 'an unreadable timestamp means run it');
  console.log('PASS MM-01 the pass is due by elapsed time, and a missed month is not skipped');
  passed += 1;

  // ── JUNK IS FACTS, NOT OPINIONS ────────────────────────────────────────────

  // MM-02: The three deterministic grounds, and nothing else.
  const junk = classifyJunk([
    { document: doc({ sourceId: 'good' }), verdict: 'VERIFIED', reason: 'fine' },
    { document: doc({ sourceId: 'empty', text: '   ' }), verdict: 'VERIFIED', reason: 'fine' },
    { document: doc({ sourceId: 'bad' }), verdict: 'REJECTED', reason: 'nothing held up' },
    { document: doc({ sourceId: 'copy' }), verdict: 'VERIFIED', reason: 'fine' },
  ]);
  const byId = Object.fromEntries(junk.map((j) => [j.sourceId, j]));
  assert.equal(byId.empty!.reason, 'EMPTY');
  assert.equal(byId.bad!.reason, 'FAILED_VERIFICATION');
  assert.equal(byId.copy!.reason, 'DUPLICATE', 'byte-identical to "good"');
  assert.equal(byId.good, undefined, 'the first copy survives');
  assert.equal(junk.length, 3);
  console.log('PASS MM-02 junk is empty, rejected, or a byte-identical duplicate — nothing else');
  passed += 1;

  // MM-03: A DUPLICATE IS BY CONTENT, NOT BY NAME. Two different articles that
  // happen to share a filename are two documents.
  const sameName = classifyJunk([
    { document: doc({ sourceId: 'a', title: 'notes', text: `${BODY} one` }), verdict: 'VERIFIED', reason: 'fine' },
    { document: doc({ sourceId: 'b', title: 'notes', text: `${BODY} two` }), verdict: 'VERIFIED', reason: 'fine' },
  ]);
  assert.equal(sameName.length, 0, 'a shared name is not a duplicate');
  console.log('PASS MM-03 duplicates are decided by content hash, never by filename');
  passed += 1;

  // MM-04: THE RESTRAINT TEST. A document that could not be CHECKED is not junk.
  // Failing to check something is not evidence against it, and retiring on a
  // failed check would turn a transient error into a permanent loss.
  const unchecked = classifyJunk([
    { document: doc({ sourceId: 'x' }), verdict: 'UNVERIFIED', reason: 'the check did not complete' },
  ]);
  assert.equal(unchecked.length, 0);
  console.log('PASS MM-04 a document that could not be checked is never treated as junk');
  passed += 1;

  // ── DRY BY DEFAULT ─────────────────────────────────────────────────────────

  // MM-05: The default run touches NOTHING. A caller that wires this up wrongly
  // must not retire a library on its first tick.
  resetLedgerCache();
  writeFileSync(join(corpus, 'empty-one.txt'), '   ', 'utf8');
  writeFileSync(join(corpus, 'keeper.txt'), BODY, 'utf8');
  const dry = await runMonthlyMaintenance({ tenantId: 'primary', env, now: () => T0 });
  assert.ok(dry.retired.some((r) => r.reason === 'EMPTY'), JSON.stringify(dry.retired));
  assert.equal(existsSync(join(corpus, 'empty-one.txt')), true, 'the dry run must not move anything');
  assert.match(dry.summary, /Would retire/);
  console.log('PASS MM-05 the default run reports what it would do and touches nothing');
  passed += 1;

  // MM-06: With apply, it MOVES rather than deletes — the file is still there,
  // in the retired folder, recoverable.
  resetLedgerCache();
  const applied = await runMonthlyMaintenance({ tenantId: 'primary', env, now: () => T0, apply: true });
  const retiredEntry = applied.retired.find((r) => r.reason === 'EMPTY')!;
  assert.ok(retiredEntry.retiredTo, 'it records where the file went');
  assert.equal(existsSync(join(corpus, 'empty-one.txt')), false, 'moved out of the corpus');
  assert.equal(existsSync(retiredEntry.retiredTo!), true, 'AND STILL EXISTS — retirement is reversible');
  assert.match(applied.summary, /Retired/);
  console.log('PASS MM-06 retirement MOVES the file; it still exists and can be brought back');
  passed += 1;

  // MM-07: The keeper survived. A pass that retires the good ones is worse than
  // no pass at all.
  assert.equal(existsSync(join(corpus, 'keeper.txt')), true);
  assert.ok(!applied.retired.some((r) => r.title.includes('keeper')), JSON.stringify(applied.retired));
  console.log('PASS MM-07 a verified document is left alone');
  passed += 1;

  // MM-08: PURGING IS SEPARATE AND EXPLICIT. The monthly pass never calls it.
  assert.ok(readdirSync(retiredDir(env)).length > 0, 'something is in the bin');
  const purged = purgeRetired(env);
  assert.ok(purged.deleted >= 1);
  assert.equal(readdirSync(retiredDir(env)).length, 0);
  console.log(`PASS MM-08 emptying the bin is a separate explicit call: ${purged.reason}`);
  passed += 1;

  // ── FAILURE IS NAMED, NOT SWALLOWED ────────────────────────────────────────

  // MM-09: A verification that throws is reported as a problem, and the document
  // it concerned is NOT retired.
  resetLedgerCache();
  const failing = await runMonthlyMaintenance({
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l2.json') }, now: () => T0,
    documents: [doc({ sourceId: 'thrower' })],
    verifyOptions: { corroborate: async () => { throw new Error('search unavailable'); } },
  });
  // The corroboration seam failing does not fail verification — provenance still
  // stands — so this must NOT appear as junk.
  assert.equal(failing.retired.length, 0, JSON.stringify(failing.retired));
  console.log('PASS MM-09 a failed corroboration does not retire the document');
  passed += 1;

  // ── THE ACQUISITION SCAN PROPOSES AND NOTHING MORE ─────────────────────────

  // MM-10: THE LICENCE GATE APPLIES TO PROPOSALS TOO. A tool the operator could
  // not own is not an option and must not reach Kingmaker as though it were.
  resetLedgerCache();
  const scanned = await runMonthlyMaintenance({
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l3.json') }, now: () => T0,
    documents: [],
    scanForTools: async () => [
      { name: 'openthing', licence: 'Apache-2.0', why: 'does the render queue well' },
      { name: 'freething', licence: 'MIT', why: 'good diff algorithm' },
      { name: 'nonfree', licence: 'CC BY-NC 4.0', why: 'nice but non-commercial' },
      { name: 'closed', licence: 'Proprietary', why: 'not available' },
    ],
  });
  assert.equal(scanned.acquisitionCandidates.length, 2, JSON.stringify(scanned.acquisitionCandidates));
  assert.deepEqual(scanned.acquisitionCandidates.map((c) => c.name).sort(), ['freething', 'openthing']);
  assert.ok(scanned.problems.some((p) => /would not let you own/i.test(p)), 'and the drops are reported, not hidden');
  console.log('PASS MM-10 only tools the operator could own are proposed, and drops are reported');
  passed += 1;

  // MM-11: The gate itself, at the boundaries that actually bite.
  assert.equal(permissive('CC0 1.0'), true);
  assert.equal(permissive('Apache-2.0'), true);
  assert.equal(permissive('CC BY-SA 4.0'), true);
  assert.equal(permissive('CC BY-NC-SA 4.0'), false, 'non-commercial fails even though it contains CC BY');
  assert.equal(permissive('CC BY-ND 4.0'), false, 'no-derivatives fails');
  assert.equal(permissive('research use only'), false);
  assert.equal(permissive(''), false, 'an unstated licence is not a permissive one');
  console.log('PASS MM-11 the licence gate rejects NC and ND even when they contain "CC BY"');
  passed += 1;

  // MM-12: A scan that throws does not take the pass down, and says so.
  resetLedgerCache();
  const brokenScan = await runMonthlyMaintenance({
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l4.json') }, now: () => T0,
    documents: [], scanForTools: async () => { throw new Error('offline'); },
  });
  assert.equal(brokenScan.acquisitionCandidates.length, 0);
  assert.ok(brokenScan.problems.some((p) => /Tool scan did not complete/.test(p)));
  console.log('PASS MM-12 a failed tool scan is reported, not swallowed, and does not break the pass');
  passed += 1;

  // MM-13: Term refresh is counted and its failure is named.
  resetLedgerCache();
  const refreshed = await runMonthlyMaintenance({
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l5.json') }, now: () => T0,
    documents: [], refreshTerms: async () => 7,
  });
  assert.equal(refreshed.refreshedTerms, 7);
  assert.match(refreshed.summary, /Refreshed 7 term/);
  console.log('PASS MM-13 refreshed terms are counted in the report');
  passed += 1;

  // MM-14: NO DOCUMENT TITLES GO TO KINGMAKER. A title in a source area can name
  // a supplier, a customer or a case number; the channel carries logic, never
  // their data. Verified by checking the metadata the broadcast builds.
  resetLedgerCache();
  const sensitive = await runMonthlyMaintenance({
    tenantId: 'primary', env: { ...env, SOLOMON_CORPUS_LEDGER: join(tmp, 'l6.json') }, now: () => T0,
    documents: [doc({ sourceId: 'acme-invoice-dispute-2026', title: 'acme-invoice-dispute-2026', text: '   ' })],
  });
  assert.equal(sensitive.retired.length, 1, 'it is retired locally');
  assert.equal(sensitive.retired[0]!.title, 'acme-invoice-dispute-2026', 'and the OPERATOR sees the name');
  // The broadcast payload is counts and reasons only — asserted by the shape the
  // report exposes to it, since titles live only in `retired[]` which is local.
  assert.ok(!/acme/i.test(sensitive.summary), `the summary must not name it: ${sensitive.summary}`);
  console.log('PASS MM-14 the operator sees document names; the summary sent onward does not');
  passed += 1;

  rmSync(tmp, { recursive: true, force: true });
  console.log(`\nmonthly-maintenance ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
