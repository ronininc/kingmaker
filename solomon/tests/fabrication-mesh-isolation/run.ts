#!/usr/bin/env tsx
// FABRICATION-MESH-ISOLATION — a Building-tier caller must NOT qualify another tenant's STL, and a symlink
// under the tenant dir must NOT escape to an external file. The old lexical check (path.resolve, under the
// SHARED runtime root) accepted both. Tests validateTenantStlSource directly — Blender-independent, because
// qualifyImportedStl returns CONFIG_HOLD before its own path checks when Blender is absent.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'fab-iso-'));
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');

const STL = Buffer.from('solid t\nendsolid t\n'); // content is irrelevant — only extension/existence/size matter

async function main(): Promise<void> {
  const { validateTenantStlSource } = await import('../../server/src/runtime/fabrication-toolchain.js');
  const { getFabricationPreviewDir, safeTenantSegment } = await import('../../server/src/utils/runtime-paths.js');
  const previews = getFabricationPreviewDir();

  // tenant-a's OWN STL under its fabrication storage subtree — derived with the SAME collision-safe segment
  // the validator (and every write lane) uses, so this mirrors a real tenant's mesh location.
  const aDir = join(previews, safeTenantSegment('tenant-a', 'default', 80), 'imports');
  mkdirSync(aDir, { recursive: true });
  const aStl = join(aDir, 'own.stl');
  writeFileSync(aStl, STL);

  // legit same-tenant → accepted
  const ok = validateTenantStlSource(aStl, 'tenant-a');
  assert.equal(ok.ok, true, 'FMI-01 a tenant qualifying its OWN STL is accepted (no over-blocking)');

  // (a) cross-tenant: tenant-b naming tenant-a's real STL → rejected
  const cross = validateTenantStlSource(aStl, 'tenant-b');
  assert.equal(cross.ok, false, 'FMI-02 cross-tenant STL is rejected');
  if (!cross.ok) assert.equal(cross.reason, 'SOURCE_MUST_BE_INSIDE_CALLING_TENANT_STORAGE');

  // (b) symlink escape: an external STL, symlinked under tenant-a → rejected (realpath escapes the subtree)
  const externalDir = mkdtempSync(join(tmpdir(), 'fab-ext-'));
  const external = join(externalDir, 'secret.stl');
  writeFileSync(external, STL);
  const link = join(aDir, 'link.stl');
  symlinkSync(external, link);
  const escaped = validateTenantStlSource(link, 'tenant-a');
  assert.equal(escaped.ok, false, 'FMI-03 a symlink whose real target escapes the tenant subtree is rejected');
  if (!escaped.ok) assert.equal(escaped.reason, 'SOURCE_MUST_BE_INSIDE_CALLING_TENANT_STORAGE');

  // (c) WRITE↔VALIDATE SYMMETRY across the collision pair (self-review #1). Two raw tenant ids that
  // sanitize to the same plain segment ('acme/a' and 'acme-a') must (i) each accept their OWN mesh written
  // under the shared safeTenantSegment, and (ii) be isolated from each other through the validator — so the
  // digest that the WRITE lanes append is honoured by the validator, not diverged from.
  const collideA = join(previews, safeTenantSegment('acme/a', 'default', 80), 'imports');
  const collideB = join(previews, safeTenantSegment('acme-a', 'default', 80), 'imports');
  mkdirSync(collideA, { recursive: true });
  mkdirSync(collideB, { recursive: true });
  const aMesh = join(collideA, 'part.stl');
  writeFileSync(aMesh, STL);
  assert.equal(validateTenantStlSource(aMesh, 'acme/a').ok, true, "FMI-04 a tenant's own digest-path mesh validates (write↔validate agree)");
  const collideCross = validateTenantStlSource(aMesh, 'acme-a');
  assert.equal(collideCross.ok, false, "FMI-05 the colliding-pair sibling ('acme-a') cannot reach 'acme/a''s mesh");
  if (!collideCross.ok) assert.equal(collideCross.reason, 'SOURCE_MUST_BE_INSIDE_CALLING_TENANT_STORAGE');

  console.log('PASS FMI-01/02/03 tenant isolation + symlink-escape defense (realpath, tenant-scoped)');
  console.log('PASS FMI-04/05 write↔validate segment symmetry; colliding-pair tenants stay isolated through the validator');
  console.log('=== FABRICATION-MESH-ISOLATION: PASS ===');
}
main().catch((e) => { console.error(e); process.exit(1); });
