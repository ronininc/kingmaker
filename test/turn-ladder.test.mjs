// The live turn through the task ladder (lib/client.mjs): cheap caller lanes run first, the governed engine turn
// stays the final lane, and a refused/empty lane moves up. Gates and the turn shape are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { turn, turnOracle } from '../lib/client.mjs';

const json = (body, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const engine = (spoken = 'Engine answer.') => json({ data: { conversationId: 'conv_1', spokenResponse: spoken } });

test('turnOracle passes only a successful turn with a spoken answer', () => {
  assert.deepEqual(turnOracle({ result: { ok: true, spoken: 'hi' } }), { pass: true, kind: 'governed-turn' });
  assert.equal(turnOracle({ result: { ok: true, spoken: '  ' } }).pass, false);
  assert.equal(turnOracle({ result: { ok: false, status: 503, spoken: 'no' } }).pass, false);
  assert.match(turnOracle({ result: { ok: false, status: 503 } }).reason, /HTTP 503/);
  assert.equal(turnOracle({ result: null }).pass, false);
});

test('without cheap lane handlers the turn is exactly the engine turn, with no ladder field', async () => {
  let calls = 0;
  const r = await turn(3001, { text: 'hello', fetchImpl: async (...a) => { calls++; return engine('Hello.')(...a); } });
  assert.equal(calls, 1);
  assert.equal(r.ok, true);
  assert.equal(r.spoken, 'Hello.');
  assert.equal('ladder' in r, false);
});

test('a cheap lane that passes the oracle ends the turn before the engine is called', async () => {
  const called = [];
  const r = await turn(3001, {
    text: 'two plus two',
    laneHandlers: {
      reflex: async () => { called.push('reflex'); return { ok: true, spoken: '4' }; },
      jev: async () => { called.push('jev'); return { ok: true, spoken: 'never' }; },
    },
    fetchImpl: async () => { called.push('engine'); return engine('engine')(...[]); },
  });
  assert.deepEqual(called, ['reflex']);
  assert.equal(r.spoken, '4');
  assert.equal(r.ladder.lane, 'reflex');
  assert.deepEqual(r.ladder.attempts.map((a) => [a.lane, a.state]), [['reflex', 'pass']]);
});

test('a failed or throwing cheap lane falls up to the governed engine turn, which stays the final lane', async () => {
  const called = [];
  const r = await turn(3001, {
    text: 'what is the weather today',
    laneHandlers: {
      reflex: async () => { called.push('reflex'); return { ok: true, spoken: '' }; },
      jev: async () => { called.push('jev'); throw Error('jev down'); },
    },
    fetchImpl: async () => { called.push('engine'); return engine('It is sunny.')(...[]); },
  });
  assert.deepEqual(called, ['reflex', 'jev', 'engine']);
  assert.equal(r.ok, true);
  assert.equal(r.spoken, 'It is sunny.');
  assert.equal(r.ladder.lane, 'solomon');
  assert.deepEqual(r.ladder.attempts.map((a) => [a.lane, a.state]), [['reflex', 'fail'], ['jev', 'error'], ['solomon', 'pass']]);
});

test('a refused engine turn keeps its own shape and records why no lane passed', async () => {
  const r = await turn(3001, {
    text: 'x',
    laneHandlers: { reflex: async () => ({ ok: true, spoken: '' }) },
    fetchImpl: json({}, 503),
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);
  assert.equal(r.ladder.lane, null);
  assert.match(r.ladder.reason, /no lane passed the oracle/);
});

test('an engine throw still throws when no cheap lane passed', async () => {
  await assert.rejects(turn(3001, {
    text: 'x',
    laneHandlers: { reflex: async () => ({ ok: true, spoken: '' }) },
    fetchImpl: async () => { throw Error('ECONNREFUSED'); },
  }), /ECONNREFUSED/);
});
