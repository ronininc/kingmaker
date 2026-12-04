import assert from 'node:assert/strict';
import { buildSpatialTwinManifest, resolveSpatialTargetCrs, spatialExecutionAllowed } from '../../server/src/runtime/spatial-twin-pipeline.js';

const base = {
  tenantId: 'primary', userId: 'operator', intentId: 'intent-spatial-1', sourceFormat: 'GEOJSON' as const,
  sourceSha256: 'a'.repeat(64), authorized: false,
  assets: [{ id: 'asset-402', longitude: -112.074, latitude: 33.4484, elevationMeters: 331, widthMeters: 12, lengthMeters: 20, heightMeters: 8 }],
};

assert.equal(resolveSpatialTargetCrs(base.assets), 'EPSG:32612');
const proposal = buildSpatialTwinManifest(base);
assert.equal(proposal.authority, 'OBSERVATION_NOT_TRUTH');
assert.equal(proposal.transform.axisContract, 'GODOT_X_EAST_Y_UP_Z_SOUTH');
assert.equal(proposal.handoffs.length, 3);
assert.equal(spatialExecutionAllowed(proposal), false);

const authorized = buildSpatialTwinManifest({ ...base, authorized: true });
assert.equal(spatialExecutionAllowed(authorized), true);
assert.match(authorized.manifestHash, /^sha256:[a-f0-9]{64}$/);

assert.throws(() => buildSpatialTwinManifest({ ...base, tenantId: '' }), /tenantId/);
assert.throws(() => buildSpatialTwinManifest({ ...base, sourceSha256: 'not-a-hash' }), /SHA-256/);
assert.throws(() => resolveSpatialTargetCrs([
  base.assets[0],
  { ...base.assets[0], id: 'other-zone', longitude: -70 },
]), /targetCrs is required/);
assert.throws(() => buildSpatialTwinManifest({ ...base, assets: [{ ...base.assets[0], widthMeters: -1 }] }), /widthMeters/);

console.log('SPATIAL_TWIN_PIPELINE PASS · typed GIS→Blender→Godot handoffs, automatic bounded CRS, authorization and audit hash');
