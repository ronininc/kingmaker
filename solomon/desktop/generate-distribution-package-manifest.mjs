import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const runtimeRoot = resolve(process.argv[2] ?? join(rootDir, 'desktop', 'build', 'runtime'));
const outputPath = resolve(process.argv[3] ?? join(dirname(runtimeRoot), 'solomon-distribution-package.json'));
const packageKindArg = (process.argv[4] ?? '').trim();

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

if (!existsSync(runtimeRoot)) {
  throw new Error(`Runtime root not found at ${runtimeRoot}`);
}

const buildStamp = readJson(join(rootDir, 'solomon-build.json'));
const runtimeManifest = readJson(join(runtimeRoot, 'runtime-manifest.json'));
const updateManifest = readJson(join(runtimeRoot, 'solomon-update-manifest.json'));
const engineCatalogPath = join(runtimeRoot, 'contracts', 'solomon-engine-catalog.json');
if (!existsSync(engineCatalogPath)) {
  throw new Error(`Solomon engine catalog not found at ${engineCatalogPath}`);
}
const engineCatalog = readJson(engineCatalogPath);
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalize(child)]));
  }
  return value;
}
const engineCatalogDigest = createHash('sha256').update(JSON.stringify(canonicalize(engineCatalog))).digest('hex');
const runtimeEdition = runtimeManifest.runtimeEdition === 'FABRICATION_ONLY' ? 'FABRICATION_ONLY' : 'PAID_CORE';
const packageKind = packageKindArg
  || (runtimeEdition === 'FABRICATION_ONLY' ? 'fabrication_edition' : 'standalone_runtime');
const capabilitySet = runtimeEdition === 'FABRICATION_ONLY'
  ? ['core:fabrication', 'core:code_generation']
  : ['core:crm', 'core:fabrication', 'core:code_generation', 'distribution:node-attach'];
const configTemplatePath = join(runtimeRoot, 'templates', 'solomon-client-config.template.json');

function portableManifestRelativePath(targetPath) {
  const value = relative(dirname(outputPath), targetPath).replace(/\\/g, '/');
  return value || '.';
}

mkdirSync(dirname(outputPath), { recursive: true });
mkdirSync(dirname(configTemplatePath), { recursive: true });
writeFileSync(configTemplatePath, JSON.stringify({
  clientId: 'replace-me',
  displayName: runtimeEdition === 'FABRICATION_ONLY' ? 'Fabrication Client' : 'Solomon Client',
  tenantId: 'primary',
  runtimeEdition,
  settings: {
    internetMode: 'ONLINE_ENABLED',
  },
  integrations: {},
  attachedNodeIds: [],
}, null, 2), 'utf8');

const manifest = {
  packageKind,
  runtimeEdition,
  buildId: buildStamp.buildId,
  version: buildStamp.version,
  runtimeHash: updateManifest.runtimeHash,
  capabilitySet,
  engineInstallation: {
    catalogPath: portableManifestRelativePath(engineCatalogPath),
    catalogSchemaVersion: engineCatalog.schemaVersion,
    catalogDigest: engineCatalogDigest,
    defaultProfile: runtimeManifest.engineInstallation?.defaultProfile ?? engineCatalog.defaultProfile,
    advancedSelectionAvailable: runtimeManifest.engineInstallation?.advancedSelectionAvailable === true,
    ownershipModel: runtimeManifest.engineInstallation?.ownershipModel,
    hardwareDegradationMustBeExplicit: runtimeManifest.engineInstallation?.hardwareDegradationMustBeExplicit === true,
  },
  pathBase: 'manifest_directory',
  configurationTemplatePath: portableManifestRelativePath(configTemplatePath),
  runtimeRoot: portableManifestRelativePath(runtimeRoot),
  generatedAt: buildStamp.builtAt,
};

writeFileSync(outputPath, JSON.stringify(manifest, null, 2), 'utf8');
console.log(`[distribution-package] Wrote package manifest to ${outputPath}`);
