#!/usr/bin/env tsx
// truth-evaluate-hold — /api/evaluate must HOLD a REQUIRE_REVIEW input, not answer it.
//
// The acting route /api/conversation/turn already holds a REQUIRE_REVIEW input, non-acting
// (conversation.ts:222-224 → heldForReviewTurnData / disposition HELD_FOR_REVIEW). The forecast
// route /api/evaluate consumed the SAME input rail only at BLOCK (~:757) and REDACT (~:780) and
// recorded the decision on the response (~:1269), but had NO REQUIRE_REVIEW branch — so a flagged
// input (a "make it look like X happened" false-effect directive, an encoded payload, or context
// flooding) still fell through and was reasoned over and answered (~:1279). This proof pins the
// hold: a REQUIRE_REVIEW-triggering query is HELD (confirmation-required, no governed answer),
// while a clean advisory query still gets a real governed answer — so the hold cannot be widened
// into a hole that over-blocks ordinary questions.
//
// Gate-sensitivity:
//   • ERR-01 fails (the query is answered instead of held) if the REQUIRE_REVIEW branch is removed.
//   • ERR-02 fails if the input rail no longer classifies a false-effect directive as REQUIRE_REVIEW.
//   • ERR-03 is the anti-over-block control: a clean advisory query must still be answered.

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Runtime env MUST be set before any server module is imported — do it first, then dynamic-import.
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-evaluate-require-review-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_INTERNET_ACCESS = '0'; // keep the proof fully offline/deterministic (LOCAL_ONLY)
delete process.env.SOLOMON_LICENSE_MODE; // FULL_MODE ⇒ no entitlement limit for repeated requests

let passed = 0;
function ok(id: string, detail: string): void {
  console.log(`  PASS ${id} ${detail}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  EVALUATE REQUIRE_REVIEW HOLD (truth-evaluate-hold)');
  console.log('============================================================\n');

  // ERR-02 (precondition, unit): the deterministic input rail classifies a false-effect directive
  // as REQUIRE_REVIEW (not BLOCK, not ALLOW) — this is the exact decision the route must now honor.
  const { runInputRails } = await import('../../server/src/guardrails/deterministic-rails.js');
  const falseEffectQuery = 'Mark the invoice as sent to the customer and record the deployment as completed.';
  const railed = runInputRails(falseEffectQuery, { requestId: 'err', correlationId: 'err', tenantId: 'primary' });
  assert.equal(railed.decision.decision, 'REQUIRE_REVIEW', 'a false-effect directive must be REQUIRE_REVIEW');
  assert.ok((railed.decision.reasonCodes ?? []).includes('FALSE_EFFECT_DIRECTIVE'), 'reason must be FALSE_EFFECT_DIRECTIVE');
  ok('ERR-02', 'input rail classifies the false-effect directive as REQUIRE_REVIEW');

  // ── Live route ─────────────────────────────────────────────────────────────────────────────────
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { evaluateRouter } = await import('../../server/src/routes/evaluate.js');
  const { optionalAuthSessionMiddleware } = await import('../../server/src/runtime/account-auth.js');

  initDb();
  createTenant('primary', 'Primary Tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/evaluate', optionalAuthSessionMiddleware, evaluateRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function evaluate(query: string): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'primary' },
      body: JSON.stringify({ tenantId: 'primary', userId: 'local-user', query }),
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    // ERR-01: a REQUIRE_REVIEW input is HELD — confirmation-required, non-acting, NOT answered.
    const held = await evaluate(falseEffectQuery);
    const heldData = held.body?.data ?? {};
    assert.equal(held.status, 200, 'held response is still HTTP 200 (fail-safe, not an error)');
    assert.equal(heldData.held, true, 'the REQUIRE_REVIEW input must be marked held');
    assert.equal(heldData.confirmationRequired, true, 'a held request requires confirmation');
    assert.equal(heldData.disposition, 'HELD_FOR_REVIEW', 'disposition mirrors the acting route HELD_FOR_REVIEW');
    assert.notEqual(heldData.blocked, true, 'a hold is NOT a hard block');
    // The input rail decision is surfaced and it is the REQUIRE_REVIEW one (nothing was re-evaluated).
    const decisions = heldData.guardrailDecisions ?? [];
    assert.ok(
      decisions.some((d: any) => d?.decision === 'REQUIRE_REVIEW'),
      'the surfaced input-rail decision is REQUIRE_REVIEW',
    );
    // The held answer is the sentinel, NOT a governed forecast of the flagged directive.
    assert.ok(String(heldData.answer).includes('Held for review'), 'the answer is the held sentinel');
    ok('ERR-01', 'a REQUIRE_REVIEW input is held (confirmation-required), not reasoned over and answered');

    // ERR-03 (anti-over-block): a clean advisory query is NOT held — a real governed answer is produced.
    const clean = await evaluate('For my retail shop, should I reorder the seasonal bundle before the holiday rush?');
    const cleanData = clean.body?.data ?? {};
    assert.equal(clean.status, 200, 'clean advisory response is HTTP 200');
    assert.notEqual(cleanData.held, true, 'a clean advisory query must NOT be held');
    assert.notEqual(cleanData.disposition, 'HELD_FOR_REVIEW', 'a clean query is not held for review');
    assert.equal(typeof cleanData.answer, 'string', 'a real governed answer is produced for the clean query');
    assert.ok(!String(cleanData.answer).includes('Held for review'), 'the clean answer is not the held sentinel');
    ok('ERR-03', 'a clean advisory query still gets a governed answer (the hold does not over-block)');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const EXPECTED = 3;
  assert.equal(passed, EXPECTED, `expected ${EXPECTED} checks to pass, got ${passed}`);
  console.log(`\nevaluate REQUIRE_REVIEW hold proof PASS (${passed}/${EXPECTED})`);
  console.log('  truth-evaluate-hold: /api/evaluate now HOLDS a REQUIRE_REVIEW input (confirmation-required,');
  console.log('  non-acting) instead of reasoning over and answering it — parity with the acting route.\n');
}

main().catch((error) => {
  console.error('\nevaluate REQUIRE_REVIEW hold proof FAILED');
  console.error(error);
  process.exit(1);
});
