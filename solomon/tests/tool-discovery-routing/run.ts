import assert from 'node:assert/strict';
import { isToolDiscoveryRequest, toolDiscoveryQuery } from '../../server/src/runtime/tool-discovery.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { parseGodsEyeIntent } from '../../server/src/runtime/gods-eye-voice.js';

// Live 2026-09-28: both of these spoken requests went to the wrong engine.
const said = [
  'find open source tools for your use and integration in the sandbox to review to make you work better on an m3 8gb mac',
  'I want you to go find two open source tools to help you run faster and more efficiently and also potentially help you with your graphic design.',
  'what are the best libraries for speech synthesis on apple silicon',
  'recommend some free alternatives to Photoshop',
  'search github for projects that do local transcription',
];
let n = 0;
for (const t of said) {
  assert.equal(isToolDiscoveryRequest(t), true, `discovery: ${t}`); n++;
  assert.equal(inferWorkflowRoute(t, ''), 'research', `routes to research: ${t}`); n++;
  assert.equal(parseGodsEyeIntent(t, null), null, `never God's Eye: ${t}`); n++;
}
// Real places and real engine commands are untouched.
for (const t of ['show me London', 'find Phoenix Arizona', 'take me to Tokyo']) { assert.ok(parseGodsEyeIntent(t, null), `still a place: ${t}`); n++; }
for (const t of ['make a poster for a bakery called Sweet Spot', 'design a logo for Ronin Inc', 'build a website for a taco shop']) { assert.equal(isToolDiscoveryRequest(t), false, t); n++; assert.notEqual(inferWorkflowRoute(t, ''), 'research', t); n++; }
// Solomon's own parts are translated, never searched as outside entities (live 2026-09-28: "Titan engine").
const q = toolDiscoveryQuery('go out and find open source programs to help yourself become better, more efficient, and run more of your graphic engine for the Titan engine.');
assert.doesNotMatch(q, /titan/i, 'Titan is translated to what it is'); n++;
assert.match(q, /Blender and Godot 3D rendering/, 'Titan becomes Blender/Godot rendering'); n++;
assert.match(q, /Apple Silicon M3 Mac with 8GB RAM/, 'the real device limits are part of the search'); n++;
assert.doesNotMatch(q, /\byourself\b/i, 'no self-reference left'); n++;
console.log(`TOOL DISCOVERY ROUTING PASS ${n}/${n}`);
