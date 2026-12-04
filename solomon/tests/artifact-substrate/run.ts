#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import {
  putArtifact,
  getArtifact,
  listArtifacts,
  type ArtifactRecord,
} from '../../server/src/storage/artifact-substrate.js';

// THE ARTIFACT SUBSTRATE — proof that one engine's output is retrievable and
// consumable as another engine's input, tenant-scoped and fail-closed.
//
// This is gate-sensitive by construction: every assertion routes through the real
// putArtifact/getArtifact/listArtifacts API against a real SQLite store. Remove
// the substrate (or drop the tenant scoping) and these fail rather than pass.
//
//   1. A CodeGen artifact is put, then RETRIEVED by id by a DIFFERENT engine role
//      (Titan) which gets back the EXACT payload and kind — cross-engine handoff.
//   2. Titan consumes it and produces a titan_media artifact that references the
//      source; the substrate now lists BOTH under the tenant.
//   3. A cross-tenant read FAILS CLOSED — the id is real but owned by another
//      tenant, so the reader gets null, never the record.
//   4. A missing id returns null — not a throw, not a fabricated record.
//   5. An artifact that references nothing (no payload, no ref) is REJECTED.

let passed = 0;
const check = (name: string, fn: () => void): void => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

interface CodegenSitePayload {
  projectName: string;
  files: Array<{ path: string; contentHash: string }>;
  entryHtml: string;
}

