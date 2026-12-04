// God's Eye voice: "show me London" → fly there; "scan it" → live layers over that place; layer
// commands by voice; and nothing that belongs to another lane is stolen.
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/gods-eye-voice/run.ts
import assert from 'node:assert/strict';
import { parseGodsEyeIntent, rememberGodsEyePlace, recallGodsEyePlace } from '../../server/src/runtime/gods-eye-voice.js';

async function main(): Promise<void> {
  let passed = 0;
  const tools = (i: ReturnType<typeof parseGodsEyeIntent>) => (i?.commands ?? []).map((c) => c.tool);

  // (a) The operator's own flow, verbatim.
  const show = parseGodsEyeIntent('show me london');
  assert.equal(show?.kind, 'show');
  assert.equal(show?.place, 'london');
  assert.deepEqual(tools(show), ['fly_to_location']);
  assert.deepEqual(show?.commands[0].args, { query: 'london' });
  const redirect = parseGodsEyeIntent('no use gods eye to shoe me real life london');
  // "shoe" is a transcription slip — God's Eye was named, so the place still lands.
  assert.ok(redirect, 'the live screenshot phrasing must reach God\'s Eye');
  assert.equal(redirect?.kind, 'show');
  assert.equal(redirect?.place, 'london', 'the place is exactly London, not "shoe me london"');
  const scan = parseGodsEyeIntent('scan it', 'london');
  assert.equal(scan?.kind, 'scan');
  assert.deepEqual(tools(scan), ['solomon_scan'], 'scan of the place already shown does not re-fly');
  const scanNew = parseGodsEyeIntent('scan live tokyo', 'london');
  assert.deepEqual(tools(scanNew), ['fly_to_location', 'solomon_scan']);
  assert.equal(scanNew?.place, 'tokyo');
  console.log('PASS (a) show me london → fly; screenshot phrasing → God\'s Eye; scan it → live layers; scan <place> → fly + scan');
  passed += 1;

  // (b) Other show/fly phrasings and God's Eye by name.
  for (const [q, place] of [
    ['take me to paris', 'paris'],
    ['fly to tokyo', 'tokyo'],
    ["use god's eye to show me downtown phoenix", 'downtown phoenix'],
    ['open gods eye and show me new york live', 'new york'],
    ["god's eye on berlin", 'berlin'],
  ] as const) {
    const i = parseGodsEyeIntent(q);
    assert.equal(i?.kind, 'show', q);
    assert.equal(String(i?.place).toLowerCase(), place, q);
  }
  console.log('PASS (b) take me to / fly to / use god\'s eye / god\'s eye on <place> → show');
  passed += 1;

  // (c) Layer commands by voice (+ place when named).
  const cams = parseGodsEyeIntent('show me the traffic cameras in phoenix');
  assert.equal(cams?.kind, 'layer');
  // Since the camera-opening improvement, the layer command also opens the nearest camera + its panel.
  assert.deepEqual(tools(cams), ['fly_to_location', 'set_layer_visibility', 'control_cctv', 'set_panel_open']);
  assert.deepEqual(cams?.commands[1].args, { layerId: 'cctv', enabled: true });
  const off = parseGodsEyeIntent('hide the flights', 'london');
  assert.deepEqual(off?.commands, [{ tool: 'set_layer_visibility', args: { layerId: 'flights', enabled: false } }]);
  assert.deepEqual(tools(parseGodsEyeIntent('turn on satellites', 'london')), ['set_layer_visibility']);
  assert.deepEqual(tools(parseGodsEyeIntent('zoom out to the whole world')), ['zoom_to_globe']);
  console.log('PASS (c) cameras/flights/satellites on & off by voice; zoom out → globe');
  passed += 1;

  // (d) NOT God's Eye: construction, other lanes, and non-place "scan"/"show".
  for (const q of [
    'lets create a mafia game',
    'build a 3d scene of downtown phoenix',
    'render the chicago skyline as a 3d model',
    'show me the weather in paris',
    'show me pictures of london',
    'show me a video of tokyo',
    'show me my deals',
    'show me the evidence',
    'show me how to make tacos',
    'scan this document',
    'scan my inbox for invoices',
    'scan the code for bugs',
    'scan for vulnerabilities',
    "what's a good name for a golden retriever puppy",
  ]) {
    assert.equal(parseGodsEyeIntent(q, 'london'), null, `must not be God's Eye: "${q}"`);
  }
  assert.equal(parseGodsEyeIntent('scan it'), null, 'bare "scan it" with no God\'s Eye place is not claimed');
  const ask = parseGodsEyeIntent("gods eye scan it");
  assert.equal(ask?.needsPlace, true, 'named God\'s Eye but no place → ask where');
  console.log('PASS (d) games/scenes/models, weather/pictures/video, CRM, evidence, how-to, document scans stay in their lanes');
  passed += 1;

  // (e) Conversation memory of the place God's Eye is on.
  rememberGodsEyePlace('primary', 'conv-1', 'london');
  assert.equal(recallGodsEyePlace('primary', 'conv-1'), 'london');
  assert.equal(recallGodsEyePlace('primary', 'conv-2'), null, 'scoped per conversation');
  assert.equal(recallGodsEyePlace('primary', 'conv-1', Date.now() + 3 * 60 * 60 * 1000), null, 'expires');
  console.log('PASS (e) last place is remembered per tenant+conversation and expires');
  passed += 1;

  console.log(`\ngods-eye-voice: ${passed}/5 passed`);
  if (passed !== 5) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
