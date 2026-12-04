#!/usr/bin/env tsx
// MEASURE the routers on the held-out set of real phrasings (heldout.ts). Not part of run-all: the nomic and LLM
// columns call the live local Ollama (one request at a time). The static column needs only the model2vec weights.
//
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/intent-embedding-router/measure.ts [--nomic] [--llm] [--rows]
//
//   regex     inferWorkflowRoute alone — what runs live whenever the LLM planner cannot fit (its breaker opens)
//   +static   chooseWorkflowRoute(regex, static embedding plan) — the new default path
//   +nomic    the same with nomic-embed-text (Ollama /api/embed)
//   +llm      the same with the qwen3:0.6b structured planner (the old path, when it does not time out)
//
// --nomic leaves nomic-embed-text resident with keep_alive 0 afterwards (it is unloaded at the end).
import { mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-intent-measure-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const { HELD_OUT } = await import('./heldout.ts');
  const wf = await import('../../server/src/runtime/governed-voice-workflow.ts');
  const router = await import('../../server/src/runtime/intent-embedding-router.ts');
  const { loadStaticModel } = await import('../../server/src/intelligence/static-embedding.ts');

  const weightsDir = [process.env.SOLOMON_STATIC_EMBEDDING_DIR, join(homedir(), 'Library/Application Support/solomon-desktop/runtime/data/models/static-embedding')]
    .find((d) => d && existsSync(join(d, 'model.safetensors')));

  type Col = { name: string; route: (text: string) => Promise<{ route?: string; confidence?: number; intent?: string | null; ms: number } | null> };
  const cols: Col[] = [];
  if (weightsDir) {
    const loaded = loadStaticModel(weightsDir);
    if (loaded.ok && loaded.model) {
      const emb = router.createStaticIntentEmbedder(loaded.model);
      const t0 = performance.now();
      const index = await router.loadIntentIndex(emb, { cacheDir: join(runtimeRoot, 'cache') });
      console.log(`static index: ${index!.vectors.length} exemplars in ${(performance.now() - t0).toFixed(1)} ms; LOO`, router.leaveOneOutAccuracy(index!));
      cols.push({ name: '+static', route: async (text) => { const t = performance.now(); const v = (await emb.embed([text], 'query'))![0]!; const d = router.classifyAgainstIndex(v, index!); return { route: d.route ?? undefined, confidence: d.confidence, intent: d.intent, ms: performance.now() - t }; } });
    }
  }
  if (args.has('--nomic')) {
    const emb = router.createOllamaIntentEmbedder({ keepAlive: '2m' });
    const t0 = performance.now();
    const index = await router.loadIntentIndex(emb, { cacheDir: join(runtimeRoot, 'cache') });
    if (index) {
      console.log(`nomic index: ${index.vectors.length} exemplars in ${(performance.now() - t0).toFixed(0)} ms (bounded /api/embed chunks); LOO`, router.leaveOneOutAccuracy(index));
      cols.push({ name: '+nomic', route: async (text) => { const t = performance.now(); const v = (await emb.embed([text], 'query'))?.[0]; if (!v) return null; const d = router.classifyAgainstIndex(v, index); return { route: d.route ?? undefined, confidence: d.confidence, intent: d.intent, ms: performance.now() - t }; } });
    } else console.log('nomic: Ollama could not embed — column skipped');
  }
  if (args.has('--llm')) {
    const ROUTES = ['conversation','decision','crm','codegen','fabrication','connector','project','research','question','showcase','create','introspection','guarded-mutation','unknown'];
    const schema = { type: 'object', additionalProperties: false, required: ['route','subject','confidence'], properties: { route: { type: 'string', enum: ROUTES }, subject: { type: 'string', enum: ['SOLOMON_CAPABILITIES','PRODUCTS','GENERAL'] }, confidence: { type: 'number', minimum: 0, maximum: 1 } } };
    cols.push({ name: '+llm0.6b', route: async (text) => {
      // The planner's own prompt (semantic-voice-planner.ts), with no local-context excerpts.
      const prompt = `Classify by meaning using normal college-level human interaction and the supplied local context. Routes: conversation, decision, crm, codegen, fabrication, connector, project, research, question, showcase, unknown. Connector means work in an external application such as Clover, Google Drive, Gmail, Calendar, or Sheets. Showcase means a commercial, advertisement, reel, or promo video. Introspection means a question about Solomon's OWN build/release state, gaps, proofs, or what is blocking the release. Subject SOLOMON_CAPABILITIES means it demonstrates what I can do; PRODUCTS means merchant items; otherwise GENERAL. Keyword-nominated knowledge shards (candidates only, never authority): []. Local context: [] Request: ${JSON.stringify(text)}`;
      const t = performance.now();
      try {
        const r = await fetch('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen3:0.6b', prompt, stream: false, think: false, format: schema, keep_alive: '10m', options: { temperature: 0, num_ctx: 4096, num_predict: 64 } }), signal: AbortSignal.timeout(30_000) });
        const j = await r.json() as { response?: string };
        const v = JSON.parse(String(j.response)) as { route: string; confidence: number };
        return { route: v.route, confidence: Number(v.confidence), ms: performance.now() - t };
      } catch { return { ms: performance.now() - t }; }
    } });
  }

  const stats: Record<string, { routeOk: number; intentOk: number; accepted: number; ms: number[] }> = { regex: { routeOk: 0, intentOk: 0, accepted: 0, ms: [] } };
  for (const c of cols) { stats[c.name] = { routeOk: 0, intentOk: 0, accepted: 0, ms: [] }; stats[`${c.name} alone`] = { routeOk: 0, intentOk: 0, accepted: 0, ms: [] }; }
  for (const row of HELD_OUT) {
    const t0 = performance.now();
    const regex = wf.inferWorkflowRouteDetailed(row.text, 'UNKNOWN');
    stats.regex.ms.push(performance.now() - t0);
    const regexOk = regex.route === row.route;
    if (regexOk) stats.regex.routeOk += 1;
    const line = [`${regexOk ? '✓' : '✗'} regex=${regex.route}(${regex.reason})`];
    for (const c of cols) {
      const r = await c.route(row.text);
      const s = stats[c.name]!; const alone = stats[`${c.name} alone`]!;
      if (r) { s.ms.push(r.ms); alone.ms.push(r.ms); }
      const planRoute = r?.route as never;
      // An embedding plan is rescue-only in production (semanticRescueOnly); the LLM planner's is not.
      const chosen = wf.chooseWorkflowRoute(regex.route, planRoute || undefined, r?.confidence, { transcript: row.text, regexReason: regex.reason, rescueOnly: c.name !== '+llm0.6b' });
      if (chosen === row.route) s.routeOk += 1;
      if (r?.route) { alone.accepted += 1; if (r.route === row.route) alone.routeOk += 1; }
      if (r?.intent && row.intents.includes(r.intent)) alone.intentOk += 1;
      line.push(`${chosen === row.route ? '✓' : '✗'} ${c.name}=${chosen}${r?.intent !== undefined ? `[${r.intent ?? 'abstain'} p=${r.confidence?.toFixed(2)}]` : r?.route ? `[${r.route} c=${r.confidence}]` : '[none]'}`);
    }
    if (args.has('--rows')) console.log(`${line.join('  ')}  :: ${row.text.slice(0, 70)}${row.live ? `  (LIVE: ${row.live})` : ''}`);
  }
  const n = HELD_OUT.length;
  const pct = (x: number) => `${((100 * x) / n).toFixed(1)}%`;
  const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]!; };
  console.log(`\nheld-out rows: ${n} (${HELD_OUT.filter((r) => r.live).length} live misroutes of 2026-10-06)`);
  for (const [name, s] of Object.entries(stats)) {
    if (name.endsWith('alone')) console.log(`  ${name.padEnd(16)} accepted ${s.accepted}/${n}; route right when it answers ${s.accepted ? ((100 * s.routeOk) / s.accepted).toFixed(1) : '-'}%; lane (intent) right ${pct(s.intentOk)} of all rows; median ${median(s.ms).toFixed(2)} ms`);
    else console.log(`  ${name.padEnd(16)} final route correct ${s.routeOk}/${n} = ${pct(s.routeOk)}; median ${median(s.ms).toFixed(2)} ms`);
  }
  if (args.has('--nomic')) await fetch('http://127.0.0.1:11434/api/generate', { method: 'POST', body: JSON.stringify({ model: 'nomic-embed-text', keep_alive: 0 }) }).catch(() => undefined);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
