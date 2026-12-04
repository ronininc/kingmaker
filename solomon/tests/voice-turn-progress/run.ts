// What Solomon says while a spoken request is still being worked: the newest step on THIS turn's feed,
// in a few words that name only Solomon's own engines — never the operator's words, a source, or a figure.
import assert from 'node:assert/strict';
import { chooseProgressLine, progressLineFor, watchTurnProgress } from '../../desktop/voice-turn-progress.mjs';

let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };

function sseResponse(frames: string[]) {
  const enc = new TextEncoder();
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < frames.length ? { value: enc.encode(frames[i++]), done: false } : { value: undefined, done: true }) }) } };
}
const frame = (e: object) => `event: turn\ndata: ${JSON.stringify(e)}\n\n`;

async function main(): Promise<void> {
  console.log('1. step → line');
  ok('VTP-01 routed', progressLineFor({ phase: 'routed', detail: 'Routed to research' }) === 'Research has it.');
  ok('VTP-02 auto-fit names the engines', progressLineFor({ phase: 'routed', detail: 'Auto-fitted engines: research, codegen (build · working in console)' }) === 'Bringing in Research and CodeGen.');
  ok('VTP-03 a clarified request', progressLineFor({ phase: 'routed', detail: 'Running your earlier request on crm' }) === 'Running it on the CRM now.');
  ok('VTP-04 heartbeat', progressLineFor({ phase: 'executing', engine: 'codegen', detail: 'codegen still working — 40s in' }) === 'CodeGen is still working on it.');
  ok('VTP-05 engaged', progressLineFor({ phase: 'executing', engine: 'grounding', detail: 'grounding engaged' }) === 'Research is on it.');
  ok('VTP-06 connectors', progressLineFor({ phase: 'executing', engine: null, detail: 'Connector reads engaged' }) === 'Reading your connected apps.');
  ok('VTP-07 the operator\'s own words are never repeated', progressLineFor({ phase: 'heard', detail: 'call my mother about the lawyer' }) === null);
  ok('VTP-08 answers/failures are left to the answer itself', progressLineFor({ phase: 'failed', detail: 'x' }) === null && progressLineFor({ phase: 'asked', detail: 'which city?' }) === null);
  ok('VTP-09 no figures in any line', !/\d/.test(String(progressLineFor({ phase: 'executing', engine: 'codegen', detail: 'codegen still working — 40s in' }))));

  console.log('2. only THIS turn, each line once');
  const watch = watchTurnProgress({ url: '', turnId: 'turn-b' });
  watch.accept({ seq: 1, turnId: 'turn-a', phase: 'routed', detail: 'Routed to crm' });
  ok('VTP-10 an earlier turn\'s replayed step is ignored', watch.latestLine() === null);
  watch.accept({ seq: 2, phase: 'routed', detail: 'Routed to crm' });
  ok('VTP-11 an unscoped event is ignored when a turn is named', watch.latestLine() === null);
  watch.accept({ seq: 3, turnId: 'turn-b', phase: 'routed', detail: 'Routed to research' });
  ok('VTP-12 this turn\'s step is the line', watch.latestLine() === 'Research has it.');
  const said = new Set<string>();
  const first = chooseProgressLine(watch, said); said.add(String(first));
  const second = chooseProgressLine(watch, said); said.add(String(second));
  ok('VTP-13 a step is said once, then one plain "still working"', first === 'Research has it.' && second === 'Still working on it.');
  ok('VTP-14 then nothing (no nagging)', chooseProgressLine(watch, said) === null);
  watch.close();

  console.log('3. the live SSE stream');
  const streamed = watchTurnProgress({
    url: 'http://local/api/conversation/feed/c', turnId: 't1',
    fetchImpl: (async () => sseResponse([frame({ seq: 1, turnId: 't0', phase: 'routed', detail: 'Routed to crm' }), ': keep-alive\n\n', frame({ seq: 2, turnId: 't1', phase: 'executing', engine: 'research', detail: 'research engaged' })])) as never,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  ok('VTP-15 SSE frames are parsed and scoped to the turn', streamed.latestLine() === 'Research is on it.', String(streamed.latestLine()));
  streamed.close();
  const dead = watchTurnProgress({ url: 'http://local/x', turnId: 't', fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as never });
  await new Promise((resolve) => setTimeout(resolve, 5));
  ok('VTP-16 an unreachable feed is silent, not an error', dead.latestLine() === null);
  console.log(`\nVOICE-TURN-PROGRESS: ${pass} checks passed.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
