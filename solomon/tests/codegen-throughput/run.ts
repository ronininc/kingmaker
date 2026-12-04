#!/usr/bin/env tsx
/**
 * CODEGEN THROUGHPUT — honest, measured local tokens/sec (never inflated).
 *
 * Proves the pure measurement over Ollama's own generation-timing fields:
 *   1. eval_count / eval_duration(ns) → an exact, honest tok/s.
 *   2. A modest 8GB-box rate (~6 tok/s) is reported as-is, not rounded up.
 *   3. Missing/zero/non-finite timings → measured:false, disclosed, never a fabricated rate.
 *
 * Pure functions only — no Ollama, no network. Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/codegen-throughput/run.ts
 */
import assert from 'node:assert/strict';
import { measureCodegenThroughput } from '../../server/src/runtime/coding/local-codegen-throughput.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

const NS = 1e9;

// ── 1. Exact honest rate: 120 tokens in 2s = 60 tok/s ────────────────────────────
{
  const t = measureCodegenThroughput({ eval_count: 120, eval_duration: 2 * NS });
  assert.equal(t.measured, true);
  assert.equal(t.tokens, 120);
  assert.equal(t.seconds, 2);
  assert.equal(t.tokensPerSecond, 60);
  assert.match(t.summary, /60 tok\/s/);
}
ok('CT-01 computes an exact honest tok/s from eval_count/eval_duration');

// ── 2. A modest ~6 tok/s (the honest 8GB-box truth) is reported as-is ─────────────
{
  // 63 tokens in 10s = 6.3 tok/s — reported truthfully, never rounded up to a nicer number.
  const t = measureCodegenThroughput({ eval_count: 63, eval_duration: 10 * NS });
  assert.equal(t.tokensPerSecond, 6.3, 'a modest rate is reported exactly, not inflated');
  assert.ok(t.tokensPerSecond < 7, 'never inflated past the measured value');
}
ok('CT-02 a modest ~6 tok/s rate is reported honestly, never inflated');

// ── 3. Absent / zero / non-finite timings → measured:false, never fabricated ──────
for (const bad of [
  undefined,
  null,
  {},
  { eval_count: 100 },                       // no duration
  { eval_duration: 5 * NS },                 // no count
  { eval_count: 0, eval_duration: 5 * NS },  // zero tokens
  { eval_count: 100, eval_duration: 0 },     // zero duration (no divide-by-zero)
  { eval_count: 'x', eval_duration: 'y' },   // non-numeric
  { eval_count: 100, eval_duration: Number.NaN },
]) {
  const t = measureCodegenThroughput(bad as any);
  assert.equal(t.measured, false, `unmeasured for ${JSON.stringify(bad)}`);
  assert.equal(t.tokensPerSecond, 0, 'no fabricated rate when unmeasured');
  assert.match(t.summary, /unmeasured/);
}
ok('CT-03 absent/zero/non-finite timings disclose measured:false — never a guessed rate');

console.log(`\nCODEGEN_THROUGHPUT PASS · ${passed} checks · local codegen speed is measured from Ollama's own timings, reported honestly`);
