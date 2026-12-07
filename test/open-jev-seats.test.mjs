import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { test } from 'node:test';
import { dispatchOpenJevSeat, openJevSeatInvocation, registerOpenJevSeat } from '../lib/open-jev-seats.mjs';

test('Open JEV resolves a live local seat and reports the binding step when unbound', async () => {
  const state = mkdtempSync('/tmp/km-jev-');
  const request = 'can you use muse on my mac?';
  const run = () => dispatchOpenJevSeat({ state, ...openJevSeatInvocation(request) });
  const missing = await run();
  assert.equal(missing.state, 'unbound');
  assert.match(missing.bindingStep, /registerOpenJevSeat for muse/);
  console.log(missing.bindingStep);
  const server = await registerOpenJevSeat({ state, seat: 'muse', answer: text => {
    assert.equal(text, request);
    return 'Fixture Muse adapter received the invocation.';
  } });
  try {
    const receipt = await run();
    assert.equal(receipt.state, 'answered');
    assert.equal(receipt.seat, 'muse');
    assert.equal(receipt.answer, 'Fixture Muse adapter received the invocation.');
    assert.ok(receipt.id);
    console.log(JSON.stringify(receipt));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert.equal((await run()).state, 'unbound');
  assert.deepEqual(openJevSeatInvocation('/Muse ask how you should test your feature set'),
    { seat: 'muse', request: 'ask how you should test your feature set' });
});
