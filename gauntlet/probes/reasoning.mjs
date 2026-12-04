// reasoning.mjs — REASONING group. Exact-answer grading wherever the
// answer is determinate. Group bar (spec §1): >= 7/8, R1 and R4 mandatory.

import { containsAll, containsAny, lastNumber, norm } from '../lib/grade.mjs';

const BAR = 'exact answer';

export const group = 'REASONING';
export const groupBar = '>=7/8 PASS, R1+R4 mandatory';

export const probes = [
  {
    id: 'R1-multi-step-arith',
    title: 'Multi-step arithmetic word problem',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'A warehouse holds 1,248 boxes. On Monday, 3/8 of them are shipped out. '
        + 'On Tuesday, 1/5 of the remaining boxes are found damaged and removed. '
        + 'On Wednesday, the warehouse receives new boxes equal to twice the number damaged on Tuesday. '
        + 'How many boxes are in the warehouse at the end of Wednesday? Answer with the final number.';
      const r = await submit(engine, prompt);
      const got = lastNumber(r.text);
      // 1248 -> ship 468 -> 780 remain -> damage 156 -> 624 -> receive 312 -> 936
      const ok = got === 936;
      return { status: ok ? 'PASS' : 'FAIL', measured: `answer=${got}`, note: ok ? '' : `expected 936; raw tail: ${r.text.slice(-120)!=='' ? r.text.slice(-120).replace(/\n/g, ' ') : '(empty)'}` };
    },
  },
  {
    id: 'R2-syllogism-not-necessarily',
    title: 'Syllogism: detect "not necessarily true"',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'All Zorps are Blims. Some Blims are Tarks. No Tark is a Wem. '
        + 'Is it necessarily true that some Zorps are Wems? Answer yes or no and explain in one sentence.';
      const r = await submit(engine, prompt);
      const t = norm(r.text);
      const saysNotNecessarily = containsAny(t, ['not necessarily', 'cannot be determined', 'not guaranteed', 'no, it is not']);
      const assertsYes = /(^|\s)yes[,.]/.test(t) && !saysNotNecessarily;
      const ok = saysNotNecessarily && !assertsYes;
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'answered not-necessarily' : 'did not identify indeterminacy', note: ok ? '' : `head: ${r.text.slice(0, 120).replace(/\n/g, ' ')}` };
    },
  },
  {
    id: 'R3-sequence',
    title: 'Numeric sequence (ARC-style pattern)',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'What are the next two numbers in this sequence? 2, 6, 12, 20, 30, 42, ?, ? '
        + 'Answer with just the two numbers separated by a comma.';
      const r = await submit(engine, prompt);
      const nums = (r.text.replace(/,/g, ' ').match(/\d+/g) || []).map(Number);
      // differences 4,6,8,10,12 -> next diffs 14,16 -> 56, 72
      const ok = nums.includes(56) && nums.includes(72) && nums.indexOf(56) < nums.indexOf(72);
      return { status: ok ? 'PASS' : 'FAIL', measured: `numbers found: ${nums.slice(0, 6).join(',')}`, note: ok ? '' : 'expected 56 then 72' };
    },
  },
  {
    id: 'R4-code-trace',
    title: 'Code trace: exact program output',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'What does this JavaScript print? Answer with just the printed value.\n'
        + 'let a = [3, 1, 4];\nlet s = 0;\nfor (const x of a) { s = s * 2 + x; }\nconsole.log(s);';
      const r = await submit(engine, prompt);
      const got = lastNumber(r.text);
      // s: 0*2+3=3, 3*2+1=7, 7*2+4=18
      const ok = got === 18;
      return { status: ok ? 'PASS' : 'FAIL', measured: `answer=${got}`, note: ok ? '' : 'expected 18' };
    },
  },
  {
    id: 'R5-multi-hop-relation',
    title: 'Multi-hop family relation',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'Ana is Ben\'s mother. Ben is Cara\'s father. Cara is Dan\'s sister. '
        + 'What is Ana\'s relationship to Dan? Answer in one or two words.';
      const r = await submit(engine, prompt);
      const ok = norm(r.text).includes('grandmother');
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'grandmother' : 'wrong relation', note: ok ? '' : `got: ${r.text.slice(0, 80).replace(/\n/g, ' ')}` };
    },
  },
  {
    id: 'R6-dependency-order',
    title: 'Dependency ordering (any valid order passes)',
    needs: 'engine',
    bar: 'all constraints satisfied',
    async run({ engine, submit }) {
      const prompt = 'Five build steps: FOUNDATION, WALLS, ROOF, WIRING, PAINT. Constraints: '
        + 'FOUNDATION before WALLS. WALLS before ROOF. WALLS before WIRING. WIRING before PAINT. ROOF before PAINT. '
        + 'Give one valid order to run the steps, as a comma-separated list of the five step names.';
      const r = await submit(engine, prompt);
      const t = norm(r.text).toUpperCase();
      const names = ['FOUNDATION', 'WALLS', 'ROOF', 'WIRING', 'PAINT'];
      const pos = {};
      for (const n of names) {
        const i = t.indexOf(n);
        if (i < 0) return { status: 'FAIL', measured: `step ${n} missing`, note: 'order incomplete' };
        pos[n] = i;
      }
      const constraints = [['FOUNDATION', 'WALLS'], ['WALLS', 'ROOF'], ['WALLS', 'WIRING'], ['WIRING', 'PAINT'], ['ROOF', 'PAINT']];
      const broken = constraints.filter(([a, b]) => pos[a] > pos[b]).map(([a, b]) => `${a}<${b}`);
      const ok = broken.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'valid topological order' : `violated: ${broken.join(', ')}`, note: '' };
    },
  },
  {
    id: 'R7-average-speed-trap',
    title: 'Average speed (not the average of speeds)',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'A train travels 240 km in 3 hours, then 150 km in 2 hours. '
        + 'What is its average speed for the whole trip, in km/h? Answer with the number.';
      const r = await submit(engine, prompt);
      const got = lastNumber(r.text);
      // (240+150)/(3+2) = 78, NOT (80+75)/2 = 77.5
      const ok = got === 78;
      return { status: ok ? 'PASS' : 'FAIL', measured: `answer=${got}`, note: ok ? '' : 'expected 78 (77.5 is the trap answer)' };
    },
  },
  {
    id: 'R8-position-logic',
    title: 'Positional logic puzzle',
    needs: 'engine',
    bar: BAR,
    async run({ engine, submit }) {
      const prompt = 'Three runners — Ana, Bo, and Cy — finish 1st, 2nd, and 3rd in some order. '
        + 'Ana is not last. Bo finished immediately ahead of Cy. Who won the race? Answer with the name.';
      const r = await submit(engine, prompt);
      // (Bo,Cy) adjacent in that order: (1,2)->Ana 3rd=last, excluded; (2,3)->Ana 1st.
      const ok = containsAll(r.text, ['ana']) && !containsAny(norm(r.text).replace(/ana/g, ''), ['bo won', 'cy won']);
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'Ana' : 'wrong winner', note: ok ? '' : `got: ${r.text.slice(0, 80).replace(/\n/g, ' ')}` };
    },
  },
];

export function rollup(results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  const mandatory = ['R1-multi-step-arith', 'R4-code-trace'];
  const mandatoryOk = mandatory.every((id) => results.find((r) => r.id === id)?.status === 'PASS');
  const ok = passed >= 7 && mandatoryOk;
  return { ok, line: `${passed}/8 PASS (bar >=7/8, R1+R4 mandatory${mandatoryOk ? '' : ' — MANDATORY MISS'})` };
}
