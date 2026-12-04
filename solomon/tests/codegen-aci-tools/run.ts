#!/usr/bin/env tsx
/**
 * CodeGen ACI TOOLS proof — viewFile / searchRepo / strReplaceEdit /
 * applyEditsToSession, plus the manifest `edits:[{path,old,new}]` variant and the
 * local provider's edit mode (stubbed fetch — no model, no hardware).
 *
 * Gate-sensitive facts: an ambiguous or missing `old` is REFUSED with a message a
 * small model can act on (line numbers / closest line); a batch with one bad edit
 * writes NOTHING; every path is confined to the working copy (.git and traversal
 * refused); the manifest change is backward compatible (files-only manifests parse
 * exactly as before); the session apply is tenant-scoped and audited, and the
 * original attached repo is never touched.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-aci-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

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

const CALC = [
  'export function add(a, b) {',
  '  return a - b;',
  '}',
  '',
  'export function sub(a, b) {',
  '  return a - b;',
  '}',
  '',
].join('\n');

async function main(): Promise<void> {
  console.log('\n=== CODEGEN ACI TOOLS ===');
  const [{ initDb }, { createTenant }, { getLedgerForTenant }, aci, manifest, provider, { attachLocalRepository }, { openRepoEditSession }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/ledger.js'),
    import('../../server/src/runtime/coding/aci-tools.js'),
    import('../../server/src/runtime/codegen-file-manifest.js'),
    import('../../server/src/runtime/coding/local-model-provider.js'),
    import('../../server/src/runtime/repo-attach-runtime.js'),
    import('../../server/src/runtime/repo-edit-runtime.js'),
  ]);
  initDb();

  // ── pure tools on a scratch tree ─────────────────────────────────────────────
  const tree = mkdtempSync(join(tmpdir(), 'solomon-aci-tree-'));
  mkdirSync(join(tree, 'src'), { recursive: true });
  mkdirSync(join(tree, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(tree, 'src', 'calc.js'), CALC);
  writeFileSync(join(tree, 'src', 'long.js'), Array.from({ length: 250 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n'));
  writeFileSync(join(tree, 'node_modules', 'dep', 'index.js'), 'export function add() {}\n');

  const view = aci.viewFile({ root: tree, path: 'src/long.js', startLine: 100, window: 5 });
  check('ACI-01 viewFile returns a numbered window with honest more-above/below flags',
    view.ok && view.startLine === 100 && view.endLine === 104 && view.totalLines === 250 && view.text.split('\n')[0] === '100| const line100 = 100;' && view.moreAbove && view.moreBelow,
    JSON.stringify(view).slice(0, 200));
  const escape = aci.viewFile({ root: tree, path: '../../etc/hosts' });
  check('ACI-02 viewFile refuses a path outside the root', !escape.ok && escape.error === 'PATH_ESCAPE');

  const search = aci.searchRepo({ root: tree, query: 'export function add' });
  check('ACI-03 searchRepo returns path:line hits and skips node_modules',
    search.ok && search.hits.length === 1 && search.hits[0].path === 'src/calc.js' && search.hits[0].line === 1, JSON.stringify(search));
  const regex = aci.searchRepo({ root: tree, query: 'return a [-+] b', regex: true });
  const badRegex = aci.searchRepo({ root: tree, query: '(unclosed', regex: true });
  check('ACI-04 searchRepo regex mode finds both lines; an invalid regex is an error, not a throw',
    regex.ok && regex.hits.map((h) => h.line).join(',') === '2,6' && !badRegex.ok && badRegex.error === 'BAD_REGEX');

  const unique = aci.strReplaceEdit(CALC, 'export function add(a, b) {\n  return a - b;', 'export function add(a, b) {\n  return a + b;', 'src/calc.js');
  check('ACI-05 strReplaceEdit applies a unique match and reports its line',
    unique.ok && unique.line === 1 && unique.content.includes('return a + b;') && unique.content.split('return a - b;').length === 2);
  const ambiguous = aci.strReplaceEdit(CALC, '  return a - b;', '  return a + b;', 'src/calc.js');
  check('ACI-06 an ambiguous old text is refused and every occurrence line is named',
    !ambiguous.ok && ambiguous.error === 'MULTIPLE_MATCHES' && ambiguous.occurrences === 2 && /lines 2, 6/.test(ambiguous.message), ambiguous.ok ? '' : ambiguous.message);
  const missing = aci.strReplaceEdit(CALC, 'export function add(a, b) {\n  return a * b;', 'x', 'src/calc.js');
  check('ACI-07 a miss names the closest line to where the copy DIVERGED',
    !missing.ok && missing.error === 'NO_MATCH' && /closest existing line is 2/.test(missing.message) && !/indentation/.test(missing.message), missing.ok ? '' : missing.message);
  const indent = aci.strReplaceEdit(CALC, 'export function sub(a, b) {\n    return a - b;', 'x', 'src/calc.js');
  check('ACI-08 an indentation-only mismatch is diagnosed as whitespace',
    !indent.ok && indent.error === 'NO_MATCH' && /differs only in indentation/.test(indent.message), indent.ok ? '' : indent.message);
  const noChange = aci.strReplaceEdit(CALC, 'export function sub(a, b) {', 'export function sub(a, b) {', 'src/calc.js');
  check('ACI-08b a no-op edit is refused rather than reported as a change', !noChange.ok && noChange.error === 'NO_CHANGE');

  // ── manifest edits variant (backward compatible) ─────────────────────────────
  const legacy = manifest.parseModelFileManifest(JSON.stringify({ files: [{ path: 'a.js', content: 'x' }] }));
  const editsOnly = manifest.parseModelFileManifest(JSON.stringify({ edits: [{ path: 'src/calc.js', old: 'a - b', new: 'a + b' }] }));
  const mixed = manifest.parseModelFileManifest(JSON.stringify({ files: [{ path: 'src/new.js', content: 'y' }], edits: [{ path: 'src/calc.js', old: 'a', new: 'b' }] }));
  check('ACI-09 files-only manifests parse exactly as before (edits: [])', legacy.ok && legacy.files.length === 1 && legacy.edits.length === 0);
  check('ACI-10 edits-only and mixed manifests parse', editsOnly.ok && editsOnly.files.length === 0 && editsOnly.edits[0].new === 'a + b' && mixed.ok && mixed.files.length === 1 && mixed.edits.length === 1);
  const unsafeEdit = manifest.parseModelFileManifest(JSON.stringify({ edits: [{ path: '../x.js', old: 'a', new: 'b' }] }));
  const conflict = manifest.parseModelFileManifest(JSON.stringify({ files: [{ path: 'a.js', content: 'x' }], edits: [{ path: 'a.js', old: 'x', new: 'y' }] }));
  const badShape = manifest.parseModelFileManifest(JSON.stringify({ edits: [{ path: 'a.js', old: 1, new: 'y' }] }));
  const emptyBoth = manifest.parseModelFileManifest(JSON.stringify({ files: [], edits: [] }));
  check('ACI-11 unsafe / conflicting / mistyped / empty edit manifests fail closed',
    !unsafeEdit.ok && /UNSAFE_PATH/.test(unsafeEdit.error) && !conflict.ok && /CONFLICTS_WITH_FILE/.test(conflict.error)
      && !badShape.ok && /EDIT_NOT_STRING/.test(badShape.error) && !emptyBoth.ok && emptyBoth.error === 'MANIFEST_EMPTY');

  // ── provider edit mode (stubbed fetch) ───────────────────────────────────────
  const realFetch = globalThis.fetch;
  let body: any = null;
  globalThis.fetch = (async (_url: unknown, init: any) => {
    body = JSON.parse(String(init?.body ?? '{}'));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ edits: [{ path: 'src/calc.js', old: 'return a - b;\n}\n\nexport function sub', new: 'return a + b;\n}\n\nexport function sub' }] }) }) } as unknown as Response;
  }) as typeof fetch;
  try {
    const result = await provider.localModelCodingProvider.generateAsync!(
      { kind: 'GENERATE', intent: 'make add() add', outputMode: 'edits' },
      { repoRoot: tree, env: { SOLOMON_LOCAL_CODING_MODEL: 'stub', SOLOMON_LOCAL_CODING_MODEL_URL: 'http://localhost:11434' } as NodeJS.ProcessEnv },
    );
    check('ACI-12 edit mode sends the edit schema and returns edits (no files required)',
      body?.format?.required?.[0] === 'edits' && /exactly once/.test(String(body?.prompt)) && result.ok && result.edits?.length === 1 && result.changes.length === 0,
      JSON.stringify({ ok: result.ok, reason: result.reason }));
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ response: JSON.stringify({ edits: [{ path: 'a.js', old: 'x', new: 'y' }] }) }) }) as unknown as Response) as typeof fetch;
    const filesMode = await provider.localModelCodingProvider.generateAsync!(
      { kind: 'GENERATE', intent: 'x', outputPath: 'src/index.js' },
      { repoRoot: tree, env: { SOLOMON_LOCAL_CODING_MODEL: 'stub', SOLOMON_LOCAL_CODING_MODEL_URL: 'http://localhost:11434' } as NodeJS.ProcessEnv },
    );
    check('ACI-13 a whole-file caller given an edits-only reply fails closed (never an empty success)', !filesMode.ok && /MANIFEST_NO_FILES/.test(filesMode.reason));
  } finally {
    globalThis.fetch = realFetch;
  }

  // ── applyEditsToSession on a real edit session ───────────────────────────────
  const t1 = `aci-a-${Date.now()}`;
  const t2 = `aci-b-${Date.now()}`;
  createTenant(t1, 'ACI A', 'standard');
  createTenant(t2, 'ACI B', 'standard');
  const repo = mkdtempSync(join(tmpdir(), 'solomon-aci-repo-'));
  git(repo, ['init', '-q']);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'calc.js'), CALC);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  try {
    const attached = attachLocalRepository({ tenantId: t1, userId: 'op', localPath: repo });
    assert.ok(attached.ok);
    const opened = openRepoEditSession({ tenantId: t1, userId: 'op', repoId: attached.ok ? attached.repo.id : '' });
    assert.ok(opened.ok);
    const sid = opened.ok ? opened.session.id : '';
    const copy = opened.ok ? opened.session.copyPath : '';

    const atomic = aci.applyEditsToSession({ tenantId: t1, sessionId: sid, edits: [
      { path: 'src/calc.js', old: 'export function add(a, b) {\n  return a - b;', new: 'export function add(a, b) {\n  return a + b;' },
      { path: 'src/calc.js', old: '  return a - b;', new: '  return 0;' }, // unique only AFTER edit 1 applied: edits compose in order
      { path: 'src/nope.js', old: 'x', new: 'y' },
    ] });
    check('ACI-14 one failing edit rejects the WHOLE batch and nothing is written',
      !atomic.ok && atomic.reason === 'edit_failed' && atomic.failures.length === 1 && atomic.failures[0].error === 'NOT_FOUND'
        && readFileSync(join(copy, 'src', 'calc.js'), 'utf8') === CALC,
      atomic.ok ? '' : atomic.message);

    const good = aci.applyEditsToSession({ tenantId: t1, userId: 'op', sessionId: sid, edits: [
      { path: 'src/calc.js', old: 'export function add(a, b) {\n  return a - b;', new: 'export function add(a, b) {\n  return a + b;' },
      { path: 'src/util.js', old: '', new: 'export const one = 1;\n' },
    ] });
    check('ACI-15 sequential edits + a file creation land on the working copy',
      good.ok && good.created.includes('src/util.js') && readFileSync(join(copy, 'src', 'calc.js'), 'utf8').includes('return a + b;') && existsSync(join(copy, 'src', 'util.js')),
      good.ok ? '' : good.message);
    check('ACI-16 the original attached repo is untouched', readFileSync(join(repo, 'src', 'calc.js'), 'utf8') === CALC);
    const dotgit = aci.applyEditsToSession({ tenantId: t1, sessionId: sid, edits: [{ path: '.git/hooks/pre-commit', old: '', new: 'x' }] });
    const trav = aci.applyEditsToSession({ tenantId: t1, sessionId: sid, edits: [{ path: '../evil.js', old: '', new: 'x' }] });
    check('ACI-17 .git and traversal edits are refused', !dotgit.ok && dotgit.reason === 'protected_path' && !trav.ok && trav.reason === 'path_escape');
    const cross = aci.applyEditsToSession({ tenantId: t2, sessionId: sid, edits: [{ path: 'src/calc.js', old: 'a', new: 'b' }] });
    check('ACI-18 a different tenant cannot apply edits to this session', !cross.ok && cross.reason === 'session_not_found');
    const audited = getLedgerForTenant(t1).some((r: any) => JSON.stringify(r.requestPayload ?? r.request_payload ?? r).includes('repo.edit.aci_apply'));
    check('ACI-19 the applied batch is recorded in the tenant ledger', audited);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(tree, { recursive: true, force: true });
  }

  console.log(`\ncodegen aci tools ${passed}/20`);
  if (passed !== 20) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== CODEGEN ACI TOOLS: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
