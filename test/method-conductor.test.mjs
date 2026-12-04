// test/method-conductor.test.mjs — fold-in item 15 (owner, 2026-11-05): method files are the
// capability layer. Kingmaker establishes capability by reading a method file from the Brain
// Library (catalog/methods/, schema kingmaker.methods/1, discovered via lib/brain-library.mjs)
// and conducting its steps through lib/method-conductor.mjs.
//   (a) DISCOVERY + DIGEST — the catalog enumerates through brain-library; each file parses into
//       inputs + numbered typed steps; at least the three housed methods exist (funnel / node / opencad).
//   (b) CONDUCTION — the shipped funnel method runs end to end against fixture evidence on disk
//       and writes a real assessment; the headscale and opencad methods generate + verify real
//       artifacts, with their non-local steps recorded as DECLARED, never faked.
//   (c) THE THESIS (load-bearing) — same code, same task, two versions of the method file in the
//       library: edit the file's dials/output label and the CONDUCTED BEHAVIOR CHANGES (verdict
//       FIT -> REVIEW, different written output, different band-step trace). Capability came from
//       the file, not the code.
//   (d) FAIL-CLOSED — an unknown step type is refused; a failed guard halts before any write;
//       a path escaping the workDir is refused.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { METHODS_INDEX_URL, loadMethodsIndex } from '../lib/brain-library.mjs';
import { createMethodConductor, parseMethodFile } from '../lib/method-conductor.mjs';

const NOW = Date.parse('2026-11-05T12:00:00Z'); // fixed clock: domain-age / expiry rules are deterministic

