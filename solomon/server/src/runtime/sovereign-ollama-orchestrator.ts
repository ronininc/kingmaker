import { getOllamaEndpoint, getOllamaLocalProviderStatus, pickBestGeneralModel, runOllamaLocalReasoning } from './ollama-local-provider.js';
import { detectModelHostMemoryGb } from './model-memory.js';
import { verifyModelLicenceIdentity, type ModelLicenceVerdict } from './model-licence-identity.js';
import { adoptedRoleModel } from './model-trials/role-adoption.js';
import {
  estimateModelFootprintGb,
  hostModelBudgetGb,
  detectHostMemoryGb,
  modelFootprintGb,
  modelFitsHost,
} from './host-capacity.js';

export type OllamaReadinessState =
  | 'OLLAMA_READY'
  | 'OLLAMA_UNAVAILABLE'
  | 'LOCAL_REASONING_ACTIVE'
  | 'EXTERNAL_AI_OPTIONAL_ONLY';

export type OllamaTaskKind =
  | 'voice_reflex'
  | 'general_reasoning'
  | 'codegen'
  | 'planning'
  | 'verification'
  | 'quality_background';

export interface OllamaModelCapability {
  task: OllamaTaskKind;
  preferredModels: string[];
  fallbackModel: string;
}

export interface SovereignReasoningResult {
  ok: boolean;
  provenance: 'LOCAL_OLLAMA' | 'DETERMINISTIC_LOCAL' | 'LOCAL_PROVIDER_UNAVAILABLE';
  model: string | null;
  endpoint: string;
  response: string;
  warningFlags: string[];
  confidenceCalibration: {
    confidence: number;
    basis: string;
  };
  error?: string;
}

export const OLLAMA_MODEL_CAPABILITY_REGISTRY: OllamaModelCapability[] = [
  {
    task: 'voice_reflex',
    preferredModels: ['qwen3:0.6b', 'qwen2.5:0.5b', 'qwen3:1.7b'],
    fallbackModel: 'qwen3:0.6b',
  },
  {
    // OWNERSHIP: only permissively-licensed (MIT/Apache-2.0/BSD/ISC) coder models
    // are eligible — the product must ship without a licence that locks it away.
    // Order = descending capability. selectOllamaModel drops any model too large for
    // the host by REAL on-disk size, then returns the FIRST list entry that is
    // installed AND fits — so the actual pick depends on the install set, not the
    // labels below. Sizes are the family's largest common build; a bare tag (e.g.
    // `granite-code`) matches WHATEVER granite size is installed, so a small
    // installed build of an upper-tier family can win on a small host:
    //   qwen3-coder       -> Qwen3-Coder-30B-A3B-Instruct (Apache-2.0), 32 GB+ build
    //   seed-coder        -> Seed-Coder-8B-Instruct (MIT), 16 GB+ build
    //   granite-code      -> IBM Granite-Code-Instruct (Apache-2.0); bare tag → any
    //                        installed size EXCEPT :3b (it cannot load on a quantized
    //                        KV cache — QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS)
    //   qwen2.5-coder:7b  -> Qwen2.5-Coder-7B-Instruct (Apache-2.0), 16 GB build
    //   qwen2.5-coder:1.5b-> Qwen2.5-Coder-1.5B-Instruct (Apache-2.0), 8 GB / phone
    // Concretely on an 8 GB box: qwen3-coder/seed-coder/qwen2.5-coder:7b are dropped
    // (too big) and granite-code:3b is skipped, so qwen2.5-coder:1.5b is the 8 GB coder.
    // Only permissive coder tags are listed: bare `qwen2.5-coder` (would match the
    // non-commercial :3b), `deepseek-coder` (custom DeepSeek licence) and
    // `codellama` (Llama community licence) are deliberately excluded — none are
    // MIT/Apache-2.0/BSD/ISC. The non-commercial qwen2.5-coder:3b is additionally
    // denied at selection time (see NON_COMMERCIAL_MODEL_DENYLIST) so it can never
    // be reached even through the generic fallback.
    task: 'codegen',
    preferredModels: ['qwen3-coder', 'seed-coder', 'granite-code', 'qwen2.5-coder:7b', 'qwen2.5-coder:1.5b'],
    fallbackModel: 'qwen2.5-coder:1.5b',
  },
  {
    task: 'general_reasoning',
    preferredModels: ['qwen3:1.7b', 'qwen3:1.5b', 'llama3.2:1b', 'qwen3:0.6b', 'llama3.2'],
    fallbackModel: 'qwen3:0.6b',
  },
  {
    task: 'planning',
    preferredModels: ['qwen3.5:2b', 'qwen3:1.7b', 'llama3.2', 'qwen3:0.6b'],
    fallbackModel: 'qwen3:0.6b',
  },
  {
    // The non-commercial qwen2.5-coder:3b is retired here too; seed-coder (MIT)
    // and qwen2.5-coder:7b (Apache-2.0) are the owned coder options for review.
    task: 'verification',
    preferredModels: ['llama3.2', 'llama3.1', 'qwen3-coder', 'seed-coder', 'qwen2.5-coder:7b'],
    fallbackModel: 'llama3.2',
  },
  {
    task: 'quality_background',
    preferredModels: ['qwen3.5:2b', 'qwen3:1.7b', 'qwen3:0.6b'],
    fallbackModel: 'qwen3:0.6b',
  },
];

