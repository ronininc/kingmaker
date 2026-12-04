// MODEL REGISTRY SOURCE — a question about a named open-weight model is grounded on its Hugging Face
// record (publisher, licence, parameters, GGUF sizes), not on SEO pages about it. Hermetic: search and
// fetch are stubbed; no network.
//
// Regression: sbench sb-muhg1sxt-7pkg — "look at qwen 3.5 9b abliterated … who publishes it, license,
// size" got three guide pages, judged them off-point, and answered with one search fragment.
import assert from 'node:assert/strict';
import { groundAnswer } from '../../server/src/intelligence/grounded-answer.js';
import { detectModelRegistryQuestion, fetchModelRegistryPassages } from '../../server/src/intelligence/model-registry-source.js';

let passed = 0;
const ok = (id: string, detail: string) => { passed += 1; console.log(`  PASS ${id} ${detail}`); };

const Q = 'look at qwen 3.5 9b abliterated for solomon — what is it, who publishes it, license, size, and would it run on my 8GB M3?';
const HF: Record<string, unknown> = {
  '/api/models?search=qwen3.5-9b-abliterated': [
    { id: 'mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF', likes: 40, downloads: 55987 },
    { id: 'huihui-ai/Huihui-Qwen3.5-9B-abliterated', likes: 140, downloads: 10523 },
    { id: 'someone/Qwen3.5-9B-abliterated-mlx-4bit', likes: 3, downloads: 10 },
  ],
  '/api/models/huihui-ai/Huihui-Qwen3.5-9B-abliterated': {
    id: 'huihui-ai/Huihui-Qwen3.5-9B-abliterated', author: 'huihui-ai', likes: 140, downloads: 10523, lastModified: '2026-03-09T00:00:00.000Z',
    pipeline_tag: 'image-text-to-text', cardData: { license: 'apache-2.0', base_model: ['Qwen/Qwen3.5-9B'] }, safetensors: { total: 9653104368 },
  },
  '/api/models/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/tree/main': [
    { path: 'Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf', size: 5630000000 },
    { path: 'Huihui-Qwen3.5-9B-abliterated.Q3_K_M.gguf', size: 4620000000 },
    { path: 'Huihui-Qwen3.5-9B-abliterated.mmproj-f16.gguf', size: 920000000 },
    { path: 'README.md', size: 1000 },
  ],
};
const SEO_PAGE = '<html><head><title>Best LLM for your laptop</title></head><body><p>Top ten picks for every budget, updated weekly.</p></body></html>';

function makeFetcher(calls: string[]) {
  return async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const key = u.hostname === 'huggingface.co' ? `${u.pathname}${u.searchParams.get('search') ? `?search=${u.searchParams.get('search')}` : ''}` : null;
    if (key && key in HF) {
      const body = JSON.stringify(HF[key]);
      return { ok: true as const, url, requestedUrl: url, status: 200, contentType: 'application/json', body, truncated: false, redirectChain: [], resolvedIp: '203.0.113.1', byteLength: body.length };
    }
    if (key) return { ok: false as const, code: 'HTTP_ERROR' as const, reason: 'HTTP 404', url, status: 404 };
    return { ok: true as const, url, requestedUrl: url, status: 200, contentType: 'text/html', body: SEO_PAGE, truncated: false, redirectChain: [], resolvedIp: '203.0.113.2', byteLength: SEO_PAGE.length };
  };
}
const seoSearch = async () => ({ hits: [
  { url: 'https://bestllmfor.example/guides/run-qwen/', title: 'Best LLM for your laptop', snippet: 'Top picks.' },
  { url: 'https://canitrun.example/models/qwen', title: 'Can I run it?', snippet: 'Check your GPU.' },
], provider: 'stub', tried: ['stub'] });

async function main(): Promise<void> {
  console.log('\n=== MODEL REGISTRY SOURCE ===\n');

  // MRS-01 recognition: a named open-weight model with a size/variant; not an animal, not cooking.
  assert.deepEqual(detectModelRegistryQuestion(Q)?.searches.slice(0, 2), ['qwen3.5-9b-abliterated', 'qwen3.5-9b']);
  assert.equal(detectModelRegistryQuestion('is a llama a good pet'), null);
  assert.equal(detectModelRegistryQuestion('how do I cook rice'), null);
  assert.ok(detectModelRegistryQuestion('what license are the gemma weights under'), 'explicit model context counts without a size');
  ok('MRS-01', 'a named open-weight model is recognised; a bare family word is not');

  // MRS-02 the registry facts: original repo chosen over quantized repos; GGUF sizes from the GGUF repo.
  const passages = await fetchModelRegistryPassages(detectModelRegistryQuestion(Q)!, makeFetcher([]));
  const all = passages.map((p) => p.text).join(' | ');
  assert.match(all, /published on Hugging Face by huihui-ai/);
  assert.match(all, /license of huihui-ai\/Huihui-Qwen3\.5-9B-abliterated is apache-2\.0/);
  assert.match(all, /9\.65 billion parameters, is an image text to text model, is derived from Qwen\/Qwen3\.5-9B/);
  assert.match(all, /Q3_K_M 4\.62 GB, Q4_K_M 5\.63 GB/);
  assert.doesNotMatch(all, /mmproj/, 'the vision projector file is not a model size');
  assert.ok(passages.every((p) => p.url.startsWith('https://huggingface.co/')));
  ok('MRS-02', 'publisher, licence, parameters, lineage and real GGUF sizes, all attributed to huggingface.co');

  // MRS-03 the regression: SEO-only web results + the registry → grounded, led by the registry record.
  const calls: string[] = [];
  const answer = await groundAnswer(Q, { search: seoSearch as never, fetcher: makeFetcher(calls) as never, forceRefresh: true } as never) as {
    grounded: boolean; passages?: Array<{ url: string; text: string }>; sources?: Array<{ url: string }>;
  };
  assert.equal(answer.grounded, true, 'the question is answered, not refused');
  assert.match(String(answer.passages?.[0]?.url), /^https:\/\/huggingface\.co\//, 'the registry record leads');
  assert.ok(answer.passages!.some((p) => /apache-2\.0/.test(p.text)) && answer.passages!.some((p) => /Q4_K_M 5\.63 GB/.test(p.text)));
  assert.ok(answer.sources!.some((s) => s.url === 'https://huggingface.co/huihui-ai/Huihui-Qwen3.5-9B-abliterated'));
  ok('MRS-03', 'the failing question now grounds on the model record (licence + GGUF sizes), cited');

  // MRS-04 registry-only: no web results at all still yields an answer from the record.
  const registryOnly = await groundAnswer(Q, { search: (async () => ({ hits: [], provider: 'stub', tried: ['stub'] })) as never, fetcher: makeFetcher([]) as never, forceRefresh: true } as never) as { grounded: boolean };
  assert.equal(registryOnly.grounded, true);
  ok('MRS-04', 'an empty web search does not discard the registry record');

  // MRS-05 a non-model question never touches Hugging Face.
  const calls5: string[] = [];
  await groundAnswer('how do I cook rice on the stove', { search: seoSearch as never, fetcher: makeFetcher(calls5) as never, forceRefresh: true } as never);
  assert.ok(!calls5.some((u) => u.includes('huggingface.co')));
  ok('MRS-05', 'questions that name no open-weight model are left to the ordinary search lane');

  console.log(`\nMODEL REGISTRY SOURCE: ${passed}/5 passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
