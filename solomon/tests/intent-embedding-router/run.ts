#!/usr/bin/env tsx
// EMBEDDING INTENT ROUTER — semantic routing that fits the 8 GB host (server/src/runtime/intent-embedding-router.ts).
//
//   1. the lane catalogue is well-formed and the held-out set never leaks into it
//   2. nearest-neighbour classification (pure, injected vectors): picks the lane, abstains on a weak/ambiguous match
//   3. the exemplar index is embedded once and cached on disk, keyed by embedder + catalogue
//   4. backend choice: static (in-process) by default; nomic never evicts the voice model mid-conversation on the
//      8 GB floor; a failed nomic call falls back to static; an Ollama index is never built on a turn
//   5. the Ollama embedder: bounded index chunks, nomic's classification prefix, one request per query, fail-soft
//   6. the planner: a confident embedding match IS the plan (LOCAL_EMBEDDING, the lane attached) with no model call;
//      the LLM planner is skipped under memory pressure
//   7. measured on the held-out set of the operator's real phrasings with the real static weights (when present):
//      the final governed route never regresses against regex-only, and today's live give-ups are fixed
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const RT = mkdtempSync(join(tmpdir(), 'intent-embedding-router-'));
mkdirSync(join(RT, 'data', 'sqlite'), { recursive: true });
process.env.NODE_ENV = 'test';
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';
process.env.OLLAMA_HOST = 'http://127.0.0.1:9';