/**
 * Model tags whose WEIGHTS are not licensed for commercial use and therefore must
 * never be auto-selected in a product the owner ships. Enforced at selection time
 * so a non-commercial model can never be reached — not through a preferred entry,
 * and not through the generic fallback — even if it is the only thing installed.
 * `qwen2.5-coder:3b` weights are the `qwen-research` (non-commercial) licence; the
 * Apache-2.0 1.5B/7B tiers and the MIT Seed-Coder are the owned replacements.
 */
export const NON_COMMERCIAL_MODEL_DENYLIST = ['qwen2.5-coder:3b'];

/**
 * Whether a model tag is on the non-commercial denylist. Matches the base tag AND any
 * Ollama variant/quant tag of the SAME weights: `qwen2.5-coder:3b`, `:3b-instruct`,
 * `:3b-instruct-q4_K_M`, `:3b-base`, or an extra `:digest` are all the same
 * non-commercial model, so a hyphen/quant/digest suffix must not be an escape hatch.
 * A different size (`:30b`, `:1.5b`, `:7b`) does not start with the denied prefix, so it
 * is never falsely denied.
 */
export function isNonCommercialModel(model: string): boolean {
  return matchesDeniedTag(model, NON_COMMERCIAL_MODEL_DENYLIST);
}

/**
 * Model tags that cannot load on an Ollama server running a QUANTIZED KV cache
 * (`OLLAMA_KV_CACHE_TYPE=q8_0`/`q4_0`), which Homebrew's `brew services` Ollama — the
 * one install.sh starts on macOS — turns on by default. llama.cpp needs the per-head
 * key size to be a multiple of the q8_0/q4_0 block (32); `granite-code:3b` has a key
 * head size of 80, so the load fails ("K cache type q8_0 with block size 32 does not
 * divide n_embd_head_k=80") and every request is an HTTP 500. Larger granite-code
 * builds (8b/20b/34b) use 128 and are unaffected. Auto-selection skips these; an
 * explicit SOLOMON_LOCAL_CODING_MODEL pin is still honoured (and now reports Ollama's
 * own error text if it cannot load).
 */
export const QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS = ['granite-code:3b'];

export function isQuantizedKvCacheIncompatibleModel(model: string): boolean {
  return matchesDeniedTag(model, QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS);
}

function matchesDeniedTag(model: string, deniedTags: readonly string[]): boolean {
  const lower = model.toLowerCase().trim();
  return deniedTags.some((denied) => {
    const d = denied.toLowerCase();
    if (lower === d) return true;
    if (!lower.startsWith(d)) return false;
    // Only a tag/quant boundary may follow the denied size token; a bare alphanumeric
    // continuation would be a different tag (e.g. `:30b`) and is already excluded above.
    const boundary = lower.charAt(d.length);
    return boundary === '-' || boundary === ':' || boundary === '.' || boundary === '_';
  });
}

// ---------------------------------------------------------------------------
// Compaction doctrine: Solomon must run on EVERY machine, so it fits the model
// to the host's memory instead of forcing an oversized model that swaps and
// crashes the box. The host-capacity primitives (footprint estimate, host budget,
// fit check) now live in the leaf module ./host-capacity.js — the single source of
// truth shared with the local-provider live lanes — and are re-exported here so
// every existing importer of these names is unchanged.
// ---------------------------------------------------------------------------

export {
  estimateModelFootprintGb,
  hostModelBudgetGb,
  detectHostMemoryGb,
  modelFootprintGb,
  modelFitsHost,
};

