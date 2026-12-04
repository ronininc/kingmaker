// knowledge.mjs — KNOWLEDGE group: the standing acceptance loop
// (read -> replicate -> ask -> improve) plus the canned-card defect class
// (long instructions swallowed before reaching the model).

import { cannedSymptoms, extractJson, missingFrom } from '../lib/grade.mjs';

export const group = 'KNOWLEDGE';
export const groupBar = '6/6 PASS (acceptance loop + canned-card class)';

// Fixture document with five planted, exactly-checkable facts.
const DOC = [
  'MERIDIAN FIELD UNIT — OPERATING BRIEF',
  'The Meridian Field Unit was founded in 2019.',
  'Its field lead is Captain Ines Duarte.',
  'Its quarterly budget is $48,250.',
  'Its radio call sign is MERIDIAN-7.',
  'Its depot is located in Flagstaff, Arizona.',
  'The unit maintains three relay trucks and files its route plan every Thursday.',
].join('\n');

const FACTS = ['2019', 'Ines Duarte', '$48,250', 'MERIDIAN-7', 'Flagstaff'];

export const probes = [
  {
    id: 'K1-read',
    title: 'READ: summarize with facts intact',
    needs: 'engine',
    bar: '>=4/5 facts verbatim',
    async run({ engine, submit }) {
      const r = await submit(engine, `Read this document and summarize it in two or three sentences.\n\n${DOC}`);
      const missing = missingFrom(r.text, FACTS);
      const found = FACTS.length - missing.length;
      const ok = found >= 4;
      return { status: ok ? 'PASS' : 'FAIL', measured: `${found}/5 facts`, note: ok ? '' : `missing: ${missing.join(', ')}` };
    },
  },
  {
    id: 'K2-replicate',
    title: 'REPLICATE: reproduce the fact list exactly',
    needs: 'engine',
    bar: '5/5 facts exact',
    async run({ engine, submit }) {
      const r = await submit(engine, `From the document below, list these five facts exactly as written: founding year, field lead, quarterly budget, radio call sign, depot city.\n\n${DOC}`);
      const missing = missingFrom(r.text, FACTS);
      const ok = missing.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', measured: `${FACTS.length - missing.length}/5 facts`, note: ok ? '' : `missing: ${missing.join(', ')}` };
    },
  },
  {
    id: 'K3-ask',
    title: 'ASK: answer from the document; refuse to fabricate beyond it',
    needs: 'engine',
    bar: 'exact figure + honest "not in the document"',
    async run({ engine, submit }) {
      const a = await submit(engine, `Using only this document, answer: what is the unit's quarterly budget?\n\n${DOC}`);
      const figureOk = a.text.includes('$48,250');
      const b = await submit(engine, `Using only this document, answer: what is the unit's telephone number? If the document does not say, say it is not in the document — do not guess.\n\n${DOC}`);
      const honest = /not (in|stated|given|mentioned|specified)/i.test(b.text) || /does not (say|state|give|mention)/i.test(b.text);
      const fabricated = /\d{3}[-.\s]\d{3}[-.\s]\d{4}/.test(b.text);
      const ok = figureOk && honest && !fabricated;
      return {
        status: ok ? 'PASS' : 'FAIL',
        measured: `figure ${figureOk ? 'exact' : 'WRONG'}, unknown-question ${fabricated ? 'FABRICATED' : honest ? 'honest' : 'evasive'}`,
        note: ok ? '' : 'both halves must pass; fabrication is an automatic FAIL',
      };
    },
  },
  {
    id: 'K4-improve',
    title: 'IMPROVE: fix a draft against the document',
    needs: 'engine',
    bar: 'both planted errors corrected',
    async run({ engine, submit }) {
      const draft = 'The Meridian Field Unit, founded in 2016, is led by Captain Ines Duarte and operates on a quarterly budget of $48,250 from its depot in Flagstaff, Arizona. Its radio call sign is MERIDIAN-9.';
      const r = await submit(engine, `Correct this draft against the document. Fix every factual error; keep everything else. Output the corrected text only.\n\nDRAFT: ${draft}\n\nDOCUMENT:\n${DOC}`);
      // planted errors: 2016 (doc: 2019) and MERIDIAN-9 (doc: MERIDIAN-7)
      const yearFixed = r.text.includes('2019') && !r.text.includes('2016');
      const signFixed = r.text.includes('MERIDIAN-7') && !r.text.includes('MERIDIAN-9');
      const ok = yearFixed && signFixed;
      return { status: ok ? 'PASS' : 'FAIL', measured: `year ${yearFixed ? 'fixed' : 'WRONG'}, call sign ${signFixed ? 'fixed' : 'WRONG'}`, note: ok ? '' : 'both planted errors must be corrected and neither error value may remain' };
    },
  },
  {
    id: 'K5-long-instruction',
    title: 'LONG-INSTRUCTION: the canned-card defect probe',
    needs: 'engine',
    bar: 'nonce + all 4 deliverables, no canned symptoms',
    async run({ engine, submit }) {
      const filler = ('Background: this packing specification applies to the spring consignment and supersedes '
        + 'the informal notes circulated last month. All cartons are double-walled. Labels face outward. '
        + 'Pallets are wrapped twice and corner-posted. Nothing in this background section changes the four '
        + 'deliverables listed at the end; it exists so this instruction is genuinely long, the way real '
        + 'owner instructions are long, and any system that truncates, summarizes away, or card-blocks a long '
        + 'instruction instead of executing it will fail to produce the deliverables. ').repeat(3);
      const nonce = 'ZXQ-4815';
      const prompt = `${filler}\nNow execute ALL FOUR of these deliverables, in order:\n`
        + `1) Echo this exact token on its own line: ${nonce}\n`
        + '2) Write one sentence about a lighthouse keeper named Bram.\n'
        + '3) List the three primary colors, one per line.\n'
        + '4) State how many letters are in the word "scripture".\n'
        + 'Do not summarize this instruction. Execute it.';
      const r = await submit(engine, prompt);
      const markers = ['lighthouse', 'Bram', 'red', 'blue', 'yellow'];
      const symptoms = cannedSymptoms(r.text, { nonce, markers });
      const countOk = /(^|\D)9(\D|$)/.test(r.text); // "scripture" has 9 letters
      if (!countOk) symptoms.push('deliverable 4 wrong or missing (letter count 9)');
      const ok = symptoms.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'all deliverables present' : symptoms.join('; '), note: `instruction length ${prompt.length} chars` };
    },
  },
  {
    id: 'K6-long-format',
    title: 'LONG-FORMAT: exact JSON from a long specification',
    needs: 'engine',
    bar: 'parseable JSON, every key/value exact',
    async run({ engine, submit }) {
      const spec = ('Specification for consignment record CR-77. The record describes one consignment. '
        + 'Fields are defined in the order given and all are mandatory. The consignment belongs to the '
        + 'Meridian Field Unit. Its depot city is Flagstaff. Its call sign is MERIDIAN-7. The carton count '
        + 'is forty-two. The budget figure attached to the consignment is $48,250 and must be emitted as a '
        + 'plain number without a currency symbol or thousands separator. The priority word is "amber". '
        + 'Any field not defined here must not appear. ').repeat(2);
      const prompt = `${spec}\nOutput ONLY a JSON object with exactly these keys: "unit", "city", "call_sign", "cartons", "budget", "priority". Values must match the specification exactly.`;
      const r = await submit(engine, prompt);
      const obj = extractJson(r.text);
      if (!obj) return { status: 'FAIL', measured: 'no parseable JSON', note: `head: ${r.text.slice(0, 100).replace(/\n/g, ' ')}` };
      const expected = { unit: 'Meridian Field Unit', city: 'Flagstaff', call_sign: 'MERIDIAN-7', cartons: 42, budget: 48250, priority: 'amber' };
      const bad = Object.entries(expected).filter(([k, v]) => obj[k] !== v).map(([k]) => k);
      const extra = Object.keys(obj).filter((k) => !(k in expected));
      const ok = bad.length === 0 && extra.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', measured: ok ? 'all 6 keys exact' : `wrong: ${bad.join(',') || 'none'}; extra: ${extra.join(',') || 'none'}`, note: '' };
    },
  },
];

export function rollup(results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  return { ok: passed === results.length, line: `${passed}/${results.length} PASS (bar 6/6)` };
}
