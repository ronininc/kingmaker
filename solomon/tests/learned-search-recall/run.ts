#!/usr/bin/env tsx
// LEARNED-SEARCH-RECALL — Solomon retains what it learned and recalls it without re-searching.
//
// Operator: "learn from the internet and RETAIN it whenever it goes out to learn a type of task,
// so when that task is requested again it doesn't forget and comes up faster — it shouldn't have
// to search every time." The in-memory cache forgets on restart and after 6h; this durable store
// persists (tenant, normalized-query) → results on the SQLite spine. These assertions prove:
// recall after a remember, DURABILITY across an independent DB re-open (the "doesn't forget" claim),
// tenant isolation, monthly expiry (stale re-arms), and normalized-key hit/miss.

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, getGovernanceStorage } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { rememberLearnedSearch, recallLearnedSearch, pruneExpiredLearnedSearch, LEARNED_SEARCH_TTL_MS, rememberLearnedAnswer, recallLearnedAnswer, forgetLearnedAnswer, forgetLearnedSearch } from '../../server/src/runtime/learned-search-store.js';
import { cacheKey } from '../../server/src/intelligence/evidence-cache.js';
import { normalizeTenantId } from '../../server/src/runtime/tenant-context.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const RESULTS = [{ title: 'Electrolysis yield', url: 'https://lab.example-notes.net/x', snippet: 'measured yield' }];