export function selectOllamaModel(
  task: OllamaTaskKind,
  installedModels: string[],
  hostMemoryGb: number = detectModelHostMemoryGb(),
  reportedSizesBytes: Record<string, number> = {},
): string {
  const capability = OLLAMA_MODEL_CAPABILITY_REGISTRY.find((entry) => entry.task === task)
    ?? OLLAMA_MODEL_CAPABILITY_REGISTRY.find((entry) => entry.task === 'general_reasoning')!;
  // Remove up front: (1) non-commercial weights, so no path can ever ship one;
  // (2) models that cannot load on a quantized-KV-cache Ollama (Homebrew's service
  // default), so selection never hands back a model that only returns HTTP 500;
  // (3) models too large for this host's memory, so selection can never hand back
  // a model that would swap and crash the machine (compaction doctrine). The real
  // on-disk size (when Ollama reports it) is authoritative over the estimate.
  const eligibleModels = installedModels.filter(
    (model) => !isNonCommercialModel(model)
      && !isQuantizedKvCacheIncompatibleModel(model)
      && modelFitsHost(model, hostMemoryGb, reportedSizesBytes[model]),
  );

  // PHASE-1 PIN (8GB density; capability-preservation invariant §5.4 of the condensation plan).
  // On a small host, pin ONE resident chat model — qwen3:0.6b — for EVERY chat-tier task, so a
  // second chat-tier model can never load alongside it and thrash (the diagnosed voice-lag root
  // cause). Gated on the host's own model budget: auto-ON at ~<=8 GB (budget <= 4 GB), auto-OFF on
  // a larger host with ZERO code change (reversible), and SOLOMON_NO_MODEL_PIN=1 disables it
  // explicitly. Codegen is EXEMPT: it keeps its coder-tier preference and is loaded mutex-exclusive
  // during an active burst, never resident alongside chat. This is NOT a feature cut — the
  // inference ladder escalates anything the small model can't handle to the NIM tier, so the
  // capability is retained; only local quality/latency changes, and it unwinds itself on better
  // hardware. If qwen3:0.6b is not installed/eligible, fall through to normal selection (fail-open
  // to a working model, never to nothing).
  const PIN_TAG = 'qwen3:0.6b';
  if (
    task !== 'codegen' &&
    process.env.SOLOMON_NO_MODEL_PIN !== '1' &&
    hostModelBudgetGb(hostMemoryGb) <= 4 &&
    modelFitsHost(PIN_TAG, hostMemoryGb, reportedSizesBytes[PIN_TAG])
  ) {
    const pinned = eligibleModels.find((model) => {
      const l = model.toLowerCase();
      return l === PIN_TAG || l.startsWith(`${PIN_TAG}:`) || PIN_TAG.startsWith(`${l}:`);
    });
    if (pinned) return pinned;
  }

  const normalizedInstalled = eligibleModels.map((model) => model.toLowerCase());
  for (const preferred of capability.preferredModels) {
    const lower = preferred.toLowerCase();
    const installedIndex = normalizedInstalled.findIndex(
      (installed) => installed === lower || installed.startsWith(`${lower}:`) || lower.startsWith(`${installed}:`),
    );
    if (installedIndex >= 0) return eligibleModels[installedIndex];
  }
  // Fallback when none of the task's preferred models are installed: pick the fastest
  // capable general model that also fits the host. Do NOT fall back to installedModels[0] —
  // that would reintroduce exactly the embedding-model / slow Gemma-3n selection
  // pickBestGeneralModel filters out; fail closed to the capability's fallback tag instead.
  return pickBestGeneralModel(eligibleModels, { hostMemoryGb, sizes: reportedSizesBytes }) || capability.fallbackModel;
}

/**
 * The codegen pick, with the licence denylist checked against the WEIGHTS (model-licence-identity):
 * an installed alias of a denied model (`ollama cp qwen2.5-coder:3b mycoder` → same digest), a
 * Modelfile FROM it, or GGUF metadata declaring its non-commercial licence is dropped and the next
 * eligible model is picked. Only a positive DENIED match drops a model here; a probe that cannot
 * answer keeps the name-based pick (the external-coder runner, which spawns a tool on the model,
 * additionally refuses an UNVERIFIABLE identity).
 */
