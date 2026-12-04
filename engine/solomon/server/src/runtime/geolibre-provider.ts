import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface GeoLibreProviderInspection {
  schemaVersion: 'solomon-geolibre-provider-v1';
  available: boolean;
  root: string | null;
  revision: string | null;
  license: 'MIT' | 'UNKNOWN';
  layerTypes: string[];
  integrationSeams: Array<{ id: string; path: string; present: boolean }>;
  catalogDigest: string;
  truthBoundary: string;
}

function revisionAt(root: string): string | null {
  try {
    const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim();
    if (/^[a-f0-9]{40}$/i.test(head)) return head;
    const ref = /^ref:\s+(.+)$/.exec(head)?.[1];
    return ref ? readFileSync(join(root, '.git', ref), 'utf8').trim() : null;
  } catch { return null; }
}

function extractLayerTypes(source: string): string[] {
  const block = /export type LayerType\s*=([\s\S]*?);/.exec(source)?.[1] ?? '';
  return [...block.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
}

export function inspectGeoLibreProvider(explicitRoot?: string): GeoLibreProviderInspection {
  const configured = String(explicitRoot || process.env.SOLOMON_GEOLIBRE_ROOT || '').trim();
  const candidates = [configured, join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'GeoLibre')].filter(Boolean).map((candidate) => resolve(candidate));
  const root = candidates.find((candidate) => existsSync(join(candidate, 'packages', 'core', 'src', 'types.ts'))) ?? null;
  const truthBoundary = 'GeoLibre is a spatial data/rendering provider. A visible layer proves that bytes were rendered from its declared source; it does not by itself prove a claim, a fabrication design, or a simulation result.';
  if (!root) return { schemaVersion: 'solomon-geolibre-provider-v1', available: false, root: null, revision: null, license: 'UNKNOWN', layerTypes: [], integrationSeams: [], catalogDigest: createHash('sha256').update('[]').digest('hex'), truthBoundary };
  const seamPaths: Array<[string, string]> = [
    ['project', 'packages/core/src/project.ts'], ['layer-types', 'packages/core/src/types.ts'],
    ['external-native-paint', 'packages/core/src/external-native-paint.ts'], ['processing-runner', 'packages/processing/src/runner.ts'],
    ['processing-registry', 'packages/processing/src/registry.ts'], ['plugin-manager', 'packages/plugins/src/plugin-manager.ts'],
    ['plugin-api', 'packages/plugins/src/types.ts'], ['map-controller', 'packages/map/src/map-controller.ts'],
    ['maplibre-layer-sync', 'packages/map/src/layer-sync.ts'], ['cesium-layer-sync', 'packages/map/src/cesium-layer-sync.ts'],
    ['qml-import', 'packages/map/src/qml-import.ts'], ['qml-export', 'packages/map/src/qml-export.ts'],
  ];
  const integrationSeams = seamPaths.map(([id, path]) => ({ id, path, present: existsSync(join(root, path)) }));
  const layerTypes = extractLayerTypes(readFileSync(join(root, 'packages', 'core', 'src', 'types.ts'), 'utf8'));
  const licenseText = readFileSync(join(root, 'LICENSE'), 'utf8');
  const catalogDigest = createHash('sha256').update(JSON.stringify({ layerTypes, integrationSeams })).digest('hex');
  return { schemaVersion: 'solomon-geolibre-provider-v1', available: true, root, revision: revisionAt(root), license: /MIT License/.test(licenseText) ? 'MIT' : 'UNKNOWN', layerTypes, integrationSeams, catalogDigest, truthBoundary };
}
