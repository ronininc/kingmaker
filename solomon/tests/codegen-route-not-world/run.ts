import assert from 'node:assert/strict';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow';
import { isWorldRequest } from '../../server/src/runtime/world-command';
import { extractProjectName } from '../../server/src/runtime/codegen-core';

// Live 2026-09-27: "build a website for a taco truck in Phoenix called El Sol Tacos" was routed to the
// 3-D world-construction lane ("the construction render is not available on this machine") instead of
// CodeGen, because "build" is a world verb and "Phoenix" a real place. A software artifact's place names
// the CLIENT, not a scene.
let passed = 0; const pass = (n: string) => { passed += 1; console.log(`PASS ${n}`); };

for (const t of [
  'build a website for a taco truck in Phoenix called El Sol Tacos',
  'build me a landing page for a barber shop in Mesa',
  'make an app for my food truck in Tempe',
  'create an online store for a boutique in Scottsdale',
  'make a booking page for a salon in Gilbert',
]) {
  assert.equal(isWorldRequest(t), false, `not a 3-D world: ${t}`);
  assert.equal(inferWorkflowRoute(t, ''), 'codegen', `routes to codegen: ${t}`);
}
pass('CRW-01 a website/app/store/booking build "in <city>" routes to CodeGen, not the 3-D world lane');

for (const t of ['build a 3D model of downtown Phoenix', 'render the Chicago skyline', 'build a model of the construction site in Phoenix']) {
  assert.equal(inferWorkflowRoute(t, ''), 'world', `still a 3-D world: ${t}`);
}
pass('CRW-02 real 3-D place requests (incl. "construction site") still construct a world');

{
  const cases: Array<[string, string]> = [
    ['build a website for a taco truck in Phoenix called El Sol Tacos\n\nFacts the operator confirmed: x', 'El Sol Tacos'],
    ['build a website for Quik Burrito in Mesa', 'Quik Burrito'],
    // The live shape: elicitation lifts "called X" out of the sentence into the confirmed-facts block.
    ['build a website for a taco truck in Phoenix\n\nFacts the operator has confirmed (use exactly as given): business name: El Sol Tacos.\nThese facts are NOT known yet.', 'El Sol Tacos'],
    ['build a website for a bbq joint\n\nFacts the operator has confirmed (use exactly as given): city: Mesa; business name: St. Louis BBQ Co.', 'St. Louis BBQ Co'],
    ['make a site named Desert Sun Cafe for a coffee shop', 'Desert Sun Cafe'],
    ['build a landing page for a barber shop in Mesa', 'Barber shop in Mesa'],
    ['build "Lupita\'s Hot Dogs" a website', "Lupita's Hot Dogs"],
    ['create a website for Don José Birrieria and a menu', 'Don José Birrieria'],
  ];
  for (const [prompt, want] of cases) assert.equal(extractProjectName(prompt), want, prompt);
  pass('CRW-03 the site is named from "called/named", a Capitalized "for" name, quotes (incl. apostrophes) or accents — never the description or an appended context block');
}
console.log(`\ncodegen-route-not-world ${passed}/3`);
