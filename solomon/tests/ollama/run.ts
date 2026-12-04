#!/usr/bin/env tsx
import {
  estimateModelFootprintGb,
  getSovereignOllamaReadiness,
  hostModelBudgetGb,
  isNonCommercialModel,
  isQuantizedKvCacheIncompatibleModel,
  modelFitsHost,
  runSovereignOllamaReasoning,
  selectOllamaModel,
} from '../../server/src/runtime/sovereign-ollama-orchestrator.js';
import { ollamaHttpErrorDetail, releaseOllamaResidency } from '../../server/src/runtime/ollama-local-provider.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON OLLAMA ORCHESTRATION VALIDATION');
  console.log('============================================================\n');

  // A large host (explicit) so these exercise PREFERENCE logic, not RAM fitting.
  const BIG = 64;
  check(
    'OLL-01 codegen model selection prefers qwen coder when installed',
    selectOllamaModel('codegen', ['llama3.2', 'qwen2.5-coder:7b'], BIG) === 'qwen2.5-coder:7b',
    `selected=${selectOllamaModel('codegen', ['llama3.2', 'qwen2.5-coder:7b'], BIG)}`,
  );

  check(
    'OLL-01B codegen model selection prefers the modern Qwen3 coder family',
    selectOllamaModel('codegen', ['qwen2.5-coder:7b', 'qwen3-coder:30b'], BIG) === 'qwen3-coder:30b',
    `selected=${selectOllamaModel('codegen', ['qwen2.5-coder:7b', 'qwen3-coder:30b'], BIG)}`,
  );

  check(
    'OLL-01C codegen prefers owned Seed-Coder and NEVER selects the non-commercial qwen2.5-coder:3b',
    selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'seed-coder:8b', 'qwen2.5-coder:7b'], BIG) === 'seed-coder:8b'
      && selectOllamaModel('codegen', ['qwen2.5-coder:3b'], BIG) !== 'qwen2.5-coder:3b',
    `owned-wins=${selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'seed-coder:8b', 'qwen2.5-coder:7b'], BIG)} only3b=${selectOllamaModel('codegen', ['qwen2.5-coder:3b'], BIG)}`,
  );

  // Homebrew's `brew services` Ollama (what install.sh starts on macOS) runs OLLAMA_KV_CACHE_TYPE=q8_0; granite-code:3b's
  // key head size (80) is not a multiple of the q8_0 block (32), so it cannot load there and every request is HTTP 500.
  check(
    'OLL-01L codegen never auto-selects granite-code:3b (cannot load on a q8_0 KV cache); larger granite builds still win',
    selectOllamaModel('codegen', ['granite-code:3b', 'qwen2.5-coder:1.5b'], 8) === 'qwen2.5-coder:1.5b'
      && selectOllamaModel('codegen', ['granite-code:3b'], 8) !== 'granite-code:3b'
      && selectOllamaModel('codegen', ['granite-code:8b', 'qwen2.5-coder:1.5b'], BIG) === 'granite-code:8b'
      && isQuantizedKvCacheIncompatibleModel('granite-code:3b-instruct-q4_K_M')
      && !isQuantizedKvCacheIncompatibleModel('granite-code:34b') && !isQuantizedKvCacheIncompatibleModel('granite-code:8b'),
    `8gb=${selectOllamaModel('codegen', ['granite-code:3b', 'qwen2.5-coder:1.5b'], 8)} only3b=${selectOllamaModel('codegen', ['granite-code:3b'], 8)} big=${selectOllamaModel('codegen', ['granite-code:8b', 'qwen2.5-coder:1.5b'], BIG)}`,
  );
  {
    const loadError = await ollamaHttpErrorDetail(new Response(JSON.stringify({ error: 'llama-server process has terminated: exit status 1: K cache type q8_0 with block size 32 does not divide n_embd_head_k=80\n' }), { status: 500 }));
    const bare = await ollamaHttpErrorDetail(new Response('', { status: 502 }));
    check(
      'OLL-01M an Ollama HTTP failure carries Ollama\'s own error text (single line), not a bare status',
      loadError.startsWith('HTTP 500: llama-server process has terminated') && loadError.includes('n_embd_head_k=80') && !loadError.includes('\n') && bare === 'HTTP 502',
      `loadError=${loadError} bare=${bare}`,
    );
  }

  check(
    'OLL-01J codegen prefers the Apache-2.0 granite-code coder, and the licence gate keeps the non-commercial 3B unreachable even as a last-resort fallback',
    // (a) 3B installed alongside the Apache-2.0 granite coder → the Apache coder is chosen, the 3B never is.
    selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'granite-code:8b'], 32) === 'granite-code:8b'
      // (b) GATE-SENSITIVE: on an 8 GB host the 8B granite does NOT fit, so the only size-eligible
      // install is the non-commercial 3B — yet the licence gate still refuses it and fails closed to
      // the Apache-2.0 fallback tag. Delete the isNonCommercialModel() filter and this returns
      // 'qwen2.5-coder:3b' (pickBestGeneralModel picks it), so this assertion FAILS — proving the gate.
      && selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'granite-code:8b'], 8) === 'qwen2.5-coder:1.5b'
      && selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'granite-code:8b'], 8) !== 'qwen2.5-coder:3b',
    `big-3b+granite=${selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'granite-code:8b'], 32)} small-3b+granite=${selectOllamaModel('codegen', ['qwen2.5-coder:3b', 'granite-code:8b'], 8)}`,
  );

  // ── PHASE-1 8GB MODEL PIN (density: one resident chat model, no dual-model thrash) ──
  check(
    'OLL-PIN-1 on an 8GB host every chat task pins to the single resident qwen3:0.6b even when a bigger fitting model is installed — a second chat model can never load and thrash (the voice-lag root cause)',
    selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 8) === 'qwen3:0.6b'
      && selectOllamaModel('planning', ['qwen3:0.6b', 'qwen3.5:2b'], 8) === 'qwen3:0.6b'
      && selectOllamaModel('quality_background', ['qwen3:0.6b', 'qwen3.5:2b'], 8) === 'qwen3:0.6b',
    `reasoning=${selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 8)} planning=${selectOllamaModel('planning', ['qwen3:0.6b', 'qwen3.5:2b'], 8)}`,
  );

  check(
    'OLL-PIN-2 the pin is REVERSIBLE — on a large host the same chat task takes the normal registry preference (qwen3:1.7b), so better hardware unwinds the pin with zero code change',
    selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 64) === 'qwen3:1.7b',
    `big-host=${selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 64)}`,
  );

  check(
    'OLL-PIN-3 codegen is EXEMPT from the pin — on 8GB it still selects the coder-tier model (loaded mutex-exclusive during a burst), never the 0.6b chat model',
    selectOllamaModel('codegen', ['qwen3:0.6b', 'qwen2.5-coder:1.5b'], 8) === 'qwen2.5-coder:1.5b',
    `codegen-8gb=${selectOllamaModel('codegen', ['qwen3:0.6b', 'qwen2.5-coder:1.5b'], 8)}`,
  );

  check(
    'OLL-PIN-4 SOLOMON_NO_MODEL_PIN=1 disables the pin explicitly (operator escape hatch) — capability, not a locked door',
    (() => {
      process.env.SOLOMON_NO_MODEL_PIN = '1';
      const off = selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 8);
      delete process.env.SOLOMON_NO_MODEL_PIN;
      const on = selectOllamaModel('general_reasoning', ['qwen3:0.6b', 'qwen3:1.7b'], 8);
      return off === 'qwen3:1.7b' && on === 'qwen3:0.6b';
    })(),
    'disabled→normal(1.7b), enabled→pinned(0.6b)',
  );

  // ── PHASE-5: heavy-media residency release is FAIL-SOFT (a render must never fail on it) ──
  check(
    'OLL-P5 releaseOllamaResidency never throws and returns { released: string[] } even when Ollama is unreachable — a Godot render frees model memory best-effort, never blocking on the courtesy',
    await (async () => { try { const r = await releaseOllamaResidency(1000); return Array.isArray(r.released); } catch { return false; } })(),
    'no-throw + released is an array',
  );

  check(
    'OLL-01K the licence gate blocks the SAME non-commercial weights under Ollama variant/quant tags (:3b-instruct, :3b-instruct-q4_K_M, :3b-base), not only the bare :3b tag; different sizes stay allowed',
    isNonCommercialModel('qwen2.5-coder:3b-instruct')
      && isNonCommercialModel('qwen2.5-coder:3b-instruct-q4_K_M')
      && isNonCommercialModel('qwen2.5-coder:3b-base')
      // different sizes are the Apache-2.0 tiers and must NOT be falsely denied:
      && !isNonCommercialModel('qwen2.5-coder:1.5b')
      && !isNonCommercialModel('qwen2.5-coder:30b')
      && !isNonCommercialModel('qwen2.5-coder:7b')
      // behavioural: a variant-tagged 3B installed on an 8 GB host (granite does not fit) is refused
      // and fails closed to the Apache-2.0 fallback, never the non-commercial variant.
      && selectOllamaModel('codegen', ['qwen2.5-coder:3b-instruct', 'granite-code:8b'], 8) === 'qwen2.5-coder:1.5b'
      && selectOllamaModel('codegen', ['qwen2.5-coder:3b-instruct-q4_K_M'], 8) !== 'qwen2.5-coder:3b-instruct-q4_K_M',
    `variant-denied=${isNonCommercialModel('qwen2.5-coder:3b-instruct')} 7b-allowed=${!isNonCommercialModel('qwen2.5-coder:7b')} sel-variant-8gb=${selectOllamaModel('codegen', ['qwen2.5-coder:3b-instruct', 'granite-code:8b'], 8)}`,
  );

  // Compaction doctrine: fit the model to the machine, never crash it.
  const all = ['qwen3-coder:30b', 'seed-coder:8b', 'qwen2.5-coder:7b', 'qwen2.5-coder:1.5b'];
  check(
    'OLL-01D an 8GB host gets the compressed 1.5B and NEVER an oversized 7B/8B/30B',
    selectOllamaModel('codegen', all, 8) === 'qwen2.5-coder:1.5b'
      && estimateModelFootprintGb('seed-coder:8b') > hostModelBudgetGb(8)
      && estimateModelFootprintGb('qwen2.5-coder:1.5b') <= hostModelBudgetGb(8),
    `8GB-selected=${selectOllamaModel('codegen', all, 8)} budget=${hostModelBudgetGb(8).toFixed(1)}GB`,
  );

  check(
    'OLL-01E model tiers scale with host memory (8/16/32 GB)',
    selectOllamaModel('codegen', all, 8) === 'qwen2.5-coder:1.5b'
      && selectOllamaModel('codegen', all, 16) === 'seed-coder:8b'
      && selectOllamaModel('codegen', all, 32) === 'qwen3-coder:30b',
    `8=${selectOllamaModel('codegen', all, 8)} 16=${selectOllamaModel('codegen', all, 16)} 32=${selectOllamaModel('codegen', all, 32)}`,
  );

  check(
    'OLL-01F an oversized model is never selected even if it is the only one installed on a small host',
    selectOllamaModel('codegen', ['qwen3-coder:30b'], 8) !== 'qwen3-coder:30b',
    `only30b-on-8GB=${selectOllamaModel('codegen', ['qwen3-coder:30b'], 8)}`,
  );

  check(
    'OLL-01G size-less owned tags resolve to their real family footprint (not a blanket default)',
    estimateModelFootprintGb('qwen3-coder:latest') > 16
      && estimateModelFootprintGb('seed-coder') > hostModelBudgetGb(8)
      && estimateModelFootprintGb('seed-coder') <= hostModelBudgetGb(16)
      && estimateModelFootprintGb('mystery-model') === 4.5,
    `qwen3-coder:latest=${estimateModelFootprintGb('qwen3-coder:latest').toFixed(1)} seed-coder=${estimateModelFootprintGb('seed-coder').toFixed(1)} unknown=${estimateModelFootprintGb('mystery-model')}`,
  );

  check(
    'OLL-01H a size-less huge owned tag is NOT selected onto a 16GB host',
    selectOllamaModel('codegen', ['qwen3-coder:latest', 'seed-coder'], 16) === 'seed-coder',
    `16GB-pick=${selectOllamaModel('codegen', ['qwen3-coder:latest', 'seed-coder'], 16)}`,
  );

  check(
    'OLL-01I Ollama-reported on-disk size is authoritative over the parameter estimate',
    modelFitsHost('tiny:1b', 8, 10e9) === false // reported 10GB → does NOT fit 8GB despite the "1b" tag
      && modelFitsHost('huge:30b', 8, 0.5e9) === true // reported 0.5GB → fits despite the "30b" tag
      && selectOllamaModel('codegen', ['qwen2.5-coder:7b'], 8, { 'qwen2.5-coder:7b': 0.8e9 }) === 'qwen2.5-coder:7b',
    `tiny-reported-huge-fits8=${modelFitsHost('tiny:1b', 8, 10e9)} huge-reported-tiny-fits8=${modelFitsHost('huge:30b', 8, 0.5e9)}`,
  );

  check(
    'OLL-02 general reasoning model selection prefers llama family when installed',
    selectOllamaModel('general_reasoning', ['qwen2.5-coder:7b', 'llama3.1']) === 'llama3.1',
    `selected=${selectOllamaModel('general_reasoning', ['qwen2.5-coder:7b', 'llama3.1'])}`,
  );

  const originalEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
  process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';
  const unavailable = await getSovereignOllamaReadiness();
  check(
    'OLL-03 unavailable Ollama is explicit and non-crashing',
    unavailable.states.includes('OLLAMA_UNAVAILABLE') && unavailable.states.includes('EXTERNAL_AI_OPTIONAL_ONLY'),
    `states=${unavailable.states.join(',')} endpoint=${unavailable.endpoint}`,
  );

  const fallback = await runSovereignOllamaReasoning({
    prompt: 'Return one governed sentence.',
    task: 'general_reasoning',
    deterministicFallback: 'AI_UNAVAILABLE: deterministic local fallback used.',
  });
  check(
    'OLL-04 unavailable Ollama returns deterministic fallback without cloud fallback',
    fallback.provenance === 'DETERMINISTIC_LOCAL'
      && fallback.warningFlags.includes('NO_SILENT_EXTERNAL_AI_FALLBACK')
      && fallback.response.includes('AI_UNAVAILABLE'),
    `provenance=${fallback.provenance} warnings=${fallback.warningFlags.join(',')}`,
  );

  if (originalEndpoint === undefined) {
    delete process.env.SOLOMON_OLLAMA_ENDPOINT;
  } else {
    process.env.SOLOMON_OLLAMA_ENDPOINT = originalEndpoint;
  }

  const live = await getSovereignOllamaReadiness();
  check(
    'OLL-05 live Ollama readiness is truthfully reported',
    live.states.includes('OLLAMA_READY') || live.states.includes('OLLAMA_UNAVAILABLE'),
    `states=${live.states.join(',')} models=${live.models.length}`,
  );

  const failed = results.filter((r) => !r.pass);
  console.log('\n============================================================');
  console.log(`  OLLAMA: ${results.length - failed.length}/${results.length} PASSED | ${failed.length} FAILED`);
  console.log('============================================================\n');
  if (failed.length > 0) process.exit(1);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
