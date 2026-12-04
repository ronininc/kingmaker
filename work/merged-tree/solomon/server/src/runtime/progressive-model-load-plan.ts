// PROGRESSIVE MODEL-LOAD PLAN — the per-device, per-ROLE loading + throttling profile that sits on top
// of the single-model capacity planner (apple-silicon-capacity.ts / runtime-capacity-plan.ts).
//
// WHAT THE CAPACITY PLAN ALREADY DOES: pick the ONE largest model that fits, flip heavy-engine mode
// SERIALIZED_HEAVY_ENGINES (<24 GiB) -> BOUNDED_CONCURRENT (>=24 GiB), and derive the residency ceiling.
// WHAT IT DOES NOT DO: say, for EVERY model role Solomon runs (reasoning, codegen, embeddings, rerank,
// STT, TTS, image, video, 3D), which stays WARM in memory, which loads ON-DEMAND into the heavy slot,
// and which is too big for this box and must HAND OFF to cloud/mesh — and how that profile GROWS as the
// device does. That progressive, throttled, all-roles profile is this module.
//
// THREE LOAD CLASSES per role:
//   RESIDENT  — small, always-warm at boot (micro reasoner, embedder, TTS). Sum must fit the resident
//               budget, which is the usable model budget MINUS one heavy slot, so a heavy engine can
//               still load alongside the warm set without swapping the box.
//   ON_DEMAND — loaded when the role fires, evicted after. On a SERIALIZED device these share ONE heavy
//               slot (the heavyEngineMutex), so at most one heavy engine runs at a time; a BOUNDED
//               device runs `heavyConcurrency` of them at once.
//   HANDOFF   — the chosen model exceeds the per-model ceiling for THIS device, so it is never loaded
//               locally; the role routes to cloud/mesh (mesh-compute doctrine). Never a silent skip.
//
// PROGRESSIVE by construction: nothing here is device-specific branching. The resident budget and the
// per-model ceiling both grow with host memory, so an 8 GB M3 keeps only the micro reasoner warm and
// hands off media, while a 24 GB M5 keeps reasoner + coder + embedder + reranker warm, runs two heavy
// engines at once, and renders media locally — from the SAME data, with ZERO per-device code.
//
// "keep 3b": the codegen ladder DEFAULTS to qwen2.5-coder:3b on every tier (1.5b is the thrash floor,
// 7b an escalation a bigger box MAY take) — the operator keeps 3b; models move by capability x fit, not
// licence (a NON-COMMERCIAL coder does not gate a local tool whose OUTPUT — code — is not the weights).

import { totalmem, cpus } from 'node:os';
import { estimateModelFootprintGb } from './host-capacity.js';
import type { AppleSiliconCapacityPlan } from './apple-silicon-capacity.js';

export const PROGRESSIVE_MODEL_LOAD_VERSION = 'solomon-progressive-model-load-v1' as const;

export type ModelRole = 'reasoning' | 'codegen' | 'embeddings' | 'reranker' | 'stt' | 'tts' | 'image' | 'video' | 'mesh3d';
export type LoadClass = 'RESIDENT' | 'ON_DEMAND' | 'HANDOFF';

/** One rung on a role's capability ladder: a concrete model and its nominal 4-bit memory footprint. */
export interface RoleRung { model: string; footprintGb: number }

interface RoleSpec {
  role: ModelRole;
  /** WARM roles want to stay resident (cheap, always-on); HEAVY roles run in the on-demand heavy slot. */
  kind: 'WARM' | 'HEAVY';
  /** Priority for scarce resident budget (higher = kept warm first). */
  residentPriority: number;
  /** Smallest->largest models for this role. */
  ladder: RoleRung[];
  /** Index of the default rung; escalation above it is allowed only on a BOUNDED_CONCURRENT box. */
  defaultRung: number;
  /** When false, a bigger box does NOT auto-escalate this role's model — the default rung is KEPT and
   *  the larger rung is only reported as an available escalation. Codegen keeps 3b by operator directive;
   *  video keeps the light default rather than swapping the box for the heaviest weights. Default true. */
  escalates?: boolean;
}