async function main(): Promise<void> {
  initDb();
  const tenantA = `art-a-${Date.now()}`;
  const tenantB = `art-b-${Date.now()}`;
  createTenant(tenantA, 'Artifact Substrate Tenant A', 'standard');
  createTenant(tenantB, 'Artifact Substrate Tenant B', 'standard');

  // ── 1. CodeGen produces a site artifact; Titan retrieves it by id ────────────
  const sitePayload: CodegenSitePayload = {
    projectName: 'vitos-menu',
    files: [
      { path: 'index.html', contentHash: 'a1b2c3' },
      { path: 'styles.css', contentHash: 'd4e5f6' },
    ],
    entryHtml: '<!doctype html><title>Vito\'s</title>',
  };

  const codegenArtifactId = putArtifact({
    tenantId: tenantA,
    kind: 'codegen_site',
    producedBy: 'codegen',
    payload: sitePayload,
    metadata: { revision: 7, title: "Vito's menu site" },
    producedByUserId: 'operator-a',
  });

  check('putArtifact returns a stable, addressable id', () => {
    assert.equal(typeof codegenArtifactId, 'string');
    assert.ok(codegenArtifactId.length > 0, 'an artifact must have an id to be addressable');
  });

  // The SECOND reader is a DIFFERENT engine role than the producer. This is the
  // whole point of the substrate: Titan did not run CodeGen, it just holds the id.
  const asTitanReads = getArtifact<CodegenSitePayload>(codegenArtifactId, tenantA);

  check('a different engine role retrieves the exact payload and kind by id', () => {
    assert.ok(asTitanReads, 'the artifact must be retrievable by id');
    const record = asTitanReads as ArtifactRecord<CodegenSitePayload>;
    assert.equal(record.kind, 'codegen_site', 'the reader gets the producer-declared kind');
    assert.equal(record.producedBy, 'codegen', 'provenance names the producing engine');
    // EXACT payload — deep-equal, not a paraphrase or a summary.
    assert.deepEqual(record.payload, sitePayload, 'the consumer gets the exact payload the producer wrote');
    assert.equal(record.payload?.files.length, 2, 'nested structure survives the round trip');
    assert.equal(record.metadata.revision, 7, 'metadata rides along for consumers');
    assert.ok(record.auditEventId && record.auditEventId.length > 0, 'the write is backed by a governed audit event');
  });

  // ── 2. Titan CONSUMES the retrieved payload and emits its own artifact ───────
  const consumed = getArtifact<CodegenSitePayload>(codegenArtifactId, tenantA);
  assert.ok(consumed, 'precondition: source artifact retrievable');
  const titanArtifactId = putArtifact({
    tenantId: tenantA,
    kind: 'titan_media',
    producedBy: 'titan',
    // Titan's output is DERIVED from the CodeGen payload it just read — real consumption.
    payload: { renderedFrom: consumed!.payload?.projectName, frames: 24, sourceArtifactId: codegenArtifactId },
    ref: `render://${codegenArtifactId}/preview.mp4`,
    producedByUserId: 'operator-a',
  });

  check('the consuming engine can persist a derived artifact referencing the source', () => {
    const media = getArtifact<{ renderedFrom: string; sourceArtifactId: string }>(titanArtifactId, tenantA);
    assert.ok(media, 'the derived artifact is retrievable');
    assert.equal(media!.kind, 'titan_media');
    assert.equal(media!.payload?.renderedFrom, 'vitos-menu', 'the derived output carries data read from the source artifact');
    assert.equal(media!.payload?.sourceArtifactId, codegenArtifactId, 'the derived artifact points back at its input');
    assert.equal(media!.ref, `render://${codegenArtifactId}/preview.mp4`, 'a ref-carrying artifact keeps its ref');
  });

  check('listArtifacts surfaces both engines\' outputs under the tenant, filterable by kind', () => {
    const all = listArtifacts({ tenantId: tenantA });
    assert.ok(all.length >= 2, 'both the codegen and titan artifacts are listed');
    const ids = all.map((a) => a.artifactId);
    assert.ok(ids.includes(codegenArtifactId) && ids.includes(titanArtifactId));
    const onlyCodegen = listArtifacts({ tenantId: tenantA, kind: 'codegen_site' });
    assert.ok(onlyCodegen.every((a) => a.kind === 'codegen_site'), 'kind filter is honored');
    assert.ok(onlyCodegen.some((a) => a.artifactId === codegenArtifactId));
    const onlyTitan = listArtifacts({ tenantId: tenantA, producedBy: 'titan' });
    assert.ok(onlyTitan.every((a) => a.producedBy === 'titan'), 'producer filter is honored');
  });

  // ── 3. Cross-tenant read FAILS CLOSED ────────────────────────────────────────
  check('a cross-tenant read returns null — the id belongs to another tenant', () => {
    const leaked = getArtifact(codegenArtifactId, tenantB);
    assert.equal(leaked, null, 'tenant B must never receive tenant A\'s artifact');
  });

  check('a cross-tenant list never surfaces another tenant\'s artifacts', () => {
    const bList = listArtifacts({ tenantId: tenantB });
    assert.ok(!bList.some((a) => a.artifactId === codegenArtifactId || a.artifactId === titanArtifactId),
      'tenant B\'s listing is empty of tenant A\'s artifacts');
  });

  // ── 4. Missing id returns null (not a throw, not a fabrication) ──────────────
  check('a missing id returns null rather than throwing or fabricating', () => {
    const missing = getArtifact('sol_art_does_not_exist_0000', tenantA);
    assert.equal(missing, null);
  });

  // ── 5. An artifact that references nothing is rejected ───────────────────────
  check('an artifact with neither payload nor ref is rejected (fail closed)', () => {
    assert.throws(
      () => putArtifact({ tenantId: tenantA, kind: 'evidence_packet', producedBy: 'evidence' }),
      /FAIL_CLOSED/,
      'an artifact that refers to nothing must not be storable',
    );
  });

  // ── 6. contentHash is a real hash of the content, not a placeholder ──────────
  check('contentHash is deterministic over the content and differs across artifacts', () => {
    const a = getArtifact(codegenArtifactId, tenantA);
    const b = getArtifact(titanArtifactId, tenantA);
    assert.ok(a?.contentHash && /^[0-9a-f]{64}$/.test(a.contentHash), 'sha256 hex hash');
    assert.notEqual(a?.contentHash, b?.contentHash, 'different content hashes to different digests');
  });

  console.log(`\nartifact-substrate: ${passed}/${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
