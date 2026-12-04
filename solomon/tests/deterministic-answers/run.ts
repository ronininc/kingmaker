#!/usr/bin/env tsx
// Deterministic proof of the local time/date/weekday answer router. Kind routing is
// query-based (timezone-independent); the clock is injected so nothing is flaky.
import assert from 'node:assert/strict';
import { resolveDeterministicAnswer, isDeterministicQuery } from '../../server/src/intelligence/deterministic-answers.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const now = new Date('2026-07-24T15:30:00Z');
const kind = (q: string) => resolveDeterministicAnswer(q, now)?.kind ?? null;

check('DA-01 time question routes to time', kind('what time is it') === 'time', `${kind('what time is it')}`);
check('DA-02 date question routes to date', kind("what's the date") === 'date', `${kind("what's the date")}`);
check('DA-03 weekday question routes to weekday', kind('what day is it') === 'weekday', `${kind('what day is it')}`);
check('DA-04 "day of the month" routes to date, NOT weekday', kind('what day of the month is it') === 'date', `${kind('what day of the month is it')}`);
check('DA-05 a business question is not a deterministic answer', kind('how do I raise prices') === null, `${kind('how do I raise prices')}`);
check('DA-06 an open question is not a deterministic answer', kind('what is the weather like') === null, `${kind('what is the weather like')}`);

const t = resolveDeterministicAnswer('what time is it', now)!;
check('DA-07 answer is a real system-clock reading (not a template)', t.answer.length > 0 && t.reading.length > 0 && t.sourceLabel === 'System clock' && t.answer.startsWith("It's"), t.answer);
const d = resolveDeterministicAnswer("what is today's date", now)!;
check('DA-08 date answer reads out the date', d.kind === 'date' && d.answer.startsWith('Today is') && d.reading.length > 0, d.answer);
check('DA-09 isDeterministicQuery agrees with the router', isDeterministicQuery('what day is it') === true && isDeterministicQuery('what is a profit margin') === false, '');

// A NAMED PLACE. Measured 2026-09-23 (sbench voice run): "What time is it in Tokyo right now?" was
// transcribed perfectly, then answered with the LOCAL clock ("4:52 PM MST") at confidence 1.0. A
// place the clock can't be converted to must decline, never fall back to local time.
const at = (q: string) => resolveDeterministicAnswer(q, now);
const tokyo = at('What time is it in Tokyo right now?');
check('DA-10 a named city converts the clock to that zone', tokyo?.kind === 'time' && /12:30:00/.test(tokyo.reading) && /Tokyo/.test(tokyo.answer), tokyo?.answer ?? 'null');
const tokyoDate = at("what's the date in Tokyo");
check('DA-11 a named city moves the DATE too (15:30Z Jul 24 is Jul 25 in Tokyo)', tokyoDate?.kind === 'date' && /July 25/.test(tokyoDate.reading), tokyoDate?.answer ?? 'null');
const japan = at('what time is it in Japan');
check('DA-12 a single-zone country resolves', japan?.kind === 'time' && /12:30:00/.test(japan.reading), japan?.answer ?? 'null');
const ny = at('what time is it in New York?');
check('DA-13 a multi-word city resolves', ny?.kind === 'time' && /11:30:00/.test(ny.reading) && /New York/.test(ny.answer), ny?.answer ?? 'null');
check('DA-14 an unknown place declines instead of reading the local clock', at('what time is it in Narnia') === null, `${at('what time is it in Narnia')?.answer}`);
check('DA-15 a multi-zone country declines (ambiguous) instead of guessing', at('what time is it in the United States') === null, `${at('what time is it in the United States')?.answer}`);
check('DA-16 no place still reads the local clock', kind('what time is it right now') === 'time' && kind('what time is it here') === 'time', `${kind('what time is it right now')}/${kind('what time is it here')}`);
const weekday = at('what day is it in Auckland');
check('DA-17 weekday follows the named place (Sat in Auckland)', weekday?.kind === 'weekday' && weekday.reading === 'Saturday', weekday?.answer ?? 'null');

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `deterministic-answers checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('DETERMINISTIC_ANSWERS_PASS\n');