/** Nominal 4-bit footprints (GB). Runtime can override any of these with the real Ollama blob size the
 *  same way modelFootprintGb() does — these are the honest planning defaults, not hard limits. Coder/
 *  reasoning rungs are cross-checked against estimateModelFootprintGb() so the two never disagree. */
const ROLE_SPECS: RoleSpec[] = [
  { role: 'reasoning', kind: 'WARM', residentPriority: 100, defaultRung: 0, ladder: [
    { model: 'qwen3:0.6b', footprintGb: estimateModelFootprintGb('qwen3:0.6b') },
    { model: 'qwen2.5:3b', footprintGb: estimateModelFootprintGb('qwen2.5:3b') },
    { model: 'qwen2.5:7b', footprintGb: estimateModelFootprintGb('qwen2.5:7b') },
  ] },
  { role: 'embeddings', kind: 'WARM', residentPriority: 90, defaultRung: 0, ladder: [
    { model: 'nomic-embed-text', footprintGb: 0.4 },
    { model: 'mxbai-embed-large', footprintGb: 1.0 },
  ] },
  { role: 'tts', kind: 'WARM', residentPriority: 70, defaultRung: 0, ladder: [
    { model: 'piper', footprintGb: 0.1 },
    { model: 'kokoro', footprintGb: 0.4 },
  ] },
  { role: 'reranker', kind: 'WARM', residentPriority: 60, defaultRung: 0, ladder: [
    { model: 'bge-reranker-base', footprintGb: 0.6 },
    { model: 'bge-reranker-v2-m3', footprintGb: 1.2 },
  ] },
  { role: 'stt', kind: 'WARM', residentPriority: 50, defaultRung: 0, ladder: [
    { model: 'whisper-base', footprintGb: 0.3 },
    { model: 'whisper-small', footprintGb: 0.9 },
  ] },
  // HEAVY roles. Codegen DEFAULTS to 3b (kept); a bounded box may escalate to 7b. Media is heaviest and
  // hands off on a small box. mesh3d (TripoSR) is small enough to run on-demand even on 8 GB.
  { role: 'codegen', kind: 'HEAVY', residentPriority: 40, defaultRung: 1, escalates: false, ladder: [
    { model: 'qwen2.5-coder:1.5b', footprintGb: estimateModelFootprintGb('qwen2.5-coder:1.5b') },
    { model: 'qwen2.5-coder:3b', footprintGb: estimateModelFootprintGb('qwen2.5-coder:3b') },
    { model: 'qwen2.5-coder:7b', footprintGb: estimateModelFootprintGb('qwen2.5-coder:7b') },
  ] },
  { role: 'mesh3d', kind: 'HEAVY', residentPriority: 20, defaultRung: 0, ladder: [
    { model: 'tripoSR', footprintGb: 2.5 },
  ] },
  { role: 'image', kind: 'HEAVY', residentPriority: 15, defaultRung: 0, ladder: [
    { model: 'flux.1-schnell-q4', footprintGb: 8.0 },
  ] },
  { role: 'video', kind: 'HEAVY', residentPriority: 10, defaultRung: 0, escalates: false, ladder: [
    { model: 'cogvideox-2b', footprintGb: 9.0 },
    { model: 'wan2.1-t2v', footprintGb: 16.0 },
  ] },
];

export interface RoleLoadDecision {
  role: ModelRole;
  loadClass: LoadClass;
  /** The chosen model for this role on this device, or null when nothing in the ladder fits (HANDOFF). */
  model: string | null;
  footprintGb: number;
  /** Available escalation on a bigger box (the next rung up), for the "grows with the device" view. */
  escalation: string | null;
  reason: string;
}

export interface DeviceFacts {
  totalMemoryGb: number;
  /** From the capacity plan; <24 GiB is SERIALIZED, else BOUNDED_CONCURRENT. */
  executionMode: 'SERIALIZED_HEAVY_ENGINES' | 'BOUNDED_CONCURRENT';
  /** The single-model residency ceiling from apple-silicon-capacity (usable model budget). */
  maxResidentModelGb: number;
  performanceCores: number;
  /** Optional friendly label ("8GB M3", "24GB M5") for the report. */
  label?: string;
}

