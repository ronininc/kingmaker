import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export interface QgisProviderInspection {
  schemaVersion: 'solomon-qgis-provider-v1';
  sourceAvailable: boolean;
  runtimeAvailable: boolean;
  root: string | null;
  revision: string | null;
  license: 'GPL-2.0' | 'UNKNOWN';
  integrationMode: 'PROCESS_AND_OPEN_FORMAT_BOUNDARY';
  providers: string[];
  seams: Array<{ id: string; path: string; present: boolean }>;
  capabilities: string[];
  truthBoundary: string;
  sourceDigest: string;
}

function executablePresent(names: string[]): boolean {
  return String(process.env.PATH || '').split(delimiter).filter(Boolean).some((entry) => names.some((name) => existsSync(join(entry, name))))
    || existsSync('/Applications/QGIS.app/Contents/MacOS/QGIS');
}

export function inspectQgisProvider(explicitRoot?: string): QgisProviderInspection {
  const configured = String(explicitRoot || process.env.SOLOMON_QGIS_SOURCE_ROOT || '').trim();
  const candidates = [configured, join(process.cwd(), '.solomon-upstreams', 'QGIS'), join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'QGIS')].filter(Boolean).map((candidate) => resolve(candidate));
  const root = candidates.find((candidate) => existsSync(join(candidate, 'src', 'core', 'providers', 'qgsproviderregistry.h'))) ?? null;
  const truthBoundary = 'QGIS source informs provider and processing interoperability. Solomon exchanges open project/data formats or invokes a separately installed QGIS process; source presence is not runtime readiness, and a rendered layer is not proof of an applied claim.';
  const integrationMode = 'PROCESS_AND_OPEN_FORMAT_BOUNDARY' as const;
  if (!root) return { schemaVersion: 'solomon-qgis-provider-v1', sourceAvailable: false, runtimeAvailable: executablePresent(['qgis_process', 'qgis']), root: null, revision: null, license: 'UNKNOWN', integrationMode, providers: [], seams: [], capabilities: [], truthBoundary, sourceDigest: createHash('sha256').update('missing').digest('hex') };
  const seamPaths: Array<[string, string]> = [
    ['provider-registry', 'src/core/providers/qgsproviderregistry.h'], ['processing-registry', 'src/core/processing/qgsprocessingregistry.h'],
    ['processing-model', 'src/core/processing/models/qgsprocessingmodelalgorithm.h'], ['project', 'src/core/project/qgsproject.h'],
    ['mesh-layer', 'src/core/mesh/qgsmeshlayer.h'], ['point-cloud-layer', 'src/core/pointcloud/qgspointcloudlayer.h'],
    ['3d-map-settings', 'src/3d/qgs3dmapsettings.h'], ['3d-processing', 'src/3d/processing'],
    ['pdal-processing', 'src/analysis/processing/pdal'], ['python-processing', 'python/plugins/processing'],
  ];
  const seams = seamPaths.map(([id, path]) => ({ id, path, present: existsSync(join(root, path)) }));
  const providers = readdirSync(join(root, 'src', 'providers'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const revision = (() => {
    try {
      const pinned = readFileSync(join(root, '.solomon-upstream-revision'), 'utf8').trim();
      if (pinned) return pinned;
    } catch { /* use the checkout revision below */ }
    try {
      const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim();
      if (/^[a-f0-9]{40}$/i.test(head)) return head;
      const ref = /^ref:\s+(.+)$/.exec(head)?.[1];
      return ref ? readFileSync(join(root, '.git', ref), 'utf8').trim() : null;
    } catch { return null; }
  })();
  const licenseText = readFileSync(join(root, 'COPYING'), 'utf8');
  const sourceDigest = createHash('sha256').update(JSON.stringify({ revision, providers, seams })).digest('hex');
  return {
    schemaVersion: 'solomon-qgis-provider-v1', sourceAvailable: true, runtimeAvailable: executablePresent(['qgis_process', 'qgis']), root, revision,
    license: /GNU GENERAL PUBLIC LICENSE[\s\S]*Version 2/.test(licenseText) ? 'GPL-2.0' : 'UNKNOWN', integrationMode, providers, seams,
    capabilities: ['project/layer serialization', 'CRS transforms', 'vector/raster editing', 'processing models', 'mesh layers', 'point-cloud layers and editing', '3D terrain/scenes', 'PDAL processing', 'GDAL/OGR providers', 'WMS/WFS/WCS', 'PostGIS/Spatialite providers', 'temporal and elevation views'],
    truthBoundary, sourceDigest,
  };
}
