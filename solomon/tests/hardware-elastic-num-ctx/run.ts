import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  hostDerivedNumCtx,
  runOllamaLocalReasoning,
  runOllamaStructuredGeneration,
  setLocalGenerationThreads,
} from '../../server/src/runtime/ollama-local-provider.js';
import { localModelCodingProvider } from '../../server/src/runtime/coding/local-model-provider.js';

// Item 3 proof — num_ctx is derived from host memory and is actually PRESENT in the
// real Ollama request body, scaling with faked RAM. Not a marker scan: we stand up a
// real HTTP server, point the provider at it, and inspect the request bytes it sent.

// ── num_ctx scales with host memory (pure, faked RAM) ────────────────────────
assert.equal(hostDerivedNumCtx(6), 2048, `~6GB → 2048, got ${hostDerivedNumCtx(6)}`);
assert.equal(hostDerivedNumCtx(8), 4096, `8GB floor → 4096, got ${hostDerivedNumCtx(8)}`);
assert.equal(hostDerivedNumCtx(16), 8192, `16GB → 8192, got ${hostDerivedNumCtx(16)}`);
assert.equal(hostDerivedNumCtx(32), 16384, `32GB → 16384, got ${hostDerivedNumCtx(32)}`);
assert.equal(hostDerivedNumCtx(64), 32768, `64GB → 32768, got ${hostDerivedNumCtx(64)}`);
assert.equal(hostDerivedNumCtx(128), 65536, `128GB → 65536, got ${hostDerivedNumCtx(128)}`);
assert.ok(hostDerivedNumCtx(64) > hostDerivedNumCtx(8), 'bigger box → strictly larger context window');

// ── env pin overrides on any host ────────────────────────────────────────────
process.env.SOLOMON_OLLAMA_NUM_CTX = '12000';
assert.equal(hostDerivedNumCtx(8), 12000, 'SOLOMON_OLLAMA_NUM_CTX must override');
delete process.env.SOLOMON_OLLAMA_NUM_CTX;

const captured: Array<{ path: string; body: any }> = [];
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(Buffer.from(c)));
  req.on('end', () => {
    let body: any = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = null; }
    captured.push({ path: req.url || '', body });
    res.setHeader('content-type', 'application/json');
    // A valid file-manifest response satisfies both the reasoning lane (reads .response)
    // and the coding provider (parses .response as { files: [...] }).
    res.end(JSON.stringify({ response: '{"files":[{"path":"a.ts","content":"ok"}]}' }));
  });
});

async function main() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as any).port;
  const url = `http://127.0.0.1:${port}`;

  // Avoid the model-list probe: pin the model so resolveGenerationModel returns directly.
  process.env.SOLOMON_OLLAMA_ENDPOINT = url;
  process.env.SOLOMON_OLLAMA_MODEL = 'qwen3:1.7b';
  setLocalGenerationThreads(11); // simulate the capacity plan having pushed a core count

  const expectedCtx = hostDerivedNumCtx(); // this host's real derived value

  // 1) Live reasoning call → real request body must carry num_ctx (+ num_thread).
  await runOllamaLocalReasoning('say ok', { timeoutMs: 3000 });
  const gen = captured.find((c) => c.path === '/api/generate');
  assert.ok(gen, 'reasoning call must hit /api/generate');
  assert.equal(gen!.body.options.num_ctx, expectedCtx, `reasoning request must carry num_ctx=${expectedCtx}, got ${gen!.body.options?.num_ctx}`);
  assert.equal(gen!.body.options.num_thread, 11, 'reasoning request must carry the plan-driven num_thread');
  assert.equal(gen!.body.options.temperature, 0.2, 'caller temperature preserved');

  // 2) Live structured-generation call → same.
  captured.length = 0;
  await runOllamaStructuredGeneration({ prompt: 'x', schema: { type: 'object' }, timeoutMs: 3000 });
  const struct = captured.find((c) => c.path === '/api/generate');
  assert.equal(struct!.body.options.num_ctx, expectedCtx, `structured request must carry num_ctx=${expectedCtx}`);

  // 3) Live coding-provider call → its own request body must carry num_ctx too.
  captured.length = 0;
  const codeRes = await localModelCodingProvider.generateAsync!(
    { kind: 'GENERATE', intent: 'make a file', outputPath: 'a.ts' } as any,
    { env: { ...process.env, SOLOMON_LOCAL_CODING_MODEL_URL: url, SOLOMON_LOCAL_CODING_MODEL: 'qwen2.5-coder:1.5b' } } as any,
  );
  const code = captured.find((c) => c.path === '/api/generate');
  assert.ok(code, 'coding provider must hit /api/generate');
  assert.equal(code!.body.options.num_ctx, expectedCtx, `coding request must carry num_ctx=${expectedCtx}, got ${code!.body.options?.num_ctx}`);
  assert.equal(code!.body.options.num_predict > 0, true, 'coding request keeps its num_predict budget');

  setLocalGenerationThreads(undefined);
  delete process.env.SOLOMON_OLLAMA_ENDPOINT;
  delete process.env.SOLOMON_OLLAMA_MODEL;
  server.close();

  console.log('HARDWARE_ELASTIC_NUM_CTX PASS');
  console.log(`  scaling: 6GB→2048 8GB→4096 16GB→8192 32GB→16384 64GB→32768 128GB→65536`);
  console.log(`  live reasoning request options: ${JSON.stringify(gen!.body.options)}`);
  console.log(`  live coding request options:    ${JSON.stringify(code!.body.options)}`);
}

main().catch((error) => { server.close(); console.error(error); process.exit(1); });