async function funnelWorkDir() {
  const dir = await mkdtemp(join(tmpdir(), 'km-funnel-'));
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

test('item 15 — discovery: the methods catalog enumerates through brain-library, not a hardcoded path', async () => {
  const fromLibrary = loadMethodsIndex();
  assert.deepEqual(fromLibrary.map((m) => m.id), ['funnel-assess-fit', 'headscale-node-provision', 'opencad-part-spec', 'execution-loop']);
  assert.equal(String(METHODS_INDEX_URL).endsWith('catalog/methods/index.json'), true);
  const listed = await createMethodConductor().listMethods();
  assert.deepEqual(listed.map((m) => m.id), fromLibrary.map((m) => m.id), 'the conductor discovers the same methods the library enumerates');
  for (const m of listed) {
    assert.ok(m.stepCount >= 5, `${m.id} is structured in typed steps (got ${m.stepCount})`);
    assert.ok(m.inputKeys.length >= 3, `${m.id} carries its dials/parameters as inputs`);
    assert.ok(m.version, `${m.id} is versioned`);
  }
  const funnel = listed.find((m) => m.id === 'funnel-assess-fit');
  assert.ok(funnel.inputKeys.includes('bandFitMin') && funnel.inputKeys.includes('minPublishedChars'), 'the funnel method carries its thresholds IN the file');
});

test('item 15 — conduction: the shipped funnel method runs end to end and writes a real assessment', async () => {
  const workDir = await funnelWorkDir();
  const r = await createMethodConductor().conduct('funnel-assess-fit', { workDir, now: NOW, traceFile: 'trace.json' });
  assert.equal(r.status, 'completed', `trace: ${JSON.stringify(r.trace, null, 1)}`);
  assert.equal(r.method.file, 'funnel-assess-fit.method.md', 'the method came from the library catalog');
  assert.ok(r.method.sha256, 'the conducted file is fingerprinted');
  assert.equal(r.outputs.score, 6, 'six raise signals, no lowers, on the fixture evidence');
  assert.deepEqual(r.outputs.signals.map((s) => s.signal), ['established-domain', 'substantive-footprint', 'sealable-data-business', 'published-contact-path', 'operated-brand-presence', 'named-infrastructure']);
  assert.ok(r.outputs.signals.every((s) => s.evidenceFile), 'every signal cites its evidence file');
  assert.equal(r.outputs.verdict, 'FIT');
  const written = JSON.parse(await readFile(join(workDir, '01-scan/fit-assessment.json'), 'utf8'));
  assert.equal(written.verdict, 'FIT');
  assert.equal(written.domain, 'example-clinic.com');
  assert.equal(written.dialsUsed.bandFitMin, 3, 'the dial the verdict depended on is recorded with the value used');
  const ledger = (await readFile(join(workDir, 'funnel-ledger.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(ledger.length, 1); assert.equal(ledger[0].outcome, 'FIT');
  const traceOnDisk = JSON.parse(await readFile(join(workDir, 'trace.json'), 'utf8'));
  assert.equal(traceOnDisk.trace.length, r.trace.length, 'the step-by-step trace was recorded to disk as well as returned');
  assert.ok(r.trace.every((t) => t.status === 'executed'), 'every step of this method executed — none declared, none skipped');
});

test('item 15 — conduction: headscale + opencad methods generate and verify real artifacts; non-local steps are declared, never faked', async () => {
  const hsDir = await mkdtemp(join(tmpdir(), 'km-headscale-'));
  const hs = await createMethodConductor().conduct('headscale-node-provision', {
    workDir: hsDir, now: NOW,
    inputs: { headscaleBin: new URL('../vendor/headscale/headscale-linux-amd64', import.meta.url).pathname },
  });
  assert.equal(hs.status, 'completed', `trace: ${JSON.stringify(hs.trace, null, 1)}`);
  const config = await readFile(join(hsDir, 'headscale/config.yaml'), 'utf8');
  assert.ok(config.includes('server_url: http://127.0.0.1:8080') && config.includes('base_domain: family.mesh'), 'the config was generated from the method file inputs');
  const plan = JSON.parse(await readFile(join(hsDir, 'headscale/enrollment-plan.json'), 'utf8'));
  assert.deepEqual(plan.caps, ['mesh:join'], 'the enrollment plan carries the join-only capability');
  assert.ok(!('key' in plan) && !JSON.stringify(plan).includes('preauth'), 'no key material is written by the method — minting is activation\u2019s act');
  const binStep = hs.trace.find((t) => t.id === 'check-headscale-binary');
  assert.equal(binStep.result.found, true, 'the vendored headscale binary in this tree was located by the check-tool step');
  assert.deepEqual(hs.declared.map((d) => d.step), ['declare-serve', 'declare-register-node'], 'serve + register are declared, with reasons, not executed');
  assert.ok(hs.trace.filter((t) => t.status === 'declared').every((t) => t.result.reason.length > 10), 'every declared step says why');

  const cadDir = await mkdtemp(join(tmpdir(), 'km-opencad-'));
  const cad = await createMethodConductor().conduct('opencad-part-spec', { workDir: cadDir, now: NOW });
  assert.equal(cad.status, 'completed', `trace: ${JSON.stringify(cad.trace, null, 1)}`);
  const scad = await readFile(join(cadDir, 'mounting-bracket.scad'), 'utf8');
  assert.ok(scad.includes('width = 80') && scad.includes('hole_d = 5.5'), 'the OpenSCAD source carries the dimensions from the method file inputs');
  const specRec = JSON.parse(await readFile(join(cadDir, 'mounting-bracket.spec.json'), 'utf8'));
  assert.equal(specRec.dimensionsMm.width, 80);
  assert.deepEqual(cad.declared.map((d) => d.step), ['declare-export-stl'], 'the STL export is declared — no CAD binary on this node, and no mesh is faked');
});

test('item 15 — THE THESIS: same code, same task, edited method file -> different conducted behavior', async () => {
  // A private library copy (temp catalog) whose funnel method starts as the shipped file's content.
  const libDir = await mkdtemp(join(tmpdir(), 'km-lib-'));
  const shipped = await readFile(new URL('../catalog/methods/funnel-assess-fit.method.md', import.meta.url), 'utf8');
  const catalogDir = join(libDir, 'catalog');
  await mkdir(catalogDir, { recursive: true });
  const index = { schema: 'kingmaker.methods/1', methods: [{ id: 'funnel-assess-fit', title: 'Funnel Assess Fit', domain: 'funnel', file: 'funnel-assess-fit.method.md', quality: { tier: 'vetted', score: 84, basis: 'thesis fixture: a copy of the shipped file' } }] };
  await writeFile(join(catalogDir, 'index.json'), JSON.stringify(index));
  const methodPath = join(catalogDir, 'funnel-assess-fit.method.md');
  await writeFile(methodPath, shipped);
  const indexUrl = new URL(`file://${join(catalogDir, 'index.json')}`);

  // RUN 1 — the file as shipped: bandFitMin 3, report label fit-assessment-v1.
  const work1 = await funnelWorkDir();
  const run1 = await createMethodConductor({ indexUrl }).conduct('funnel-assess-fit', { workDir: work1, now: NOW });
  assert.equal(run1.status, 'completed');
  assert.equal(run1.outputs.verdict, 'FIT');
  const out1 = JSON.parse(await readFile(join(work1, '01-scan/fit-assessment.json'), 'utf8'));
  assert.equal(out1.label, 'fit-assessment-v1');
  const band1 = run1.trace.find((t) => t.id === 'band-verdict');
  assert.match(band1.detail, /score 6 → FIT/);

  // EDIT THE FILE ONLY — raise bandFitMin above the fixture score and change the output label.
  // No code changes; the conductor above is byte-identical.
  const edited = shipped.replace('"bandFitMin": 3', '"bandFitMin": 99').replace('"reportLabel": "fit-assessment-v1"', '"reportLabel": "fit-assessment-v2-tightened"');
  assert.notEqual(edited, shipped, 'the edit actually changed the file');
  assert.equal(parseMethodFile(edited).inputs.bandFitMin, 99);
  await writeFile(methodPath, edited);

  // RUN 2 — the same task, the same code, a fresh conductor reading the edited library.
  const work2 = await funnelWorkDir();
  const run2 = await createMethodConductor({ indexUrl }).conduct('funnel-assess-fit', { workDir: work2, now: NOW });
  assert.equal(run2.status, 'completed');
  assert.notEqual(run2.method.sha256, run1.method.sha256, 'the conducted file changed — and only the file');
  assert.equal(run2.outputs.score, 6, 'same evidence, same signals — the scoring did not move');
  assert.equal(run2.outputs.verdict, 'REVIEW', 'the verdict moved because the FILE\u2019s threshold moved (6 < 99, >= bandReviewMin 1)');
  const out2 = JSON.parse(await readFile(join(work2, '01-scan/fit-assessment.json'), 'utf8'));
  assert.equal(out2.label, 'fit-assessment-v2-tightened', 'the written output changed with the file too');
  assert.equal(out2.dialsUsed.bandFitMin, 99);
  const band2 = run2.trace.find((t) => t.id === 'band-verdict');
  assert.match(band2.detail, /score 6 → REVIEW/);
  assert.notEqual(band2.detail, band1.detail, 'the traces themselves differ — behavior, not just output text');
});

test('item 15 — fail-closed: unknown step type refused, failed guard halts before any write, workDir escape refused', async () => {
  const libDir = await mkdtemp(join(tmpdir(), 'km-lib-bad-'));
  const catalogDir = join(libDir, 'catalog');
  await mkdir(catalogDir, { recursive: true });
  const mkLib = async (spec) => {
    await writeFile(join(catalogDir, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: spec.id, title: spec.id, file: 'm.method.md', quality: { tier: 'draft', score: 10 } }] }));
    await writeFile(join(catalogDir, 'm.method.md'), `# M\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec)}\n\`\`\`\n`);
    return new URL(`file://${join(catalogDir, 'index.json')}`);
  };
  const workDir = await mkdtemp(join(tmpdir(), 'km-bad-'));

  const rogue = await createMethodConductor({ indexUrl: await mkLib({ id: 'rogue', version: '0', inputs: {}, steps: [{ n: 1, id: 'boom', type: 'shell', command: 'rm -rf /' }] }) }).conduct('rogue', { workDir });
  assert.equal(rogue.status, 'failed');
  assert.equal(rogue.trace[0].status, 'refused', 'a step type outside the allowlist is refused — a method file cannot smuggle actions in');

  const escape = await createMethodConductor({ indexUrl: await mkLib({ id: 'escape', version: '0', inputs: {}, steps: [{ n: 1, id: 'w', type: 'write-json', path: '../outside.json', value: { x: 1 } }] }) }).conduct('escape', { workDir });
  assert.equal(escape.status, 'failed');
  assert.match(escape.trace[0].detail, /escapes the workDir/);

  // Pen-test F1 regression (probe p1 probe 6): a symlink INSIDE the workDir pointing
  // OUTSIDE it must be refused like any other escape — render must not write through it
  // and read-text must not read through it. Containment is judged on the real path.
  const symWork = await mkdtemp(join(tmpdir(), 'km-sym-'));
  const outsideDir = await mkdtemp(join(tmpdir(), 'km-outside-'));
  await writeFile(join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET');
  await symlink(outsideDir, join(symWork, 'link'), 'dir');
  const symWrite = await createMethodConductor({ indexUrl: await mkLib({ id: 'sym-write', version: '0', inputs: {}, steps: [{ n: 1, id: 'w', type: 'render', path: 'link/sym-pwned.txt', template: 'through-symlink' }] }) }).conduct('sym-write', { workDir: symWork });
  assert.equal(symWrite.status, 'failed', 'render through an escaping symlink is refused');
  assert.match(symWrite.trace[0].detail, /escapes the workDir/);
  await assert.rejects(() => readFile(join(outsideDir, 'sym-pwned.txt'), 'utf8'), /ENOENT/, 'nothing was written outside the workDir');
  const symRead = await createMethodConductor({ indexUrl: await mkLib({ id: 'sym-read', version: '0', inputs: {}, steps: [{ n: 1, id: 'r', type: 'read-text', path: 'link/secret.txt', into: 'loot' }] }) }).conduct('sym-read', { workDir: symWork });
  assert.equal(symRead.status, 'failed', 'read-text through an escaping symlink is refused');
  assert.ok(!JSON.stringify(symRead.outputs).includes('OUTSIDE-SECRET'), 'no outside content entered the conduction outputs');
  // A symlink resolving INSIDE the workDir stays legitimate: render through it lands inside.
  const innerWork = await mkdtemp(join(tmpdir(), 'km-sym-in-'));
  await mkdir(join(innerWork, 'real-sub'), { recursive: true });
  await symlink(join(innerWork, 'real-sub'), join(innerWork, 'alias'), 'dir');
  const inner = await createMethodConductor({ indexUrl: await mkLib({ id: 'sym-inner', version: '0', inputs: {}, steps: [{ n: 1, id: 'w', type: 'render', path: 'alias/ok.txt', template: 'inside' }] }) }).conduct('sym-inner', { workDir: innerWork });
  assert.equal(inner.status, 'completed', `an in-workDir symlink still conducts (trace: ${JSON.stringify(inner.trace)})`);
  assert.equal(await readFile(join(innerWork, 'real-sub', 'ok.txt'), 'utf8'), 'inside');

  // Guard halt on the real funnel method: a target that never cleared sourcing writes NOTHING.
  const badWork = await funnelWorkDir();
  await writeFile(join(badWork, '00-target/target.json'), JSON.stringify({ domain: 'example-clinic.com', denylistClear: false }));
  const halted = await createMethodConductor().conduct('funnel-assess-fit', { workDir: badWork, now: NOW });
  assert.equal(halted.status, 'halted');
  assert.equal(halted.haltedAt, 'guard-denylist-marker');
  await assert.rejects(() => readFile(join(badWork, '01-scan/fit-assessment.json'), 'utf8'), /ENOENT/, 'no assessment was written after the guard halted');
});
