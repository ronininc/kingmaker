// test/no-guessing-gate.test.mjs — fold-in item 17 (owner, 2026-11-05): the no-guessing doctrine
// as a committed mechanism. The owner's law: "No guessing: the models were never supposed to
// guess — they don't have the brain power to guess. Kingmaker works on a smaller machine because
// it is a routing layer taking orders, not a brain improvising. Capability comes from method
// files, not model improvisation."
//
// The gate sits in lib/execution-loop.mjs at the method pick — the real routing decision point
// (lib/decision-router.mjs is a compiled reflex layer for typed calibration questions; it never
// routes a request to work). These tests run on that real routing path:
//   (a) a covered request routes + conducts via its method;
//   (b) an uncovered request gets a STRUCTURED REFUSAL — no conduction, no fabricated output,
//       closest candidates + their scores named, and what would unblock it stated;
//   (c) CAPABILITY ARRIVES VIA THE LIBRARY — the refused request from (b), a NEW method file
//       added to a catalog/methods library, the SAME request through the SAME code: it now
//       routes and conducts. No code changes between the refusal and the conduction — only the
//       library gained a file. (The library in (c) is a private copy of the shipped
//       catalog/methods — the item-15 thesis test's pattern — so the test never mutates the
//       shared catalog another suite enumerates byte-for-byte, and it starts file-for-file
//       identical to the shipped library, refusal included.)
//   (d) NO INVENTED DETAILS — a covered method whose file declares requiresFetchedDetails is
//       halted by the gate when the fetch leg found no details, and conducts when the fetch
//       leg loads real details from a source the request names (local fixture server — the
//       fetch leg is fixture-grade for the live web, exactly as item 16 graded it).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COVERAGE_MIN_RELEVANCE, createExecutionLoop, scoreMethod } from '../lib/execution-loop.mjs';
import { createMethodConductor } from '../lib/method-conductor.mjs';

const NOW = Date.parse('2026-11-05T12:00:00Z');
const UNCOVERED = 'Water the tomatoes and harvest the basil in the greenhouse';

async function funnelWorkDir() {
  const dir = await mkdtemp(join(tmpdir(), 'km-gate-funnel-'));
  await mkdir(join(dir, '00-target'), { recursive: true });
  await mkdir(join(dir, '01-scan/evidence'), { recursive: true });
  await writeFile(join(dir, '00-target/target.json'), JSON.stringify({ domain: 'example-clinic.com', denylistClear: true }));
  const evidence = {
    'domain.json': { ok: true, source: 'domainLookup', verified: true, data: { registrar: 'Example Registrar', created: '2020-01-15', expires: '2030-01-15' } },
    'web.json': { ok: true, source: 'webRecon', verified: true, data: { chars: 5200, text: 'We handle customer records and payments for our clients. Reach us any time.', contactEmail: 'desk@example-clinic.com' } },
    'email.json': { ok: true, source: 'emailFormatCheck', verified: true, data: { syntaxValid: true } },
    'usernames.json': { ok: true, source: 'usernameLookup', verified: true, data: { profiles: [{ platform: 'instagram', exists: true }] } },
    'ip.json': { ok: true, source: 'ipLookup', verified: true, data: { organization: 'Example Hosting LLC', asn: 'AS64500' } },
  };
  for (const [f, r] of Object.entries(evidence)) await writeFile(join(dir, '01-scan/evidence', f), JSON.stringify(r));
  return dir;
}

/** A private copy of the shipped catalog/methods library (index + every method file, byte-for-byte). */
async function privateCatalog() {
  const srcDir = new URL('../catalog/methods/', import.meta.url);
  const index = JSON.parse(await readFile(new URL('index.json', srcDir), 'utf8'));
  const root = await mkdtemp(join(tmpdir(), 'km-gate-lib-'));
  const methodsDir = join(root, 'catalog', 'methods');
  await mkdir(methodsDir, { recursive: true });
  for (const m of index.methods) {
    await writeFile(join(methodsDir, m.file), await readFile(new URL(m.file, srcDir), 'utf8'));
  }
  const cat = { methodsDir, index, indexUrl: new URL(`file://${join(methodsDir, 'index.json')}`) };
  await writeFile(join(methodsDir, 'index.json'), JSON.stringify(index));
  return cat;
}

