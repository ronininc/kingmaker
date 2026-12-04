#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildWellExternalVerificationPlan, inspectTheWellProvider, recommendWellDatasets } from '../../server/src/runtime/the-well-provider.js';

const inspection = inspectTheWellProvider();
assert.equal(inspection.available, true, 'downloaded The Well checkout was not discovered');
assert.equal(inspection.sourceLicense, 'BSD-3-Clause');
assert.ok(inspection.datasets.length >= 20, `expected the full manifest catalog, got ${inspection.datasets.length}`);
assert.ok(inspection.datasets.every((dataset) => dataset.authority === 'REFERENCE_SIMULATION_DATA' && dataset.validatesCurrentDesign === false));
assert.ok(inspection.roles.includes('DIGITAL_TWIN_PRIOR') && inspection.roles.includes('PHYSICS_KNOWLEDGE_BASE'));
assert.ok(inspection.roles.includes('GAME_PHYSICS_PRIOR') && inspection.roles.includes('CODEGEN_PHYSICS_CONTEXT'));
assert.equal(inspection.externalVerification.mode, 'NARROW_CLAIM_AND_PARAMETER_CHECK');
const acoustic = recommendWellDatasets('simulate acoustic scattering through an enclosure', inspection);
assert.ok(acoustic.length > 0 && acoustic.every((dataset) => dataset.datasetId.includes('acoustic')));
const thermal = recommendWellDatasets('compare thermal convection and cooling', inspection);
assert.ok(thermal.some((dataset) => /rayleigh|radiative|convective/.test(dataset.datasetId)));
const verification = buildWellExternalVerificationPlan('what heat flux applies to this twin?', thermal);
assert.equal(verification.queries.length, 3);
assert.ok(verification.requiredEvidence.some((item) => /boundary condition/.test(item)));
console.log(`the-well-provider 10/10 · ${inspection.datasets.length} manifests · ${inspection.revision}`);
