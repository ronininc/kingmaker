import assert from 'node:assert/strict';
import { FABRICATION_RESOURCE_POLICY, fabricationResourceCatalog } from '../../server/src/runtime/fabrication-resource-catalog.js';

const resources=fabricationResourceCatalog();
assert.equal(resources[0]?.id,'solomon-build123d','local parametric CAD must remain first');
assert.equal(resources[0]?.state,'ACTIVE_LOCAL');
assert.equal(resources[0]?.automaticSelectionAllowed,true);

const cortex=resources.find(item=>item.id==='cortexcad-browser');
assert.equal(cortex?.state,'MANUAL_BROWSER_ONLY');
assert.equal(cortex?.automaticSelectionAllowed,false,'a website without a documented API cannot become an automatic engine');

const zoo=resources.find(item=>item.id==='zoo-cad-api');
assert.equal(zoo?.state,'CLOUD_ADAPTER_CANDIDATE');
assert.equal(zoo?.automaticSelectionAllowed,false,'an uninstalled cloud adapter cannot be reported ready');
assert.match(FABRICATION_RESOURCE_POLICY,/build123d\/CadQuery\/OpenCASCADE first/i);

console.log('PASS fabrication resource catalog: local-first CAD, optional open add-ons, governed Zoo candidate, manual-only CortexCAD');