export interface ProgressiveModelLoadPlan {
  schemaVersion: typeof PROGRESSIVE_MODEL_LOAD_VERSION;
  device: DeviceFacts;
  /** Budget reserved for the always-warm resident set (usable budget minus one heavy slot). */
  residentBudgetGb: number;
  residentUsedGb: number;
  /** Ceiling for any single model; a chosen model above it HANDS OFF. */
  perModelCeilingGb: number;
  /** How many heavy engines may run at once: 1 when serialized, else budget/heavy-footprint (capped). */
  heavyConcurrency: number;
  roles: RoleLoadDecision[];
  resident: string[];
  onDemand: string[];
  handoff: string[];
  narration: string;
}

/** A nominal heavy-slot reservation (GB): the default coder footprint, so the resident set leaves room
 *  for one heavy engine to load alongside it without swapping. */
const HEAVY_SLOT_RESERVE_GB = estimateModelFootprintGb('qwen2.5-coder:3b');

/**
 * Build the progressive, per-role load + throttle plan for one device. Pure and deterministic: the same
 * device facts always produce the same plan (inspectable, governable). Callers pass facts derived from
 * the live AppleSiliconCapacityPlan (see computeProgressiveModelLoadPlan) or faked hardware in a test.
 */
export function buildProgressiveModelLoadPlan(device: DeviceFacts): ProgressiveModelLoadPlan {
  const usableGb = Math.max(0.5, device.maxResidentModelGb);
  const perModelCeilingGb = usableGb;
  const bounded = device.executionMode === 'BOUNDED_CONCURRENT';
  // Resident budget = usable budget minus one heavy slot on a serialized box (so a heavy engine can
  // still load); a bounded box can keep far more warm, so it uses most of the budget.
  const residentBudgetGb = bounded
    ? Number((usableGb * 0.8).toFixed(2))
    : Number(Math.max(0.5, usableGb - HEAVY_SLOT_RESERVE_GB).toFixed(2));

  // Choose each role's model rung (progressive): the default rung, escalated one step on a bounded box
  // when the larger rung still fits the per-model ceiling. Never escalate on a serialized box.
  const chosen = ROLE_SPECS.map((spec) => {
    let rungIndex = spec.defaultRung;
    if (bounded && spec.escalates !== false) {
      const next = spec.ladder[rungIndex + 1];
      if (next && next.footprintGb <= perModelCeilingGb) rungIndex += 1;
    }
    // If even the default rung overflows the ceiling, step DOWN to the largest rung that fits (so a
    // tiny box still gets the biggest model it CAN hold rather than nothing).
    while (rungIndex > 0 && spec.ladder[rungIndex].footprintGb > perModelCeilingGb) rungIndex -= 1;
    const rung = spec.ladder[rungIndex];
    const escalation = spec.ladder[rungIndex + 1]?.model ?? null;
    return { spec, rung, rungIndex, escalation };
  });

  // Allocate the resident budget greedily by priority. WARM roles fill it first; a HEAVY role only
  // becomes resident on a bounded box with room to spare (e.g. the kept coder staying warm on an M5).
  let residentUsedGb = 0;
  const order = [...chosen].sort((a, b) => b.spec.residentPriority - a.spec.residentPriority);
  const decisions = new Map<ModelRole, RoleLoadDecision>();
  for (const { spec, rung, escalation } of order) {
    const fits = rung.footprintGb <= perModelCeilingGb;
    let loadClass: LoadClass;
    let reason: string;
    if (!fits) {
      loadClass = 'HANDOFF';
      reason = `${rung.footprintGb.toFixed(1)}GB exceeds this device's ${perModelCeilingGb.toFixed(1)}GB per-model ceiling — route to cloud/mesh`;
    } else if (spec.kind === 'WARM' && residentUsedGb + rung.footprintGb <= residentBudgetGb) {
      loadClass = 'RESIDENT';
      residentUsedGb += rung.footprintGb;
      reason = `warm role fits the ${residentBudgetGb.toFixed(1)}GB resident budget — kept loaded at boot`;
    } else if (bounded && spec.kind === 'HEAVY' && residentUsedGb + rung.footprintGb <= residentBudgetGb) {
      loadClass = 'RESIDENT';
      residentUsedGb += rung.footprintGb;
      reason = `bounded-concurrent device has budget to keep this heavy role warm`;
    } else {
      loadClass = 'ON_DEMAND';
      reason = spec.kind === 'HEAVY'
        ? (bounded ? 'heavy role loaded on demand; runs concurrently within budget' : 'heavy role loaded on demand into the single heavy slot (serialized)')
        : 'warm role over the resident budget — loaded on demand';
    }
    decisions.set(spec.role, {
      role: spec.role, loadClass, model: fits ? rung.model : null,
      footprintGb: Number(rung.footprintGb.toFixed(2)), escalation, reason,
    });
  }

  // Heavy concurrency: one slot when serialized (the heavyEngineMutex); otherwise how many typical heavy
  // engines fit the budget left after the resident set, bounded by the performance cores and a cap of 3.
  const freeForHeavyGb = Math.max(0, usableGb - residentUsedGb);
  const heavyConcurrency = bounded
    ? Math.min(3, Math.max(1, Math.floor(freeForHeavyGb / HEAVY_SLOT_RESERVE_GB), device.performanceCores > 1 ? 2 : 1))
    : 1;

  const roles = ROLE_SPECS.map((s) => decisions.get(s.role)!);
  const resident = roles.filter((r) => r.loadClass === 'RESIDENT').map((r) => r.model!).filter(Boolean);
  const onDemand = roles.filter((r) => r.loadClass === 'ON_DEMAND').map((r) => r.model!).filter(Boolean);
  const handoff = roles.filter((r) => r.loadClass === 'HANDOFF').map((r) => r.role);
  const tag = device.label ? `${device.label} (${device.totalMemoryGb.toFixed(0)}GB)` : `${device.totalMemoryGb.toFixed(0)}GB host`;
  const narration = `${tag}: ${resident.length} model(s) warm at boot (${residentUsedGb.toFixed(1)}/${residentBudgetGb.toFixed(1)}GB), `
    + `${onDemand.length} on demand, ${handoff.length} handed off. Heavy engines run ${heavyConcurrency === 1 ? 'one at a time (serialized mutex)' : `${heavyConcurrency} at once (bounded-concurrent)`}.`;

  return {
    schemaVersion: PROGRESSIVE_MODEL_LOAD_VERSION,
    device,
    residentBudgetGb,
    residentUsedGb: Number(residentUsedGb.toFixed(2)),
    perModelCeilingGb: Number(perModelCeilingGb.toFixed(2)),
    heavyConcurrency,
    roles,
    resident,
    onDemand,
    handoff,
    narration,
  };
}

