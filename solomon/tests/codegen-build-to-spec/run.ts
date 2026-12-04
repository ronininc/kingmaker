#!/usr/bin/env tsx
/**
 * CodeGen AGENTIC BUILD-TO-SPEC proof (stubbed local model via globalThis.fetch).
 *
 * spec → model decomposition (JSON schema) → per component: stage operator acceptance tests →
 * generate (edit mode, repo map + file views + REAL failing output) → apply → test → retry →
 * assemble → whole-suite run → per-component truth.
 *
 * The stub is deterministic and only writes a correct wordCount once the prompt it receives
 * carries that component's failing assertion text — so TESTED here means the real test output
 * flowed back. Every stubbed model call must observe the coder eviction/mutex contract: the ONE
 * heavy slot held as 'ollama-model', one inference admitted by the scheduler, keep_alive '0'.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-build-to-spec-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_KEEP_ALIVE;

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-b2s-repo-'));
  git(dir, ['init', '-q']);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'text-utils', type: 'module', scripts: { test: 'node --test' } }, null, 2));
  writeFileSync(join(dir, 'README.md'), '# text utils\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

const SPEC = 'Build a small text utility library: slugify(text) turns a title into a URL slug; wordCount(text) counts words separated by any whitespace; summarize(text) returns "<n> words" using wordCount.';
const WC_ASSERT = 'wordCount of two spaced words should be 2';

const PLAN = {
  components: [
    { id: 'summary', name: 'summarize', purpose: 'summarize(text) returns "<n> words" using wordCount', path: 'src/summary.js', dependsOn: ['word-count'], acceptance: ['summarize("one two three") is "3 words"'] },
    { id: 'slugify', name: 'slugify', purpose: 'slugify(text) lowercases and hyphenates a title', path: 'src/slugify.js', dependsOn: [], acceptance: ['slugify(" Hello World! ") is "hello-world"'] },
    { id: 'word-count', name: 'wordCount', purpose: 'wordCount(text) counts whitespace-separated words', path: 'src/word-count.js', dependsOn: [], acceptance: ['wordCount("a  b") is 2'] },
  ],
};

const ACCEPTANCE = {
  slugify: { files: [{ path: 'test/slugify.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slugify.js';\ntest('slugify', () => { assert.equal(slugify(' Hello World! '), 'hello-world'); });\n` }] },
  'word-count': { files: [{ path: 'test/word-count.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { wordCount } from '../src/word-count.js';\ntest('wordCount', () => { assert.equal(wordCount('a  b'), 2, '${WC_ASSERT}'); });\n` }] },
  summary: { files: [{ path: 'test/summary.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { summarize } from '../src/summary.js';\ntest('summarize', () => { assert.equal(summarize('one two three'), '3 words'); });\n` }] },
};

const SOURCES: Record<string, string> = {
  slugify: `export function slugify(text) {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n`,
  wordCountBuggy: `export function wordCount(text) {\n  return String(text).split(' ').length;\n}\n`,
  wordCountFixed: `export function wordCount(text) {\n  return String(text).trim().split(/\\s+/).filter(Boolean).length;\n}\n`,
  summary: `import { wordCount } from './word-count.js';\nexport function summarize(text) {\n  return \`\${wordCount(text)} words\`;\n}\n`,
};

interface StubCall { kind: 'plan' | 'code'; component: string; occupant: string | null; owner: string | null; activeInferences: number; keepAlive: unknown; hadAssertion: boolean }

async function main(): Promise<void> {
  console.log('\n=== CODEGEN BUILD-TO-SPEC ===');
  const [{ initDb }, { createTenant }, { getLedgerForTenant }, { attachLocalRepository }, { openRepoEditSession }, b2s, dec, slot, sched] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/ledger.js'),
    import('../../server/src/runtime/repo-attach-runtime.js'),
    import('../../server/src/runtime/repo-edit-runtime.js'),
    import('../../server/src/runtime/coding/build-to-spec.js'),
    import('../../server/src/runtime/coding/spec-decomposer.js'),
    import('../../server/src/runtime/heavy-slot-manager.js'),
    import('../../server/src/runtime/inference-scheduler.js'),
  ]);
  initDb();
  const tenant = `b2s-${Date.now()}`;
  createTenant(tenant, 'B2S', 'standard');
  const repo = makeRepo();
  const attached = attachLocalRepository({ tenantId: tenant, userId: 'op', localPath: repo });
  assert.ok(attached.ok);
  const repoId = attached.ok ? attached.repo.id : '';
  const open = (): { sid: string; copy: string } => {
    const opened = openRepoEditSession({ tenantId: tenant, userId: 'op', repoId });
    assert.ok(opened.ok);
    return opened.ok ? { sid: opened.session.id, copy: opened.session.copyPath } : { sid: '', copy: '' };
  };

  const calls: StubCall[] = [];
  const stub = { plan: PLAN as unknown, wordCountAlwaysBuggy: false };
  const realFetch = globalThis.fetch;
  const residency = { psProbes: 0, unloads: [] as string[] };
  globalThis.fetch = (async (url: unknown, init: any) => {
    // The coder residency contract probes /api/ps and unloads with an empty prompt + keep_alive 0;
    // those are residency traffic, not model calls, so they are counted separately.
    if (String(url).endsWith('/api/ps')) {
      residency.psProbes += 1;
      return { ok: true, status: 200, json: async () => ({ models: [] }) } as unknown as Response;
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.prompt === '' && body.keep_alive === 0) {
      residency.unloads.push(String(body.model));
      return { ok: true, status: 200, json: async () => ({ response: '' }) } as unknown as Response;
    }
    const state = slot.heavySlotState();
    const isPlan = body?.format?.required?.[0] === 'components';
    const prompt = String(body.prompt ?? '');
    const component = isPlan ? '' : (/Implement the component "([^"]+)"/.exec(prompt)?.[1] ?? '?');
    // Keyed on the assertion appearing in the FED-BACK test output (after "Task:"), not in the
    // test file's own source, which the grounding file views legitimately show from attempt 1.
    const taskPart = prompt.slice(prompt.lastIndexOf('Task:'));
    const hadAssertion = /Actual test output:[\s\S]*wordCount of two spaced words should be 2/.test(taskPart);
    calls.push({ kind: isPlan ? 'plan' : 'code', component, occupant: state.occupant, owner: state.occupantOwner, activeInferences: sched.inferenceSchedulerState().active, keepAlive: body.keep_alive, hadAssertion });
    let response: unknown;
    if (isPlan) {
      response = stub.plan;
    } else {
      const create = (path: string, content: string) => ({ edits: [{ path, old: '', new: content }] });
      response = component === 'slugify' ? create('src/slugify.js', SOURCES.slugify)
        : component === 'wordCount' ? create('src/word-count.js', hadAssertion && !stub.wordCountAlwaysBuggy ? SOURCES.wordCountFixed : SOURCES.wordCountBuggy)
          : component === 'summarize' ? create('src/summary.js', SOURCES.summary)
            : { edits: [] };
    }
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify(response) }) } as unknown as Response;
  }) as typeof fetch;
  // Sized like the real 8 GB coder (qwen2.5-coder:1.5b): a size-less tag is estimated at 4.5 GB, which an 8 GB host's
  // coder residency budget refuses (HEAVY_JOB_CONFIG_HOLD), so the model path would only be exercised on bigger hosts.
  process.env.SOLOMON_LOCAL_CODING_MODEL = 'stub-coder:1.5b';
  process.env.SOLOMON_LOCAL_CODING_MODEL_URL = 'http://127.0.0.1:11434';

  try {
    // ── A: COMPLETE — model plan, dependency order, repair on wordCount, assembly passes ──────
    const a = open();
    const full = await b2s.buildToSpec({ tenantId: tenant, userId: 'op', sessionId: a.sid, spec: SPEC, acceptance: ACCEPTANCE, maxAttemptsPerComponent: 3 });
    check('B2S-01 the model decomposition is used, validated, and ordered dependencies-first',
      full.decomposition?.source === 'MODEL' && full.decomposition.components.map((c) => c.id).join(',') === 'word-count,summary,slugify',
      `${full.decomposition?.source} ${full.decomposition?.components.map((c) => c.id).join(',')}`);
    check('B2S-02 every component is TESTED and the run is COMPLETE with a passing assembled suite',
      full.status === 'COMPLETE' && full.components.every((c) => c.truth === 'TESTED') && full.assembly?.ran === true && full.assembly.passed === true,
      `${full.status}: ${full.reason} :: ${full.components.map((c) => `${c.id}=${c.truth}`).join(',')}`);
    const wc = full.components.find((c) => c.id === 'word-count')!;
    const wcCalls = calls.filter((c) => c.component === 'wordCount');
    check('B2S-03 wordCount converged only after its REAL failing assertion was fed back (attempts=2)',
      wc.attempts === 2 && wcCalls.length === 2 && wcCalls[0].hadAssertion === false && wcCalls[1].hadAssertion === true, JSON.stringify(wcCalls));
    check('B2S-04 the assembled program exists on the working copy and actually runs',
      existsSync(join(a.copy, 'src', 'summary.js')) && readFileSync(join(a.copy, 'src', 'word-count.js'), 'utf8').includes('\\s+')
        && full.filesChanged.includes('src/slugify.js') && !existsSync(join(repo, 'src')));
    check('B2S-05 EVICTION/MUTEX CONTRACT: every model call held the heavy slot as the budget-admitted coder, one inference admitted, keep_alive "0", residency probed and the coder unloaded after',
      calls.length >= 5 && calls.every((c) => c.occupant === 'coder-model' && /^coder:/.test(String(c.owner)) && c.activeInferences === 1 && c.keepAlive === '0')
        && residency.psProbes >= calls.length && residency.unloads.length >= calls.length && residency.unloads.every((m) => m === 'stub-coder:1.5b'),
      JSON.stringify({ calls: calls.map((c) => [c.kind, c.occupant, c.owner, c.activeInferences, c.keepAlive]), residency }));
    check('B2S-06 the heavy slot is released after the build (nothing left resident or held)',
      slot.heavySlotState().occupant === null && slot.heavySlotState().idleOllamaResident === false && sched.inferenceSchedulerState().active === 0);

    // ── B: PARTIAL — one component cannot converge; its dependent is SKIPPED, not faked ───────
    stub.wordCountAlwaysBuggy = true;
    const b = open();
    const partial = await b2s.buildToSpec({ tenantId: tenant, userId: 'op', sessionId: b.sid, spec: SPEC, acceptance: ACCEPTANCE, maxAttemptsPerComponent: 2 });
    const truth = Object.fromEntries(partial.components.map((c) => [c.id, c.truth]));
    check('B2S-07 PARTIAL: wordCount FAILED (budget spent), summary SKIPPED, slugify still TESTED',
      partial.status === 'PARTIAL' && truth['word-count'] === 'FAILED' && truth.summary === 'SKIPPED' && truth.slugify === 'TESTED'
        && partial.components.find((c) => c.id === 'word-count')!.attempts === 2,
      `${partial.status} ${JSON.stringify(truth)}`);
    check('B2S-08 the failed component left nothing unverified behind and the assembly is reported as FAILED',
      !existsSync(join(b.copy, 'src', 'word-count.js')) && partial.assembly?.passed === false && /assembled suite FAILED/.test(partial.reason), partial.reason);
    stub.wordCountAlwaysBuggy = false;

    // ── C: a component without acceptance tests is UNVERIFIED, never TESTED ───────────────────
    const c = open();
    const unverified = await b2s.buildToSpec({ tenantId: tenant, userId: 'op', sessionId: c.sid, spec: 'slugify only', components: [PLAN.components[1]] });
    check('B2S-09 built without an acceptance test → UNVERIFIED and the run is PARTIAL, not COMPLETE',
      unverified.decomposition?.source === 'PROVIDED' && unverified.components[0].truth === 'UNVERIFIED' && unverified.status === 'PARTIAL'
        && existsSync(join(c.copy, 'src', 'slugify.js')), `${unverified.status} ${unverified.components[0]?.reason}`);

    // ── D: an invalid model plan falls back to the LABELLED heuristic ─────────────────────────
    stub.plan = { components: [
      { id: 'a', name: 'a', purpose: 'a', path: 'src/a.js', dependsOn: ['b'], acceptance: [] },
      { id: 'b', name: 'b', purpose: 'b', path: 'src/b.js', dependsOn: ['a'], acceptance: [] },
    ] };
    const cyclic = await dec.decomposeSpec({ spec: SPEC });
    check('B2S-10 a cyclic model plan is refused → HEURISTIC, and the plan says it is NOT the model\'s',
      cyclic.source === 'HEURISTIC' && /CYCLE/.test(cyclic.reason) && /NOT produced by a model/.test(cyclic.reason), cyclic.reason);
    stub.plan = { components: [{ id: 'x', name: 'x', purpose: 'x', path: '../../etc/x.js', dependsOn: [], acceptance: [] }] };
    const unsafe = await dec.decomposeSpec({ spec: SPEC });
    check('B2S-11 a model plan with an escaping path is refused → HEURISTIC', unsafe.source === 'HEURISTIC' && /UNSAFE_PATH/.test(unsafe.reason));

    const heuristic = dec.heuristicDecomposeSpec('1. slugify(text) makes slugs\n2. summarize(text) prints a count using wordCount\n3. wordCount(text) counts words');
    check('B2S-12 heuristic: one component per item, identifiers → paths, inferred dependency ordered first',
      heuristic.map((h) => h.id).join(',') === 'slugify,word-count,summarize' && heuristic.find((h) => h.id === 'summarize')!.dependsOn.join(',') === 'word-count'
        && heuristic.every((h) => h.path === `src/${h.id}.js`), JSON.stringify(heuristic.map((h) => [h.id, h.dependsOn])));

    // ── E: no sovereign model → heuristic plan + BLOCKED build, no hosted fallback ────────────
    delete process.env.SOLOMON_LOCAL_CODING_MODEL;
    const before = calls.length;
    const e = open();
    const noModel = await b2s.buildToSpec({ tenantId: tenant, userId: 'op', sessionId: e.sid, spec: SPEC, acceptance: ACCEPTANCE });
    check('B2S-13 no local model → HEURISTIC plan, BLOCKED build, and no model endpoint was ever called',
      noModel.decomposition?.source === 'HEURISTIC' && noModel.status === 'BLOCKED' && /No sovereign local coding model/.test(noModel.reason) && calls.length === before,
      `${noModel.status}: ${noModel.reason}`);

    const audited = getLedgerForTenant(tenant).filter((r: any) => JSON.stringify(r).includes('codegen.build_to_spec')).length;
    check('B2S-14 every build-to-spec run is recorded in the tenant ledger', audited >= 4, `records=${audited}`);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(repo, { recursive: true, force: true });
  }

  console.log(`\ncodegen-build-to-spec ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== CODEGEN BUILD-TO-SPEC: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
