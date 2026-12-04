// test/execution-loop.test.mjs — fold-in item 16 (owner, 2026-11-05): the execution loop.
//   request → detail fetch (SEO/AEO leg) → picks (method via MemPalace/conductor + reader quality
//   discipline; weights hunter-style from catalog/bench) → prep parallel-or-scoped by machine
//   capacity → ETA clock derived from bench data → conduct the picked method.
// Grades, honestly: the fetch leg is proven against a LOCAL HTTP fixture server (fixture-grade
// for the live web — the same code path runs against any http(s) URL, but no live-web fetch is
// claimed); picks/ETA run on this tree's REAL catalog/bench records; conduction is the real
// shipped funnel method on real local evidence files.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionLoop, decidePrepMode, deriveEta, loadBenchRecords, pickWeights, sourceOf } from '../lib/execution-loop.mjs';
import { createMethodConductor } from '../lib/method-conductor.mjs';

const NOW = Date.parse('2026-11-05T12:00:00Z');

async function funnelWorkDir() {
  const dir = await mkdtemp(join(tmpdir(), 'km-loop-'));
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

async function fixtureSite() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Example Clinic — patient records and billing</title></head><body><h1>Example Clinic</h1><p>We handle customer records and payments for our clients.</p></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/clinic` };
}

test('item 16 — end to end: request → fetch (local fixture site) → picks → ETA → conducted funnel verdict', async (t) => {
  const { server, url } = await fixtureSite();
  t.after(() => server.close());
  const workDir = await funnelWorkDir();
  const r = await createExecutionLoop().run(
    `Assess fit for the funnel prospect at ${url} — is this clinic a fit?`,
    { workDir, now: NOW, ramGb: 8, capacityOverride: 'parallel' },
  );
  // fetch leg: real HTTP fetch of the named source, details extracted, nothing fabricated
  const fetchLeg = r.trace.find((x) => x.phase === 'fetch');
  assert.equal(fetchLeg.status, 'executed');
  assert.equal(r.fetched.title, 'Example Clinic — patient records and billing');
  assert.ok(r.fetched.textExcerpt.includes('customer records and payments'));
  // picks: the funnel method (relevance + quality), weights from real bench records
  assert.equal(r.picks.method.id, 'funnel-assess-fit', `method pick trace: ${JSON.stringify(r.trace.find((x) => x.phase === 'method-pick'))}`);
  assert.ok(r.picks.weights.model, 'a weights pick was made');
  assert.ok(r.picks.weights.benchFile.endsWith('.jsonl'), 'the weights pick cites its bench file');
  assert.ok(r.picks.weights.considered.length >= 2, 'the screen considered multiple candidates, rejections carry reasons');
  assert.ok(r.picks.weights.considered.every((c) => c.reason), 'every candidate carries a reason');
  // ETA: derived from the picked bench record, shown before execution
  assert.ok(r.clock.estimatedSeconds > 0);
  assert.equal(r.clock.derivation.model, r.picks.weights.model);
  assert.ok(r.clock.derivation.formula.includes('gen_tok_s'));
  const etaPhase = r.trace.findIndex((x) => x.phase === 'eta');
  const conductPhase = r.trace.findIndex((x) => x.phase === 'conduct');
  assert.ok(etaPhase > -1 && etaPhase < conductPhase, 'the ETA was emitted BEFORE execution');
  // execution: the real funnel conduction, verdict carried through
  assert.equal(r.conduction.status, 'completed', JSON.stringify(r.conduction.trace, null, 1));
  assert.equal(r.conduction.outputs.verdict, 'FIT');
  const written = JSON.parse(await readFile(join(workDir, '01-scan/fit-assessment.json'), 'utf8'));
  assert.equal(written.verdict, 'FIT');
  assert.ok(r.clock.elapsedSeconds >= 0 && r.clock.finishedAt >= r.clock.startedAt, 'the clock closed with an elapsed reading');
});

test('item 16 — prep modes: parallel when the machine can handle it, scoped down otherwise — both proven', async () => {
  const workDir = await funnelWorkDir();
  const loop = createExecutionLoop();
  const par = await loop.run('Assess fit for this funnel prospect', { workDir, now: NOW, ramGb: 8, capacityOverride: 'parallel' });
  assert.equal(par.prep.mode, 'parallel');
  assert.equal(par.trace.find((x) => x.phase === 'prep').result.order, 'concurrent (Promise.all)');
  const seq = await loop.run('Assess fit for this funnel prospect', { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(seq.prep.mode, 'sequential');
  assert.equal(seq.trace.find((x) => x.phase === 'prep').result.order, 'one at a time, in order');
  assert.equal(seq.picks.method.id, par.picks.method.id, 'both modes pick the same method');
  assert.equal(seq.picks.weights.model, par.picks.weights.model, 'both modes pick the same weights');
  // the capacity decision itself, from os-style signals against the stated thresholds
  assert.equal(decidePrepMode({ cores: 8, freeMemMb: 4096 }).mode, 'parallel');
  assert.equal(decidePrepMode({ cores: 1, freeMemMb: 4096 }).mode, 'sequential');
  assert.equal(decidePrepMode({ cores: 8, freeMemMb: 128 }).mode, 'sequential');
  assert.match(decidePrepMode({ cores: 1, freeMemMb: 128 }).reason, /scoped down/);
});

test('item 16 — fetch leg honesty: no source named → declared, never fabricated; dead source → failed with reason', async () => {
  const workDir = await funnelWorkDir();
  const loop = createExecutionLoop();
  const noSource = await loop.run('Assess fit for this funnel prospect', { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(noSource.fetched, null);
  assert.equal(noSource.trace.find((x) => x.phase === 'fetch').status, 'declared');
  assert.match(noSource.trace.find((x) => x.phase === 'fetch').detail, /never fabricated|no details fabricated/);
  const dead = await loop.run('Assess fit for the funnel prospect at http://127.0.0.1:1/dead — check it', { workDir, now: NOW, ramGb: 8, capacityOverride: 'sequential' });
  assert.equal(dead.fetched, null);
  assert.equal(dead.trace.find((x) => x.phase === 'fetch').status, 'failed');
  assert.match(dead.trace.find((x) => x.phase === 'fetch').detail, /failed:/);
  assert.equal(sourceOf('see https://example.com/x.'), 'https://example.com/x');
  assert.equal(sourceOf('no link here'), null);
});

test('item 16 — weights pick is hunter-style on real bench data: fit screen, adequacy, fastest wins; ETA derives from the record', async () => {
  const records = await loadBenchRecords();
  assert.ok(records.length >= 2, `bench records loaded from catalog/bench (${records.length} models)`);
  assert.ok(records.every((r) => r.genTokS > 0 && r.benchFile === 'bench_host.jsonl'));
  const { pick, considered } = pickWeights(records, { ramGb: 8 });
  assert.ok(pick, 'a pick exists for an 8 GB machine');
  assert.ok(pick.sizeGb == null || pick.sizeGb <= 8, 'the pick fits the machine');
  const adequate = considered.filter((c) => c.verdict !== 'rejected');
  assert.ok(adequate.every((c) => c.genTokS <= pick.genTokS), 'the pick is the fastest adequate candidate');
  const tiny = pickWeights(records, { ramGb: 0.5 });
  assert.ok(tiny.considered.some((c) => /exceeds/.test(c.reason)), 'over-budget weights are screened out with the reason recorded');
  const eta = deriveEta({ weights: pick, stepCount: 10, contextChars: 4000 });
  assert.equal(eta.estTokens, 10 * 150 + 1000);
  assert.ok(Math.abs(eta.estimatedSeconds - (pick.loadS + eta.estTokens / pick.genTokS)) < 1e-9, 'the ETA is the bench derivation, arithmetically');
  assert.ok(eta.derivation.benchFile.includes('bench_host.jsonl') && eta.derivation.genTokS === pick.genTokS);
});

test('item 16 — self-readable framework: the loop reads its own framework through the conductor path', async () => {
  const loop = createExecutionLoop();
  const fw = await loop.describeFramework();
  assert.ok(fw, 'the execution-loop method file is discoverable through the conductor library path');
  assert.equal(fw.id, 'execution-loop');
  assert.ok(fw.stepCount >= 5 && fw.inputKeys.includes('tokensPerStep'), 'the framework file carries the loop thresholds as its dials');
  // and it conducts: reading the framework end to end writes + verifies its record
  const dir = await mkdtemp(join(tmpdir(), 'km-framework-'));
  const r = await createMethodConductor().conduct('execution-loop', { workDir: dir, now: NOW });
  assert.equal(r.status, 'completed', JSON.stringify(r.trace, null, 1));
  const record = JSON.parse(await readFile(join(dir, 'execution-loop/framework.json'), 'utf8'));
  assert.deepEqual(record.phases, ['intake+fetch', 'picks', 'prep', 'eta-clock', 'conduct']);
  assert.equal(record.parallelMinCores, 2);
});
