// A new person's Kingmaker, whole: no brain on the Mac, one card with one button, and after it an answer. Before this every
// question ended in "That didn't work: ollama /api/generate HTTP 404" and the only way on was a terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_ROLES } from '../lib/mac-profiles.mjs';
import { brainConsole, brainOllama, saidIn } from './helpers/brain-stand-ins.mjs';

const W = FLOOR_ROLES.writer;
const RAW = /HTTP|\b404\b|ollama (?:pull|serve)|\/api\/|brew |fetch failed|ECONN/i;
const kind = (k) => (e) => e.brainCard?.kind === k;

test('no brain: the card is there by itself, nothing is downloaded, and a question gets one plain sentence', { timeout: 120_000 }, async (t) => {
  const o = await brainOllama(t, { sizes: { [W]: 2.1e9 } });
  const k = await brainConsole(t, o);
  const { brainCard } = await k.until(kind('offer'), 0, 'the card');
  assert.equal(brainCard.buttons.length, 1);
  assert.match(brainCard.buttons[0].title, /^Download the brain for this Mac \(\d+(\.\d)? GB\)$/);
  for (const question of ['write a short thank-you note to a customer', 'what is photosynthesis', 'hello']) {
    const shown = await k.type(question), said = saidIn(shown);
    assert.match(said, /Download the brain for this Mac \(/, question);
    assert.doesNotMatch(said, RAW, question);
    assert.ok(shown.some(kind('offer')), 'the button is right there again');
  }
  assert.match(saidIn(await k.type('open Safari')), /The core answered/, 'an order for the Mac itself needs no brain');
  assert.deepEqual(o.pulls, [], 'never a silent download');
});

test('the button: how far it is, stop, a restart, go on, and then it answers with the new brain', { timeout: 180_000 }, async (t) => {
  const o = await brainOllama(t, { sizes: { [W]: 2.1e9 }, steps: 40, everyMs: 60 });
  const first = await brainConsole(t, o);
  await first.until(kind('offer'), 0, 'the card');
  const going = await first.line('brain start', (e) => e.brainCard?.kind === 'downloading' && e.brainCard.progress.part > 0.1, 'progress');
  assert.match(going.brainCard.progress.text, /^\d\.\d of 2\.1 GB$/);
  assert.match(saidIn(await first.type('what is photosynthesis')), /still|coming/i);
  const stopped = await first.line('brain stop', kind('stopped'), 'that it stopped');
  const part = stopped.brainCard.progress.part;
  assert.ok(part > 0 && part < 1);
  await first.stop();

  const again = await brainConsole(t, o, { home: first.home });
  const after = await again.until(kind('stopped'), 0, 'where it stopped');
  assert.ok(Math.abs(after.brainCard.progress.part - part) < 0.1, 'a restart keeps how far it was');
  assert.equal(o.pulls.length, 1, 'and does not go on by itself');
  o.everyMs = 5;
  await again.line('brain start', kind('ready'), 'that the brain is here');
  assert.ok(o.pulls[1].from > 0, 'it went on where it was');
  assert.match(saidIn(await again.type('write a short thank-you note to a customer')), new RegExp(`Written by ${W.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`));
  assert.match(saidIn(await again.type('open Safari')), new RegExp(`The core answered with ${W.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`), 'the core was started again with it');
});
