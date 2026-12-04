// ── CODER-MODEL RESIDENCY CONTRACT — evict the chat model before a coder load, restore it after ────────
//
// On the 8GB box the chat model (kept warm with keep_alive:'30m' and protected from residency-cap
// eviction as part of the device plan's RESIDENT set) and the default coder (qwen2.5-coder:3b, ~2.3GB)
// do not fit side by side next to macOS + Electron + the pinned reflex tier. The model pin exempted
// CodeGen, but nothing ever forced the chat model OUT before a coder load — so a codegen burst could
// stack coder + chat and push the box into swap.
//
// This module is that contract, in two layers:
//   • planCoderModelResidency() — PURE. Reuses ollama-residency-cap.ts's planResidencyEviction with the
//     cap sized to "the pinned fast tier + the coder" and only those protected, so every other resident
//     model (the warm chat model) is planned for eviction BEFORE the coder loads, and restored AFTER.
//     The budget check uses the same planner the unified admission door uses: a coder that could never
//     fit on this box, even with the chat model gone, is an honest CONFIG_HOLD — never a silent swap
//     to a smaller coder, never an overcommit.
//   • withCoderModelResidency(fn) — the helper CodeGen adopts: admit a 'coder-model' job (the heavy slot),
//     evict + VERIFY the chat model is gone, run `fn` inside the held-slot context (so the coder's own
//     Ollama calls pass through the slot re-entrantly), then unload the coder and re-warm the chat model.
//     Every Ollama touch is an injected dep, so the whole contract is provable without a live Ollama.
//
// Nothing here is a governance veto: CONFIG_HOLD / REFUSED / CAPACITY_HOLD are resource truth.

import { planResidencyEviction, type ResidentModel } from './ollama-residency-cap.js';
import {
  admitHeavyJob,
  planHeavyJobBudget,
  modelFootprintMb,
  resolveBudgetProfile,
  type BudgetProfile,
  type BudgetPlan,
  type HeavyAdmission,
  type HeavyJobLane,
  type HeavyJobRequest,
} from './heavy-job-admission.js';
import { acquireHeavySlot, markOllamaModelEvicted, runInsideHeldHeavySlot } from './heavy-slot-manager.js';
import { getOllamaEndpoint, pinnedFastTierModels } from './ollama-local-provider.js';
import { gateVoiceWindowLoad } from './voice-window-load-gate.js';
import { chatKeepAlive, runtimeSetting } from './runtime-profile.js';
import { adoptedRoleModel } from './model-trials/role-adoption.js';

/** The codegen ladder's default rung on every tier (progressive-model-load-plan.ts). */
export const DEFAULT_CODER_MODEL = 'qwen2.5-coder:3b';

export interface CoderResidencyPlan {
  state: 'READY' | 'CONFIG_HOLD';
  coderModel: string;
  /** Resident models to unload (keep_alive:0) BEFORE the coder loads — the warm chat model(s). */
  evictBefore: string[];
  /** Resident models that stay warm throughout — the pinned fast/reflex tier. */
  keepResident: string[];
  /** Models to re-warm AFTER the coder job — exactly what was evicted before it. */
  restoreAfter: string[];
  /** Models to unload after the job — the coder, unless it was already resident before we started. */
  evictAfter: string[];
  /** The budget verdict for "OS + Electron + pinned tier + coder" on this box. */
  budget: BudgetPlan;
  reasons: string[];
}

/**
 * Pure plan for a coder-model load. `loaded` is what /api/ps reports resident now; `pinnedFastModels`
 * is the never-evicted reflex tier. Protected = pinned fast tier ∪ {coder}; the cap is exactly the
 * protected models that are (or will be) resident, so planResidencyEviction evicts every other model.
 */