let pass = 0;
const median = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? NaN; };
const ok = (name: string, cond: unknown, detail = ''): void => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`); };

/** A deterministic toy embedder: hashed bag of words into 64 dims. Exact phrasings land on themselves. */
function toyVector(text: string): Float32Array {
  const v = new Float32Array(64);
  for (const w of String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i += 1) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[Math.abs(h) % 64]! += 1;
  }
  return v;
}

async function main(): Promise<void> {
  const router = await import('../../server/src/runtime/intent-embedding-router.ts');
  const { INTENT_CATALOGUE } = await import('../../server/src/runtime/intent-route-catalogue.ts');
  const { HELD_OUT } = await import('./heldout.ts');
  const wf = await import('../../server/src/runtime/governed-voice-workflow.ts');
  const planner = await import('../../server/src/runtime/semantic-voice-planner.ts');

  // ── 1) catalogue ──────────────────────────────────────────────────────────────────────────────────────────
  const ROUTES = new Set(['conversation', 'decision', 'crm', 'codegen', 'fabrication', 'connector', 'project', 'research', 'question', 'showcase', 'create', 'render', 'world', 'introspection', 'evidence-recall', 'guarded-mutation', 'unknown']);
  ok('IER-01 every lane has at least 5 exemplars and a real governed route', INTENT_CATALOGUE.every((e) => e.examples.length >= 5 && ROUTES.has(e.route)));
  const allTexts = INTENT_CATALOGUE.flatMap((e) => e.examples.map((t) => t.toLowerCase()));
  ok('IER-02 no exemplar is listed twice', new Set(allTexts).size === allTexts.length, `${allTexts.length} exemplars`);
  const toks = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9']+/g) ?? []);
  const jaccard = (a: Set<string>, b: Set<string>) => { let s = 0; for (const x of a) if (b.has(x)) s += 1; return s / (a.size + b.size - s || 1); };
  const leaks = HELD_OUT.filter((r) => allTexts.some((t) => jaccard(toks(r.text), toks(t)) >= 0.8));
  ok('IER-03 the held-out set never leaks into the catalogue (no row within token-Jaccard 0.8 of an exemplar)', leaks.length === 0, leaks.map((l) => l.text).join(' | '));
  const knownLanes = new Set(INTENT_CATALOGUE.map((e) => e.intent));
  ok('IER-04 every held-out label names a catalogue lane on its route', HELD_OUT.every((r) => r.intents.every((i) => knownLanes.has(i)) && INTENT_CATALOGUE.find((e) => e.intent === r.intents[0])!.route === r.route));

  // ── 2) classification (pure) ──────────────────────────────────────────────────────────────────────────────
  const toyCatalogue = [
    { intent: 'crm.read', route: 'crm' as const, examples: ['show my pipeline', 'which leads are warmest', 'list my open deals'] },
    { intent: 'research.news', route: 'research' as const, examples: ['news today', 'headlines this week', 'breaking news'] },
    { intent: 'question.weather', route: 'question' as const, examples: ['weather in tempe', 'will it rain tomorrow', 'temperature outside'] },
  ];
  let toyCalls = 0;
  const toyEmbedder = { id: 'toy-64', kind: 'static' as const, embed: async (texts: string[]) => { toyCalls += 1; return texts.map(toyVector); } };
  const cacheDir = join(RT, 'cache-a');
  const index = await router.loadIntentIndex(toyEmbedder, { catalogue: toyCatalogue, cacheDir });
  ok('IER-05 the index holds one normalised row per exemplar', index !== null && index.vectors.length === 9 && Math.abs(index.vectors.reduce((n, v) => n + Math.hypot(...v), 0) / 9 - 1) < 1e-5);
  const cal = { temperature: 0.04, minConfidence: 0.5, minScore: 0.35 };
  const hit = router.classifyAgainstIndex(toyVector('which leads are warmest'), index!, cal);
  ok('IER-06 an exemplar phrasing is matched to its lane and route', hit.accepted && hit.intent === 'crm.read' && hit.route === 'crm' && hit.confidence > 0.9, hit.reason);
  ok('IER-07 neighbours are reported best-first with their lane and text', hit.neighbours[0]!.text === 'which leads are warmest' && hit.neighbours.every((n, i, a) => i === 0 || a[i - 1]!.score >= n.score));
  const miss = router.classifyAgainstIndex(toyVector('zebra quantum saxophone'), index!, cal);
  ok('IER-08 an unrelated utterance abstains (no lane, no route)', !miss.accepted && miss.intent === null && miss.route === null, miss.reason);
  const tieIndex = {
    embedderId: 'toy-3', kind: 'static' as const, catalogueHash: 'x', texts: ['a1', 'a2', 'b1', 'b2'], intents: ['lane.a', 'lane.a', 'lane.b', 'lane.b'],
    routes: new Map([['lane.a', 'question' as const], ['lane.b', 'research' as const]]),
    vectors: [Float32Array.from([1, 0, 0]), Float32Array.from([1, 0, 0]), Float32Array.from([0, 1, 0]), Float32Array.from([0, 1, 0])],
  };
  const tie = router.classifyAgainstIndex(Float32Array.from([1, 1, 0]), tieIndex, cal);
  ok('IER-09 a match split evenly between two lanes abstains rather than guessing (strict majority)', !tie.accepted && tie.intent === null && Math.abs(tie.confidence - 0.5) < 1e-6, tie.reason);
  const loo = router.leaveOneOutAccuracy(index!, cal);
  ok('IER-10 leave-one-out over the catalogue is computable (the calibration report)', loo.total === 9 && loo.accepted <= 9 && loo.precision >= 0 && loo.precision <= 1, JSON.stringify(loo));

  // ── 3) disk cache ─────────────────────────────────────────────────────────────────────────────────────────
  const files = readdirSync(cacheDir);
  ok('IER-11 the exemplar vectors are cached on disk, keyed by embedder + catalogue hash', files.length === 1 && files[0]!.startsWith('toy-64-') && files[0]!.endsWith('.json'), files.join(','));
  router.__resetIntentIndexMemo();
  const callsBefore = toyCalls;
  const reloaded = await router.loadIntentIndex(toyEmbedder, { catalogue: toyCatalogue, cacheDir });
  ok('IER-12 a restart reads the disk cache instead of re-embedding', toyCalls === callsBefore && reloaded!.vectors.length === 9 && reloaded!.vectors[4]!.every((x, i) => Math.abs(x - index!.vectors[4]![i]!) < 1e-7));
  await router.loadIntentIndex(toyEmbedder, { catalogue: [...toyCatalogue, { intent: 'decision', route: 'decision' as const, examples: ['should I raise prices'] }], cacheDir });
  ok('IER-13 editing the catalogue re-embeds it (new hash, new cache file)', toyCalls === callsBefore + 1 && readdirSync(cacheDir).length === 2);
  ok('IER-14 the hash covers the embedder too', router.catalogueHash('static-512d') !== router.catalogueHash('ollama:nomic-embed-text'));

  // ── 4) backend choice ─────────────────────────────────────────────────────────────────────────────────────
  const fakeModel = { matrix: new Float32Array(8), dim: 4, vocab: new Map([['[UNK]', 0]]), unkId: 0 };
  const ollamaFake = (id = 'ollama:nomic-embed-text') => ({ id, kind: 'ollama' as const, embed: async () => null });
  const pick = async (deps: Parameters<typeof router.resolveIntentEmbedder>[0]) => router.resolveIntentEmbedder({ ollamaEmbedder: () => ollamaFake(), floorTier: () => true, voiceActive: () => false, ollamaEmbedderResident: async () => false, ...deps });
  ok('IER-15 SOLOMON_INTENT_ROUTER=off disables the router', (await pick({ env: { SOLOMON_INTENT_ROUTER: 'off' }, staticModel: () => fakeModel })).embedder === null);
  const auto = await pick({ env: {}, staticModel: () => fakeModel });
  ok('IER-16 auto: the in-process static embedder when its weights exist (0 MB, never touches Ollama)', auto.embedder?.kind === 'static' && auto.embedder.id === 'static-4d', auto.why);
  const noWeights = await pick({ env: {}, staticModel: () => null });
  ok('IER-17 auto without static weights: no embedder — nothing competes for the one Ollama slot unless opted in', noWeights.embedder === null && noWeights.why === 'static_weights_absent');
  const optIn = await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, staticModel: () => null });
  ok('IER-17b SOLOMON_INTENT_EMBEDDER=nomic: nomic, outside a conversation', optIn.embedder?.kind === 'ollama' && optIn.fallback === null, optIn.why);
  const inVoice = await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, staticModel: () => null, voiceActive: () => true });
  ok('IER-18 8 GB floor, voice window open, nomic not resident: refused (it would evict the voice model)', inVoice.embedder === null && inVoice.why === 'voice_window_would_evict_voice_model');
  const inVoiceNomicPick = await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, staticModel: () => fakeModel, voiceActive: () => true });
  ok('IER-19 even when nomic is the operator\'s pick, mid-conversation on the floor it falls back to static', inVoiceNomicPick.embedder?.kind === 'static', inVoiceNomicPick.why);
  const resident = await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, staticModel: () => fakeModel, voiceActive: () => true, ollamaEmbedderResident: async () => true });
  ok('IER-20 nomic already resident: used (it evicts nothing), static kept as the fallback', resident.embedder?.kind === 'ollama' && resident.fallback?.kind === 'static');
  const bigHost = await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, staticModel: () => null, voiceActive: () => true, floorTier: () => false });
  ok('IER-21 above the 8 GB floor the voice-window rule does not apply', bigHost.embedder?.kind === 'ollama');
  ok('IER-22 static only, weights absent: no embedder (the planner/regex path stands)', (await pick({ env: { SOLOMON_INTENT_EMBEDDER: 'static' }, staticModel: () => null })).embedder === null);

  // A failing nomic call falls back to static within the same turn; an Ollama index is never built inline.
  const staticToy = { matrix: new Float32Array(0), dim: 64, vocab: new Map<string, number>(), unkId: 0 };
  let ollamaIndexCalls = 0;
  const slowOllama = { id: 'ollama:nomic-embed-text', kind: 'ollama' as const, embed: async (texts: string[], purpose: string) => { if (purpose === 'index') { ollamaIndexCalls += 1; await new Promise((r) => setTimeout(r, 30)); return texts.map(toyVector); } return null; } };
  const deps = {
    env: { SOLOMON_INTENT_EMBEDDER: 'nomic' }, catalogue: toyCatalogue, cacheDir: join(RT, 'cache-b'),
    staticModel: () => staticToy as never, ollamaEmbedder: () => slowOllama, floorTier: () => false, voiceActive: () => false,
  };
  // The static fallback here is the toy model2vec shape with an empty vocab: every text is [UNK]-free → zero vector.
  const t0 = Date.now();
  const first = await router.routeIntentByEmbedding('which leads are warmest', deps);
  ok('IER-23 the first nomic turn does not wait for the exemplar index (built in the background)', Date.now() - t0 < 25 && ollamaIndexCalls === 1, `${Date.now() - t0} ms`);
  ok('IER-24 …and abstains or falls back for that turn (never a guess)', first === null || first.accepted === false || first.embedder === 'static-64d');
  await router.__settleIntentIndexBuilds();
  const second = await router.routeIntentByEmbedding('which leads are warmest', deps);
  ok('IER-25 a nomic query that fails falls back to the in-process static embedder', second !== null && second.embedder === 'static-64d', JSON.stringify(second?.embedder));

  // ── 5) the Ollama embedder ────────────────────────────────────────────────────────────────────────────────
  const seen: Array<{ url: string; body: { model: string; input: string[]; keep_alive: string } }> = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    seen.push({ url, body });
    return { ok: true, json: async () => ({ embeddings: body.input.map((t: string) => Array.from(toyVector(t))) }) };
  }) as unknown as typeof fetch;
  const nomic = router.createOllamaIntentEmbedder({ endpoint: 'http://127.0.0.1:11434', fetchImpl });
  const many = await nomic.embed(Array.from({ length: 70 }, (_, i) => `exemplar ${i}`), 'index');
  ok('IER-26 an index build goes in bounded chunks (70 exemplars → 3 requests of ≤32)', many?.length === 70 && seen.length === 3 && seen.every((s) => s.body.input.length <= 32));
  ok("IER-27 nomic's classification task prefix is applied", seen[0]!.body.input[0] === 'classification: exemplar 0' && seen[0]!.body.model === 'nomic-embed-text');
  seen.length = 0;
  const one = await nomic.embed(['hottest leads'], 'query');
  ok('IER-28 a query is one request to /api/embed on the loopback endpoint', one?.length === 1 && seen.length === 1 && seen[0]!.url === 'http://127.0.0.1:11434/api/embed');
  const down = router.createOllamaIntentEmbedder({ endpoint: 'http://127.0.0.1:9', fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch });
  ok('IER-29 Ollama down: null, never a throw', (await down.embed(['x'], 'query')) === null);
  const bad = router.createOllamaIntentEmbedder({ fetchImpl: (async () => ({ ok: true, json: async () => ({ embeddings: [] }) })) as unknown as typeof fetch });
  ok('IER-30 a wrong-shaped response is null', (await bad.embed(['a', 'b'], 'query')) === null);

  // ── 6) the planner ────────────────────────────────────────────────────────────────────────────────────────
  ok('IER-31 the LLM planner does not fit under memory pressure', planner.llmPlannerFits({}, () => true).fits === false && planner.llmPlannerFits({}, () => true).why === 'memory_pressure');
  ok('IER-32 …fits without pressure; SOLOMON_SEMANTIC_LLM_PLANNER=off/on overrides', planner.llmPlannerFits({}, () => false).fits && !planner.llmPlannerFits({ SOLOMON_SEMANTIC_LLM_PLANNER: 'off' }, () => false).fits && planner.llmPlannerFits({ SOLOMON_SEMANTIC_LLM_PLANNER: 'on' }, () => true).fits);
  planner.resetSemanticPlannerBreaker();
  planner.__setSemanticIntentRouterForTests(async (text) => ({
    intent: 'crm.read', route: 'crm', confidence: 0.97, score: 0.8, runnerUp: { intent: 'crm.revenue', score: 0.5 }, neighbours: [], accepted: true,
    reason: `toy match for ${text}`, embedder: 'static-512d', latencyMs: 1,
  }));
  const t1 = Date.now();
  const plan = await planner.planVoiceSemantically('hottest leads');
  ok('IER-33 a confident embedding match IS the plan: route, lane and source recorded', plan?.route === 'crm' && plan.intent === 'crm.read' && plan.source === 'LOCAL_EMBEDDING' && plan.confidence === 0.97);
  ok('IER-34 …without any model call (the unreachable Ollama is never asked)', Date.now() - t1 < 1000 && planner.semanticPlannerBreakerOpen() === false, `${Date.now() - t1} ms`);
  ok('IER-35 the plan still goes through chooseWorkflowRoute: it rescues the regex give-up …', wf.chooseWorkflowRoute('unknown', plan!.route, plan!.confidence, { transcript: 'hottest leads', regexReason: 'no-match' }) === 'crm');
  ok('IER-36 … but never overrides a concrete regex route', wf.chooseWorkflowRoute('research', 'introspection', 0.99, { transcript: 'x', regexReason: 'engine' }) === 'research');
  ok('IER-36b a rescue-only (embedding) plan never replaces the substantive-subject fallback, however confident: a remark about a promo video is not a showcase render', wf.chooseWorkflowRoute('question', 'showcase', 0.9995, { transcript: 'the promo video was too long', regexReason: 'substantive-fallback', rescueOnly: true }) === 'question');
  ok('IER-36c …while a rescue-only plan still rescues a give-up, and the LLM planner keeps its override', wf.chooseWorkflowRoute('unknown', 'crm', 0.99, { transcript: 'hottest leads', regexReason: 'no-match', rescueOnly: true }) === 'crm'
    && wf.chooseWorkflowRoute('question', 'showcase', 0.9, { transcript: 'the promo video was too long', regexReason: 'substantive-fallback' }) === 'showcase');
  const viaWorkflow = (rescueOnly: boolean) => wf.processGovernedVoiceWorkflow({ tenantId: 't', userId: 'u', transcript: 'the flyer came out great', mode: 'voice', semanticRoute: 'create', semanticConfidence: 0.97, semanticRescueOnly: rescueOnly }).workflowRoute;
  ok('IER-36d end to end through processGovernedVoiceWorkflow: semanticRescueOnly keeps "the flyer came out great" off the create lane', viaWorkflow(true) !== 'create' && viaWorkflow(false) === 'create', `${viaWorkflow(true)} vs ${viaWorkflow(false)}`);
  planner.__setSemanticIntentRouterForTests(async () => ({ intent: null, route: null, confidence: 0.3, score: 0.2, runnerUp: null, neighbours: [], accepted: false, reason: 'abstained', embedder: 'static-512d', latencyMs: 1 }));
  const { engageHeavyJobDeferral } = await import('../../server/src/runtime/memory-pressure-guardrail.ts');
  engageHeavyJobDeferral(5_000);
  const t2 = Date.now();
  ok('IER-37 the router abstains under memory pressure: no LLM call, the regex route stands (null), fast', (await planner.planVoiceSemantically('tell me something')) === null && Date.now() - t2 < 200 && planner.semanticPlannerBreakerOpen() === false, `${Date.now() - t2} ms`);
  planner.__setSemanticIntentRouterForTests(null);
  planner.resetSemanticPlannerBreaker();

  // ── 7) measured on the operator's real phrasings (needs the real static weights) ─────────────────────────────
  const weightsDir = [process.env.SOLOMON_STATIC_EMBEDDING_DIR, join(homedir(), 'Library/Application Support/solomon-desktop/runtime/data/models/static-embedding')]
    .find((d) => d && existsSync(join(d, 'model.safetensors')));
  if (!weightsDir) {
    console.log('  SKIP IER-38..41 (no model2vec weights on this host: set SOLOMON_STATIC_EMBEDDING_DIR to measure)');
  } else {
    const { loadStaticModel } = await import('../../server/src/intelligence/static-embedding.ts');
    const loaded = loadStaticModel(weightsDir);
    const emb = router.createStaticIntentEmbedder(loaded.model!);
    const real = (await router.loadIntentIndex(emb, { cacheDir: join(RT, 'cache-real') }))!;
    let regexRight = 0; let afterRight = 0; let accepted = 0; let acceptedRight = 0; let laneRight = 0; let worst = 0;
    const times: number[] = [];
    const regressions: string[] = [];
    for (const row of HELD_OUT) {
      const regex = wf.inferWorkflowRouteDetailed(row.text, 'UNKNOWN');
      const t = performance.now();
      const d = router.classifyAgainstIndex((await emb.embed([row.text], 'query'))![0]!, real);
      times.push(performance.now() - t);
      worst = Math.max(worst, times.at(-1)!);
      const after = wf.chooseWorkflowRoute(regex.route, d.route ?? undefined, d.confidence, { transcript: row.text, regexReason: regex.reason, rescueOnly: true });
      if (regex.route === row.route) regexRight += 1;
      if (after === row.route) afterRight += 1;
      if (regex.route === row.route && after !== row.route) regressions.push(row.text);
      if (d.accepted) { accepted += 1; if (d.route === row.route) acceptedRight += 1; }
      if (d.intent && row.intents.includes(d.intent)) laneRight += 1;
    }
    const n = HELD_OUT.length;
    console.log(`  held-out (${n} real phrasings): regex-only route ${regexRight}/${n}; regex + static embedding plan ${afterRight}/${n}; embedding accepted ${accepted}/${n}, route right when it answers ${acceptedRight}/${accepted}; lane right ${laneRight}/${n}; query median ${median(times).toFixed(2)} ms, slowest ${worst.toFixed(2)} ms`);
    ok('IER-38 the embedding plan never turns a correct regex route wrong on the held-out set', regressions.length === 0, regressions.join(' | '));
    ok('IER-39 the final governed route improves on regex-only', afterRight > regexRight, `${regexRight} → ${afterRight} of ${n}`);
    let rescued = true;
    for (const text of ['scan it', 'hottest leads']) {
      const regex = wf.inferWorkflowRouteDetailed(text, 'UNKNOWN');
      const d = router.classifyAgainstIndex((await emb.embed([text], 'query'))![0]!, real);
      const after = wf.chooseWorkflowRoute(regex.route, d.route ?? undefined, d.confidence, { transcript: text, regexReason: regex.reason, rescueOnly: true });
      if (regex.route === HELD_OUT.find((r) => r.text === text)!.route || after !== HELD_OUT.find((r) => r.text === text)!.route) rescued = false;
    }
    ok("IER-40 today's live give-ups are rescued: 'scan it' → question (God's Eye), 'hottest leads' → crm", rescued);
    // A contact's name is not an intent: with client/contact names in the exemplars a money request to a named person
    // was rescued into the email reader (connector) and a bare name into a CRM write.
    const misled: string[] = [];
    for (const text of ['send 200 dollars to Yordan', 'pay Brent', 'Yordan', 'Maskadores']) {
      const regex = wf.inferWorkflowRouteDetailed(text, 'UNKNOWN');
      const d = router.classifyAgainstIndex((await emb.embed([text], 'query'))![0]!, real);
      const after = wf.chooseWorkflowRoute(regex.route, d.route ?? undefined, d.confidence, { transcript: text, regexReason: regex.reason, rescueOnly: true });
      if (after === 'connector' || after === 'crm') misled.push(`${text} → ${after} (${d.intent})`);
    }
    ok('IER-40b a contact or client name alone never picks the lane (no names in the exemplars)', misled.length === 0, misled.join(' | '));
    ok('IER-41 when the router answers, its route is right at least 80% of the time; a query costs ~1 ms (median < 3 ms, worst < 50 ms) against the LLM planner\'s ~2 s', accepted > 0 && acceptedRight / accepted >= 0.8 && median(times) < 3 && worst < 50, `${(100 * acceptedRight / accepted).toFixed(1)}%, median ${median(times).toFixed(2)} ms`);
  }

  console.log(`\nINTENT-EMBEDDING-ROUTER: ${pass}/${pass} checks passed.`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
