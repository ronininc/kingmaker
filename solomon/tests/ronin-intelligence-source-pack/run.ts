import assert from 'node:assert/strict';
import { listRoninIntelligenceSources, roninSourcePackStatus, selectRoninIntelligenceSources } from '../../server/src/packs/ronin-intelligence-source-pack/index.js';

const sources=listRoninIntelligenceSources();
assert.ok(sources.length>=35,'the CRM/OSINT inventory must remain represented');
assert.equal(new Set(sources.map((x)=>x.id)).size,sources.length,'source ids must be unique');
assert.ok(sources.every((x)=>!x.endpoint.includes('token=')&&!x.endpoint.includes('key=')),'descriptors must contain no credentials');
assert.ok(sources.filter((x)=>x.readiness==='restricted').every((x)=>!x.defaultEnabled),'restricted sources fail closed');
assert.ok(sources.filter((x)=>x.defaultEnabled).every((x)=>['active'].includes(x.readiness)),'automatic sources must be active');
assert.ok(selectRoninIntelligenceSources('Find vehicle recalls and suppliers near this storm route').some((x)=>x.id==='ronin-nhtsa'));
assert.ok(selectRoninIntelligenceSources('Find vehicle recalls and suppliers near this storm route').some((x)=>x.id==='ronin-noaa'));
assert.ok(selectRoninIntelligenceSources('search Prowlarr and TorLink for authorized media').some((x)=>x.id==='ronin-prowlarr'));
assert.ok(selectRoninIntelligenceSources('search Prowlarr and TorLink for authorized media').some((x)=>x.id==='ronin-torlink'));
assert.equal(selectRoninIntelligenceSources('run face search').length,0,'restricted intent must never auto-activate');
const status=roninSourcePackStatus();
assert.equal(status.descriptorOnly,true);
assert.ok(status.requiredSecretNames.includes('MAPILLARY_TOKEN'));
console.log(`ronin-intelligence-source-pack: ${status.sourceCount} represented; ${status.enabledSourceCount} safe defaults; ${status.restrictedSourceCount} restricted; passed.`);
