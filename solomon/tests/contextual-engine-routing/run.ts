import assert from 'node:assert/strict';
import { buildContextualEngineActivation, candidateKnowledgeEngines } from '../../server/src/runtime/engine-knowledge-router.js';

const ids = (query: string, route: Parameters<typeof buildContextualEngineActivation>[0]['route'], context = {}) =>
  buildContextualEngineActivation({ query, route, candidates: candidateKnowledgeEngines(query, context), context }).map((entry) => entry.id);

assert.deepEqual(ids('what time is it', 'question'), ['conductor', 'evidence'], 'exact time must not wake visual engines');

const weather = ids('what is the live weather today', 'question');
assert(weather.includes('evidence'), 'weather requires Evidence');
assert(weather.includes('titan'), 'weather requires Titan to render the manipulatable report');
assert(!weather.includes('blender') && !weather.includes('godot'), 'weather must not wake unrelated render engines');

const investigation = ids('investigate the relationship network across these documents', 'research');
assert(investigation.includes('openaleph') && investigation.includes('evidence'), 'investigation requires OpenAleph plus Evidence');
assert(!investigation.includes('titan'), 'nonvisual investigation must not wake Titan');

const hostileCode = ids('analyze this suspicious script for malware and exploits', 'codegen');
assert(hostileCode.includes('sandbox') && hostileCode.includes('codegen'), 'hostile code requires sandboxed CodeGen analysis');

const game = ids('build a playable 3d game scene with physics and animated meshes', 'showcase');
assert(game.includes('titan') && game.includes('godot') && game.includes('blender') && game.includes('codegen'), 'a playable 3D scene needs the relevant Titan stack and CodeGen');

const continuedWeather = ids('select north', 'conversation', { activeSurfaceKind: 'live-weather-report', activeEngineIds: ['evidence', 'titan'] });
assert(continuedWeather.includes('evidence') && continuedWeather.includes('titan'), 'references must continue the active weather graph');

console.log('contextual engine routing: 6/6 PASS');
