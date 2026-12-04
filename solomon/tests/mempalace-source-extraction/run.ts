#!/usr/bin/env tsx
// MEM-PALACE SOURCE EXTRACTION — proves an ACCEPTED evidence source is folded into Solomon's local
// governed memory as its OWN retrievable knowledge (the verified passage + provenance), and recalls
// on a future query — the mechanism by which Solomon gets faster the more it has verified. Also
// proves the governance guards: no receipt / no passage is refused, and a STALE source auto-expires.
// Deterministic: lexical SQLite recall, no model, no network.

import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('mempalace-source-extraction');

let passed = 0;
const check = (n: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { passed += 1; console.log(`  PASS ${n}`); });

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { rememberAcceptedSourceInPalace, recallFromPalace } = await import('../../server/src/runtime/mempalace-solomon-adapter.js');

  const room = 'evidence-extraction-proof';
  const passage = 'The Sonoran hot dog originated in Hermosillo and is wrapped in mesquite bacon before grilling.';
  const base = { tenantId: 'primary', userId: 'local-user', room, drawer: 'conductor' as const };

  // 1 — file an accepted source, then recall it by its passage terms.
  await check('MSE-01 an accepted source is filed and recalls on a future query', async () => {
    const entry = await rememberAcceptedSourceInPalace({
      ...base,
      source: { url: 'https://example.org/sonoran-dogs', title: 'Sonoran Dogs', publisher: 'Example Food', relevantPassage: passage, authorityStatus: 'AUTHORITATIVE', freshnessStatus: 'CURRENT', proofId: 'web:proof-sonoran-1', sourceHash: 'sha256:sonoran-hash-1' },
    });
    assert.ok(entry.memoryId, 'a palace entry was created');
    assert.ok(entry.evidenceReceiptIds.includes('web:proof-sonoran-1'));

    const recall = await recallFromPalace({ tenantId: 'primary', room, drawer: 'conductor', query: 'Sonoran hot dog mesquite bacon Hermosillo', semantic: false });
    assert.ok(recall.entries.length >= 1, 'the filed source recalls');
    const hit = recall.entries.find((e) => e.verbatim.includes('mesquite bacon'));
    assert.ok(hit, 'the recalled entry carries the verified passage');
    assert.match(hit!.verbatim, /^SOURCE .*\[ACCEPTED · AUTHORITATIVE · CURRENT\]/, 'it is a source card, not a Q&A pair');
  });

  // 2 — governance: a source with no receipt is refused (a memory must be evidence-anchored).
  await check('MSE-02 refuses a source with no proof/hash receipt', async () => {
    await assert.rejects(
      () => rememberAcceptedSourceInPalace({ ...base, source: { url: 'https://x/y', relevantPassage: passage } }),
      /MEMPALACE_ACCEPTED_SOURCE_RECEIPT_REQUIRED/,
    );
  });

  // 3 — governance: an empty passage is refused (never file a citation with no cited text).
  await check('MSE-03 refuses a source with no passage', async () => {
    await assert.rejects(
      () => rememberAcceptedSourceInPalace({ ...base, source: { url: 'https://x/y', relevantPassage: '   ', proofId: 'web:p2' } }),
      /MEMPALACE_ACCEPTED_SOURCE_PASSAGE_REQUIRED/,
    );
  });

  // 4 — a STALE current-events source is filed with an expiry (verify-once / monthly re-arm).
  await check('MSE-04 a STALE source is filed with a validUntil so recall auto-expires', async () => {
    const entry = await rememberAcceptedSourceInPalace({
      ...base,
      source: { url: 'https://news/stale', relevantPassage: 'A stale market figure from last quarter.', freshnessStatus: 'STALE', proofId: 'web:stale-1' },
    });
    assert.ok(entry.validUntil, 'a stale source carries an expiry');
    assert.ok(Date.parse(entry.validUntil!) > Date.now(), 'the expiry is in the future');
  });

  console.log(`\nMEM-PALACE SOURCE EXTRACTION: ${passed}/4 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
