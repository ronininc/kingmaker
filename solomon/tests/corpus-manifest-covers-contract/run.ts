#!/usr/bin/env tsx
// Proves ONE provisioning run can provision the WHOLE required library (Codex finding: knowledge-provision
// required fields). The presence gate (desktop/knowledge-provision.mjs knowledgeStatus) requires every
// non-optional field in contracts/knowledge-fields.json; before, the bootstrap manifest covered only 6 of
// them, so world-history / philosophy / engine-codegen / engine-titan / engine-fabrication / encyclopedia
// could NEVER provision and knowledgeStatus() could never reach PRESENT even after a full download.
//
// This asserts EVERY required contract field has at least one CONFIRMED (licence-verified, fetchable) source
// in the bootstrap TIER1 manifest, OR is a SEEDED field installed by a provisioning seed stage from
// repo-committed knowledge — i.e. one `runKnowledgeProvision()` pass now provisions all of them.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TIER1 } from '../../scripts/solomon-bootstrap-corpus.mjs';
import { SEEDED_FIELDS } from '../../desktop/knowledge-provision.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const contract = JSON.parse(readFileSync(join(HERE, '..', '..', 'contracts', 'knowledge-fields.json'), 'utf8'));
const requiredFields: string[] = contract.fields.filter((f: any) => !f.optional).map((f: any) => f.field ?? f.subdir);

// A field is COVERED when the manifest has ≥1 entry for it that carries ≥1 confirmed source (a source is
// fetched only when the entry OR the source is confirmed:true — the same gate the downloader applies).
function confirmedSourceCount(field: string): number {
  let n = 0;
  for (const entry of TIER1 as any[]) {
    if (entry.field !== field || !entry.license) continue;
    for (const s of entry.sources ?? []) if ((s.confirmed ?? entry.confirmed) === true) n += 1;
  }
  return n;
}

// A SEEDED field is provisioned from Solomon's own repo-committed knowledge by a provisioning seed stage
// (desktop/knowledge-provision.mjs SEEDED_FIELDS), not downloaded. It is covered only if that stage can
// really run: the seed script exists, its payload has at least one claims.json, AND the packaged build
// ships both (the seed resolves its payload at scripts/../knowledge-seeds/<field>).
const REPO = join(HERE, '..', '..');
const buildAssets = readFileSync(join(REPO, 'desktop', 'build-desktop-assets.mjs'), 'utf8');
function seededCovered(field: string): boolean {
  const script = (SEEDED_FIELDS as Record<string, string>)[field];
  if (!script) return false;
  assert.ok(existsSync(join(REPO, 'scripts', script)), `seed script for ${field} is missing: scripts/${script}`);
  const payload = join(REPO, 'knowledge-seeds', field);
  const clusters = existsSync(payload) ? readdirSync(payload).filter((c) => existsSync(join(payload, c, 'claims.json'))) : [];
  assert.ok(clusters.length > 0, `seeded field ${field} has no knowledge-seeds/${field}/<cluster>/claims.json payload`);
  assert.ok(buildAssets.includes(`'scripts', '${script}'`), `the packaged build does not ship scripts/${script}`);
  assert.ok(buildAssets.includes(`'knowledge-seeds', '${field}'`), `the packaged build does not ship knowledge-seeds/${field}`);
  return true;
}

let passed = 0;
console.log(`Required contract fields (${requiredFields.length}): ${requiredFields.join(', ')}\n`);
for (const field of requiredFields) {
  if (seededCovered(field)) {
    console.log(`  ok  ${field} — seeded by scripts/${(SEEDED_FIELDS as Record<string, string>)[field]} (repo-committed, shipped in the packaged build)`);
    passed += 1;
    continue;
  }
  const n = confirmedSourceCount(field);
  assert.ok(n >= 1, `required field "${field}" has NO confirmed source in the bootstrap manifest and no seed stage — one download can never provision it (presence gate stuck below PRESENT)`);
  console.log(`  ok  ${field} — ${n} confirmed source${n === 1 ? '' : 's'}`);
  passed += 1;
}

// Guard: the six v2 fields the finding named must specifically be covered (not just the original six).
for (const field of ['world-history', 'philosophy', 'engine-codegen', 'engine-titan', 'engine-fabrication', 'encyclopedia']) {
  assert.ok(requiredFields.includes(field), `guard: ${field} must be a required contract field for this test to be meaningful`);
  assert.ok(confirmedSourceCount(field) >= 1, `the v2 field ${field} must now have a confirmed manifest source`);
}

// Every manifest entry that is fetched must carry a licence (fail-closed) — no unlicensed download can slip in.
for (const entry of TIER1 as any[]) {
  const anyConfirmed = (entry.sources ?? []).some((s: any) => (s.confirmed ?? entry.confirmed) === true);
  if (anyConfirmed) assert.ok(typeof entry.license === 'string' && entry.license.trim().length > 0, `manifest entry ${entry.id} fetches sources but records NO licence (fail-closed violation)`);
}

console.log(`\ncorpus-manifest-covers-contract: ${passed}/${requiredFields.length} required fields covered by a confirmed source · one provisioning run reaches PRESENT`);
