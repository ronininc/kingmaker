// RENDER-FIDELITY PLANNER — the render-uplift decision layer. The operator set the bar with three
// reference clips (Tripo 3.1 image->3D at 8K-PBR/300k-poly, an assembled 3D environment, a Blender
// photoreal render) and said Titan should hit "this level and higher". The honest answer on an 8 GB M3
// is not "render 8K PBR locally" — it is a ROUTING decision made per request: which quality TIER the
// target needs, whether that tier is reachable LOCALLY here or must HAND OFF (cloud/overflow), and — the
// whole point — an HONEST label so a low-poly local draft is NEVER presented as Tripo-parity.
//
// It does not add a generator or a render engine. It consumes the existing agnostic registries
// (THREE_D_REGISTRY = who makes the mesh, RENDER_ENGINE_REGISTRY = who renders it) and host-capacity,
// and returns a plan. Cloud tiers are money egress => operator confirm (autonomy doctrine); a draft is
// labelled a draft (no fake parity — the render "no fake PASS").

import { THREE_D_REGISTRY, type ThreeDProvider, type ThreeDInput } from './three-d-generation.js';
import { RENDER_ENGINE_REGISTRY, type RenderEngine, type HostProfile } from './render-engine-registry.js';

/** DRAFT = fast local preview; STANDARD = better UV/PBR; PARITY = the Tripo-3.1 / photoreal reference bar. */
export type FidelityTarget = 'DRAFT' | 'STANDARD' | 'PARITY';
/** Where the compute actually runs — the honest truth of the plan. */
export type FidelityRoute = 'LOCAL' | 'HANDOFF' | 'BLOCKED';

const MIN_TIER: Record<FidelityTarget, number> = { DRAFT: 3, STANDARD: 4, PARITY: 5 };

export interface FidelityPlan {
  target: FidelityTarget;
  /** The chosen mesh generator (or null when nothing meets the tier and is reachable). */
  meshProvider: { id: string; label: string; qualityTier: number; kind: 'local' | 'cloud' } | null;
  /** The chosen render engine for the frames. */
  renderEngine: { id: string; label: string; kind: 'local' | 'overflow' } | null;
  route: FidelityRoute;
  /** A local generator is acquired but wants more RAM than the host has — it runs, but slowly. */
  underpowered: boolean;
  /** What you will ACTUALLY get — never overclaims parity. */
  honestLabel: string;
  /** A cloud generator is metered => money egress => confirm before the call. */
  moneyEgress: boolean;
  /** What the operator must supply to unlock the requested tier (key / model / bigger host). */
  unlocks: string[];
  rationale: string;
}

// A local generator whose weights are acquired RUNS on the host — it only thrashes (underpowered) when
// it wants more RAM than the box has. Acquired = usable; feasibility is a speed warning, not a block.
function localAcquired(p: ThreeDProvider, models: string[]): boolean {
  return p.kind === 'local' && models.includes(p.id);
}
const isUnderpowered = (p: ThreeDProvider, host: HostProfile): boolean => (p.minRamGb ?? 0) > host.ramGb;
function cloudReady(p: ThreeDProvider, keys: string[]): boolean {
  return p.kind === 'cloud' && !!p.credentialKey && keys.includes(p.credentialKey);
}

/** Pick the render engine: photoreal wants a video_render engine (Blender/Cycles local, or an overflow
 *  finisher); a draft/realtime preview wants a realtime engine (Godot/WebGPU local). */
function pickRenderEngine(photoreal: boolean, host: HostProfile): RenderEngine | null {
  const role = photoreal ? 'video_render' : 'realtime';
  const supports = (e: RenderEngine) => e.roles.includes(role)
    && e.platforms.some((p) => p.os === host.os && (p.arch === 'any' || p.arch === host.arch))
    && (e.minRamGb ?? 0) <= host.ramGb && (e.minVramGb ?? 0) <= (host.vramGb ?? Infinity);
  // The video_render role is shared: Blender renders PHOTOREAL Cycles, Godot renders realtime h264. So
  // photoreal must prefer Blender specifically; a draft/realtime prefers the realtime local engines.
  const preferIds = photoreal ? ['blender'] : ['godot', 'three-webgpu'];
  for (const id of preferIds) {
    const e = RENDER_ENGINE_REGISTRY.find((r) => r.id === id && r.kind === 'local' && supports(r));
    if (e) return e;
  }
  const local = RENDER_ENGINE_REGISTRY.find((e) => e.kind === 'local' && e.status === 'proven' && supports(e));
  if (local) return local;
  // Nothing local fits — an overflow engine renders it remotely (the handoff finisher).
  return RENDER_ENGINE_REGISTRY.find((e) => e.kind === 'overflow' && e.roles.includes(role)) ?? null;
}