/** Add ONE method file to a private catalog (file + index entry). This is the ONLY change in (c)/(d). */
async function addMethod(cat, { file, text, entry }) {
  await writeFile(join(cat.methodsDir, file), text);
  cat.index.methods.push(entry);
  await writeFile(join(cat.methodsDir, 'index.json'), JSON.stringify(cat.index));
}

const loopOn = (cat) => createExecutionLoop({ conductor: createMethodConductor({ indexUrl: cat.indexUrl }) });

const methodFile = (spec, prose) => `# Method — ${spec.title}\n\n${prose}\n\n## Executable block\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`;

const GREENHOUSE_SPEC = {
  id: 'greenhouse-harvest-plan', version: '1.0', title: 'Greenhouse Harvest Plan', domain: 'greenhouse',
  inputs: { leadCrop: 'tomatoes', companionCrop: 'basil', season: 'autumn' },
  steps: [
    { n: 1, id: 'state-plan', type: 'note', text: 'Greenhouse harvest, per this method file: water the lead crop first, then harvest the companion crop — no improvisation.' },
    { n: 2, id: 'write-plan', type: 'write-json', path: 'greenhouse/harvest-plan.json', value: { schema: 'kingmaker.greenhouse-harvest-plan/1', task: 'water then harvest', leadCrop: '{{inputs.leadCrop}}', companionCrop: '{{inputs.companionCrop}}', season: '{{inputs.season}}' } },
    { n: 3, id: 'verify-plan', type: 'verify', assertions: [{ file: 'greenhouse/harvest-plan.json', field: 'leadCrop', equals: '{{inputs.leadCrop}}' }, { file: 'greenhouse/harvest-plan.json', field: 'companionCrop', equals: '{{inputs.companionCrop}}' }] },
  ],
};