/** The two named supported devices, as facts, mirroring apple-silicon-capacity's own reserve math
 *  (reserve 4 GiB serialized / 8 GiB bounded; the <24 GiB threshold flips the mode). Extend this list
 *  as new supported devices are added — the planner needs no other change. */
export const SUPPORTED_DEVICE_PROFILES: DeviceFacts[] = [
  deviceFacts({ label: '8GB M3 Mac', totalMemoryGb: 8, performanceCores: 4 }),
  deviceFacts({ label: '24GB M5 Mac', totalMemoryGb: 24, performanceCores: 10 }),
];

/** Derive DeviceFacts (execution mode + residency ceiling) from raw host memory, using the SAME reserve
 *  and 24 GiB threshold as buildAppleSiliconCapacityPlan so the two planners agree exactly. */
export function deviceFacts(input: { label?: string; totalMemoryGb: number; performanceCores: number }): DeviceFacts {
  const serialized = input.totalMemoryGb < 24;
  const reserveGb = serialized ? 4 : 8;
  const maxResidentModelGb = Math.max(0.5, input.totalMemoryGb - reserveGb);
  return {
    label: input.label,
    totalMemoryGb: input.totalMemoryGb,
    executionMode: serialized ? 'SERIALIZED_HEAVY_ENGINES' : 'BOUNDED_CONCURRENT',
    maxResidentModelGb,
    performanceCores: input.performanceCores,
  };
}

const GIB = 1024 ** 3;

/** Map a live AppleSiliconCapacityPlan (real host facts + real residency ceiling) into the DeviceFacts
 *  this planner consumes — so the progressive per-role plan is built from the SAME numbers the running
 *  server already derived, never a re-derivation that could drift. */
