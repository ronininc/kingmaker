// A build verb and a build noun merely CO-OCCURRING is not a build request. 2026-09-30 the owner said
// "use my CRM as your tool and make me money" and Solomon offered to generate code ("make" + "tool").
// The noun must be what the verb builds; "make me money / cash / sales / leads" is the revenue idiom.
import assert from 'node:assert/strict';
import { inferWorkflowRouteDetailed } from '../../server/src/runtime/governed-voice-workflow.js';

const route = (text: string) => inferWorkflowRouteDetailed(text, 'unknown').route;
let passed = 0;
function check(label: string, fn: () => void): void { fn(); passed += 1; console.log(`  ✓ ${label}`); }

check('the owner\'s exact words reach the CRM, not codegen', () => {
  assert.equal(route('use my CRM as your tool and make me money'), 'crm');
});
for (const text of ['make me money with my store', 'make me some money with my dashboard', 'check the store and make me money', 'open my dashboard and make me money']) {
  check(`"${text}" is never a build`, () => assert.notEqual(route(text), 'codegen'));
}
for (const text of ['make me a dashboard', 'build a photo gallery for my website', 'build me a landing page for my taco truck', 'I need a landing page, build it', 'make a cli tool that renames files', 'create an app that tracks my leads', 'make me a simple crm dashboard', 'whip up a quick admin panel']) {
  check(`"${text}" is still a build`, () => assert.equal(route(text), 'codegen'));
}
console.log(`CRM MONEY-IDIOM ROUTING: ${passed} checks passed`);
