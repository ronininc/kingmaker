#!/usr/bin/env tsx
/**
 * C2 gate-sensitive proof: Ollama structured-output wiring in the local model
 * provider. A stubbed Ollama endpoint (injected fetch — never a real binary, so
 * it cannot hang) returns a schema-valid file manifest; the provider must send
 * the JSON-schema `format`, parse the reply into multiple path-safe file changes
 * with the requested file first, and fail CLOSED on malformed output.
 */
import assert from 'node:assert/strict';
import { localModelCodingProvider, OLLAMA_FILE_MANIFEST_FORMAT } from '../../server/src/runtime/coding/local-model-provider.js';
import type { CodingProviderContext, CodingRequest } from '../../server/src/runtime/coding/coding-model-provider.js';

const ctx: CodingProviderContext = {
  repoRoot: process.cwd(),
  env: {
    SOLOMON_LOCAL_CODING_MODEL: 'stub-coder',
    SOLOMON_LOCAL_CODING_MODEL_URL: 'http://localhost:11434',
  } as NodeJS.ProcessEnv,
};

const request: CodingRequest = {
  kind: 'GENERATE',
  intent: 'Write a small node CLI',
  outputPath: 'src/index.js',
};

const realFetch = globalThis.fetch;
let lastBody: any = null;

function stubFetch(responseText: string, options?: { httpOk?: boolean }): void {
  globalThis.fetch = (async (_url: any, init: any) => {
    lastBody = JSON.parse(String(init?.body ?? '{}'));
    return {
      ok: options?.httpOk ?? true,
      status: options?.httpOk === false ? 500 : 200,
      json: async () => ({ response: responseText }),
    } as unknown as Response;
  }) as typeof fetch;
}

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN STRUCTURED OUTPUT (C2)\n');

  try {
    // CSO-01: the request carries the JSON-schema `format` (structured output).
    stubFetch(JSON.stringify({ files: [{ path: 'src/index.js', content: 'console.log("a");' }] }));
    const r1 = await localModelCodingProvider.generateAsync!(request, ctx);
    ok('CSO-01 request sends the JSON-schema format',
      lastBody?.format?.required?.includes('files') === true
        && lastBody?.format?.properties?.files?.items?.required?.includes('path') === true
        && OLLAMA_FILE_MANIFEST_FORMAT.required.includes('files'),
      `format=${JSON.stringify(lastBody?.format?.required)}`);
    ok('CSO-01b single-file schema-valid manifest parses into one change',
      r1.ok === true && r1.changes.length === 1 && r1.changes[0].path === 'src/index.js' && r1.changes[0].content === 'console.log("a");',
      `ok=${r1.ok} n=${r1.changes.length}`);

    // CSO-02: a MULTI-file schema-valid manifest parses into MANY file changes
    // (structurally guaranteed multi-file output — impossible before this fix).
    stubFetch(JSON.stringify({
      files: [
        { path: 'README.md', content: '# demo' },
        { path: 'src/index.js', content: 'export const x = 1;' },
        { path: 'package.json', content: '{"name":"demo"}' },
      ],
    }));
    const r2 = await localModelCodingProvider.generateAsync!(request, ctx);
    ok('CSO-02 multi-file manifest parses into all files',
      r2.ok === true && r2.changes.length === 3 && r2.changes.every((c) => c.action === 'create'),
      `n=${r2.changes.length}`);
    // CSO-03: the requested outputPath is placed first so single-file callers
    // (which read changes[0]) are unaffected by manifest ordering.
    ok('CSO-03 requested file is ordered first',
      r2.changes[0].path === 'src/index.js' && r2.changes[0].content === 'export const x = 1;',
      `first=${r2.changes[0].path}`);

    // CSO-04: non-JSON prose fails CLOSED (ok:false), never throws.
    stubFetch('sorry, I could not produce that');
    const r4 = await localModelCodingProvider.generateAsync!(request, ctx);
    ok('CSO-04 non-JSON reply fails closed',
      r4.ok === false && /malformed structured output/i.test(r4.reason),
      `ok=${r4.ok} reason=${r4.reason}`);

    // CSO-05: broken JSON fails CLOSED, never throws.
    stubFetch('{"files":[{"path":"a.js","content":');
    const r5 = await localModelCodingProvider.generateAsync!(request, ctx);
    ok('CSO-05 broken JSON fails closed',
      r5.ok === false && /malformed structured output/i.test(r5.reason),
      `ok=${r5.ok}`);

    // CSO-06: a schema-shaped manifest with an UNSAFE path fails CLOSED (path
    // traversal is refused by the shared manifest parser).
    stubFetch(JSON.stringify({ files: [{ path: '../../etc/passwd', content: 'x' }] }));
    const r6 = await localModelCodingProvider.generateAsync!(request, ctx);
    ok('CSO-06 unsafe path in manifest fails closed',
      r6.ok === false && /malformed structured output/i.test(r6.reason),
      `ok=${r6.ok} reason=${r6.reason}`);
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log(`\n  CODEGEN STRUCTURED OUTPUT: ${passed}/7 PASSED\n`);
}

main().catch((error) => {
  globalThis.fetch = realFetch;
  console.error('Fatal:', error);
  process.exit(1);
});