export function deviceFactsFromCapacityPlan(plan: AppleSiliconCapacityPlan, label?: string): DeviceFacts {
  return {
    label,
    totalMemoryGb: Number((plan.totalMemoryBytes / GIB).toFixed(1)),
    executionMode: plan.executionMode,
    maxResidentModelGb: Number((plan.maxResidentModelBytes / GIB).toFixed(2)),
    performanceCores: plan.performanceCores,
  };
}

let cachedLivePlan: ProgressiveModelLoadPlan | null = null;

/** Build the progressive per-role load plan for THIS running host, from the live cached capacity plan
 *  (computeRuntimeCapacityPlan), and cache it so the runtime lanes can consult it synchronously after
 *  startup. Bounded — dynamic import keeps the Ollama-touching capacity module off this leaf's static
 *  graph, so tests can exercise the pure planner without a live Ollama. */
export async function computeProgressiveModelLoadPlan(options: { refresh?: boolean } = {}): Promise<ProgressiveModelLoadPlan> {
  if (cachedLivePlan && !options.refresh) return cachedLivePlan;
  const { computeRuntimeCapacityPlan } = await import('./runtime-capacity-plan.js');
  const capacity = await computeRuntimeCapacityPlan({ refresh: options.refresh });
  cachedLivePlan = buildProgressiveModelLoadPlan(deviceFactsFromCapacityPlan(capacity));
  return cachedLivePlan;
}

/** The last computed live plan, or null if startup has not computed one yet. Synchronous so any lane can
 *  consult the profile without awaiting Ollama on the hot path. */
export function getProgressiveModelLoadPlan(): ProgressiveModelLoadPlan | null {
  return cachedLivePlan;
}

/** The device plan's always-warm RESIDENT model names (from the live plan). This is the set that the
 *  residency cap + memory-pressure reclaim must PROTECT from eviction, so the host keeps exactly the
 *  models the plan says to keep warm and evicts the heavy on-demand ones first. Empty until startup has
 *  computed the plan — so a consult before boot protects nothing extra (never a crash, never over-pins). */
export function planResidentModels(): string[] {
  try { return cachedLivePlan?.resident ?? []; } catch { return []; }
}

/** The load decision for one role on THIS host (from the cached live plan when present, else a plan
 *  built from raw host memory so a consult before startup still gets an honest answer, never a crash).
 *  This is the ONE authority a lane asks "do I load <role> locally, on demand, or hand it off?" */
export function resolveRoleLoad(role: ModelRole): RoleLoadDecision {
  const plan = cachedLivePlan ?? buildProgressiveModelLoadPlan(deviceFacts({
    totalMemoryGb: (() => { try { return Math.max(4, totalmem() / 1024 ** 3); } catch { return 8; } })(),
    performanceCores: (() => { try { return Math.max(1, cpus().length); } catch { return 1; } })(),
  }));
  return plan.roles.find((r) => r.role === role)!;
}

/** True when a role must route to cloud/mesh on this host because no local model in its ladder fits —
 *  the honest handoff the media/codegen lanes check instead of swap-crashing the box. */
export function roleHandsOff(role: ModelRole): boolean {
  return resolveRoleLoad(role).loadClass === 'HANDOFF';
}

/** Device-aware advice for one role's load decision: when the role HANDS OFF, a short honest line the
 *  capability lanes show INSTEAD of "install the local weights here" — because on a host that hands the
 *  role off, installing local weights cannot work; the honest guidance is to use the cloud/mesh path.
 *  Returns null when the role does load locally (RESIDENT/ON_DEMAND), so the lane keeps its normal advice. */
export function handoffAdviceFor(decision: RoleLoadDecision): string | null {
  if (decision.loadClass !== 'HANDOFF') return null;
  return `This host does not run '${decision.role}' locally — the device model-load plan hands it off to cloud/mesh (${decision.reason}). Do not install local weights here; route this role through the cloud/mesh path.`;
}

/** handoffAdviceFor(resolveRoleLoad(role)) — the device-aware handoff advice for a role on THIS host,
 *  or null when it loads locally. Consulted synchronously; falls back to a raw-host plan before startup. */
export function roleHandoffAdvice(role: ModelRole): string | null {
  return handoffAdviceFor(resolveRoleLoad(role));
}