export async function selectLicenceCleanCodegenModel(
  installed: string[],
  endpoint: string,
  hostMemoryGb: number,
  sizes: Record<string, number>,
  verify: (model: string, baseUrl: string) => Promise<ModelLicenceVerdict> = (m, u) => verifyModelLicenceIdentity(m, u, { isDeniedName: isNonCommercialModel, timeoutMs: 1_500 }),
): Promise<string> {
  // The operator's word on this device: a measured trial winner adopted as the coder. It still has to fit the
  // host and clear the same weights-licence check; otherwise the built-in ranking decides as before.
  const adopted = adoptedRoleModel('coder', installed);
  if (adopted && modelFitsHost(adopted, hostMemoryGb, sizes[adopted])) {
    const verdict = await verify(adopted, endpoint).catch(() => null);
    if (verdict?.verdict !== 'DENIED') return adopted;
  }
  let pool = installed;
  let pick = selectOllamaModel('codegen', pool, hostMemoryGb, sizes);
  for (let i = 0; i < 8 && pool.includes(pick); i += 1) {
    const verdict = await verify(pick, endpoint);
    if (verdict.verdict !== 'DENIED') break;
    pool = pool.filter((m) => m !== pick);
    pick = selectOllamaModel('codegen', pool, hostMemoryGb, sizes);
  }
  return pick;
}

export async function getSovereignOllamaReadiness(): Promise<{
  states: OllamaReadinessState[];
  endpoint: string;
  selectedGeneralModel: string;
  selectedCodegenModel: string;
  models: string[];
  disclosure: string;
  error?: string;
}> {
  const status = await getOllamaLocalProviderStatus();
  const states: OllamaReadinessState[] = ['EXTERNAL_AI_OPTIONAL_ONLY'];
  if (status.ok) {
    states.push('OLLAMA_READY', 'LOCAL_REASONING_ACTIVE');
  } else {
    states.push('OLLAMA_UNAVAILABLE');
  }

  const endpoint = status.endpoint || getOllamaEndpoint();
  const selectedCodegenModel = status.ok
    ? await selectLicenceCleanCodegenModel(status.models, endpoint, detectModelHostMemoryGb(), status.modelSizes ?? {})
    : selectOllamaModel('codegen', status.models, detectModelHostMemoryGb(), status.modelSizes);
  return {
    states,
    endpoint,
    selectedGeneralModel: selectOllamaModel('general_reasoning', status.models, detectModelHostMemoryGb(), status.modelSizes),
    selectedCodegenModel,
    models: status.models,
    disclosure: status.ok
      ? 'Local Ollama is available as the sovereign default reasoning lane. External AI providers remain optional connectors.'
      : 'Ollama is unavailable or has no models. Solomon must fail closed to deterministic local scaffolds; no external provider fallback is silent.',
    error: status.error,
  };
}

export async function runSovereignOllamaReasoning(params: {
  prompt: string;
  task?: OllamaTaskKind;
  deterministicFallback?: string;
}): Promise<SovereignReasoningResult> {
  const readiness = await getSovereignOllamaReadiness();

  if (!readiness.states.includes('OLLAMA_READY')) {
    return {
      ok: false,
      provenance: params.deterministicFallback ? 'DETERMINISTIC_LOCAL' : 'LOCAL_PROVIDER_UNAVAILABLE',
      model: null,
      endpoint: readiness.endpoint,
      response: params.deterministicFallback || '',
      warningFlags: ['OLLAMA_UNAVAILABLE', 'NO_SILENT_EXTERNAL_AI_FALLBACK'],
      confidenceCalibration: {
        confidence: params.deterministicFallback ? 0.45 : 0,
        basis: params.deterministicFallback
          ? 'Deterministic fallback text was used because Ollama was unavailable.'
          : 'No local model response was produced.',
      },
      error: readiness.error || 'Ollama local provider is unavailable.',
    };
  }

  const result = await runOllamaLocalReasoning(params.prompt);
  return {
    ok: result.ok,
    provenance: result.ok ? 'LOCAL_OLLAMA' : 'LOCAL_PROVIDER_UNAVAILABLE',
    model: result.model,
    endpoint: result.endpoint,
    response: result.response,
    warningFlags: result.ok
      ? ['LOCAL_REASONING_IS_ASSISTIVE_NOT_AUTHORITY']
      : ['OLLAMA_GENERATION_FAILED', 'NO_SILENT_EXTERNAL_AI_FALLBACK'],
    confidenceCalibration: {
      confidence: result.ok ? 0.62 : 0,
      basis: result.ok
        ? 'A local model response was produced; governance and verification remain final authority.'
        : 'Local model generation failed.',
    },
    error: result.error,
  };
}
