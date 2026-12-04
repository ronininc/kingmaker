import { createHash } from 'node:crypto';

export const SPATIAL_TWIN_PIPELINE_VERSION = 'solomon-spatial-twin-pipeline-v1' as const;

export type SpatialSourceFormat = 'GEOJSON' | 'SHAPEFILE' | 'LAS_LAZ';
export type SpatialAuthority = 'OBSERVATION_NOT_TRUTH' | 'AUTHORIZED_BLUEPRINT';

export interface SpatialAssetInput {
  id: string;
  longitude: number;
  latitude: number;
  elevationMeters: number;
  widthMeters: number;
  lengthMeters: number;
  heightMeters: number;
}

export interface SpatialTwinRequest {
  tenantId: string;
  userId: string;
  intentId: string;
  sourceFormat: SpatialSourceFormat;
  sourceSha256: string;
  assets: SpatialAssetInput[];
  targetCrs?: string;
  authorized: boolean;
}

export interface SpatialTwinManifest {
  schemaVersion: typeof SPATIAL_TWIN_PIPELINE_VERSION;
  tenantId: string;
  intentId: string;
  authority: SpatialAuthority;
  source: { format: SpatialSourceFormat; sha256: string; crs: 'EPSG:4326' };
  transform: {
    targetCrs: string;
    origin: { longitude: number; latitude: number; strategy: 'BOUNDS_CENTER' };
    axisContract: 'GODOT_X_EAST_Y_UP_Z_SOUTH';
  };
  nodes: Array<SpatialAssetInput & { localCoordinatesPending: true }>;
  handoffs: Array<{
    from: 'GIS_NORMALIZER' | 'BLENDER_FABRICATION' | 'GODOT_RUNTIME';
    to: 'BLENDER_FABRICATION' | 'GODOT_RUNTIME' | 'EVIDENCE_GRAPH';
    artifact: string;
    requiresValidation: true;
  }>;
  execution: {
    modelMayProposeOnly: true;
    blenderNetworkAllowed: false;
    godotNetworkMode: 'AUTHENTICATED_LOOPBACK_TELEMETRY_ONLY';
    authorized: boolean;
  };
  manifestHash: string;
}

function requiredId(value: unknown, label: string): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 160 || !/^[a-zA-Z0-9_.:@/-]+$/.test(id)) throw new Error(`${label} is required and must be a bounded audit identifier`);
  return id;
}

function finiteBounded(value: unknown, label: string, minimum: number, maximum: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) throw new Error(`${label} must be between ${minimum} and ${maximum}`);
  return number;
}

function sourceHash(value: unknown): string {
  const hash = String(value ?? '').trim().toLowerCase().replace(/^sha256:/, '');
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('sourceSha256 must be a SHA-256 digest');
  return `sha256:${hash}`;
}

/** Pick UTM only for a compact single-zone input; otherwise require an explicit CRS. */
export function resolveSpatialTargetCrs(assets: SpatialAssetInput[], explicit?: string): string {
  if (explicit) {
    if (!/^EPSG:\d{4,6}$/.test(explicit)) throw new Error('targetCrs must be an EPSG identifier');
    return explicit;
  }
  if (assets.length === 0) throw new Error('at least one spatial asset is required');
  const zones = new Set(assets.map((asset) => Math.floor((asset.longitude + 180) / 6) + 1));
  const hemispheres = new Set(assets.map((asset) => asset.latitude >= 0 ? 'N' : 'S'));
  if (zones.size !== 1 || hemispheres.size !== 1) throw new Error('targetCrs is required for inputs crossing UTM zones or the equator');
  const zone = [...zones][0]!;
  const north = [...hemispheres][0] === 'N';
  return `EPSG:${north ? 32600 + zone : 32700 + zone}`;
}

export function buildSpatialTwinManifest(request: SpatialTwinRequest): SpatialTwinManifest {
  const tenantId = requiredId(request.tenantId, 'tenantId');
  requiredId(request.userId, 'userId');
  const intentId = requiredId(request.intentId, 'intentId');
  if (!['GEOJSON', 'SHAPEFILE', 'LAS_LAZ'].includes(request.sourceFormat)) throw new Error('unsupported spatial source format');
  if (!Array.isArray(request.assets) || request.assets.length < 1 || request.assets.length > 10_000) throw new Error('assets must contain between 1 and 10000 nodes');
  const ids = new Set<string>();
  const assets = request.assets.map((asset, index) => {
    const id = requiredId(asset.id, `assets[${index}].id`);
    if (ids.has(id)) throw new Error(`duplicate spatial asset id: ${id}`);
    ids.add(id);
    return {
      id,
      longitude: finiteBounded(asset.longitude, `${id}.longitude`, -180, 180),
      latitude: finiteBounded(asset.latitude, `${id}.latitude`, -90, 90),
      elevationMeters: finiteBounded(asset.elevationMeters, `${id}.elevationMeters`, -12_000, 100_000),
      widthMeters: finiteBounded(asset.widthMeters, `${id}.widthMeters`, 0.001, 100_000),
      lengthMeters: finiteBounded(asset.lengthMeters, `${id}.lengthMeters`, 0.001, 100_000),
      heightMeters: finiteBounded(asset.heightMeters, `${id}.heightMeters`, 0.001, 100_000),
      localCoordinatesPending: true as const,
    };
  });
  const longitude = assets.reduce((sum, asset) => sum + asset.longitude, 0) / assets.length;
  const latitude = assets.reduce((sum, asset) => sum + asset.latitude, 0) / assets.length;
  const unsigned = {
    schemaVersion: SPATIAL_TWIN_PIPELINE_VERSION,
    tenantId,
    intentId,
    authority: request.authorized ? 'AUTHORIZED_BLUEPRINT' as const : 'OBSERVATION_NOT_TRUTH' as const,
    source: { format: request.sourceFormat, sha256: sourceHash(request.sourceSha256), crs: 'EPSG:4326' as const },
    transform: {
      targetCrs: resolveSpatialTargetCrs(assets, request.targetCrs),
      origin: { longitude, latitude, strategy: 'BOUNDS_CENTER' as const },
      axisContract: 'GODOT_X_EAST_Y_UP_Z_SOUTH' as const,
    },
    nodes: assets,
    handoffs: [
      { from: 'GIS_NORMALIZER' as const, to: 'BLENDER_FABRICATION' as const, artifact: 'normalized-spatial-manifest.json', requiresValidation: true as const },
      { from: 'BLENDER_FABRICATION' as const, to: 'GODOT_RUNTIME' as const, artifact: 'twin-scene.glb', requiresValidation: true as const },
      { from: 'GODOT_RUNTIME' as const, to: 'EVIDENCE_GRAPH' as const, artifact: 'render-commit.json', requiresValidation: true as const },
    ],
    execution: {
      modelMayProposeOnly: true as const,
      blenderNetworkAllowed: false as const,
      godotNetworkMode: 'AUTHENTICATED_LOOPBACK_TELEMETRY_ONLY' as const,
      authorized: request.authorized === true,
    },
  };
  return { ...unsigned, manifestHash: `sha256:${createHash('sha256').update(JSON.stringify(unsigned)).digest('hex')}` };
}

export function spatialExecutionAllowed(manifest: SpatialTwinManifest): boolean {
  return manifest.authority === 'AUTHORIZED_BLUEPRINT'
    && manifest.execution.authorized
    && manifest.execution.blenderNetworkAllowed === false
    && manifest.handoffs.every((handoff) => handoff.requiresValidation);
}
