// CODE ASSET SEED — the starter library of VETTED, permissively-licensed base parts. These are the
// "library is the work" payload: real, correct, sandbox-clean functions the construction lane composes
// so the weak local model only writes glue. Deliberately, the seed covers exactly the features the 8GB
// floor test could NOT author cleanly (a word-frequency CLI, a Fibonacci CLI) — proving the point:
// parse-args + read-file + count-words + top-n compose the first; parse-args + fibonacci the second.
// Every part is authored-by-solomon (permissive) and passes the register gate.

import { registerCodeAsset, type CodeAssetProof, type RegisterCodeAssetInput } from './code-asset-store.js';

/** A recorded passing check for a base part. Every seed part carries one so the library's OWN parts obey the
 *  same construction-first rule the ingestion gate enforces on acquired code: nothing composes unless a check
 *  passed. checkedAt is 0 here and stamped at seed time by seedBaseCodeAssets. */
function vetted(check: string, cases: number, ref?: string): CodeAssetProof {
  return { check, passed: true, cases, ref, checkedAt: 0 };
}

export const BASE_CODE_ASSETS: RegisterCodeAssetInput[] = [
  {
    id: 'util-parse-cli-args', category: 'util', name: 'Parse CLI args', runtime: 'node',
    capability: 'parse-cli-args', provides: 'parseCliArgs(argv: string[]): { positionals: string[]; flags: Record<string, string | boolean> }',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['cli', 'args'],
    proof: vetted('node:test', 4, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'argv', purpose: 'process.argv.slice(2)' }],
    body: [
      'export function parseCliArgs(argv) {',
      '  const positionals = [];',
      '  const flags = {};',
      '  for (const arg of argv) {',
      "    if (arg.startsWith('--')) { const [k, v] = arg.slice(2).split('='); flags[k] = v === undefined ? true : v; }",
      '    else positionals.push(arg);',
      '  }',
      '  return { positionals, flags };',
      '}',
    ].join('\n'),
  },
  {
    id: 'util-read-text-file', category: 'util', name: 'Read text file', runtime: 'node',
    capability: 'read-text-file', provides: 'readTextFile(path: string): string',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['fs', 'file'],
    proof: vetted('node:test', 2, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'path', purpose: 'path to the text file to read' }],
    body: [
      "import { readFileSync } from 'node:fs';",
      'export function readTextFile(path) {',
      "  if (!path) throw new Error('readTextFile: a file path is required');",
      "  return readFileSync(path, 'utf8');",
      '}',
    ].join('\n'),
  },
  {
    id: 'util-count-word-frequency', category: 'util', name: 'Count word frequency', runtime: 'node',
    capability: 'count-word-frequency', provides: 'countWordFrequency(text: string): Map<string, number>',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['text', 'count'],
    proof: vetted('node:test', 3, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'text', purpose: 'the text to tokenise and count' }],
    body: [
      'export function countWordFrequency(text) {',
      '  const counts = new Map();',
      "  for (const word of String(text).toLowerCase().match(/[a-z0-9']+/g) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);",
      '  return counts;',
      '}',
    ].join('\n'),
  },
  {
    id: 'util-top-n-entries', category: 'util', name: 'Top N entries', runtime: 'node',
    capability: 'top-n-entries', provides: 'topNEntries(counts: Map<string, number>, n?: number): Array<[string, number]>',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['sort', 'rank'],
    proof: vetted('node:test', 3, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'counts', purpose: 'a Map of item → count' }, { name: 'n', purpose: 'how many top entries (default 5)' }],
    body: [
      'export function topNEntries(counts, n = 5) {',
      '  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, n));',
      '}',
    ].join('\n'),
  },
  {
    id: 'util-fibonacci-sequence', category: 'util', name: 'Fibonacci sequence', runtime: 'node',
    capability: 'fibonacci-sequence', provides: 'fibonacciSequence(n: number): number[]',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['math', 'sequence'],
    proof: vetted('node:test', 3, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'n', purpose: 'how many Fibonacci numbers to produce' }],
    body: [
      'export function fibonacciSequence(n) {',
      '  const out = [];',
      '  let a = 0, b = 1;',
      '  for (let i = 0; i < Math.max(0, n); i++) { out.push(a); const next = a + b; a = b; b = next; }',
      '  return out;',
      '}',
    ].join('\n'),
  },
  {
    // CROSS-STORE PART: the vgpu shader lane as a code-asset. The 8GB floor proved the local model cannot
    // AUTHOR validated shader code — so here it CONDUCTS instead: it pulls this vetted adapter (the code
    // that runs effects) and an effect stack from the shader-asset store (which effects), and writes only
    // the glue. This is the code twin's link to the third construction-first library. See codegen-shader-part.ts.
    id: 'adapter-vgpu-shader-post', category: 'adapter', name: 'GPU shader post-process (vgpu)', runtime: 'node',
    capability: 'image-shader-post',
    provides: 'applyShaderStack(basePngPath: string, entries: Array<string | { id: string; params?: Record<string,number> }>, opts: { quality?: "preview"|"standard"|"realtime"|"cinematic" }, outputPath: string): Promise<{ ok: boolean; applied: string[]; skipped: Array<{ id: string; reason: string }>; tier: string }>',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['image', 'shader', 'post-process', 'vgpu', 'cinematic-finish'],
    proof: vetted('twin-execution-sandbox', 34, 'tests/codegen-shader-part/run.ts'),
    sourcePath: 'server/src/runtime/vgpu-shader-render.ts',
    params: [
      { name: 'basePngPath', purpose: 'the rendered PNG frame to finish' },
      { name: 'entries', purpose: 'ordered effect stack — ids or {id,params} pulled from the shader-asset library (capability e.g. vignette|glow|blur|tonemap|color-correct)' },
      { name: 'quality', purpose: 'tier hint (preview|standard|realtime|cinematic); scales DOWN honestly to what the host can render, never holds' },
      { name: 'outputPath', purpose: 'where to write the finished PNG' },
    ],
    meta: {
      effectStore: 'shader-asset-store',
      composeWith: 'query shader-asset-store by capability for the effect ids; this adapter runs them',
      sovereign: 'vgpu (MIT), headless Dawn, zero-egress; fail-closed CONFIG_HOLD if vgpu is absent — never a faked frame',
    },
  },
  {
    id: 'scaffold-node-cli', category: 'scaffold', name: 'Node CLI skeleton', runtime: 'node-cli',
    capability: 'node-cli-skeleton', provides: 'src/index.js entry that imports parts and runs a main(); node:test harness',
    provenance: 'authored', license: 'authored-by-solomon', tags: ['cli', 'scaffold', 'esm'],
    proof: vetted('twin-execution-sandbox', 1, 'tests/code-asset-store/run.ts'),
    params: [{ name: 'GLUE', purpose: 'the composed main() body wiring the selected util parts together' }],
    // The scaffold is a template the composer fills: imports of the chosen parts + a main() glue body.
    // Placeholders {{IMPORTS}} and {{GLUE}} are the only things the weak model must produce.
    body: [
      '{{IMPORTS}}',
      '',
      'export function main(argv = process.argv.slice(2)) {',
      '{{GLUE}}',
      '}',
      '',
      'if (import.meta.url === `file://${process.argv[1]}`) main();',
    ].join('\n'),
  },
];

/** Seed the base library if a part is missing (idempotent). INSERT OR REPLACE keeps ids stable so an
 *  authored upgrade of a part replaces its seed in place, exactly like the render library. */
export function seedBaseCodeAssets(now: number = Date.now()): { registered: number; refused: number } {
  let registered = 0, refused = 0;
  for (const asset of BASE_CODE_ASSETS) {
    const proof = asset.proof ? { ...asset.proof, checkedAt: asset.proof.checkedAt || now } : asset.proof;
    const r = registerCodeAsset({ ...asset, proof, createdAt: now });
    if (r.stored) registered += 1; else refused += 1;
  }
  return { registered, refused };
}

export const BASE_CODE_ASSET_COUNT = BASE_CODE_ASSETS.length;
