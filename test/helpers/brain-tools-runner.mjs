// test/helpers/brain-tools-runner.mjs — the child process test/brain-tools-k-office.test.mjs spawns
// (with --experimental-sqlite --experimental-transform-types). It loads the REAL TS brain-tools
// module, executes the kingmaker_office tool through buildBrainToolBundle against a temp office
// store, and checks the Slice 2 contract: manifest parity with lib/k-office.mjs's K_OFFICE_TOOL,
// seats/tokens payloads, and read-only hygiene (no token strings, no secret in any result).
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-js-to-ts-loader.mjs', { parentURL: import.meta.url });

const officeDir = process.env.BRAIN_TEST_OFFICE_DIR;
assert.ok(officeDir, 'BRAIN_TEST_OFFICE_DIR is set by the parent test');

const root = new URL('../../', import.meta.url);
const { BRAIN_TOOL_MANIFEST, buildBrainToolBundle } = await import(
  new URL('solomon/server/src/runtime/brain-tools.ts', root));
const { K_OFFICE_TOOL, K_OFFICE_SCHEMA, OFFICE_SEATS, openOfficeStore } =
  await import(new URL('lib/k-office.mjs', root));

// 1. Manifest adoption: present exactly once, with the office tool's own view schema.
const entries = BRAIN_TOOL_MANIFEST.filter((t) => t.function?.name === 'kingmaker_office');
assert.equal(entries.length, 1, 'kingmaker_office is registered exactly once in BRAIN_TOOL_MANIFEST');
const fn = entries[0].function;
assert.deepEqual(fn.parameters.properties.view.enum, K_OFFICE_TOOL.inputSchema.properties.view.enum,
  'brain schema view enum matches the office tool definition');
assert.equal(fn.parameters.additionalProperties, false);
assert.ok(!fn.parameters.required?.includes('view'), 'view is optional (default seats)');
assert.match(fn.description, /Read-only/, 'manifest description carries the read-only rule');
console.log('BRAIN-OFFICE PASS manifest: kingmaker_office registered, schema parity with K_OFFICE_TOOL');

// 2. Seats view, executed through the brain bundle against a real office store.
const bundle = buildBrainToolBundle({ tenantId: 'slice2-test', officeDir });
const seatsOut = JSON.parse(await bundle.execute('kingmaker_office', { view: 'seats' }));
assert.equal(seatsOut.schema, K_OFFICE_SCHEMA);
assert.equal(seatsOut.seats.length, OFFICE_SEATS.length, 'every seat reaches the brain');
assert.ok(seatsOut.seats.some((s) => s.id === 'kronos-desk'), 'kronos-desk present');
console.log(`BRAIN-OFFICE PASS seats: ${seatsOut.seats.length} seats via brain bundle`);

// 3. Tokens view: mint engine-side (never through the tool), then read through the brain.
const store = openOfficeStore(officeDir);
const token = store.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker', minutes: 60 });
const tokensRaw = await bundle.execute('kingmaker_office', { view: 'tokens' });
const tokensOut = JSON.parse(tokensRaw);
assert.equal(tokensOut.tokens.length, 1);
assert.equal(tokensOut.tokens[0].seat, 'kronos-desk');
assert.equal(tokensOut.tokens[0].state, 'active');
assert.ok(!tokensRaw.includes(token), 'the token string itself never reaches a brain tool result');
console.log('BRAIN-OFFICE PASS tokens: minted token listed by metadata only, string never leaks');

// 4. A bogus view falls back to seats (same rule as the MCP dispatch), and the call log records it.
const bogusOut = JSON.parse(await bundle.execute('kingmaker_office', { view: 'bogus' }));
assert.ok(Array.isArray(bogusOut.seats), 'unknown view falls back to seats');
const officeCalls = bundle.calls.filter((c) => c.name === 'kingmaker_office');
assert.equal(officeCalls.length, 3);
assert.ok(officeCalls.every((c) => c.ok), 'all office calls recorded ok on the bundle');
console.log('BRAIN-OFFICE PASS dispatch: view fallback + bundle call log');
console.log('BRAIN-OFFICE PASS all');
