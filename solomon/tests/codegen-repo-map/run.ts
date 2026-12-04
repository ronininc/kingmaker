#!/usr/bin/env tsx
/**
 * CodeGen REPO MAP proof — the grounded, token-budgeted context a small local
 * coder can actually use. Hermetic: a scratch tree + a stubbed fetch (no model).
 *
 * Gate-sensitive facts:
 *   RM-01..03  the walk is bounded: .git / node_modules / dist are skipped, an
 *              oversized file is skipped (and counted), symlinks are not followed;
 *   RM-04..06  regex symbols are extracted for TS/JS, Python and Go;
 *   RM-07      files are ranked by term overlap with the intent (the file that
 *              DEFINES the concept outranks one that merely mentions it);
 *   RM-08..09  rendering respects the token budget and says what it omitted;
 *   RM-10..11  the local provider injects the map into the prompt it sends (the
 *              stubbed fetch sees it next to the task) only when a root is given.
 *
 * LOCAL-VECTOR RETRIEVAL grounding (coding/repo-retrieval.ts) beside the regex map:
 *   RM-12      the working tree is indexed into the TENANT's local vector index (one
 *              audited vector.index ledger record per file) and the chunk relevant to
 *              the task + failure is retrieved and rendered with its ORIGINAL line
 *              numbers; with no static embedder it is labelled LEXICAL, never semantic;
 *   RM-13      the token budget holds (a tight budget drops hits, it never overflows);
 *   RM-14      tenant + root scoping: another tenant sees none of these rows, and a
 *              second root's chunks never leak into this root's retrieval;
 *   RM-15      unchanged files are not re-indexed (or re-audited); an edited file is,
 *              and the rendered lines are the NEW ones (no stale chunk);
 *   RM-16      with the shared static embedder provisioned the ranking is cosine
 *              (LOCAL_EMBEDDING) — in-process, never an Ollama embedding load;
 *   RM-17      the provider renders the retrieval block beside the repo map, before the
 *              task, and says so in its reason;
 *   RM-18      the repo repair loop's generator retrieves on goal + REAL failure output
 *              and hands the block to the coder (under its coder slot); the retrieval's
 *              vector.index audit is attributed to the REQUESTING user, not a system id.
 *
 * The engine's RETRIEVAL WINDOW (retrieveLocalVectorContext reads only the newest 500
 * rows per tenant + sourceType):
 *   RM-19      a repository far larger than the window (>1500 chunks) still retrieves the
 *              one relevant file: the best-ranked files are indexed within a per-root
 *              chunk budget, the tenant's codegen rows stay inside the window, and the
 *              files left out are counted and disclosed — never "nothing matched";
 *   RM-20      a second large root cannot push the first out of sight: other roots give
 *              way least-recently-indexed first (the drop is audited), and the first root
 *              is re-indexed and found again on its next call; rows stay bounded;
 *   RM-21      the empty-result disclosure says what is TRUE: outside the window, crowded
 *              out by other roots, or genuinely nothing matched (only when every indexed
 *              file was searchable) — and the window constant matches the engine's query.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildRepoMap, estimateTokens, extractRepoSymbols, rankRepoFiles, walkRepoFiles,
} from '../../server/src/runtime/coding/repo-map.js';
import { localModelCodingProvider } from '../../server/src/runtime/coding/local-model-provider.js';

// The retrieval half writes to Solomon's own SQLite (the local vector index + ledger).
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-repo-map-runtime-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
// Deliberately unreachable: retrieval must never dial an Ollama embedding model.
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:1';
delete process.env.SOLOMON_STATIC_EMBEDDING_DIR;

const TOTAL = 22; // RM-01..RM-21, with RM-15 proven as two checks (15a, 15b)

function buildStaticModelFixture(dir: string, entries: Array<{ token: string; vector: number[] }>): void {
  mkdirSync(dir, { recursive: true });
  const dim = entries[0]!.vector.length;
  const matrix = new Float32Array(entries.length * dim);
  entries.forEach((entry, i) => entry.vector.forEach((v, d) => { matrix[i * dim + d] = v; }));
  const payload = Buffer.from(matrix.buffer, matrix.byteOffset, matrix.byteLength);
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [entries.length, dim], data_offsets: [0, payload.length] } }), 'utf8');
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(header.length));
  writeFileSync(join(dir, 'model.safetensors'), Buffer.concat([lenBuf, header, payload]));
  const vocab: Record<string, number> = {};
  entries.forEach((entry, i) => { vocab[entry.token] = i; });
  writeFileSync(join(dir, 'tokenizer.json'), JSON.stringify({ model: { vocab } }));
}

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN REPO MAP\n');
  const root = mkdtempSync(join(tmpdir(), 'solomon-repo-map-'));
  const outside = mkdtempSync(join(tmpdir(), 'solomon-repo-map-outside-'));
  const realFetch = globalThis.fetch;
  try {
    for (const dir of ['src/billing', 'src/ui', 'py', 'go', 'node_modules/lib', 'dist', '.git', 'docs']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'src/billing/invoice.ts'), [
      'import { round } from "../util";',
      'export interface Invoice { id: string; total: number }',
      'export type InvoiceStatus = "draft" | "sent";',
      'export function computeInvoiceTotal(lines: number[]): number {',
      '  return round(lines.reduce((a, b) => a + b, 0));',
      '}',
      'export class InvoiceRenderer {',
      '  render() { return ""; }',
      '}',
      'export const applyDiscount = (total: number, pct: number) => total * (1 - pct);',
      'export enum Currency { USD, EUR }',
    ].join('\n'));
    writeFileSync(join(root, 'src/ui/banner.js'), 'export function showBanner(text) {\n  // mentions invoice once\n  return text;\n}\n');
    writeFileSync(join(root, 'py/report.py'), 'class Report:\n    def render(self):\n        pass\n\ndef build_invoice_report(rows):\n    return rows\n');
    writeFileSync(join(root, 'go/server.go'), 'package main\n\ntype Server struct {}\n\nfunc (s *Server) HandleInvoice(w int) {}\n\nfunc main() {}\n');
    writeFileSync(join(root, 'node_modules/lib/index.js'), 'export function computeInvoiceTotal() {}\n');
    writeFileSync(join(root, 'dist/bundle.js'), 'export function computeInvoiceTotal() {}\n');
    writeFileSync(join(root, '.git/config'), '[core]\n');
    writeFileSync(join(root, 'docs/huge.md'), 'x'.repeat(300 * 1024));
    writeFileSync(join(outside, 'secret.ts'), 'export function stolenSecret() {}\n');
    symlinkSync(outside, join(root, 'linked'));

    const walk = walkRepoFiles(root);
    const paths = walk.files.map((f) => f.path);
    ok('RM-01 node_modules / dist / .git are never walked',
      !paths.some((p) => p.startsWith('node_modules') || p.startsWith('dist') || p.startsWith('.git')), paths.join(','));
    ok('RM-02 an oversized file is skipped and counted, not read', !paths.includes('docs/huge.md') && walk.skippedFiles === 1, `skipped=${walk.skippedFiles}`);
    ok('RM-03 a symlink out of the tree is not followed', !paths.some((p) => p.startsWith('linked')));

    const ts = extractRepoSymbols('src/billing/invoice.ts', readFileSync(join(root, 'src/billing/invoice.ts'), 'utf8'));
    const tsNames = ts.map((s) => `${s.kind}:${s.name}`);
    ok('RM-04 TS/JS symbols: function, interface, type, class, arrow const, enum',
      ['interface:Invoice', 'type:InvoiceStatus', 'function:computeInvoiceTotal', 'class:InvoiceRenderer', 'function:applyDiscount', 'enum:Currency'].every((n) => tsNames.includes(n)),
      tsNames.join(','));
    const py = extractRepoSymbols('py/report.py', 'class Report:\n    def render(self):\n        pass\n\ndef build_invoice_report(rows):\n    return rows\n').map((s) => `${s.kind}:${s.name}`);
    ok('RM-05 Python symbols: class, method, function', py.join(',') === 'class:Report,method:render,function:build_invoice_report', py.join(','));
    const go = extractRepoSymbols('go/server.go', 'package main\n\ntype Server struct {}\n\nfunc (s *Server) HandleInvoice(w int) {}\n\nfunc main() {}\n').map((s) => `${s.kind}:${s.name}`);
    ok('RM-06 Go symbols: struct, method, function', go.join(',') === 'struct:Server,method:HandleInvoice,function:main', go.join(','));

    const ranked = rankRepoFiles(root, walk.files, 'fix computeInvoiceTotal rounding in the invoice billing code');
    ok('RM-07 the defining file outranks files that merely mention the term',
      ranked[0].path === 'src/billing/invoice.ts' && ranked[0].score > (ranked.find((r) => r.path === 'src/ui/banner.js')?.score ?? 0),
      ranked.slice(0, 3).map((r) => `${r.path}=${r.score}`).join(' '));

    const big = buildRepoMap({ root, intent: 'computeInvoiceTotal invoice billing', tokenBudget: 2000 });
    const tiny = buildRepoMap({ root, intent: 'computeInvoiceTotal invoice billing', tokenBudget: 48 });
    ok('RM-08 the map renders ranked files with line: declaration entries',
      big.text.includes('src/billing/invoice.ts:') && /\n {2}4: export function computeInvoiceTotal\(lines: number\[\]\): number/.test(big.text) && big.files[0] === 'src/billing/invoice.ts',
      big.text.slice(0, 300));
    ok('RM-09 a tight budget is respected and the omission is stated',
      estimateTokens(tiny.text) <= 48 && tiny.truncated && /more file\(s\) omitted/.test(tiny.text) && tiny.files.length < big.files.length,
      `tokens=${estimateTokens(tiny.text)} files=${tiny.files.length}`);

    // ── the provider injects the map into the prompt it sends ─────────────────
    let prompt = '';
    globalThis.fetch = (async (_url: unknown, init: any) => {
      prompt = String(JSON.parse(String(init?.body ?? '{}')).prompt ?? '');
      return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ edits: [{ path: 'src/billing/invoice.ts', old: 'return round(', new: 'return Math.round(' }] }) }) } as unknown as Response;
    }) as typeof fetch;
    const env = { SOLOMON_LOCAL_CODING_MODEL: 'stub:1.5b', SOLOMON_LOCAL_CODING_MODEL_URL: 'http://localhost:11434', SOLOMON_CODEGEN_REPO_MAP_TOKENS: '600' } as NodeJS.ProcessEnv;
    const grounded = await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'fix computeInvoiceTotal rounding', outputMode: 'edits', repoMapRoot: root }, { repoRoot: root, env });
    const mapAt = prompt.indexOf('Repository map');
    ok('RM-10 the stubbed model receives the repo map (with the relevant symbol) before the task',
      grounded.ok && mapAt >= 0 && prompt.includes('src/billing/invoice.ts:') && prompt.includes('computeInvoiceTotal(lines') && mapAt < prompt.indexOf('Task:')
        && !prompt.includes('stolenSecret') && /grounded in a repo map/.test(grounded.reason),
      prompt.slice(0, 200));
    await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'fix computeInvoiceTotal rounding', outputMode: 'edits' }, { repoRoot: root, env });
    ok('RM-11 no root given → no map is injected (nothing is silently read)', !prompt.includes('Repository map'));
    globalThis.fetch = realFetch;

    // ── LOCAL-VECTOR RETRIEVAL ────────────────────────────────────────────────
    const [{ initDb, getGovernanceStorage }, { createTenant }, retrieval, vector, knowledge] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/coding/repo-retrieval.js'),
      import('../../server/src/runtime/local-vector-engine.js'),
      import('../../server/src/runtime/sovereign-knowledge-base.js'),
    ]);
    initDb();
    knowledge.__resetSharedStaticModel();
    createTenant('repo-map-a', 'Repo map tenant A');
    createTenant('repo-map-b', 'Repo map tenant B');
    // A realistic failure: the repo's own test output names the rounding bug.
    writeFileSync(join(root, 'src/billing/rounding.ts'), [
      '// Rounds money to cents.',
      'export function roundCents(value: number): number {',
      '  // BUG: truncates instead of rounding half up',
      '  return Math.floor(value * 100) / 100;',
      '}',
      '',
    ].join('\n'));
    const query = 'fix computeInvoiceTotal rounding\nnot ok 1 - roundCents rounds half up\nAssertionError: expected 10.01 but got 10 (roundCents)';
    const vectorAudits = (tenantId: string) => getGovernanceStorage().read('repo-map-proof', (db) => db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE tenantId = ? AND requestPayload LIKE '%vector.index%'").get(tenantId) as { n: number }).n;
    const first = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root, query, tokenBudget: 900 });
    const roundHit = first.hits.find((hit) => hit.path === 'src/billing/rounding.ts');
    ok('RM-12 the tree is indexed into the tenant\'s local vector index (audited per file) and the chunk for the failure is retrieved with its ORIGINAL line numbers, labelled LEXICAL',
      first.mode === 'LEXICAL_FALLBACK_ONLY' && /LEXICAL term-overlap ranking, not semantic/.test(first.text) && roundHit !== undefined
        && /--- src\/billing\/rounding\.ts \(lines 1-\d+; term overlap/.test(first.text) && /4\|   return Math\.floor\(value \* 100\) \/ 100;/.test(first.text)
        && first.indexedFiles >= 4 && vectorAudits('repo-map-a') === first.reindexedFiles && first.reindexedFiles === first.indexedFiles
        && !first.text.includes('stolenSecret'),
      `mode=${first.mode} hits=${first.hits.map((hit) => `${hit.path}:${hit.startLine}-${hit.endLine}`).join(',')} indexed=${first.indexedFiles} audits=${vectorAudits('repo-map-a')}`);
    const tight = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root, query, tokenBudget: 70 });
    ok('RM-13 the retrieval token budget holds: estimated tokens stay within it, a tight budget drops hits instead of overflowing',
      first.estimatedTokens <= 900 && estimateTokens(first.text) <= 900 && tight.estimatedTokens <= 70 && tight.hits.length < first.hits.length,
      `budget900=${first.estimatedTokens} budget70=${tight.estimatedTokens} hits ${first.hits.length}→${tight.hits.length}`);

    const other = mkdtempSync(join(tmpdir(), 'solomon-repo-map-other-'));
    mkdirSync(join(other, 'src'), { recursive: true });
    writeFileSync(join(other, 'src/rounding.ts'), 'export function roundCentsElsewhere(value: number) { return Math.round(value * 100) / 100; } // SOLOMON_OTHER_ROOT rounding\n');
    await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root: other, query });
    const againA = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root, query, tokenBudget: 900 });
    const tenantB = await vector.retrieveLocalVectorContext({ tenantId: 'repo-map-b', query, sourceType: 'codegen', allowOllamaEmbedding: false });
    rmSync(other, { recursive: true, force: true });
    ok('RM-14 scoping: tenant B sees none of tenant A\'s rows, and a second root\'s chunks never leak into this root\'s retrieval',
      tenantB.length === 0 && !againA.text.includes('SOLOMON_OTHER_ROOT') && againA.hits.length > 0,
      `tenantB=${tenantB.length} leaked=${againA.text.includes('SOLOMON_OTHER_ROOT')}`);
    ok('RM-15a unchanged files are not re-indexed (or re-audited) on the next call', againA.reindexedFiles === 0 && vectorAudits('repo-map-a') === first.reindexedFiles + 1,
      `reindexed=${againA.reindexedFiles} audits=${vectorAudits('repo-map-a')}`);
    writeFileSync(join(root, 'src/billing/rounding.ts'), [
      '// Rounds money to cents.',
      'export function roundCents(value: number): number {',
      '  return Math.round(value * 100) / 100; // SOLOMON_EDITED rounding fixed',
      '}',
      '',
    ].join('\n'));
    const edited = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root, query, tokenBudget: 900 });
    ok('RM-15b an edited file is re-indexed alone and the rendered lines are the NEW ones (no stale chunk)',
      edited.reindexedFiles === 1 && edited.text.includes('SOLOMON_EDITED') && !edited.text.includes('Math.floor(value * 100)'),
      `reindexed=${edited.reindexedFiles}`);

    // Semantic path: the shared static embedder (a real, tiny synthetic model2vec pair).
    const staticDir = join(runtimeRoot, 'static-embedding');
    buildStaticModelFixture(staticDir, [
      { token: 'invoice', vector: [1, 0, 0, 0] },
      { token: 'total', vector: [0.9, 0.1, 0, 0] },
      { token: 'round', vector: [0.8, 0.2, 0, 0] },
      { token: 'banner', vector: [0, 0, 1, 0] },
      { token: 'text', vector: [0, 0, 0.1, 0.99] },
      { token: '[UNK]', vector: [0, 0, 0, 0] },
    ]);
    process.env.SOLOMON_STATIC_EMBEDDING_DIR = staticDir;
    knowledge.__resetSharedStaticModel();
    const semantic = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-a', userId: 'repo-map-proof', root, query: 'invoice total', tokenBudget: 900 });
    const blockLabels = [...semantic.text.matchAll(/; (cosine|term overlap) \d\.\d\d\) ---/g)].map((match) => match[1]);
    ok('RM-16 with the static embedder provisioned the top chunks are cosine-ranked (in-process, no Ollama embedding load) and every block is labelled with its real ranking',
      ['LOCAL_EMBEDDING', 'MIXED'].includes(semantic.mode) && /static-embedding cosine ranking/.test(semantic.text)
        && semantic.hits[0]?.path === 'src/billing/invoice.ts' && semantic.hits[0]?.mode === 'LOCAL_EMBEDDING'
        && blockLabels.length === semantic.hits.length && blockLabels.every((label, index) => (label === 'cosine') === (semantic.hits[index].mode === 'LOCAL_EMBEDDING'))
        && semantic.reindexedFiles >= 4,
      `mode=${semantic.mode} hits=${semantic.hits.map((hit) => `${hit.path}@${hit.score.toFixed(2)}:${hit.mode === 'LOCAL_EMBEDDING' ? 'cos' : 'lex'}`).join(',')} :: ${semantic.disclosure}`);
    delete process.env.SOLOMON_STATIC_EMBEDDING_DIR;
    knowledge.__resetSharedStaticModel();

    let sent = '';
    globalThis.fetch = (async (_url: unknown, init: any) => {
      sent = String(JSON.parse(String(init?.body ?? '{}')).prompt ?? '');
      return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ edits: [{ path: 'src/billing/rounding.ts', old: 'Math.round', new: 'Math.round' }] }) }) } as unknown as Response;
    }) as typeof fetch;
    const withRetrieval = await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'fix roundCents', outputMode: 'edits', repoMapRoot: root, retrievalContext: edited.text }, { repoRoot: root, env });
    const at = { map: sent.indexOf('Repository map'), retrieved: sent.indexOf('Retrieved code (local vector index'), task: sent.indexOf('Task:') };
    ok('RM-17 the provider renders the retrieval block beside the repo map, before the task, and says so',
      withRetrieval.ok && at.map >= 0 && at.retrieved > at.map && at.retrieved < at.task && /grounded in local-vector retrieval/.test(withRetrieval.reason),
      JSON.stringify(at));

    const { localModelRepairGenerator } = await import('../../server/src/runtime/repo-repair-loop.js');
    const repairPrompts: string[] = [];
    globalThis.fetch = (async (url: unknown, init: any) => {
      if (String(url).endsWith('/api/ps')) return { ok: true, status: 200, json: async () => ({ models: [] }) } as unknown as Response;
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.prompt === '' && body.keep_alive === 0) return { ok: true, status: 200, json: async () => ({ response: '' }) } as unknown as Response;
      repairPrompts.push(String(body.prompt ?? ''));
      return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ edits: [] }) }) } as unknown as Response;
    }) as typeof fetch;
    const savedModel = process.env.SOLOMON_LOCAL_CODING_MODEL;
    const savedUrl = process.env.SOLOMON_LOCAL_CODING_MODEL_URL;
    const savedOllama = process.env.SOLOMON_OLLAMA_ENDPOINT;
    // Sized like the real 8 GB coder (qwen2.5-coder:1.5b): a size-less tag is estimated at 4.5 GB, which an 8 GB host's
    // coder residency budget refuses (HEAVY_JOB_CONFIG_HOLD), so the model path would only be exercised on bigger hosts.
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'stub-coder:1.5b';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = 'http://127.0.0.1:11434';
    process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
    // A file the index has not seen yet, so this call really writes (and audits) a vector.index record.
    writeFileSync(join(root, 'src/billing/credit.ts'), 'export function creditNote(amount: number) { return -Math.abs(amount); } // rounding of credits\n');
    try {
      await localModelRepairGenerator({
        tenantId: 'repo-map-a', userId: 'repo-map-operator', goal: 'roundCents must round half up', attempt: 2, maxAttempts: 3,
        feedback: 'not ok 1 - roundCents rounds half up\nAssertionError: expected 10.01 but got 10',
        copyPath: root, fileViews: '', focusFiles: [],
      });
    } finally {
      if (savedModel === undefined) delete process.env.SOLOMON_LOCAL_CODING_MODEL; else process.env.SOLOMON_LOCAL_CODING_MODEL = savedModel;
      if (savedUrl === undefined) delete process.env.SOLOMON_LOCAL_CODING_MODEL_URL; else process.env.SOLOMON_LOCAL_CODING_MODEL_URL = savedUrl;
      process.env.SOLOMON_OLLAMA_ENDPOINT = savedOllama;
    }
    const repairPrompt = repairPrompts[0] ?? '';
    const creditAudits = getGovernanceStorage().read('repo-map-proof', (db) => db.prepare("SELECT userId FROM ledger WHERE tenantId = ? AND requestPayload LIKE '%vector.index%' AND requestPayload LIKE '%credit.ts%'").all('repo-map-a') as Array<{ userId: string }>);
    ok('RM-18 the repo repair loop retrieves on goal + REAL failure output and hands the block to the coder beside the repo map; its vector.index audit is attributed to the REQUESTING user',
      repairPrompts.length === 1 && repairPrompt.includes('Repository map') && repairPrompt.includes('Retrieved code (local vector index')
        && /--- src\/billing\/rounding\.ts \(lines/.test(repairPrompt) && repairPrompt.indexOf('Retrieved code') < repairPrompt.indexOf('Task:')
        && creditAudits.length === 1 && creditAudits[0].userId === 'repo-map-operator',
      `audit users=${JSON.stringify(creditAudits)} :: ${repairPrompt.slice(repairPrompt.indexOf('Retrieved code'), repairPrompt.indexOf('Retrieved code') + 200)}`);

    // ── the engine's retrieval window ──────────────────────────────────────────
    createTenant('repo-map-c', 'Repo map tenant C (window)');
    const codegenRows = (tenantId: string) => getGovernanceStorage().read('repo-map-proof', (db) => db.prepare("SELECT COUNT(*) AS n FROM local_vector_index WHERE tenantId = ? AND sourceType = 'codegen'").get(tenantId) as { n: number }).n;
    const filler = (seed: number) => Array.from({ length: 700 }, (_, line) => `export const filler${seed}_${line} = 'lorem ipsum dolor sit amet ${seed} ${line}';`).join('\n');
    const bigRepo = (label: string, target: string) => {
      const dir = mkdtempSync(join(tmpdir(), `solomon-repo-window-${label}-`));
      mkdirSync(join(dir, 'src', 'filler'), { recursive: true });
      writeFileSync(join(dir, 'src', 'target.js'), `// the one relevant file\nexport function ${target}(items) {\n  return items.reduce((sum, item) => sum + item.amount, 0);\n}\n`);
      for (let i = 0; i < 60; i += 1) writeFileSync(join(dir, 'src', 'filler', `f${String(i).padStart(2, '0')}.js`), filler(i));
      return dir;
    };
    const bigA = bigRepo('a', 'zebraquuxTotal');
    const bigB = bigRepo('b', 'wombatflorpTotal');
    try {
      const wideA = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-c', userId: 'repo-map-window', root: bigA, query: 'fix zebraquuxTotal: not ok 1 - zebraquuxTotal sums amounts', tokenBudget: 900 });
      const rowsAfterA = codegenRows('repo-map-c');
      ok('RM-19 a repository far larger than the retrieval window still retrieves its one relevant file; rows stay inside the window; the unindexed files are counted and disclosed',
        wideA.hits.some((hit) => hit.path === 'src/target.js') && /zebraquuxTotal/.test(wideA.text)
          && rowsAfterA <= retrieval.RETRIEVAL_WINDOW_ROWS && rowsAfterA <= retrieval.MAX_INDEXED_CHUNKS
          && wideA.budgetExcludedFiles > 0 && wideA.outsideWindowFiles === 0 && /were not indexed \(per-repository 320-chunk budget\)/.test(wideA.disclosure),
        `hits=${wideA.hits.map((hit) => hit.path).join(',')} rows=${rowsAfterA} indexed=${wideA.indexedFiles} excluded=${wideA.budgetExcludedFiles} outside=${wideA.outsideWindowFiles} :: ${wideA.disclosure}`);

      const auditsBefore = vectorAudits('repo-map-c');
      const wideB = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-c', userId: 'repo-map-window', root: bigB, query: 'fix wombatflorpTotal sums amounts', tokenBudget: 900 });
      const rowsAfterB = codegenRows('repo-map-c');
      const dropAudits = getGovernanceStorage().read('repo-map-proof', (db) => db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE tenantId = ? AND requestPayload LIKE '%vector.index%' AND requestPayload LIKE '%\"chunks\":0%'").get('repo-map-c') as { n: number }).n;
      const wideAAgain = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-c', userId: 'repo-map-window', root: bigA, query: 'fix zebraquuxTotal: not ok 1 - zebraquuxTotal sums amounts', tokenBudget: 900 });
      const rowsAfterAgain = codegenRows('repo-map-c');
      ok('RM-20 a second large root cannot push the first out of sight: other roots give way least-recently-indexed first (audited), and the first root is re-indexed and found again',
        wideB.hits.some((hit) => hit.path === 'src/target.js') && wideB.evictedRoots === 1 && dropAudits > 0 && vectorAudits('repo-map-c') > auditsBefore
          && wideAAgain.hits.some((hit) => hit.path === 'src/target.js') && /zebraquuxTotal/.test(wideAAgain.text) && !/wombatflorpTotal/.test(wideAAgain.text)
          && wideAAgain.evictedRoots === 1 && wideAAgain.reindexedFiles > 0 && wideAAgain.outsideWindowFiles === 0
          && rowsAfterB <= retrieval.RETRIEVAL_WINDOW_ROWS && rowsAfterAgain <= retrieval.RETRIEVAL_WINDOW_ROWS,
        `B: hits=${wideB.hits.map((hit) => hit.path).join(',')} evicted=${wideB.evictedRoots} rows=${rowsAfterB} dropAudits=${dropAudits}; A again: hits=${wideAAgain.hits.map((hit) => hit.path).join(',')} evicted=${wideAAgain.evictedRoots} reindexed=${wideAAgain.reindexedFiles} rows=${rowsAfterAgain}`);

      const nothing = await retrieval.retrieveRepoContext({ tenantId: 'repo-map-c', userId: 'repo-map-window', root: bigA, query: 'xylophonequark marmaladeflux', tokenBudget: 900 });
      const outside = retrieval.emptyRetrievalDisclosure({ outsideWindowFiles: 3, indexedFiles: 12, budgetExcludedFiles: 0, results: 0, ownResults: 0 });
      const crowded = retrieval.emptyRetrievalDisclosure({ outsideWindowFiles: 0, indexedFiles: 12, budgetExcludedFiles: 0, results: 50, ownResults: 0 });
      const engineSource = readFileSync(new URL('../../server/src/runtime/local-vector-engine.ts', import.meta.url), 'utf8');
      ok('RM-21 the empty-result disclosure says what is TRUE (outside the window / crowded out / nothing matched only when every indexed file was searchable); the window constant matches the engine query',
        nothing.hits.length === 0 && nothing.outsideWindowFiles === 0 && /^Nothing in the \d+ indexed file\(s\) of this repository matched the query \(every one was inside the retrieval window\)/.test(nothing.disclosure)
          && /OUTSIDE the local vector index's 500-row retrieval window/.test(outside) && !/Nothing in/.test(outside)
          && /crowded out/.test(crowded) && !/Nothing in/.test(crowded)
          && retrieval.RETRIEVAL_WINDOW_ROWS === 500 && (engineSource.match(/ORDER BY updatedAt DESC\s+LIMIT 500/g) ?? []).length === 2,
        `nothing=${nothing.disclosure} :: outside=${outside.slice(0, 80)} :: crowded=${crowded.slice(0, 80)}`);
    } finally {
      rmSync(bigA, { recursive: true, force: true });
      rmSync(bigB, { recursive: true, force: true });
    }
  } finally {
    globalThis.fetch = realFetch;
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
  console.log(`\n  CODEGEN REPO MAP: ${passed}/${TOTAL} PASSED\n`);
  assert.equal(passed, TOTAL);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
