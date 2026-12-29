import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANES, defaultOracle, runLaneLadder, usableResult } from '../lib/lane-router.mjs';
import { methodRunOracle, runMethodTurnLadder } from '../lib/method-request.mjs';

test('lane ladder tries the smallest lane first and never calls higher lanes after a pass', async () => {
  const called = [];
  const ladder = await runLaneLadder({ request: 'two plus two', handlers: {
    reflex: async () => { called.push('reflex'); return { text: '4' }; },
    'local-model': async () => { called.push('local-model'); return { text: '4' }; },
  } });
  assert.equal(ladder.ok, true); assert.equal(ladder.lane, 'reflex'); assert.deepEqual(called, ['reflex']);
  assert.deepEqual(ladder.attempts.map((a) => [a.lane, a.state]), [['reflex', 'pass']]);
});

test('a failed oracle escalates one lane at a time and records every attempt', async () => {
  const seen = [];
  const ladder = await runLaneLadder({ request: 'make a poster for my taco truck', handlers: {
    jev: async () => { seen.push('jev'); return { method: 'poster' }; },
    'local-model': async () => { seen.push('local-model'); return { text: 'a rough draft' }; },
    solomon: async () => { seen.push('solomon'); return { deliverable: 'poster.pdf', checked: true }; },
    dispatch: async () => { seen.push('dispatch'); return { text: 'never' }; },
  }, oracle: ({ result }) => ({ pass: Boolean(result?.checked), reason: result?.checked ? undefined : 'no checked deliverable' }) });
  assert.equal(ladder.ok, true); assert.equal(ladder.lane, 'solomon'); assert.equal(ladder.result.deliverable, 'poster.pdf');
  assert.deepEqual(seen, ['jev', 'local-model', 'solomon']);
  assert.deepEqual(ladder.attempts.filter((a) => a.state === 'fail').map((a) => [a.lane, a.reason]), [['jev', 'no checked deliverable'], ['local-model', 'no checked deliverable']]);
});

test('missing handlers, unavailable lanes, lane errors and oracle errors never stop the ladder', async () => {
  const ladder = await runLaneLadder({ request: 'x', available: { jev: false }, handlers: {
    reflex: async () => { throw new Error('boom'); },
    jev: async () => ({ text: 'unavailable' }),
    'local-model': async () => ({ text: 'draft' }),
  }, oracle: ({ lane }) => { if (lane === 'reflex') throw new Error('bad oracle'); return lane === 'local-model'; } });
  assert.equal(ladder.ok, true); assert.equal(ladder.lane, 'local-model');
  assert.equal(ladder.attempts.find((a) => a.lane === 'reflex').state, 'error');
  assert.equal(ladder.attempts.find((a) => a.lane === 'jev').state, 'skipped');
  assert.equal(ladder.attempts.find((a) => a.lane === 'local-model').state, 'pass');
});

test('no lane passing returns ok false with a reason, and the default oracle only rejects empty results', async () => {
  const none = await runLaneLadder({ request: 'x' });
  assert.equal(none.ok, false); assert.equal(none.reason, 'no lane available');
  const failed = await runLaneLadder({ request: 'x', handlers: { reflex: async () => '', dispatch: async () => ({ ok: false, error: 'no' }) } });
  assert.equal(failed.ok, false); assert.match(failed.reason, /no lane passed the oracle \(reflex → dispatch\)/);
  assert.deepEqual(defaultOracle('sentence'), { pass: true, kind: 'usable-result' });
  assert.equal(defaultOracle('').pass, false);
  assert.equal(usableResult({ ok: false }), false);
  assert.equal(usableResult({ ok: true }), true);
  assert.deepEqual([...LANES], ['reflex', 'jev', 'local-model', 'solomon', 'dispatch']);
});

