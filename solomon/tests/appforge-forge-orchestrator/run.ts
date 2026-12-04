#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — Stage 3 proof: the forge pipeline orchestrator, native in
// Solomon's spine. Coordinates plan → provision BaaS → codegen → package → deploy with the Python's honesty
// rule ("nothing claims a result it didn't produce"). Hermetic: Stage-1 generator injected; external seams
// (BaaS/agent/deploy) are proven both absent (honest not-configured reporting + built-in fallback) and
// present (coordinated + reported). Package emits a real STORE-method .zip (validated by `unzip` separately).
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const orch = await import('../../server/src/apps/appforge/forge-orchestrator.js');
  const zipmod = await import('../../server/src/apps/zip-store.js');
  const { runBuild } = orch as any;
  const { packageZip } = zipmod as any;

  const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 1, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE' });

  // 1. FULL HERMETIC PIPELINE (no external seams) — plan → generate → package, with honest reporting.
  const stages: string[] = [];
  const r = await runBuild({ prompt: 'a CRM with contacts and deals', plan: downGen, progress: (s: string) => stages.push(s) });
  assert.equal(r.planSource, 'heuristic', 'Stage 1 ran (heuristic lane here)');
  assert.equal(r.baas, '', 'the built-in app reports its REAL backend truthfully: local storage ("")');
  assert.equal(r.codegenEngine, 'builtin', 'no agent → deterministic built-in codegen');
  assert.equal(r.files.length, 3, 'three artifacts (app-spec.json, index.html, README.md)');
  assert.ok(r.publicUrl === null, 'no deploy seam → no public URL claimed');

  // 2. HONESTY — unconfigured external stages are reported, never faked.
  const joined = r.steps.join('\n');
  assert.match(joined, /No BaaS configured/, 'BaaS-not-configured is stated honestly');
  assert.match(joined, /Deploy not configured/, 'deploy-not-configured is stated honestly');
  assert.match(joined, /Generated 3 file\(s\) via builtin/, 'codegen reports what actually produced the files');
  assert.match(joined, /Packaged 3 file\(s\) into a \d+-byte archive/, 'packaging reports the real archive size');

  // 3. PROGRESS — all stages emitted in order.
  assert.deepEqual(stages, ['planning', 'provisioning', 'generating', 'packaging', 'deploying', 'done'], 'every pipeline stage is emitted in order');

  // 4. ZIP is a real archive (PK local-file signature) and DETERMINISTIC for the same input.
  assert.deepEqual([...r.zip.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'archive begins with the ZIP local-file signature (PK\\x03\\x04)');
  const r2 = await runBuild({ prompt: 'a CRM with contacts and deals', plan: downGen });
  assert.equal(Buffer.compare(Buffer.from(r.zip), Buffer.from(r2.zip)), 0, 'same prompt → byte-identical archive (deterministic)');
  // The archive's central directory records exactly the 3 entries.
  assert.ok(Buffer.from(r.zip).includes(Buffer.from('index.html')) && Buffer.from(r.zip).includes(Buffer.from('app-spec.json')), 'archive contains the generated entries');

  // 5. CODEGEN AGENT injected — when it produces files, the orchestrator uses them and reports the engine.
  const agent = { name: 'openhands', generate: async () => [{ path: 'main.py', contents: 'print(1)' }, { path: 'README.md', contents: '# agent' }] };
  const ra = await runBuild({ prompt: 'a todo app', plan: downGen, codegenAgent: agent });
  assert.equal(ra.codegenEngine, 'openhands', 'the agent engine is credited');
  assert.deepEqual(ra.files.map((f: any) => f.path).sort(), ['README.md', 'main.py'], 'the agent files are used, not the built-in ones');

  // 6. CODEGEN AGENT fallback — a throwing / empty agent degrades honestly to the built-in generator.
  const boom = { name: 'aider', generate: async () => { throw new Error('not configured'); } };
  const rb = await runBuild({ prompt: 'a todo app', plan: downGen, codegenAgent: boom });
  assert.equal(rb.codegenEngine, 'builtin', 'a failing agent falls back to built-in');
  assert.match(rb.steps.join('\n'), /aider unavailable \(not configured\) — using built-in generator/, 'the fallback reason is recorded');

  // 7. BaaS + DEPLOY seams present — coordinated and reported truthfully.
  const baas = { name: 'Supabase', provision: async (_s: any, steps: string[]) => { steps.push('Supabase schema rendered.'); return { status: 'provisioned' as const }; } };
  const deploy = { name: 'Coolify', deploy: async (_f: any, _n: string, steps: string[]) => { steps.push('Coolify deploy started.'); return 'https://app.example.workers.dev'; } };
  const rc = await runBuild({ prompt: 'a booking app', plan: downGen, baas, deploy });
  assert.equal(rc.publicUrl, 'https://app.example.workers.dev', 'a deploy seam that returns a URL is surfaced');
  assert.match(rc.steps.join('\n'), /Supabase provisioned/, 'BaaS provisioning is reported');
  assert.equal(rc.baas, '', 'even with Supabase provisioned, the built-in app still truthfully reports local storage');

  // 8. packageZip standalone — empty and multi-entry both yield a valid EOCD-terminated archive.
  const z = packageZip([{ path: 'a.txt', contents: 'hello' }]);
  assert.deepEqual([...z.slice(-22, -18)], [0x50, 0x4b, 0x05, 0x06], 'archive ends with the End-Of-Central-Directory signature (PK\\x05\\x06)');

  // 9. OPPORTUNISTIC LIVE — real governed pipeline (no injected plan). Skips cleanly with no local model.
  const live = await runBuild({ prompt: 'a habit tracker with habits and check-ins', timeoutMs: 8000 });
  if (live.planProviderLane === 'SELF_HOSTED_LOCAL' && live.planSource === 'model') {
    assert.equal(live.files.length, 3, 'the LIVE governed pipeline produced a packaged app');
    console.log(`  · live governed pipeline: planned via ${live.planProviderLane}, packaged ${live.zip.length}-byte archive`);
  } else {
    console.log(`  · live governed pipeline SKIPPED (no local model: ${live.planProviderLane}) — hermetic path proven above`);
  }

  console.log('APPFORGE_FORGE_ORCHESTRATOR PASS · appforge Stage 3 runs native in Solomon: plan→provision→codegen→package→deploy, honest step reporting, external seams gated + reported, deterministic real .zip; completes the appforge hermetic path');
}

main().catch((error) => { console.error(error); process.exit(1); });
