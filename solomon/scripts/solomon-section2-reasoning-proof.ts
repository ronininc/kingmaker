import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'section2-reasoning-'));
  process.env.SOLOMON_RUNTIME_ROOT = root;
  process.env.SOLOMON_DATA_DIR = join(root, 'data');
  process.env.SOLOMON_ENV_PATH = join(root, '.env');
  process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
  const { runOllamaLocalReasoning } = await import('../server/src/runtime/ollama-local-provider.js');
  const { readMemorySample } = await import('../server/src/runtime/memory-pressure-guardrail.js');
  const fixture = readFileSync(resolve('tests/section2/fixtures/reasoning.json'), 'utf8');
  const cases = JSON.parse(fixture).cases;
  const model = process.env.SOLOMON_PROOF_MODEL || 'qwen3:0.6b';
  const out = resolve(process.env.SOLOMON_PROOF_OUTPUT || '.test-runtime/section2-20260913/reasoning.json');
  mkdirSync(resolve(out, '..'), { recursive: true });
  const results: any[] = [];
  let unavailable = 0;
  const report = () => writeFileSync(out, JSON.stringify({ model, fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
    scope: 'Real local provider, synthetic task set. Not a cockpit or physical voice proof.',
    status: results.length === cases.length && results.every(r => r.pass) ? 'PASS' : 'INCOMPLETE_OR_FAILED', results }, null, 2));
  for (const test of cases) {
    const before = await readMemorySample();
    if (before.pressureLevel === 'critical' || unavailable >= 3) {
      results.push({ id: test.id, pass: false, status: 'NOT_RUN', reason: before.pressureLevel === 'critical' ? 'HOST_CRITICAL_PRESSURE' : 'THREE_CONSECUTIVE_UNAVAILABLE' });
      report(); break;
    }
    const started = Date.now();
    const result = await runOllamaLocalReasoning(test.prompt, { model, timeoutMs: 12000, maxTokens: 128 });
    const output = result.response.trim();
    let matches = false;
    if (test.check === 'exact') matches = output === test.expected;
    else if (test.check === 'json') { try { matches = JSON.stringify(JSON.parse(output)) === JSON.stringify(test.expected); } catch {} }
    else if (test.check === 'sentences') matches = (output.match(/[^.!?]+[.!?]+(?:\s|$)/g) ?? []).length === test.expected && !/\n\s*[-*\d]/.test(output);
    const pass = result.ok && result.completion === 'complete' && matches;
    unavailable = output ? 0 : unavailable + 1;
    results.push({ id: test.id, category: test.category, split: test.split, pass, output, complete: result.completion,
      error: result.error, elapsedMs: Date.now() - started, timing: result.timing, before, after: await readMemorySample() });
    report(); console.log(`${test.id} ${pass ? 'PASS' : 'FAIL'} ${Date.now()-started}ms`);
  }
  report();
  console.log(`Recorded ${results.length}/${cases.length} cases at ${out}`);
  if (results.length !== cases.length || results.some(r => !r.pass)) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