test('the live-turn Oracle passes only a completed run with an executed objective check', () => {
  const check = (objective, status) => ({ objective, status });
  assert.equal(methodRunOracle({ result: { outcome: 'completed', checks: [check(true, 'executed')] } }).pass, true);
  assert.equal(methodRunOracle({ result: { outcome: 'completed', checks: [check(false, 'executed')] } }).pass, false);
  assert.equal(methodRunOracle({ result: { outcome: 'completed', checks: [check(true, 'declared')] } }).pass, false);
  assert.equal(methodRunOracle({ result: { outcome: 'unverified', checks: [check(true, 'executed')] } }).pass, false);
  assert.equal(methodRunOracle({ result: { outcome: 'cancelled', checks: [] } }).pass, false);
  assert.equal(methodRunOracle({ result: null }).pass, false);
});

test('lane ladder with the live-turn Oracle escalates only after an unverified local run', async () => {
  const seen = [];
  const local = { outcome: 'unverified', checks: [{ objective: true, status: 'declared' }], lines: ['Outcome: unverified'] };
  const solomon = { outcome: 'completed', checks: [{ objective: true, status: 'executed' }], lines: ['Outcome: completed'] };
  const ladder = await runLaneLadder({ request: 'x', lanes: ['local-model', 'solomon'], handlers: { 'local-model': async () => { seen.push('local-model'); return local; }, solomon: async () => { seen.push('solomon'); return solomon; } }, oracle: methodRunOracle });
  assert.equal(ladder.ok, true); assert.equal(ladder.lane, 'solomon'); assert.deepEqual(seen, ['local-model', 'solomon']);
  assert.equal(ladder.attempts[0].state, 'fail'); assert.equal(ladder.attempts[0].oracle, 'method-objective-check');
});

test('the live-turn wiring (runMethodTurnLadder) calls the solomon handler only after the local run fails the Oracle', async () => {
  const localUnverified = { outcome: 'unverified', checks: [{ objective: true, status: 'declared' }], lines: ['Outcome: unverified'] };
  const localCompleted = { outcome: 'completed', checks: [{ objective: true, status: 'executed' }], lines: ['Outcome: completed'] };
  const solomonResult = { outcome: 'completed', lane: 'solomon', delivered: true, checks: [{ objective: true, status: 'executed', step: 'solomon-engine-turn' }], lines: ['Outcome: completed (handled by Solomon)'] };
  const calls = [];
  const solomon = async () => { calls.push('solomon'); return solomonResult; };

  const esc = await runMethodTurnLadder({ request: 'render a taco poster', localModel: async () => { calls.push('local-fail'); return localUnverified; }, laneHandlers: { solomon }, log: () => {} });
  assert.equal(esc.ok, true); assert.equal(esc.lane, 'solomon'); assert.equal(esc.result, solomonResult);
  assert.deepEqual(calls, ['local-fail', 'solomon']);
  assert.deepEqual(esc.attempts.map((a) => [a.lane, a.state]), [['local-model', 'fail'], ['solomon', 'pass']]);

  calls.length = 0;
  const kept = await runMethodTurnLadder({ request: 'two plus two', localModel: async () => { calls.push('local-ok'); return localCompleted; }, laneHandlers: { solomon }, log: () => {} });
  assert.equal(kept.ok, true); assert.equal(kept.lane, 'local-model'); assert.deepEqual(calls, ['local-ok']);

  calls.length = 0;
  const noHandler = await runMethodTurnLadder({ request: 'x', localModel: async () => localUnverified, laneHandlers: {}, log: () => {} });
  assert.equal(noHandler.ok, false); assert.deepEqual(noHandler.attempts.map((a) => [a.lane, a.state]), [['local-model', 'fail']]);

  calls.length = 0;
  const aborted = new AbortController(); aborted.abort();
  const cancelled = await runMethodTurnLadder({ request: 'x', localModel: async () => localUnverified, laneHandlers: { solomon }, signal: aborted.signal, log: () => {} });
  assert.equal(cancelled.ok, false); assert.deepEqual(calls, []);
});