export function planCoderModelResidency(args: {
  coderModel: string;
  loaded: ResidentModel[];
  pinnedFastModels: string[];
  profile: BudgetProfile;
  footprintMb?: (model: string) => number;
}): CoderResidencyPlan {
  const footprint = args.footprintMb ?? modelFootprintMb;
  const loadedNames = new Set(args.loaded.map((m) => m.name));
  const coderAlreadyResident = loadedNames.has(args.coderModel);
  const fastResident = args.pinnedFastModels.filter((m) => loadedNames.has(m) && m !== args.coderModel);
  // The coder is appended as the most-recent entry so it is never an eviction candidate itself.
  const withCoder: ResidentModel[] = coderAlreadyResident ? args.loaded : [...args.loaded, { name: args.coderModel, recency: Number.POSITIVE_INFINITY }];
  const eviction = planResidencyEviction({
    cap: fastResident.length + 1,
    loaded: withCoder,
    keepModels: [...args.pinnedFastModels, args.coderModel],
  });
  const evictBefore = eviction.evict.filter((m) => m !== args.coderModel);
  const keepResident = eviction.keepResident.filter((m) => m !== args.coderModel);
  const budget = planHeavyJobBudget({
    profile: args.profile,
    pinnedModelMb: fastResident.reduce((s, m) => s + footprint(m), 0),
    evictableModelMb: 0, // the chat model is evicted by THIS plan before the coder loads
    admitted: [],
    request: { kind: 'coder-model', estimatedMb: coderAlreadyResident ? 0 : footprint(args.coderModel), owner: args.coderModel },
  });
  const fits = budget.decision === 'ADMIT';
  return {
    state: fits ? 'READY' : 'CONFIG_HOLD',
    coderModel: args.coderModel,
    evictBefore: fits ? evictBefore : [],
    keepResident,
    restoreAfter: fits ? evictBefore : [],
    evictAfter: fits && !coderAlreadyResident ? [args.coderModel] : [],
    budget,
    reasons: fits
      ? [`evict ${evictBefore.length ? evictBefore.join(', ') : 'nothing'} before loading ${args.coderModel}; keep ${keepResident.join(', ') || 'no pinned tier'} warm; restore after`, ...budget.reasons]
      : [`${args.coderModel} cannot fit on this box even with the chat model evicted`, ...budget.reasons],
  };
}

// ── The runtime helper ──────────────────────────────────────────────────────────────────────────────

export interface CoderResidencyDeps {
  /** What Ollama holds resident right now (/api/ps). */
  listResident: () => Promise<ResidentModel[]>;
  /** Unload one model (keep_alive:0). Resolves true when the call was accepted. */
  unload: (model: string) => Promise<boolean>;
  /** Re-warm one model (the chat keep_alive: 30m, or 3m when lean). Resolves true when Ollama answered. Never throws. */
  warm: (model: string) => Promise<boolean>;
  pinnedFastModels: () => string[];
  profile: () => BudgetProfile;
  admit: (req: HeavyJobRequest) => Promise<HeavyAdmission>;
  footprintMb: (model: string) => number;
}

async function ollamaJson(path: string, body?: unknown, timeoutMs = 8000): Promise<any> {
  const res = await fetch(`${getOllamaEndpoint()}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ollama ${path} HTTP ${res.status}`);
  return res.json();
}

const LIVE_DEPS: CoderResidencyDeps = {
  listResident: async () => {
    const ps = await ollamaJson('/api/ps');
    const models = Array.isArray(ps?.models) ? ps.models : [];
    return models
      .map((m: any): ResidentModel | null => {
        if (typeof m?.name !== 'string') return null;
        const expires = typeof m?.expires_at === 'string' ? Date.parse(m.expires_at) : NaN;
        return { name: m.name, recency: Number.isFinite(expires) ? expires : undefined };
      })
      .filter((m: ResidentModel | null): m is ResidentModel => m !== null);
  },
  unload: async (model) => {
    try { await ollamaJson('/api/generate', { model, prompt: '', stream: false, keep_alive: 0 }); return true; } catch { return false; }
  },
  warm: async (model) => {
    // A re-warm is BATCH work: while the operator is talking on the 8 GB floor (or under memory pressure) a
    // non-pinned chat model is not restored — the next turn loads what it needs (voice-window-load-gate.ts).
    if (gateVoiceWindowLoad(model, { lane: 'batch', caller: 'coder-residency:restore' }).defer) return false;
    // A re-warm is a real model LOAD: background lane through the heavy slot, so a live turn wins.
    let release: ((info?: { residencyConfirmed?: boolean }) => void) | null = null;
    let ok = false;
    try {
      release = await acquireHeavySlot('ollama-model', { owner: `coder-residency:restore:${model}`, lane: 'background', deadlineMs: 60_000 });
      await ollamaJson('/api/generate', { model, prompt: 'ok', stream: false, think: false, keep_alive: chatKeepAlive(), options: { num_predict: 1 } }, 30_000);
      ok = true;
    } catch { ok = false; }
    finally { release?.({ residencyConfirmed: ok }); }
    return ok;
  },
  pinnedFastModels: () => pinnedFastTierModels(),
  profile: () => resolveBudgetProfile(),
  admit: (req) => admitHeavyJob(req),
  footprintMb: modelFootprintMb,
};

