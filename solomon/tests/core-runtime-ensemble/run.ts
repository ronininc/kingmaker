import assert from 'node:assert/strict';
import { gatherRuntimeEngineContributions } from '../../server/src/runtime/runtime-engine-ensemble.js';
import { fetchLiveMap, isLiveMapRequest } from '../../server/src/runtime/live-map-engine.js';
import { buildContextualEngineActivation, candidateKnowledgeEngines } from '../../server/src/runtime/engine-knowledge-router.js';

async function main() {
for (const command of ['open a map', 'show me the map', 'display a map of Phoenix']) assert.equal(isLiveMapRequest(command), true);
assert.equal(isLiveMapRequest('tell me a story'), false);

const ensemble = gatherRuntimeEngineContributions('open a detailed interactive map');
assert.equal(ensemble.contributions.length, 11, 'Conductor must assess every core capability without implying execution');
assert.equal(new Set(ensemble.contributions.map((item) => item.engineId)).size, 11, 'each capability assessment must have one engine identity');
assert(ensemble.contributions.every((item) => item.contributionKind === 'CAPABILITY_ASSESSMENT' && item.executionObserved === false), 'routing assessment must not masquerade as engine execution');
assert.equal(ensemble.outputAffordances[0], 'INTERACTIVE_MAP', 'the ensemble must synthesize a map experience, not prose');
assert(ensemble.elapsedMs < 20, 'capability assessment must remain lightweight');

// Location agnostic: a generic "open a map" opens on THIS DEVICE's home (pinned to a fixture home here).
const deviceHome = () => ({ label: 'Accra', lat: 5.55, lng: -0.2167, timezone: 'Africa/Accra', locale: 'en-GH', countryCode: 'GH', source: 'timezone' as const, needsAsk: false, resolvedAt: new Date().toISOString() });
const map = await fetchLiveMap('open a map', (() => { throw new Error('generic local map must not need geocoding'); }) as typeof fetch, { home: deviceHome });
assert.equal(map.report.location, 'Accra');
assert.equal(map.report.zoom, 18);
assert.equal(map.report.maxZoom, 19);
assert.match(map.report.embedUrl, /openstreetmap\.org\/export\/embed\.html/);
assert.match(map.source.proofId, /^map:openstreetmap:/);

const candidates = candidateKnowledgeEngines('open a detailed interactive map');
const activated = buildContextualEngineActivation({ query:'open a detailed interactive map', route:'question', candidates }).map((item) => item.id);
assert(activated.includes('evidence') && activated.includes('titan') && activated.includes('godot'), 'map realization must combine grounding, visual coordination, and interaction');
assert(!activated.includes('blender') && !activated.includes('fabrication'), 'unneeded heavy geometry and physical engines are assessed but not assigned');

console.log('core runtime ensemble: 9/9 PASS');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
