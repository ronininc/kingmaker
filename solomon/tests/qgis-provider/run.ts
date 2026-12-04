#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { inspectQgisProvider } from '../../server/src/runtime/qgis-provider.js';

const inspection = inspectQgisProvider();
assert.equal(inspection.sourceAvailable, true);
assert.equal(inspection.runtimeAvailable, false, 'QGIS runtime must not be claimed from source alone');
assert.equal(inspection.license, 'GPL-2.0');
assert.equal(inspection.integrationMode, 'PROCESS_AND_OPEN_FORMAT_BOUNDARY');
assert.ok(inspection.providers.includes('wms') && inspection.providers.includes('wfs') && inspection.providers.includes('pdal') && inspection.providers.includes('mdal'));
assert.ok(inspection.seams.every((seam) => seam.present), 'a source seam selected from QGIS is absent');
assert.match(inspection.truthBoundary, /source presence is not runtime readiness/i);
console.log(`qgis-provider 7/7 · ${inspection.providers.length} providers · ${inspection.revision}`);