export type CoderResidencyOutcome<T> =
  | { state: 'READY'; result: T; plan: CoderResidencyPlan; evicted: string[]; restored: Promise<string[]> }
  | { state: 'CONFIG_HOLD' | 'REFUSED' | 'CAPACITY_HOLD'; reason: string; plan: CoderResidencyPlan | null };

/**
 * Run `fn` with the coder model resident and the chat model OUT. See the module header. `fn`'s own
 * errors propagate (after the chat model is restored and the lease released); resource refusals come
 * back as values. `restore: 'await'` waits for the chat model re-warm (tests, a caller that needs the
 * chat tier hot immediately); the default re-warms in the background so the coder result is not held
 * hostage to a ~2.6s reload.
 */
export async function withCoderModelResidency<T>(
  fn: (ctx: { coderModel: string; plan: CoderResidencyPlan }) => Promise<T>,
  opts: { coderModel?: string; lane?: HeavyJobLane; owner?: string; restore?: 'await' | 'background'; deps?: Partial<CoderResidencyDeps> } = {},
): Promise<CoderResidencyOutcome<T>> {
  const deps: CoderResidencyDeps = { ...LIVE_DEPS, ...(opts.deps ?? {}) };
  const coderModel = opts.coderModel ?? process.env.SOLOMON_LOCAL_CODING_MODEL ?? adoptedRoleModel('coder') ?? DEFAULT_CODER_MODEL;
  const owner = opts.owner ?? `coder-residency:${coderModel}`;

  let loaded: ResidentModel[];
  try { loaded = await deps.listResident(); }
  catch (err) { return { state: 'CAPACITY_HOLD', reason: `cannot read Ollama residency (/api/ps): ${err instanceof Error ? err.message : String(err)}`, plan: null }; }

  const plan = planCoderModelResidency({ coderModel, loaded, pinnedFastModels: deps.pinnedFastModels(), profile: deps.profile(), footprintMb: deps.footprintMb });
  if (plan.state === 'CONFIG_HOLD') return { state: 'CONFIG_HOLD', reason: plan.reasons.join(' '), plan };

  const admission = await deps.admit({ kind: 'coder-model', estimatedMb: deps.footprintMb(coderModel), lane: opts.lane ?? 'background', owner });
  if (!admission.admitted) return { state: 'REFUSED', reason: `${admission.code}: ${admission.reason}`, plan };

  const restoreChat = (models: string[]): Promise<string[]> => (async () => {
    const restored: string[] = [];
    for (const m of models) { try { if (await deps.warm(m)) restored.push(m); } catch { /* fail-soft */ } }
    return restored;
  })();

  const evicted: string[] = [];
  let released = false;
  const finish = async (): Promise<{ restored: Promise<string[]> }> => {
    for (const m of plan.evictAfter) { try { await deps.unload(m); } catch { /* best-effort */ } }
    if (!released) { released = true; admission.release(); }
    // The lean runtime profile does not load the chat model straight back: the next turn loads what it needs.
    const restored = runtimeSetting('SOLOMON_CODER_RESTORE_CHAT') === '0' ? Promise.resolve([] as string[]) : restoreChat(evicted);
    if (opts.restore === 'await') await restored;
    return { restored };
  };

  // Evict the chat model and VERIFY it is gone before any coder weights load.
  for (const m of plan.evictBefore) { if (await deps.unload(m).catch(() => false)) evicted.push(m); }
  if (plan.evictBefore.length > 0) {
    let still: string[] = [];
    try {
      const after = new Set((await deps.listResident()).map((m) => m.name));
      still = plan.evictBefore.filter((m) => after.has(m));
    } catch (err) {
      still = [...plan.evictBefore];
    }
    if (still.length > 0) {
      await finish();
      return { state: 'CAPACITY_HOLD', reason: `could not verify the chat model left residency before the coder load (still resident: ${still.join(', ')}); coder not loaded`, plan };
    }
    markOllamaModelEvicted(); // keep the heavy slot's residency view truthful
  }

  let result: T;
  try {
    result = admission.viaSlot && !admission.reentrant
      ? await runInsideHeldHeavySlot(owner, 'coder-model', () => fn({ coderModel, plan }))
      : await fn({ coderModel, plan });
  } catch (err) {
    await finish();
    throw err;
  }
  const { restored } = await finish();
  return { state: 'READY', result, plan, evicted, restored };
}