async function main(): Promise<void> {
  console.log('\n=== LEARNED-SEARCH-RECALL ===');
  initDb();
  const t1 = `learn-a-${Date.now()}`;
  const t2 = `learn-b-${Date.now()}`;
  createTenant(t1, 'Learn A', 'standard');
  createTenant(t2, 'Learn B', 'standard');

  // LS-01: remember → recall returns the stored results (no re-search).
  rememberLearnedSearch(t1, 'hydrogen yield from electrolysis', RESULTS);
  const r1 = recallLearnedSearch<typeof RESULTS>(t1, 'hydrogen yield from electrolysis');
  check('LS-01 a remembered task recalls its results', r1.hit === true && r1.hit && r1.results[0].url === RESULTS[0].url);

  // LS-02: normalized key — case/whitespace variance still hits (same task, phrased loosely).
  const r2 = recallLearnedSearch(t1, '  Hydrogen Yield From Electrolysis  ');
  check('LS-02 recall is normalized-key (case/whitespace insensitive)', r2.hit === true);

  // LS-03: a different task misses (no false recall).
  const r3 = recallLearnedSearch(t1, 'boiling point of mercury');
  check('LS-03 an unlearned task misses', r3.hit === false);

  // LS-04: tenant isolation — t2 cannot recall t1's learning.
  const r4 = recallLearnedSearch(t2, 'hydrogen yield from electrolysis');
  check('LS-04 recall is tenant-isolated (no cross-tenant bleed)', r4.hit === false);

  // LS-05: monthly expiry — a remember stamped a month+ ago is not recalled (stale re-arms).
  const longAgo = Date.now() - (LEARNED_SEARCH_TTL_MS + 60_000);
  rememberLearnedSearch(t1, 'stale task', RESULTS, longAgo);
  const r5 = recallLearnedSearch(t1, 'stale task');
  check('LS-05 an expired (month-old) entry is not recalled', r5.hit === false);
  const pruned = pruneExpiredLearnedSearch();
  check('LS-05b prune removes the expired row', pruned.removed >= 1, `removed=${pruned.removed}`);

  // LS-06: DURABILITY (the "it doesn't forget" property) — open a SEPARATE physical connection
  // to the SAME db file and read the learning straight from disk. If it lived in a process Map
  // this row would not exist. This is exactly how order-persistence proves restart survival.
  const dbPath = getGovernanceStorage().path;
  const reopened = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = reopened.prepare(
      `SELECT results_json FROM learned_search WHERE tenant_id = ? AND query_key = ?`,
    ).get(normalizeTenantId(t1), cacheKey('hydrogen yield from electrolysis')) as { results_json?: string } | undefined;
    const parsed = row?.results_json ? JSON.parse(row.results_json) : null;
    check('LS-06 learning SURVIVES on disk via an independent connection (does not forget across restart)',
      Array.isArray(parsed) && parsed[0]?.url === RESULTS[0].url, `disk-row=${row?.results_json ? 'present' : 'missing'}`);
  } finally {
    reopened.close();
  }

  // ── LA: the ANSWER tier — the full synthesized answer is retained and recalled. ──
  const ANSWER = { grounded: true, query: 'deepest lake', answer: 'Lake Baikal is the deepest lake.', sources: [{ url: 'https://x.example-facts.net/baikal', title: 'Baikal' }] };
  rememberLearnedAnswer('primary', 'what is the deepest lake in the world', ANSWER);
  const la1 = recallLearnedAnswer<typeof ANSWER>('primary', 'what is the deepest lake in the world');
  check('LA-01 a remembered ANSWER recalls its full synthesis', la1.hit === true && la1.hit && la1.answer.answer === ANSWER.answer);
  check('LA-02 answer recall is normalized-key', recallLearnedAnswer('primary', '  What Is The Deepest Lake In The World  ').hit === true);
  check('LA-03 an unlearned question misses', recallLearnedAnswer('primary', 'height of mount fuji').hit === false);
  // Cross-tenant isolation: a durable answer stored under one tenant must NOT be recallable by another —
  // a grounded query can carry tenant-specific text (a customer name/email), so answers are partitioned.
  check('LA-03b a durable answer never crosses tenants', recallLearnedAnswer(t1, 'what is the deepest lake in the world').hit === false);
  // Durability: read the answer straight off disk via an independent connection (by tenant + exact query,
  // since the row key is the order-preserving answerKey, not the search cacheKey).
  const adbPath = getGovernanceStorage().path;
  const areopened = new DatabaseSync(adbPath, { readOnly: true });
  try {
    const arow = areopened.prepare(`SELECT answer_json FROM learned_answer WHERE tenant_id = ? AND query = ?`)
      .get('primary', 'what is the deepest lake in the world') as { answer_json?: string } | undefined;
    const aparsed = arow?.answer_json ? JSON.parse(arow.answer_json) : null;
    check('LA-04 the ANSWER survives on disk (does not forget across restart)', aparsed?.answer === ANSWER.answer);
  } finally {
    areopened.close();
  }

  // ── FG: forget (re-arm) — a wrong remembered entry can be dropped on command. ──
  rememberLearnedAnswer('primary', 'what year did the treaty get signed', ANSWER);
  check('FG-01 the answer is recalled before forgetting', recallLearnedAnswer('primary', 'what year did the treaty get signed').hit === true);
  const forgot = forgetLearnedAnswer('primary', 'what year did the treaty get signed');
  check('FG-02 forget removes the answer row', forgot.removed === 1);
  check('FG-03 a forgotten answer no longer recalls', recallLearnedAnswer('primary', 'what year did the treaty get signed').hit === false);
  // search-tier forget is tenant-scoped
  const ft = `forget-tenant-${Date.now()}`;
  createTenant(ft, 'Forget Tenant', 'standard');
  rememberLearnedSearch(ft, 'obsolete task', RESULTS);
  check('FG-04 the search entry recalls before forgetting', recallLearnedSearch(ft, 'obsolete task').hit === true);
  check('FG-05 forgetLearnedSearch removes it', forgetLearnedSearch(ft, 'obsolete task').removed === 1 && recallLearnedSearch(ft, 'obsolete task').hit === false);
  check('FG-06 forgetting an unknown entry is a harmless no-op', forgetLearnedAnswer('primary', 'never stored this').removed === 0);

  console.log(`\nlearned-search-recall ${passed}/18`);
  if (passed !== 18) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== LEARNED-SEARCH-RECALL: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
