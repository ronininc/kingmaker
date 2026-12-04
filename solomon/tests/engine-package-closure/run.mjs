import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const runtimeRoot = join(root, 'desktop', 'build', 'runtime');
const catalogPath = join(runtimeRoot, 'contracts', 'solomon-engine-catalog.json');
const runtimeManifestPath = join(runtimeRoot, 'runtime-manifest.json');
const distributionManifestPath = join(root, 'desktop', 'build', 'distribution-package.json');

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonicalize(child)]));
  return value;
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function pass(id, detail) { console.log(`PASS ${id} ${detail}`); }

// Host/env-bound prerequisite: this proof inspects a STAGED packaged runtime
// (desktop/build/runtime, produced by the deferred packaged build). When that staged
// runtime is absent the proof did NOT run — honestly self-skip (exit 2 = SKIP, see
// tests/run-all-status.ts) so the matrix reports DEFERRED rather than a fake PASS or an
// inflated FAIL. With the packaged runtime staged, every assertion below still runs and
// must genuinely pass.
if (!existsSync(catalogPath) || !existsSync(runtimeManifestPath) || !existsSync(distributionManifestPath)) {
  console.log(`SKIP engine-package-closure: staged packaged runtime absent (${runtimeRoot}). Run the packaged build to stage desktop/build/runtime, then re-run this proof.`);
  process.exit(2);
}
assert.ok(existsSync(catalogPath), 'packaged runtime must contain the canonical engine catalog');
pass('EPK-01', 'runtime package contains the canonical engine catalog');

const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const runtime = JSON.parse(readFileSync(runtimeManifestPath, 'utf8'));
const distribution = JSON.parse(readFileSync(distributionManifestPath, 'utf8'));
const catalogDigest = digest(catalog);

assert.equal(runtime.engineInstallation.defaultProfile, 'DEFAULT_FULL');
assert.equal(runtime.engineInstallation.ownershipModel, 'SOLOMON_OWNED_CAPABILITIES_WITH_MANAGED_DEPENDENCIES');
pass('EPK-02', 'customer runtime declares full Solomon as the default installation profile');

assert.equal(distribution.engineInstallation.catalogDigest, catalogDigest);
assert.equal(distribution.engineInstallation.catalogSchemaVersion, catalog.schemaVersion);
pass('EPK-03', 'distribution manifest binds the exact catalog digest and schema');

assert.ok(catalog.engines.every((engine) => engine.ownership === 'SOLOMON_CORE' || engine.ownership === 'SOLOMON_MANAGED'));
assert.ok(catalog.engines.filter((engine) => engine.required).every((engine) => engine.installKind === 'BUNDLED'));
pass('EPK-04', 'all capabilities are Solomon-owned and the governed core is bundled');

assert.equal(runtime.engineInstallation.hardwareDegradationMustBeExplicit, true);
assert.equal(distribution.engineInstallation.advancedSelectionAvailable, true);
pass('EPK-05', 'advanced selection and explicit hardware degradation survive packaging');

console.log('\nSOLOMON ENGINE PACKAGE CLOSURE: 5/5 passed');
