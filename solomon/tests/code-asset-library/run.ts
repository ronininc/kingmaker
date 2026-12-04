#!/usr/bin/env tsx
// CODE ASSET LIBRARY PROOF — the construction-first ingestion gate + retrieval-by-goal seam. The 8GB floor
// proved no clean local model authors validated code here, so a curated library of VETTED, licence-clean
// parts + retrieval IS the path. This proves the two things that make that library trustworthy:
//   (1) INGESTION GATE — a part enters only with a recorded PERMISSIVE LICENCE *and* a PASSING CHECK. An
//       asset with no licence, a non-permissive licence, no check, or a FAILED check is REFUSED. A valid
//       part (permissive licence + a check that passed) is admitted and its passing proof is persisted.
//   (2) RETRIEVAL BY GOAL — the compose lane pulls parts by a natural-language GOAL (not an exact key), so
//       the model wires vetted parts instead of authoring them; a valid part is retrievable by its goal.
// Fails-before / passes-after: ingestCodeAsset + findCodeAssetsByGoal do not exist on origin/main.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResultsHarness } from '../meta-governance/setup.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'code-asset-lib-'));

async function main(): Promise<void> {
  const h = createResultsHarness('CODE ASSET LIBRARY — INGESTION GATE + RETRIEVAL BY GOAL');
  h.start();

  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const store = await import('../../server/src/runtime/code-asset-store.js');
  const seed = await import('../../server/src/runtime/code-asset-seed.js');

  const pass = () => ({ passed: true, check: 'node:test', cases: 3, ref: 'inline' });
  const base = {
    category: 'util' as const, name: 'Slugify string', runtime: 'node',
    capability: 'slugify-string', provides: 'slugify(text: string): string',
    provenance: 'acquired' as const, body: 'export function slugify(t){return String(t).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");}',
    tags: ['slug', 'url', 'string'],
  };

  // ── 1. INGESTION GATE — LICENCE ────────────────────────────────────────────────
  const noLicense = await store.ingestCodeAsset({ ...base, id: 'ing-no-license', license: '', validate: pass });
  h.check('GATE-01 no licence → REFUSED', noLicense.stored === false && /licence/i.test(noLicense.reason ?? ''), `stored=${noLicense.stored} reason="${noLicense.reason ?? ''}"`);

  const gpl = await store.ingestCodeAsset({ ...base, id: 'ing-gpl', license: 'GPL-3.0', validate: pass });
  h.check('GATE-02 non-permissive licence → REFUSED', gpl.stored === false && /permissive/i.test(gpl.reason ?? ''), `stored=${gpl.stored} reason="${gpl.reason ?? ''}"`);

  // ── 2. INGESTION GATE — PASSING CHECK ──────────────────────────────────────────
  const noCheck = await store.ingestCodeAsset({ ...base, id: 'ing-no-check', license: 'MIT' });
  h.check('GATE-03 permissive licence but NO check → REFUSED', noCheck.stored === false && /passing check|proof|validate/i.test(noCheck.reason ?? ''), `stored=${noCheck.stored} reason="${noCheck.reason ?? ''}"`);

  const failedCheck = await store.ingestCodeAsset({ ...base, id: 'ing-failed', license: 'MIT', validate: () => ({ passed: false, check: 'node:test' }) });
  h.check('GATE-04 check that FAILED → REFUSED', failedCheck.stored === false && !store.getCodeAsset('ing-failed'), `stored=${failedCheck.stored}, not persisted=${!store.getCodeAsset('ing-failed')}`);

  const threw = await store.ingestCodeAsset({ ...base, id: 'ing-threw', license: 'MIT', validate: () => { throw new Error('compile error'); } });
  h.check('GATE-05 check that THREW → REFUSED (not admitted on a crashing validator)', threw.stored === false && !store.getCodeAsset('ing-threw'), `stored=${threw.stored} reason="${threw.reason ?? ''}"`);

  // ── 3. INGESTION GATE — VALID PART ADMITTED, PROOF PERSISTED ────────────────────
  const good = await store.ingestCodeAsset({ ...base, id: 'ing-good', license: 'MIT', validate: () => ({ passed: true, check: 'node:test', cases: 5, ref: 'tests/slugify/run.ts' }) });
  const stored = store.getCodeAsset('ing-good');
  h.check('ADMIT-01 permissive licence + passing check → ADMITTED', good.stored === true && !!stored, `stored=${good.stored}, retrievable=${!!stored}`);
  h.check('ADMIT-02 the passing proof is PERSISTED with the part (licence + check both recorded)', stored?.proof?.passed === true && stored?.proof?.check === 'node:test' && stored?.proof?.cases === 5 && store.PERMISSIVE_LICENSE.test(stored?.license ?? ''), `proof=${JSON.stringify(stored?.proof)} licence=${stored?.license}`);

  const recorded = await store.ingestCodeAsset({ ...base, id: 'ing-recorded', capability: 'kebab-case', name: 'Kebab case', license: 'Apache-2.0', proof: { check: 'ci-run-4821', passed: true, cases: 2, checkedAt: Date.now() } });
  h.check('ADMIT-03 a PRE-RECORDED passing proof is also accepted (no re-run needed)', recorded.stored === true && store.getCodeAsset('ing-recorded')?.proof?.check === 'ci-run-4821', `stored=${recorded.stored}`);

  // ── 4. RETRIEVAL BY GOAL — a valid part is retrievable by its goal ──────────────
  const byGoal = store.findCodeAssetsByGoal('slugify a string into a url slug');
  h.check('GOAL-01 the ingested valid part is RETRIEVABLE BY GOAL (top hit)', byGoal.length > 0 && byGoal[0].id === 'ing-good' && byGoal[0].score > 0, `top="${byGoal[0]?.capability}" score=${byGoal[0]?.score} n=${byGoal.length}`);

  // ── 5. RETRIEVAL BY GOAL over the seeded base library (the compose seam) ────────
  seed.seedBaseCodeAssets();
  const wordGoal = store.findCodeAssetsByGoal('count the most common words in a text file');
  h.check('GOAL-02 a build GOAL resolves to the vetted part that supplies it (no exact key needed)', wordGoal.some((a) => a.capability === 'count-word-frequency') && wordGoal[0].capability === 'count-word-frequency', `top="${wordGoal[0]?.capability}" all=[${wordGoal.map((a) => a.capability).join(',')}]`);
  const fibGoal = store.findCodeAssetsByGoal('generate a fibonacci sequence of numbers');
  h.check('GOAL-03 a different goal ranks the right part first', fibGoal[0]?.capability === 'fibonacci-sequence', `top="${fibGoal[0]?.capability}"`);

  // requireProof restricts the pool to parts carrying a recorded passing check. A part inserted via the
  // low-level primitive WITHOUT a proof must be excluded — only construction-verified parts compose.
  store.registerCodeAsset({ id: 'unproven-slug', category: 'util', name: 'Unproven slug', runtime: 'node', capability: 'slugify-string', provides: 'slug()', provenance: 'authored', license: 'MIT', body: 'x', tags: ['slug', 'url'] });
  const provenOnly = store.findCodeAssetsByGoal('slugify a string into a url slug', { requireProof: true });
  h.check('GOAL-04 requireProof returns ONLY parts with a recorded passing check', provenOnly.some((a) => a.id === 'ing-good') && !provenOnly.some((a) => a.id === 'unproven-slug'), `ids=[${provenOnly.map((a) => a.id).join(',')}]`);

  h.check('GOAL-05 an empty/stopword-only goal returns nothing (no false compose)', store.findCodeAssetsByGoal('the a of to').length === 0 && store.findCodeAssetsByGoal('').length === 0, 'empty goal → []');

  // ── 6. SEED PARTS CARRY RECORDED PROOFS (library obeys its own gate) ────────────
  const seededProof = store.getCodeAsset('util-count-word-frequency')?.proof;
  h.check('SEED-PROOF-01 base library parts carry a recorded passing check + timestamp', seededProof?.passed === true && (seededProof?.checkedAt ?? 0) > 0, `proof=${JSON.stringify(seededProof)}`);

  h.finish();
}

main().catch((error) => { console.error(error instanceof Error ? error.stack ?? error.message : error); process.exit(1); });
