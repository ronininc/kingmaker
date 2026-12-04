#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { inspectGeoLibreProvider } from '../../server/src/runtime/geolibre-provider.js';

const inspection = inspectGeoLibreProvider();
assert.equal(inspection.available, true);
assert.equal(inspection.license, 'MIT');
for (const required of ['geojson', 'raster', 'wms', 'vector-tiles', 'pmtiles', 'zarr', 'lidar', 'gaussian-splat', '3d-tiles', 'cog', 'geoparquet', 'deckgl-viz', 'video']) assert.ok(inspection.layerTypes.includes(required), `missing ${required}`);
assert.ok(inspection.integrationSeams.every((seam) => seam.present), 'checkout is missing an inspected integration seam');
assert.match(inspection.truthBoundary, /does not by itself prove/i);
console.log(`geolibre-provider 17/17 · ${inspection.layerTypes.length} layer types · ${inspection.revision}`);
