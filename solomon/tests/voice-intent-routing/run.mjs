import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// VOICE INTENT ROUTING — a question must reach the answer engine, not a navigation ack.
//
// engineAck() runs FIRST in buildSpokenReply, so anything it matches never reaches the
// deterministic tier, the answer engine, or the model. Its patterns match bare topic words — the
// `decision` intent alone matches `home`, `console`, `decision\w*` — so ordinary business questions
// were answered with a navigation ack instead of an answer:
//
//   "Should I raise prices on my home cleaning service?"  →  "Back to the Decision Console."
//
// An audit measured SEVEN OF EIGHT realistic business questions intercepted this way. This suite
// pins the rule that fixed it: asking ABOUT something is not asking to GO there.

const root = join(import.meta.dirname, '..', '..');
const src = readFileSync(join(root, 'desktop/packaged-speech-live-runners.mjs'), 'utf8');

// Mirror the shipped guard + intent table so the cases execute the real patterns.
const questionShape = (() => {
  const m = /const QUESTION_SHAPE = (\/.*\/i);/.exec(src);
  assert.ok(m, 'QUESTION_SHAPE must exist in the shipped runner');
  // eslint-disable-next-line no-eval
  return eval(m[1]);
})();

const intentRes = [...src.matchAll(/re:\s*(\/(?:[^/\\]|\\.)+\/)\s*\}/g)].map((m) => {
  // eslint-disable-next-line no-eval
  return eval(m[1]);
});
assert.ok(intentRes.length >= 5, `expected the intent table to be parsed, got ${intentRes.length}`);

const ack = (text) => {
  const raw = String(text || '').trim();
  if (questionShape.test(raw)) return null;
  const t = raw.toLowerCase();
  return intentRes.some((re) => re.test(t)) ? 'ACK' : null;
};

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

check('business questions reach the answer engine, not a navigation ack', () => {
  const questions = [
    'Should I raise prices on my home cleaning service?',      // 'home' matched `decision`
    'How do I write better software for my team?',             // 'software' matched `codegen`
    'What image formats should my product photos use?',        // 'image' matched `titan`
    'Can you explain how the decision was made?',              // 'decision' matched `decision`
    'Is my console revenue growing?',                          // 'console' matched `decision`
    'Why did my settings change last quarter?',                // 'settings' matched `settings`
    'Should I 3d print the prototype or outsource it?',        // '3d print' matched `fabrication`
  ];
  for (const q of questions) {
    assert.equal(ack(q), null, `must NOT be intercepted as navigation: "${q}"`);
  }
});

check('real navigation commands are still acknowledged', () => {
  // The feature must survive the fix — these are genuine commands, not questions.
  for (const command of ['open settings', 'back to the decision console', 'show the evidence dashboard']) {
    assert.equal(ack(command), 'ACK', `must still be treated as navigation: "${command}"`);
  }
});

check('Spanish questions are protected too', () => {
  for (const q of ['¿Debería subir los precios?', 'Cómo escribo código mejor?', 'Qué configuración necesito?']) {
    assert.equal(ack(q), null, `Spanish question must not be intercepted: "${q}"`);
  }
});

check('a trailing question mark alone is enough to protect an utterance', () => {
  assert.equal(ack('my home console settings?'), null, 'anything phrased as a question routes to reasoning');
  assert.equal(ack('my home console settings'), 'ACK', 'the same words as a statement still navigate');
});

console.log(`\nvoice-intent-routing: ${passed}/${passed} passed`);