/**
 * Plan the fidelity route for a render/3D request. Local-first, honest-when-it-must-hand-off, and it
 * never labels a draft as parity. On an 8 GB host PARITY has no local generator (the local max is a
 * gated tier-4 that itself wants 16 GB), so PARITY is HANDOFF when a cloud key is sealed, else BLOCKED
 * with the exact key to supply — with a real local DRAFT still offered as a preview.
 */
export function planRenderFidelity(req: {
  target: FidelityTarget;
  input: ThreeDInput;
  photoreal?: boolean;
  host: HostProfile;
  availableLocalModels?: string[];
  availableKeys?: string[];
}): FidelityPlan {
  const models = req.availableLocalModels ?? [];
  const keys = req.availableKeys ?? [];
  const minTier = MIN_TIER[req.target];
  const engine = pickRenderEngine(Boolean(req.photoreal), req.host);
  const renderEngine = engine ? { id: engine.id, label: engine.label, kind: engine.kind } : null;
  const serves = (p: ThreeDProvider) => p.inputs.includes(req.input) || (req.input === 'text' && p.inputs.includes('image'));
  const eligible = THREE_D_REGISTRY.filter((p) => p.qualityTier >= minTier && serves(p));

  // 1. A LOCAL generator at the tier whose weights are acquired — the sovereign, no-egress path.
  const local = eligible.filter((p) => localAcquired(p, models)).sort((a, b) => b.qualityTier - a.qualityTier)[0];
  if (local) {
    const under = isUnderpowered(local, req.host);
    return {
      target: req.target, meshProvider: { id: local.id, label: local.label, qualityTier: local.qualityTier, kind: 'local' },
      renderEngine, route: 'LOCAL', underpowered: under, moneyEgress: false, unlocks: [],
      honestLabel: `${req.target.toLowerCase()} (local ${local.label}, tier ${local.qualityTier}${under ? ` — underpowered, slow on ${req.host.ramGb} GB` : ''})`,
      rationale: `Local generator meets the tier-${minTier} bar${under ? ` but wants ${local.minRamGb} GB (runs, thrashes)` : ` and fits ${req.host.ramGb} GB`} — sovereign, no egress.`,
    };
  }

  // 2. A ready CLOUD generator at the tier — the handoff (money egress, operator confirm).
  const cloud = eligible.filter((p) => cloudReady(p, keys)).sort((a, b) => b.qualityTier - a.qualityTier)[0];
  if (cloud) {
    return {
      target: req.target, meshProvider: { id: cloud.id, label: cloud.label, qualityTier: cloud.qualityTier, kind: 'cloud' },
      renderEngine, route: 'HANDOFF', underpowered: false, moneyEgress: true, unlocks: [],
      honestLabel: `${req.target.toLowerCase()} (cloud handoff → ${cloud.label}, tier ${cloud.qualityTier})`,
      rationale: `No local generator hits tier-${minTier} on ${req.host.ramGb} GB; ${cloud.label} does — metered, so it needs your confirm before the call.`,
    };
  }

  // 3. Nothing ready at the tier — BLOCKED, but name the exact unlock and still offer a real local draft.
  const unlockable = eligible.filter((p) => p.kind === 'cloud' && p.credentialKey).map((p) => p.credentialKey!);
  const draftLocal = THREE_D_REGISTRY.filter((p) => p.kind === 'local' && serves(p) && models.includes(p.id))
    .sort((a, b) => b.qualityTier - a.qualityTier)[0];
  const draftNote = draftLocal ? ` A local DRAFT (${draftLocal.label}) is available now as a preview.` : ' No local draft generator is acquired yet.';
  return {
    target: req.target, meshProvider: null, renderEngine, route: 'BLOCKED',
    underpowered: false, moneyEgress: false, unlocks: [...new Set(unlockable)],
    honestLabel: `${req.target.toLowerCase()} NOT reachable here — needs ${unlockable.length ? `a cloud key (${[...new Set(unlockable)].join(' or ')})` : 'a higher-capacity host'}.${draftNote}`,
    rationale: `Tier-${minTier} has no local path on ${req.host.ramGb} GB and no cloud key is sealed. Honest: a draft is not parity.`,
  };
}
