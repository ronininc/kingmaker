#!/usr/bin/env tsx
/**
 * EMBEDDER PROVISIONING READINESS — the unified embedder is wired & ready for weights.
 *
 * Proves the grounding semantic re-rank path is ready for weight-provision WITHOUT
 * downloading anything:
 *   1. The provisioning readout reports the wired seam, the resolved weights dir, the
 *      DORMANT_UNTIL_WEIGHTS status when weights are absent, and the consent-gated
 *      install command — a pure disclosure, no network, no model load.
 *   2. The advisory re-rank is a FAIL-SAFE no-op with no embedder (keyword order intact)
 *      — so an unprovisioned host grounds correctly, never gated by the embedder.
 *   3. Given a (synthetic) embedder, the SAME re-rank reorders by similarity — proving
 *      the seam is genuinely wired and lights up the instant real weights load.
 *   4. The re-rank NEVER drops or adds a passage (advisory reorder-only).
 *
 * No weights are fetched. Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/embedder-provisioning-readiness/run.ts
 */
import assert from 'node:assert/strict';
import { semanticRerank } from '../../server/src/intelligence/grounded-answer.ts';
import { describeEmbedderProvisioning, resolveEmbedderWeightsDir } from '../../server/src/intelligence/embedder-provisioning.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

// ── 1. Provisioning disclosure (pure, no download) ───────────────────────────────
{
  const env = { SOLOMON_STATIC_EMBEDDING_DIR: '/nonexistent/embedder/weights/dir' } as NodeJS.ProcessEnv;
  const prov = describeEmbedderProvisioning(env);
  assert.equal(prov.wired, true, 'seam is wired regardless of weights');
  assert.equal(prov.weightsPresent, false, 'no weights at a nonexistent dir');
  assert.equal(prov.status, 'DORMANT_UNTIL_WEIGHTS');
  assert.equal(prov.advisoryOnly, true);
  assert.equal(prov.consentGated, true);
  // Fresh-install fix (item 7): bootstrap:embeddings is a SERVER script — from the repo root, where an operator reads
  // the disclosure, `npm run bootstrap:embeddings` does not exist. The disclosed command must run from the root.
  assert.equal(prov.provisionCommand, 'npm --prefix server run bootstrap:embeddings');
  assert.match(prov.disclosure, /npm --prefix server run bootstrap:embeddings/);
  assert.equal(resolveEmbedderWeightsDir(env), '/nonexistent/embedder/weights/dir', 'override dir resolves');
  assert.match(prov.disclosure, /NOT downloaded here|DORMANT/);
}
ok('EP-01 discloses wired-but-dormant provisioning + consent-gated install (no download)');

// ── 2. Advisory re-rank is a fail-safe no-op with no embedder ────────────────────
const passages = [
  { text: 'alpha passage about rivers' },
  { text: 'beta passage about mountains' },
  { text: 'gamma passage about deserts' },
];
{
  // embedder explicitly null → no reorder, exact same order and membership.
  const out = semanticRerank('mountains', passages, null);
  assert.deepEqual(out.map((p) => p.text), passages.map((p) => p.text), 'no embedder → keyword order preserved');
}
ok('EP-02 the advisory re-rank is a fail-safe no-op when no embedder is provisioned');

// ── 3. With a synthetic embedder the SAME seam reorders by similarity ────────────
{
  // A deterministic toy embedder: vector = [count of the query word, length]. The query
  // "mountains" makes the 'beta … mountains' passage most similar, so it must sort first.
  const embedder = (text: string): Float32Array => {
    const t = String(text).toLowerCase();
    const mountains = (t.match(/mountains/g) || []).length;
    const rivers = (t.match(/rivers/g) || []).length;
    return Float32Array.from([mountains * 10 + rivers, 1]);
  };
  const out = semanticRerank('mountains', passages, embedder);
  assert.equal(out[0].text, 'beta passage about mountains', 'the mountains passage ranks first once an embedder exists');
  // 4. reorder-only: exact same membership, no drop/add.
  assert.equal(out.length, passages.length, 're-rank never changes the passage count');
  assert.deepEqual([...out.map((p) => p.text)].sort(), [...passages.map((p) => p.text)].sort(), 'same set, only reordered');
}
ok('EP-03 with an embedder the wired seam reorders by similarity — ready the instant weights load');
ok('EP-04 the re-rank is reorder-only — it never drops or adds a passage (advisory, never a gate)');

console.log(`\nEMBEDDER_PROVISIONING_READINESS PASS · ${passed} checks · unified embedder wired & ready for consent-gated weight-provision (none downloaded)`);