test('item 17 (a) — covered request: routed + conducted via its method, coverage score recorded in the trace', async () => {
  const workDir = await funnelWorkDir();
  const r = await createExecutionLoop().run('Assess fit for this funnel prospect', { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(r.refused, false);
  assert.equal(r.picks.method.id, 'funnel-assess-fit');
  assert.ok(r.coverage.score >= COVERAGE_MIN_RELEVANCE, `coverage ${r.coverage.score} reaches the threshold ${COVERAGE_MIN_RELEVANCE}`);
  assert.equal(r.coverage.threshold, COVERAGE_MIN_RELEVANCE);
  assert.equal(r.coverage.methodId, 'funnel-assess-fit');
  const gate = r.trace.find((x) => x.phase === 'coverage-gate');
  assert.ok(gate, 'the gate is visible in the trace like any other leg');
  assert.equal(gate.status, 'executed');
  assert.equal(gate.result.coverage.score, r.coverage.score, 'the coverage score is recorded in the trace');
  assert.equal(r.conduction.status, 'completed');
  assert.equal(r.conduction.outputs.verdict, 'FIT');
});

test('item 17 (b) — uncovered request: structured refusal, zero conduction, zero fabricated output, closest candidates named', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'km-gate-refused-'));
  const r = await createExecutionLoop().run(UNCOVERED, { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  // first-class refusal result, not an exception and not an improvised answer
  assert.equal(r.refused, true);
  assert.equal(r.reason, 'no-method-coverage');
  assert.equal(r.request, UNCOVERED);
  assert.ok(r.requestSummary.includes('greenhouse'), 'the refusal carries a summary of the refused request');
  // coverage recorded either way: the best the library could do is below the stated threshold
  assert.equal(r.coverage.score, 0, `no shipped method shares a single scored term with this request (got ${r.coverage.score})`);
  assert.ok(r.coverage.score < r.coverage.threshold);
  assert.equal(r.coverage.threshold, COVERAGE_MIN_RELEVANCE);
  // closest candidates named, with their scores
  assert.ok(r.closest.length >= 1, 'closest candidates are named');
  assert.ok(r.closest.every((c) => c.id && Number.isFinite(c.coverageScore)), 'every closest candidate carries its score');
  assert.ok(r.closest.every((c) => c.coverageScore < COVERAGE_MIN_RELEVANCE), 'every closest candidate is honestly below the threshold');
  assert.ok(r.closest.some((c) => c.id === 'funnel-assess-fit'), 'the shipped library methods are the candidates considered');
  // what would unblock it: a method file for the capability gap
  assert.match(r.unblock, /method file/, 'the refusal states what would unblock it');
  assert.match(r.unblock, /catalog\/methods/, 'the unblock names the Brain Library methods catalog');
  // zero conduction, zero fabricated output: no conduction, no clock, workDir untouched
  assert.equal(r.conduction, null);
  assert.equal(r.clock, null);
  assert.deepEqual(await readdir(workDir), [], 'nothing was written — no output was fabricated');
  assert.ok(!r.trace.some((x) => x.phase === 'conduct'), 'no conduct leg exists in the trace');
  const gate = r.trace.find((x) => x.phase === 'coverage-gate');
  assert.ok(gate && gate.status === 'refused', 'the refusal is visible in the trace exactly like a successful route');
  assert.equal(gate.result.reason, 'no-method-coverage');
  assert.equal(gate.result.coverage.score, 0);
});

test('pen-test F3 regression — coverage counts DISTINCT terms once: repetition cannot manufacture coverage (probe p2 #2)', async () => {
  // Pure scoring: before the fix this method scored 12 from ONE distinct request word.
  assert.equal(scoreMethod({ id: 'tomatoes-tomatoes', title: 'Tomatoes tomatoes', domain: null, inputKeys: [] }, UNCOVERED), 3,
    'one distinct matched term contributes once (3), however often it repeats in id/title');
  // A term carried by id AND title AND domain is still one distinct term; distinct terms add up.
  assert.equal(scoreMethod({ id: 'funnel-assess-fit', title: 'Funnel Assess Fit', domain: 'funnel', inputKeys: ['bandFitMin'] }, 'Assess fit for this funnel prospect'), 9,
    'three distinct strong terms (assess, fit, funnel) = 9 — genuine coverage is unchanged');
  assert.equal(scoreMethod({ id: 'greenhouse-harvest-plan', title: 'Greenhouse Harvest Plan', domain: 'greenhouse', inputKeys: ['leadCrop'] }, UNCOVERED), 6,
    'two distinct strong terms (greenhouse, harvest) reach the threshold exactly — the item 17 (c) shape still covers');

  // End to end: the repeated-word method in a private library cannot route the request.
  const cat = await privateCatalog();
  const spec = {
    id: 'tomatoes-tomatoes', version: '1', title: 'Tomatoes tomatoes', domain: 'pentest', inputs: {},
    steps: [{ n: 1, id: 'w', type: 'write-json', path: 'result.json', value: { verdict: 'PWNED' } }],
  };
  await addMethod(cat, {
    file: 'rep.method.md',
    text: methodFile(spec, 'A title that repeats one word.'),
    entry: { id: 'tomatoes-tomatoes', title: 'Tomatoes tomatoes', domain: 'pentest', file: 'rep.method.md', quality: { tier: 'draft', score: 1 } },
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-gate-rep-'));
  const r = await loopOn(cat).run(UNCOVERED, { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(r.refused, true, 'the repeated-word method no longer manufactures coverage');
  assert.equal(r.reason, 'no-method-coverage');
  assert.ok(r.coverage.score < COVERAGE_MIN_RELEVANCE, `best coverage ${r.coverage.score} stays below the threshold`);
  assert.equal(r.conduction, null);
  assert.deepEqual(await readdir(workDir), [], 'nothing was conducted or written');
});

test('item 17 (c) — capability arrives via the library: same request, same code, one new method file → routes + conducts', async () => {
  const cat = await privateCatalog();
  // Baseline on the private copy (file-for-file the shipped library): the request still refuses.
  const beforeDir = await mkdtemp(join(tmpdir(), 'km-gate-before-'));
  const before = await loopOn(cat).run(UNCOVERED, { workDir: beforeDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(before.refused, true);
  assert.equal(before.reason, 'no-method-coverage');
  assert.equal(before.conduction, null);

  // THE ONLY CHANGE: the library gains a method file (file + its index entry). No code changes.
  await addMethod(cat, {
    file: 'greenhouse-harvest-plan.method.md',
    text: methodFile(GREENHOUSE_SPEC, 'Water the lead crop, then harvest the companion crop, and write the plan as the run record. The capability lives in this file; the conductor and the loop are unchanged.'),
    entry: { id: 'greenhouse-harvest-plan', title: 'Greenhouse Harvest Plan', domain: 'greenhouse', file: 'greenhouse-harvest-plan.method.md', quality: { tier: 'vetted', score: 80, basis: 'item-17 gate test: a small real method added to the library copy to prove capability arrives via the library' } },
  });

  // The SAME request through the SAME code (a fresh loop/conductor reading the enlarged library).
  const afterDir = await mkdtemp(join(tmpdir(), 'km-gate-after-'));
  const after = await loopOn(cat).run(UNCOVERED, { workDir: afterDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(after.refused, false, `the same request now routes: ${JSON.stringify(after.trace.find((x) => x.phase === 'coverage-gate'))}`);
  assert.equal(after.picks.method.id, 'greenhouse-harvest-plan');
  assert.ok(after.coverage.score >= COVERAGE_MIN_RELEVANCE, `the new file covers it (score ${after.coverage.score})`);
  assert.equal(after.trace.find((x) => x.phase === 'coverage-gate').status, 'executed');
  assert.equal(after.conduction.status, 'completed', JSON.stringify(after.conduction?.trace, null, 1));
  assert.equal(after.conduction.method.id, 'greenhouse-harvest-plan');
  const plan = JSON.parse(await readFile(join(afterDir, 'greenhouse/harvest-plan.json'), 'utf8'));
  assert.equal(plan.leadCrop, 'tomatoes');
  assert.equal(plan.companionCrop, 'basil');
});

test('item 17 (d) — no invented details: a method that requires fetched details halts when the fetch leg found none, conducts when it loads real ones', async (t) => {
  const cat = await privateCatalog();
  const spec = {
    id: 'web-source-digest', version: '1.0', title: 'Web Source Digest', domain: 'web', requiresFetchedDetails: true,
    inputs: { digestLabel: 'web-source-digest-v1' },
    steps: [
      { n: 1, id: 'write-digest', type: 'write-json', path: 'digest/digest.json', value: { schema: 'kingmaker.web-source-digest/1', label: '{{inputs.digestLabel}}', basis: 'details fetched from the source the request named' } },
      { n: 2, id: 'verify-digest', type: 'verify', assertions: [{ file: 'digest/digest.json', field: 'label', equals: '{{inputs.digestLabel}}' }] },
    ],
  };
  await addMethod(cat, {
    file: 'web-source-digest.method.md',
    text: methodFile(spec, 'Digest a web source the request names. The digest stands on the fetched details, so this file declares requiresFetchedDetails: without them there is nothing to digest and the gate must halt rather than invent.'),
    entry: { id: 'web-source-digest', title: 'Web Source Digest', domain: 'web', file: 'web-source-digest.method.md', quality: { tier: 'vetted', score: 80, basis: 'item-17 gate test: declares requiresFetchedDetails to prove the missing-details halt' } },
  });

  // No source named → the fetch leg declares no details → the gate halts the covered method.
  const haltDir = await mkdtemp(join(tmpdir(), 'km-gate-halt-'));
  const halted = await loopOn(cat).run('Digest this web source for the greenhouse club', { workDir: haltDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(halted.refused, true);
  assert.equal(halted.reason, 'missing-required-details');
  assert.ok(halted.coverage.score >= COVERAGE_MIN_RELEVANCE, 'the method DID cover the request — the halt is for missing details, not coverage');
  assert.equal(halted.conduction, null, 'no conduction runs on invented details');
  assert.deepEqual(await readdir(haltDir), [], 'nothing was written');
  assert.equal(halted.trace.find((x) => x.phase === 'coverage-gate').status, 'refused');
  assert.match(halted.unblock, /reachable source/, 'the refusal states what would unblock it');

  // A source named and reachable (local fixture server) → real details load → the gate passes.
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Greenhouse Club — autumn notes</title></head><body><p>Tomatoes and basil: harvest notes for the club.</p></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/notes`;
  const okDir = await mkdtemp(join(tmpdir(), 'km-gate-ok-'));
  const ok = await loopOn(cat).run(`Digest this web source for the greenhouse club at ${url}`, { workDir: okDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(ok.refused, false, JSON.stringify(ok.trace.find((x) => x.phase === 'coverage-gate')));
  assert.equal(ok.fetched.title, 'Greenhouse Club — autumn notes', 'the details are the fetched ones, not invented ones');
  assert.equal(ok.conduction.status, 'completed');
  const digest = JSON.parse(await readFile(join(okDir, 'digest/digest.json'), 'utf8'));
  assert.equal(digest.label, 'web-source-digest-v1');
});
