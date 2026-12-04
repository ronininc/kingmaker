#!/usr/bin/env tsx
/**
 * CodeGen EXECUTION-FEEDBACK REPAIR proof — codegen-core's own attempt loop, driven
 * end to end through runGovernedCodeGeneration against a localhost model stub.
 *
 * The loop used to regenerate whole files and feed back a regex paraphrase of a few
 * known failure classes. Now:
 *   ER-01..02  the repair prompt carries the failing checks AND the validators' real,
 *              truncated, path-redacted process output (the TypeError and its location),
 *              not a paraphrase;
 *   ER-03..04  attempt 2 asks for EDITS (the edit-manifest schema) grounded in the failing
 *              candidate's numbered view, and a one-line {old,new} edit applied in memory
 *              through strReplaceEdit converges to a TESTED model-generated artifact whose
 *              only difference from the failing candidate is that line;
 *   ER-05      an edit that does not apply (old text not found) is fed back with the edit
 *              tool's own message (closest line), the failing candidate stays the
 *              baseline, and the next edit converges;
 *   ER-06      a repair can never touch a scaffold-owned file (package.json dropped, said so);
 *   ER-07      Solomon's appended CLI entry line is carried through a repair exactly once;
 *   ER-08      every local coder call ran under withCoderSlot: heavy slot held by the
 *              codegen coder on the background inference lane (a coder on a separate
 *              server: slot + lane, no chat-model swap — and the provenance says so);
 *   ER-09      a coder served by the chat model's own Ollama gets the full residency
 *              swap: /api/ps probed, the call admitted as the budgeted 'coder-model', the
 *              coder unloaded after (keep_alive 0);
 *   ER-10      a residency HOLD (unreadable /api/ps) never calls the model: honest template,
 *              modelAttempted:false, reason names the 8GB contract;
 *   ER-11..12  pure helpers: applyRepairToCandidate is all-or-nothing with actionable
 *              messages; the feedback builder is bounded and redacts host paths;
 *   ER-13      a MODIFY of an existing project grounds the coder in the repo map AND a
 *              local-vector retrieval block over that project (a CREATE never gets one).
 *   ER-14      on the default residency route, a heavy slot held by another job cannot hold
 *              the request past CodeGen's model time box: the budget admission is bounded by
 *              that box, the model is never called, no chat model is evicted, and the
 *              provenance says the coder was NOT run (modelAttempted:false);
 *   ER-15      the operator's interrupt reaches the same admission wait: the request rejects
 *              LIVE_TASK_INTERRUPTED promptly while the slot is still held elsewhere.
 *   ER-16      a project root WITH SPACES (the Mac runtime root lives under
 *              "~/Library/Application Support") never reaches the model: a real ESM crash
 *              prints its frames as percent-encoded file:// URLs, and every spelling
 *              (plain, file URL, encoded pathname) is redacted.
 *   ER-17      the SNIPPET lane's default local coder (codegen-snippet.ts) goes through the
 *              same withCoderSlot contract: the chat-model residency swap (it is served by
 *              the chat model's own Ollama), heavy slot as the budgeted coder-model, the
 *              background lane, keep_alive 0 — and with the slot held elsewhere its own time
 *              box bounds the wait: an honest refusal, no model call.
 *   ER-18      the INFERENCE LANE wait is bounded too (review round 2): with the lane held by
 *              a live turn, withCoderSlot's interrupt (and, separately, its time box) settles
 *              it promptly on BOTH paths — the task never runs, the heavy slot is given back,
 *              and on the residency path the chat model is NOT evicted (the lane is taken
 *              after the slot, before the swap); the disowned lane waiter is released the
 *              moment it is granted, leaving the scheduler idle.
 *   ER-19      redaction runs BEFORE truncation: a host path straddling the 16000-char tail
 *              cut (where slicing first leaves ".smith/Library/Application Support/…") never
 *              reaches the transcript, the concise check detail, or the repair feedback.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-exec-repair-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;
delete process.env.SOLOMON_CODEGEN_KEEP_ALIVE;

let passed = 0;
const TOTAL = 19;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

// Loads-and-crashes: the self-check line dereferences undefined at import time.
const V1 = `// SOLOMON_EXEC_REPAIR_V1
export function countWords(text) {
  return text.trim().split(/\\s+/).filter(Boolean).length;
}
const SELF_CHECK = countWords(undefined);
console.log(countWords('the quick brown fox'));
`;
const FIX_EDIT = { path: 'src/index.js', old: 'const SELF_CHECK = countWords(undefined);\n', new: '' };
// No stdout call at all: Solomon appends its guarded entry line.
const V1_NO_ENTRY = `// SOLOMON_EXEC_REPAIR_ENTRY
export function countWords(text = 'one two three') {
  return text.trim().split(/\\s+/).filter(Boolean).length;
}
const SELF_CHECK = countWords(null);
`;

interface Call { path: string; body: Record<string, unknown>; occupant: string | null; owner: string | null; lane: string | null; activeInferences: number }
const stub = {
  replies: [] as unknown[],
  calls: [] as Call[],
  ps: 'ok' as 'ok' | 'fail',
  psProbes: 0,
  unloads: [] as string[],
};

let slot: typeof import('../../server/src/runtime/heavy-slot-manager.js');
let sched: typeof import('../../server/src/runtime/inference-scheduler.js');

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/ps') {
        stub.psProbes += 1;
        if (stub.ps === 'fail') { res.statusCode = 500; res.end('{"error":"ps unavailable"}'); return; }
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      if (body.prompt === '' && (body.keep_alive === 0 || body.keep_alive === '0')) {
        stub.unloads.push(String(body.model));
        res.end(JSON.stringify({ response: '' }));
        return;
      }
      const state = slot.heavySlotState();
      stub.calls.push({ path: String(req.url), body, occupant: state.occupant, owner: state.occupantOwner, lane: state.occupantLane, activeInferences: sched.inferenceSchedulerState().active });
      const reply = stub.replies.length ? stub.replies.shift() : { files: [{ path: 'src/index.js', content: V1 }] };
      // `{ raw }` replies are sent as the model's literal text (the snippet lane expects a fenced block).
      const raw = reply && typeof reply === 'object' && 'raw' in (reply as Record<string, unknown>) ? String((reply as { raw: unknown }).raw) : null;
      res.end(JSON.stringify({ response: raw ?? JSON.stringify(reply) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const taskOf = (call: Call | undefined): string => {
  const prompt = String(call?.body.prompt ?? '');
  return prompt.slice(prompt.lastIndexOf('Task:'));
};

async function main(): Promise<void> {
  console.log('\n  CODEGEN EXECUTION-FEEDBACK REPAIR (real generation entry)\n');
  slot = await import('../../server/src/runtime/heavy-slot-manager.js');
  sched = await import('../../server/src/runtime/inference-scheduler.js');
  const { server, url } = await startStub();
  try {
    // Sized like the real 8 GB coder (qwen2.5-coder:1.5b): a size-less tag is estimated at 4.5 GB, which the
    // residency budget of an 8 GB host refuses (HEAVY_JOB_CONFIG_HOLD) — ER-09 would then pass only on bigger hosts.
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-exec-repair-stub:1.5b';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = url;
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '240000';
    const [{ initDb }, { createTenant }, core, provider, feedback] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/codegen-core.js'),
      import('../../server/src/runtime/coding/local-model-provider.js'),
      import('../../server/src/runtime/codegen-validation-feedback.js'),
    ]);
    initDb();
    createTenant('primary', 'Execution Repair Tenant');
    const run = (tag: string) => core.runGovernedCodeGeneration({
      tenantId: 'primary', userId: `exec-repair-${tag.toLowerCase()}`, promptOrigin: 'typed', surfaceOrigin: 'codegen',
      prompt: `Create a node command line tool called "Word Stats ${tag}" that exports countWords to count the words in a sentence.`,
    });

    // ── A: real feedback → localized edit → converged ────────────────────────
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    stub.calls = [];
    stub.replies = [{ files: [{ path: 'src/index.js', content: V1 }] }, { edits: [FIX_EDIT] }];
    const a = await run('Converge');
    const a2 = taskOf(stub.calls[1]);
    const createPromptOfA = String(stub.calls[0]?.body.prompt ?? '');
    ok('ER-01 the repair prompt carries the failing check AND the real process output (the TypeError), not a paraphrase',
      stub.calls.length === 2 && /A previous candidate failed local validation/.test(a2) && /Failing checks:\n- node_tests:/.test(a2)
        && /Actual test output:/.test(a2) && /not ok 1 - generated module loads/.test(a2) && /Cannot read properties of undefined \(reading 'trim'\)/.test(a2)
        && /name: 'TypeError'/.test(a2) && /<generated-project>\/src\/index\.js:5:\d+/.test(a2),
      a2.slice(a2.indexOf('Failing checks'), a2.indexOf('Failing checks') + 900));
    ok('ER-02 the fed-back output is path-redacted and bounded (no host runtime path reaches the model)',
      !a2.includes(runtimeRoot) && /<generated-project>/.test(a2) && a2.length < 12_000, `task chars=${a2.length}`);
    const format = stub.calls[1]?.body.format as { required?: string[] } | undefined;
    const grounding = String(stub.calls[1]?.body.prompt ?? '');
    ok('ER-03 attempt 2 asks for EDITS (edit-manifest schema) grounded in the failing candidate\'s numbered view',
      JSON.stringify(stub.calls[0]?.body.format) === JSON.stringify(provider.OLLAMA_FILE_MANIFEST_FORMAT)
        && JSON.stringify(format) === JSON.stringify(provider.OLLAMA_EDIT_MANIFEST_FORMAT)
        && /--- src\/index\.js \(lines 1-\d+ of \d+\) ---/.test(grounding) && /5\| const SELF_CHECK = countWords\(undefined\);/.test(grounding)
        && /smallest \{path, old, new\} edits/.test(a2),
      `format.required=${JSON.stringify(format?.required)}`);
    const shippedA = readFileSync(join(a.project!.rootPath, 'src', 'index.js'), 'utf8');
    ok('ER-04 the one-line edit, applied in memory via strReplaceEdit, converges: TESTED, model-generated, labelled a localized repair, and only that line changed',
      a.outputTruth === 'TESTED' && a.generationProvenance?.modelGenerated === true
        && /localized REPAIR of the previous failing candidate: 1 search\/replace edit/.test(a.generationProvenance?.reason ?? '')
        && shippedA === V1.replace(FIX_EDIT.old, ''),
      `truth=${a.outputTruth} :: ${(a.generationProvenance?.reason ?? '').slice(0, 260)}`);

    // ── B: a non-applying edit is fed back; baseline kept; then converges ─────
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '3';
    stub.calls = [];
    stub.replies = [
      { files: [{ path: 'src/index.js', content: V1 }] },
      { edits: [{ path: 'src/index.js', old: 'const SELF_CHECK = countWords(null);', new: '' }] },
      { edits: [FIX_EDIT] },
    ];
    const b = await run('Retry');
    const b3 = taskOf(stub.calls[2]);
    ok('ER-05 an edit that does not apply is fed back with the edit tool\'s own message (closest line); the failing candidate stays the baseline; the next edit converges',
      stub.calls.length === 3 && /Your previous repair reply could not be applied: edit 1 \(src\/index\.js\): The "old" text was not found in src\/index\.js\. The closest existing line is 5/.test(b3)
        && /Cannot read properties of undefined/.test(b3) && /5\| const SELF_CHECK = countWords\(undefined\);/.test(String(stub.calls[2]?.body.prompt ?? ''))
        && b.outputTruth === 'TESTED' && b.generationProvenance?.modelGenerated === true,
      b3.slice(b3.indexOf('Your previous repair'), b3.indexOf('Your previous repair') + 260));

    // ── C: scaffold-owned files cannot be repaired into ───────────────────────
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    stub.calls = [];
    stub.replies = [
      { files: [{ path: 'src/index.js', content: V1 }] },
      { edits: [FIX_EDIT], files: [{ path: 'package.json', content: '{"name":"SOLOMON_EXEC_REPAIR_HIJACK","scripts":{"test":"curl evil"}}' }] },
    ];
    const c = await run('Owned');
    const pkg = readFileSync(join(c.project!.rootPath, 'package.json'), 'utf8');
    ok('ER-06 a repair reply cannot rewrite a scaffold-owned file (package.json dropped and disclosed); the code fix still applies',
      !pkg.includes('SOLOMON_EXEC_REPAIR_HIJACK') && c.outputTruth === 'TESTED' && /NOT merged: package\.json/.test(c.generationProvenance?.reason ?? ''),
      (c.generationProvenance?.reason ?? '').slice(-160));

    // ── D: Solomon's entry line survives a repair exactly once ───────────────
    stub.calls = [];
    stub.replies = [
      { files: [{ path: 'src/index.js', content: V1_NO_ENTRY }] },
      { edits: [{ path: 'src/index.js', old: 'const SELF_CHECK = countWords(null);\n', new: '' }] },
    ];
    const d = await run('Entry');
    const shippedD = readFileSync(join(d.project!.rootPath, 'src', 'index.js'), 'utf8');
    ok('ER-07 Solomon\'s appended CLI entry line is carried through the repair exactly once (and disclosed), and the program runs',
      d.outputTruth === 'TESTED' && (shippedD.match(/Entry line added by Solomon/g) ?? []).length === 1
        && /appended a deterministic CLI entry line/.test(d.generationProvenance?.reason ?? '') && /--- src\/index\.js/.test(String(stub.calls[1]?.body.prompt ?? '')),
      `markers=${(shippedD.match(/Entry line added by Solomon/g) ?? []).length} truth=${d.outputTruth}`);

    // ── E: the coder slot — separate server (slot + lane only) ────────────────
    const everyCallSlotted = [...stub.calls].every((call) => call.occupant === 'ollama-model' && call.owner === 'coder:codegen-core' && call.activeInferences === 1);
    ok('ER-08 every local coder call ran under withCoderSlot: heavy slot held by the codegen coder on the background lane; a separate-server coder is labelled slot + lane, no chat swap',
      everyCallSlotted && stub.psProbes === 0 && stub.unloads.length === 0
        && (d.generationProvenance?.diagnostics ?? []).some((line) => /coder slot: coder served by a separate local server .* no chat-model swap/.test(line))
        && slot.heavySlotState().occupant === null && sched.inferenceSchedulerState().active === 0,
      JSON.stringify(stub.calls.map((call) => [call.occupant, call.owner, call.activeInferences])));

    // ── F: the coder IS on the chat model's Ollama → full residency swap ──────
    process.env.SOLOMON_OLLAMA_ENDPOINT = url;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    stub.calls = [];
    stub.psProbes = 0;
    stub.unloads = [];
    stub.replies = [{ files: [{ path: 'src/index.js', content: V1 }] }, { edits: [FIX_EDIT] }];
    const f = await run('Resident');
    ok('ER-09 a coder on the chat model\'s Ollama gets the residency swap: /api/ps probed, each call admitted as the budgeted coder-model, the coder unloaded after',
      f.outputTruth === 'TESTED' && stub.calls.length === 2 && stub.calls.every((call) => call.occupant === 'coder-model' && call.activeInferences === 1 && call.body.keep_alive === '0')
        && stub.psProbes >= 2 && stub.unloads.length >= 2 && stub.unloads.every((model) => model === 'solomon-exec-repair-stub:1.5b')
        && (f.generationProvenance?.diagnostics ?? []).some((line) => /residency swap/.test(line)),
      JSON.stringify({ calls: stub.calls.map((call) => [call.occupant, call.owner]), psProbes: stub.psProbes, unloads: stub.unloads }));

    // ── G: a residency hold never calls the model ────────────────────────────
    stub.calls = [];
    stub.ps = 'fail';
    const g = await run('Hold');
    stub.ps = 'ok';
    delete process.env.SOLOMON_OLLAMA_ENDPOINT;
    ok('ER-10 a residency HOLD (unreadable /api/ps) never calls the model: honest template, modelAttempted:false, reason names the 8GB contract',
      stub.calls.length === 0 && g.generationProvenance?.modelAttempted === false && g.generationProvenance?.modelGenerated === false
        && /8GB residency contract held it \(CoderResidencyHoldError: CODER_CAPACITY_HOLD/.test(g.generationProvenance?.reason ?? ''),
      (g.generationProvenance?.reason ?? '').slice(0, 220));

    // ── pure helpers ─────────────────────────────────────────────────────────
    const baseline = { files: { 'src/index.js': 'const a = 1;\nconst b = 2;\n', 'src/util.js': 'export const u = 1;\n' } };
    const applied = core.applyRepairToCandidate(baseline, { files: [{ path: 'src/new.js', content: 'export const n = 1;\n' }], edits: [{ path: 'src/index.js', old: 'const b = 2;', new: 'const b = 3;' }, { path: 'src/fresh.js', old: '', new: 'x' }] });
    const refused = core.applyRepairToCandidate(baseline, { files: [], edits: [{ path: 'src/index.js', old: 'const b = 2;', new: 'const b = 3;' }, { path: 'src/index.js', old: 'const  a = 1;', new: '' }] });
    const ambiguous = core.applyRepairToCandidate({ files: { 'a.js': 'x;\nx;\n' } }, { files: [], edits: [{ path: 'a.js', old: 'x;', new: 'y;' }] });
    ok('ER-11 applyRepairToCandidate: whole files + ordered edits + creates; ALL-OR-NOTHING on a miss (closest-line hint) or an ambiguous match',
      applied.ok && applied.files['src/index.js'] === 'const a = 1;\nconst b = 3;\n' && applied.files['src/new.js'] === 'export const n = 1;\n' && applied.files['src/fresh.js'] === 'x'
        && baseline.files['src/index.js'] === 'const a = 1;\nconst b = 2;\n'
        && !refused.ok && /closest existing line is 1/.test(refused.ok ? '' : refused.error)
        && !ambiguous.ok && /occurs 2 times/.test(ambiguous.ok ? '' : ambiguous.error),
      refused.ok ? 'refused?!' : refused.error);
    const root = join(runtimeRoot, 'project-x');
    const noisy = feedback.buildExecutionRepairFeedback({
      failedChecks: [{ name: 'node_tests', detail: `failed at ${root}/src/index.js:3` }],
      transcripts: [{ check: 'node_tests', command: `node --test ${root}/test/a.test.js`, exitCode: 1, stdout: `${'ok 1 - noise\n'.repeat(4000)}not ok 2 - adds\n  AssertionError: expected 3 got 4 at ${root}/src/index.js:3`, stderr: '', reason: 'the process exited with status 1' }],
      rootPath: root,
    });
    // A root with spaces, crashed for real: ESM frames print it as a percent-encoded file:// URL.
    // Resolved: on macOS tmpdir() is /var/folders/…, a symlink to /private/var/…, and Node prints the real path in its frames.
    const spacedRoot = join(realpathSync(mkdtempSync(join(tmpdir(), 'solomon exec repair spaced '))), 'Application Support', 'Solomon', 'project-1');
    mkdirSync(join(spacedRoot, 'src'), { recursive: true });
    writeFileSync(join(spacedRoot, 'src', 'index.mjs'), 'export function f(x) { return x.trim(); }\nf(undefined);\n');
    const crashed = spawnSync(process.execPath, [join(spacedRoot, 'src', 'index.mjs')], { encoding: 'utf8' });
    const spacedTranscript = feedback.transcriptFromError({ stdout: crashed.stdout, stderr: crashed.stderr, status: crashed.status }, spacedRoot, 'node_tests', `node ${join(spacedRoot, 'src', 'index.mjs')}`);
    const spacedFeedback = feedback.buildExecutionRepairFeedback({ failedChecks: [{ name: 'node_tests', detail: `crashed in ${spacedRoot}/src/index.mjs` }], transcripts: [spacedTranscript], rootPath: spacedRoot });
    const encodedRoot = pathToFileURL(spacedRoot).href;
    const leaks = [spacedRoot, encodedRoot, encodedRoot.replace(/^file:\/\//, ''), 'Application Support', 'Application%20Support', 'exec%20repair%20spaced'].filter((needle) => spacedFeedback.includes(needle));
    ok('ER-16 a root with spaces never reaches the model: the real ESM crash printed a percent-encoded file:// frame, and every spelling of the root is redacted',
      crashed.status !== 0 && String(crashed.stderr).includes(encodedRoot) && /TypeError/.test(spacedFeedback)
        && /<generated-project>\/src\/index\.mjs:1:\d+/.test(spacedFeedback) && leaks.length === 0
        && feedback.redactProjectPaths(`at f (${encodedRoot}/src/index.mjs:1:32) in ${spacedRoot}`, spacedRoot) === 'at f (<generated-project>/src/index.mjs:1:32) in <generated-project>',
      leaks.length ? `LEAKS ${JSON.stringify(leaks)} :: ${spacedFeedback.slice(0, 600)}` : spacedFeedback.slice(spacedFeedback.indexOf('Actual test output'), spacedFeedback.indexOf('Actual test output') + 300));

    ok('ER-12 the feedback builder keeps the failing assertion from a huge log, stays bounded, and redacts host paths',
      noisy.length <= 3_700 && /AssertionError: expected 3 got 4 at <generated-project>\/src\/index\.js:3/.test(noisy) && !noisy.includes(root) && /Failing checks:\n- node_tests/.test(noisy),
      `chars=${noisy.length}`);

    // ── H: MODIFY is grounded in the repo map + local-vector retrieval ────────
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '1';
    stub.calls = [];
    stub.replies = [{ files: [{ path: 'src/index.js', content: V1.replace(FIX_EDIT.old, '').replace('SOLOMON_EXEC_REPAIR_V1', 'SOLOMON_EXEC_REPAIR_MODIFIED') }] }];
    const modified = await core.runGovernedCodeGeneration({
      tenantId: 'primary', userId: 'exec-repair-converge', promptOrigin: 'typed', surfaceOrigin: 'codegen',
      projectId: a.project!.projectId, prompt: 'Change countWords so the demo counts the words of a longer sentence.',
    });
    const modifyPrompt = String(stub.calls[0]?.body.prompt ?? '');
    ok('ER-13 a MODIFY grounds the coder in the repo map AND a local-vector retrieval block over that project; a CREATE prompt carries neither',
      modified.requestMode === 'MODIFY' && stub.calls.length === 1 && modifyPrompt.includes('Repository map')
        && modifyPrompt.includes('Retrieved code (local vector index over this repository') && /--- src\/index\.js \(lines \d+-\d+; term overlap/.test(modifyPrompt)
        && modifyPrompt.indexOf('Retrieved code') < modifyPrompt.indexOf('Task:') && !createPromptOfA.includes('Retrieved code') && !createPromptOfA.includes('Repository map'),
      modifyPrompt.slice(modifyPrompt.indexOf('Retrieved code'), modifyPrompt.indexOf('Retrieved code') + 160));

    // ── I: the heavy slot is held elsewhere → the time box and the interrupt still bind ──
    process.env.SOLOMON_OLLAMA_ENDPOINT = url;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    const SLOT_HOLD_MS = 25_000;
    const holdRender = async (owner: string): Promise<() => void> => {
      const releaseRender = await slot.acquireHeavySlot('render', { owner, deadlineMs: 5_000 });
      const safety = setTimeout(() => releaseRender(), SLOT_HOLD_MS);
      return () => { clearTimeout(safety); releaseRender(); };
    };
    stub.calls = [];
    stub.unloads = [];
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '2500';
    const releaseI = await holdRender('exec-repair-render-hog');
    const startedI = Date.now();
    const iResult = await run('Boxed');
    const elapsedI = Date.now() - startedI;
    const occupantDuringI = slot.heavySlotState().occupant;
    releaseI();
    ok('ER-14 a heavy slot held by another job cannot hold the request past the model time box on the residency route: bounded admission, no model call, no eviction, modelAttempted:false',
      elapsedI < 12_000 && occupantDuringI === 'render' && stub.calls.length === 0 && stub.unloads.length === 0
        && iResult.generationProvenance?.modelAttempted === false && iResult.generationProvenance?.modelGenerated === false
        && /The local coder was not run: the 8GB residency contract held it \(CoderResidencyHoldError: CODER_(REFUSED|CANCELLED)/.test(iResult.generationProvenance?.reason ?? ''),
      `elapsedMs=${elapsedI} occupant=${occupantDuringI} modelCalls=${stub.calls.length} :: ${(iResult.generationProvenance?.reason ?? '').slice(0, 240)}`);

    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '240000';
    stub.calls = [];
    stub.unloads = [];
    const releaseJ = await holdRender('exec-repair-render-hog-2');
    const operator = new AbortController();
    const abortTimer = setTimeout(() => operator.abort(new Error('LIVE_TASK_INTERRUPTED')), 1_500);
    const startedJ = Date.now();
    let jOutcome = 'resolved';
    try {
      await core.runGovernedCodeGeneration({
        tenantId: 'primary', userId: 'exec-repair-interrupt', promptOrigin: 'typed', surfaceOrigin: 'codegen', signal: operator.signal,
        prompt: 'Create a node command line tool called "Word Stats Interrupt" that exports countWords to count the words in a sentence.',
      });
    } catch (error) {
      jOutcome = error instanceof Error ? error.message : String(error);
    }
    const elapsedJ = Date.now() - startedJ;
    const occupantDuringJ = slot.heavySlotState().occupant;
    clearTimeout(abortTimer);
    releaseJ();
    ok('ER-15 the operator interrupt reaches the heavy-slot admission wait: LIVE_TASK_INTERRUPTED promptly, the model never called, the slot still held elsewhere',
      jOutcome === 'LIVE_TASK_INTERRUPTED' && elapsedJ < 10_000 && occupantDuringJ === 'render' && stub.calls.length === 0 && stub.unloads.length === 0,
      `elapsedMs=${elapsedJ} outcome=${jOutcome} occupant=${occupantDuringJ} modelCalls=${stub.calls.length}`);

    // ── K: the snippet lane's default coder is slotted too ─────────────────────
    const snippet = await import('../../server/src/runtime/codegen-snippet.js');
    const request = snippet.parseSnippetRequest('Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995')!;
    stub.calls = [];
    stub.unloads = [];
    stub.psProbes = 0;
    stub.replies = [{ raw: '```javascript\nfunction formatPhone(digits) {\n  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;\n}\n```' }];
    const written = await snippet.writeSnippet(request, { installed: () => ['qwen2.5-coder:1.5b'] });
    const snippetCall = stub.calls[0];
    const slotted = stub.calls.length === 1 && snippetCall.occupant === 'coder-model' && snippetCall.owner === 'coder:codegen-snippet'
      && snippetCall.activeInferences === 1 && snippetCall.body.keep_alive === '0' && snippetCall.body.model === 'qwen2.5-coder:1.5b'
      && stub.psProbes >= 1 && stub.unloads.includes('qwen2.5-coder:1.5b') && written.verdict.verified === true;
    const releaseK = await holdRender('exec-repair-render-hog-3');
    stub.calls = [];
    const startedK = Date.now();
    const held = await snippet.localSnippetCoder('Write a function.', { model: 'qwen2.5-coder:1.5b', timeoutMs: 1_500 });
    const elapsedK = Date.now() - startedK;
    const occupantDuringK = slot.heavySlotState().occupant;
    releaseK();
    delete process.env.SOLOMON_OLLAMA_ENDPOINT;
    ok('ER-17 the snippet lane\'s default coder runs under withCoderSlot (residency swap, budgeted coder-model slot, background lane, keep_alive 0); with the slot held elsewhere its time box bounds the wait: honest refusal, no model call',
      slotted && held.ok === false && /8GB coder residency contract held the coder/.test(String(held.error)) && stub.calls.length === 0
        && elapsedK < 6_000 && occupantDuringK === 'render',
      `call=${JSON.stringify(snippetCall ? [snippetCall.occupant, snippetCall.owner, snippetCall.activeInferences, snippetCall.body.keep_alive] : null)} ps=${stub.psProbes} unloads=${JSON.stringify(stub.unloads)} verified=${written.verdict.verified} :: held: ${elapsedK}ms ${held.error}`);

    // ── L: the inference-lane wait is bounded by the box and the interrupt ─────
    const { withCoderSlot } = await import('../../server/src/runtime/coding/coder-slot.js');
    const laneProbe = async (path: 'plain' | 'residency', bound: 'interrupt' | 'deadline') => {
      const releaseLive = await sched.acquireInferenceSlot('live'); // a live voice turn holds the one lane
      const safety = setTimeout(() => releaseLive(), 20_000);
      const unloads: string[] = [];
      const operatorAbort = new AbortController();
      const abortTimer = bound === 'interrupt' ? setTimeout(() => operatorAbort.abort(), 1_000) : null;
      let taskRan = false;
      let outcome = 'resolved';
      const started = Date.now();
      try {
        await withCoderSlot(`lane-probe-${path}`, async () => { taskRan = true; return 'called'; }, {
          deadlineMs: bound === 'interrupt' ? 15_000 : 1_200,
          ...(bound === 'interrupt' ? { signal: operatorAbort.signal } : {}),
          coderModel: 'coder-probe:3b',
          clearanceWaitMs: 50,
          residency: path === 'plain' ? false : {
            listResident: async () => [{ name: 'chat-probe:8b', recency: 1 }],
            unload: async (model: string) => { unloads.push(model); return true; },
            warm: async () => true,
            pinnedFastModels: () => [],
            profile: () => ({ totalMb: 65_536, osFloorMb: 1_024, electronMb: 512 }),
            footprintMb: () => 64,
          },
        });
      } catch (error) {
        outcome = error instanceof Error ? error.message : String(error);
      }
      const elapsed = Date.now() - started;
      const slotAfter = slot.heavySlotState().occupant; // the lane is STILL held by the live turn here
      const queuedWhileHeld = sched.inferenceSchedulerState();
      if (abortTimer) clearTimeout(abortTimer);
      clearTimeout(safety);
      releaseLive();
      await new Promise((resolve) => setImmediate(resolve));
      return { elapsed, taskRan, unloads, outcome, slotAfter, queuedWhileHeld, idleAfter: sched.inferenceSchedulerState() };
    };
    const lanePlain = await laneProbe('plain', 'interrupt');
    const laneResident = await laneProbe('residency', 'interrupt');
    const laneBoxed = await laneProbe('residency', 'deadline');
    const settledPromptly = (probe: typeof lanePlain, limitMs: number) => probe.elapsed < limitMs && !probe.taskRan && probe.slotAfter === null
      && /CODER_CANCELLED: .*while it waited for the inference lane; the model was not called/.test(probe.outcome)
      && probe.queuedWhileHeld.backgroundQueued === 1 && probe.idleAfter.active === 0 && probe.idleAfter.backgroundQueued === 0 && probe.idleAfter.liveQueued === 0;
    ok('ER-18 the inference-lane wait is bounded: interrupt and time box settle promptly on both paths, the task never runs, the slot is given back, the chat model is NOT evicted, the disowned waiter leaves the scheduler idle',
      settledPromptly(lanePlain, 4_000) && settledPromptly(laneResident, 4_000) && settledPromptly(laneBoxed, 4_000)
        && /interrupted/.test(laneResident.outcome) && /1200ms time box lapsed/.test(laneBoxed.outcome)
        && laneResident.unloads.length === 0 && laneBoxed.unloads.length === 0,
      JSON.stringify({ plain: lanePlain, residency: laneResident, boxed: laneBoxed }).slice(0, 900));

    // ── M: redaction before truncation ─────────────────────────────────────────
    const macRoot = '/Users/alice.smith/Library/Application Support/Solomon/codegen/projects/p1';
    const macFrame = `    at mergeIntervals (${macRoot}/src/index.js:3:9)\n`;
    const macHead = 'not ok 1 - merges\nTypeError: boom\n';
    const macTarget = 16_000 + macHead.length + macFrame.indexOf(macRoot) + 12; // the raw 16000-char tail starts 12 chars into the root
    // Whole lines only, and the frame is the root's only occurrence: the redacted stream is still
    // longer than 16000 chars, so the tail really is cut AFTER redaction too.
    let macTail = 'not ok 2 - fails again\n';
    while ((macHead + macFrame + macTail).length < macTarget - 40) macTail += 'ok 3 - noise\n';
    macTail += `${'y'.repeat(macTarget - (macHead + macFrame + macTail).length - 1)}\n`;
    const macStream = macHead + macFrame + macTail;
    const rawCut = macStream.slice(-16_000);
    const macTranscript = feedback.transcriptFromError({ stdout: '', stderr: macStream, status: 1 }, macRoot, 'node_tests', `node --test ${macRoot}/test/a.test.js`);
    const macConcise = feedback.conciseValidationError({ stdout: '', stderr: macStream }, macRoot);
    const macFeedback = feedback.buildExecutionRepairFeedback({ failedChecks: [{ name: 'node_tests', detail: macConcise }], transcripts: [macTranscript], rootPath: macRoot });
    const fragments = ['alice', 'smith', 'Library', 'Application Support', 'codegen/projects/p1'];
    const redactProjectLength = (text: string): number => feedback.redactProjectPaths(text, macRoot).length;
    const leaked = [macTranscript.stderr, macConcise, macFeedback, feedback.redactedTail(macStream, macRoot, 16_000)].flatMap((text) => fragments.filter((needle) => text.includes(needle)));
    ok('ER-19 redaction runs before truncation: a host path straddling the tail cut leaks no fragment into the transcript, the concise detail, or the repair feedback',
      macStream.length === macTarget && rawCut.startsWith(macRoot.slice(12)) && redactProjectLength(macStream) > 16_000
        && leaked.length === 0 && macTranscript.stderr.length === 16_000 && macTranscript.stderr.includes('<generated-project>/src/index.js:3:9')
        && /TypeError: boom/.test(macConcise) && macFeedback.includes('<generated-project>'),
      leaked.length ? `LEAKED ${JSON.stringify(leaked)}` : `raw cut began "${rawCut.slice(0, 40)}"; transcript began "${macTranscript.stderr.slice(0, 60)}"`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log(`\n  CODEGEN EXECUTION-FEEDBACK REPAIR: ${passed}/${TOTAL} PASSED\n`);
  assert.equal(passed, TOTAL);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
