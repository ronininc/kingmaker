// MEDIA PRODUCTION ORCHESTRATOR — three engines, one request, one final render.
//
// The operator's division of labour, and the reason it saves compute:
//
//   CodeGen      writes the scene script from the spoken request
//   Fabrication  turns that script's adjustable parameters into live controls,
//                so the operator can change the footage while looking at it
//   Titan        renders the finished piece ONCE, after the decisions are made
//
// ── WHY THIS IS A COMPUTE ARGUMENT, NOT A TIDY DIAGRAM ───────────────────────
//
// Today every change costs a full render: spawn Blender, compile shaders, render
// frames, encode. Deciding "the camera is too far back" costs the same as
// producing the final piece, and it is discovered by producing the final piece.
// Eight rounds of notes costs eight full renders.
//
// Splitting authoring from deciding from rendering means iteration happens on a
// surface that costs nothing to update, and the expensive path runs exactly once.
// The saving is not a constant factor — it grows with how picky the operator is,
// which is the opposite of how this normally works.
//
// ── THE CONTRACT THAT MAKES IT WORK ──────────────────────────────────────────
//
// The three engines cooperate through ONE typed object: a SceneSpec whose
// adjustable parameters are declared, with their own bounds. That single
// declaration is what lets Fabrication build controls it did not hardcode, and
// what lets an adjustment be validated without rendering anything to find out it
// was invalid. An engine that had to guess which fields were adjustable would
// have to render to find out.
//
// ── WHAT IS DELIBERATELY NOT CLAIMED ─────────────────────────────────────────
//
// This module orchestrates; it does not render. It calls the existing Titan lane
// for the final artifact and reports exactly what that lane reports, including
// its refusals. A session that never reached a real render says so — there is no
// state in here that can report success without an artifact on disk.

import { createHash } from 'node:crypto';

// ── The shared contract ──────────────────────────────────────────────────────

export type ParameterKind = 'NUMBER' | 'COLOR' | 'CHOICE' | 'TEXT';

/**
 * Which stage a parameter affects. This is not decoration: it decides how
 * expensive a change is to preview, and therefore whether the preview can be
 * updated live or needs a re-render.
 */
export type ParameterStage = 'CAMERA' | 'LIGHTING' | 'MATERIAL' | 'CONTENT' | 'TIMING';

export interface SceneParameter {
  id: string;
  label: string;
  kind: ParameterKind;
  value: number | string;
  stage: ParameterStage;
  /** NUMBER only. */
  min?: number;
  max?: number;
  step?: number;
  /** CHOICE only. */
  options?: string[];
  /** TEXT only. */
  maxLength?: number;
  /** Plain words, so a spoken adjustment can be matched against it. */
  spokenAliases?: string[];
}

export interface SceneSpec {
  title: string;
  logline: string;
  beats: string[];
  /** The parameters Fabrication turns into controls. */
  parameters: SceneParameter[];
  /**
   * Where each part came from. Carried from CodeGen's spec-driven pattern: a
   * value the operator STATED must never be silently replaced by a default.
   */
  provenance: Record<string, 'SPOKEN' | 'DERIVED' | 'DEFAULT'>;
}

// ── Fabrication: controls derived from the spec, not hardcoded ───────────────

export interface FabricatedControl {
  parameterId: string;
  label: string;
  kind: ParameterKind;
  value: number | string;
  stage: ParameterStage;
  /** Everything the surface needs to render and bound the control. */
  bounds: { min?: number; max?: number; step?: number; options?: string[]; maxLength?: number };
  /**
   * TRUE when changing this can be reflected without re-rendering — camera,
   * lighting and material changes are live on a real-time surface. Content and
   * timing changes alter what exists, so they need the scene rebuilt.
   */
  liveAdjustable: boolean;
}

export interface ControlSurface {
  controls: FabricatedControl[];
  /** Grouped for the operator, since a flat list of twenty sliders is unusable. */
  groups: Array<{ stage: ParameterStage; parameterIds: string[] }>;
  reason: string;
}

const LIVE_STAGES: ParameterStage[] = ['CAMERA', 'LIGHTING', 'MATERIAL'];

/**
 * Fabrication's job: build the interactive components FROM the spec. It reads
 * the parameters CodeGen declared and produces a bounded control for each. It
 * invents nothing — a scene with no declared parameters yields no controls, and
 * says so, rather than offering knobs attached to nothing.
 */
export function fabricateControls(spec: SceneSpec): ControlSurface {
  const controls: FabricatedControl[] = (spec.parameters ?? []).map((p) => ({
    parameterId: p.id,
    label: p.label,
    kind: p.kind,
    value: p.value,
    stage: p.stage,
    bounds: { min: p.min, max: p.max, step: p.step, options: p.options, maxLength: p.maxLength },
    liveAdjustable: LIVE_STAGES.includes(p.stage),
  }));

  const groups: ControlSurface['groups'] = [];
  for (const stage of ['CAMERA', 'LIGHTING', 'MATERIAL', 'CONTENT', 'TIMING'] as ParameterStage[]) {
    const ids = controls.filter((c) => c.stage === stage).map((c) => c.parameterId);
    if (ids.length > 0) groups.push({ stage, parameterIds: ids });
  }

  return {
    controls,
    groups,
    reason: controls.length === 0
      ? 'The scene declares no adjustable parameters, so there is nothing to control. Nothing is offered rather than showing knobs attached to nothing.'
      : `${controls.length} control(s) built from the scene's own declared parameters; ${controls.filter((c) => c.liveAdjustable).length} update live without a re-render.`,
  };
}

// ── The feedback loop: each engine constrains the others ─────────────────────
//
// This is NOT a one-way pipeline. If it were, the failures would all be silent:
// CodeGen would declare a parameter the renderer cannot honour, Fabrication
// would dutifully build a knob for it, and the operator would turn that knob and
// watch nothing happen. A control that does nothing is worse than a missing one,
// because it is indistinguishable from a broken render.
//
// So each engine feeds back:
//
//   Titan -> Fabrication   the renderer declares what it can ACTUALLY do, and
//                          parameters it cannot honour are withdrawn with a
//                          reason rather than offered and quietly ignored
//   Fabrication -> CodeGen  a parameter that cannot produce a bounded control is
//                          a DEFECT IN THE SCRIPT, reported back so CodeGen can
//                          fix the spec instead of the operator meeting a broken
//                          slider
//   Operator -> CodeGen     decisions made on the preview become constraints on
//                           the next generation, so the second scene starts from
//                           what was already settled

/** What a specific render backend can actually honour. */
export interface RendererCapability {
  backend: string;
  /** Stages this backend supports at all. */
  stages: ParameterStage[];
  /** Specific parameter ids this backend is known NOT to support. */
  unsupportedParameters: string[];
  reason: string;
}

/**
 * Godot 4.7 via Movie Maker mode. Measured, not assumed — see the video lane
 * findings. It has no built-in motion blur, which is exactly the kind of gap
 * that would otherwise become a knob that does nothing.
 */
export const GODOT_FORWARD_PLUS: RendererCapability = {
  backend: 'godot-4.7-forward-plus',
  stages: ['CAMERA', 'LIGHTING', 'MATERIAL', 'CONTENT', 'TIMING'],
  unsupportedParameters: ['motion_blur', 'caustics', 'refractive_gi'],
  reason: 'Real-time Forward+ on Metal. No built-in motion blur, no path-traced caustics and no refractive global illumination.',
};

export interface SpecDefect {
  parameterId: string;
  code: 'NO_BOUNDS' | 'NO_OPTIONS' | 'UNRENDERABLE' | 'DUPLICATE_ID';
  /** Written for CodeGen to act on, since CodeGen is what must fix it. */
  reason: string;
}

export interface NegotiationResult {
  /** The spec with unhonourable parameters withdrawn. */
  spec: SceneSpec;
  /** Sent back to CodeGen. Each one is a script defect, not an operator problem. */
  defects: SpecDefect[];
  withdrawn: string[];
  reason: string;
}

/**
 * Negotiate the spec against what the renderer can do, BEFORE any control is
 * built. Everything withdrawn here is reported as a defect for CodeGen rather
 * than silently dropped, because a spec that keeps declaring impossible
 * parameters will keep doing so until something tells it.
 */
export function negotiate(spec: SceneSpec, capability: RendererCapability): NegotiationResult {
  const defects: SpecDefect[] = [];
  const withdrawn: string[] = [];
  const seen = new Set<string>();
  const kept: SceneParameter[] = [];

  for (const p of spec.parameters ?? []) {
    if (seen.has(p.id)) {
      defects.push({ parameterId: p.id, code: 'DUPLICATE_ID', reason: `"${p.id}" is declared more than once; only the first is kept. CodeGen must emit unique parameter ids.` });
      withdrawn.push(p.id);
      continue;
    }
    seen.add(p.id);

    if (capability.unsupportedParameters.includes(p.id) || !capability.stages.includes(p.stage)) {
      defects.push({
        parameterId: p.id,
        code: 'UNRENDERABLE',
        reason: `${capability.backend} cannot honour "${p.id}". ${capability.reason} Offering this control would give the operator a knob that does nothing.`,
      });
      withdrawn.push(p.id);
      continue;
    }

    // A control cannot be bounded without bounds, and an unbounded slider is a
    // way to produce an invalid scene that only fails at render time.
    if (p.kind === 'NUMBER' && (p.min === undefined || p.max === undefined)) {
      defects.push({ parameterId: p.id, code: 'NO_BOUNDS', reason: `"${p.id}" is a NUMBER with no min/max, so no bounded control can be built. CodeGen must declare the range it considers valid.` });
      withdrawn.push(p.id);
      continue;
    }
    if (p.kind === 'CHOICE' && (!p.options || p.options.length === 0)) {
      defects.push({ parameterId: p.id, code: 'NO_OPTIONS', reason: `"${p.id}" is a CHOICE with no options, so there is nothing to choose between.` });
      withdrawn.push(p.id);
      continue;
    }
    kept.push(p);
  }

  return {
    spec: { ...spec, parameters: kept },
    defects,
    withdrawn,
    reason: withdrawn.length === 0
      ? `Every declared parameter can be honoured by ${capability.backend}.`
      : `${withdrawn.length} parameter(s) withdrawn before any control was built, so the operator is never shown a knob that does nothing. Each is reported back to CodeGen as a script defect.`,
  };
}

/**
 * What the operator SETTLED, expressed as constraints for the next generation.
 * This is the loop closing: the second scene does not re-litigate decisions the
 * first one already made.
 */
export function settledConstraints(session: ProductionSession): Array<{ parameterId: string; value: number | string; reason: string }> {
  const settled = new Map<string, number | string>();
  for (const a of session.adjustments) settled.set(a.parameterId, a.to);
  return [...settled.entries()].map(([parameterId, value]) => ({
    parameterId,
    value,
    reason: `The operator set this deliberately during the last session. Carry it forward rather than re-deriving a default.`,
  }));
}

// ── Adjustment: validated against the parameter's own bounds, no render ──────

export type AdjustmentResult =
  | { applied: true; spec: SceneSpec; requiresRebuild: boolean; note: string }
  | { applied: false; reason: string; code: 'UNKNOWN_PARAMETER' | 'OUT_OF_BOUNDS' | 'WRONG_TYPE' | 'NOT_AN_OPTION' };

/**
 * Apply one adjustment. Validates against the bounds the parameter declared
 * about itself — which is the entire point of declaring them, because finding
 * out by rendering costs the render this design exists to avoid.
 */
export function applyAdjustment(spec: SceneSpec, parameterId: string, value: number | string): AdjustmentResult {
  const index = (spec.parameters ?? []).findIndex((p) => p.id === parameterId);
  if (index === -1) {
    return { applied: false, code: 'UNKNOWN_PARAMETER', reason: `The scene has no parameter "${parameterId}". Nothing was changed.` };
  }
  const param = spec.parameters[index]!;

  if (param.kind === 'NUMBER') {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) {
      return { applied: false, code: 'WRONG_TYPE', reason: `"${param.label}" is a number and "${value}" is not one.` };
    }
    if (param.min !== undefined && n < param.min) {
      return { applied: false, code: 'OUT_OF_BOUNDS', reason: `"${param.label}" cannot go below ${param.min}; ${n} was requested.` };
    }
    if (param.max !== undefined && n > param.max) {
      return { applied: false, code: 'OUT_OF_BOUNDS', reason: `"${param.label}" cannot go above ${param.max}; ${n} was requested.` };
    }
    return commit(spec, index, n, param);
  }

  if (param.kind === 'CHOICE') {
    const s = String(value);
    if (param.options && !param.options.includes(s)) {
      return { applied: false, code: 'NOT_AN_OPTION', reason: `"${s}" is not one of ${param.options.join(', ')}.` };
    }
    return commit(spec, index, s, param);
  }

  if (param.kind === 'COLOR') {
    const s = String(value).trim();
    if (!/^#[0-9a-f]{6}$/i.test(s)) {
      return { applied: false, code: 'WRONG_TYPE', reason: `"${param.label}" needs a colour like #1a2b3c; got "${s}".` };
    }
    return commit(spec, index, s.toLowerCase(), param);
  }

  const s = String(value);
  if (param.maxLength !== undefined && s.length > param.maxLength) {
    return { applied: false, code: 'OUT_OF_BOUNDS', reason: `"${param.label}" is limited to ${param.maxLength} characters; ${s.length} were given.` };
  }
  return commit(spec, index, s, param);
}

function commit(spec: SceneSpec, index: number, value: number | string, param: SceneParameter): AdjustmentResult {
  const parameters = spec.parameters.map((p, i) => (i === index ? { ...p, value } : p));
  const requiresRebuild = !LIVE_STAGES.includes(param.stage);
  return {
    applied: true,
    // The operator's own adjustment is now a SPOKEN value and must never be
    // overwritten by a later default.
    spec: { ...spec, parameters, provenance: { ...spec.provenance, [param.id]: 'SPOKEN' } },
    requiresRebuild,
    note: requiresRebuild
      ? `"${param.label}" changes what is in the scene, so the preview has to be rebuilt. Still no final render.`
      : `"${param.label}" updates live on the preview surface at no render cost.`,
  };
}

// ── The session: what actually gets accounted ────────────────────────────────

export interface ProductionSession {
  sessionId: string;
  request: string;
  spec: SceneSpec;
  surface: ControlSurface;
  /** Every adjustment, in order. The audit trail AND the cost evidence. */
  adjustments: Array<{ parameterId: string; from: number | string; to: number | string; requiredRebuild: boolean }>;
  /** Set only when Titan actually produced a file. */
  finalArtifactPath: string | null;
}

export function openSession(request: string, spec: SceneSpec, now: () => Date = () => new Date()): ProductionSession {
  return {
    sessionId: createHash('sha1').update(`${request}|${now().toISOString()}`).digest('hex').slice(0, 16),
    request,
    spec,
    surface: fabricateControls(spec),
    adjustments: [],
    finalArtifactPath: null,
  };
}

/** Record an adjustment on the session, or reject it without touching the spec. */
export function adjustSession(session: ProductionSession, parameterId: string, value: number | string): AdjustmentResult {
  const before = session.spec.parameters.find((p) => p.id === parameterId)?.value;
  const result = applyAdjustment(session.spec, parameterId, value);
  if (!result.applied) return result;
  session.adjustments.push({ parameterId, from: before ?? '', to: value, requiredRebuild: result.requiresRebuild });
  session.spec = result.spec;
  session.surface = fabricateControls(result.spec);
  return result;
}

export interface CostAccount {
  adjustments: number;
  /** Renders that the old one-render-per-change path would have cost. */
  rendersAvoided: number;
  /** Renders this session will actually pay for. */
  rendersPaid: number;
  statement: string;
}

/**
 * The compute argument, stated in numbers rather than asserted. Deliberately
 * counts only what happened — a session with no adjustments avoided nothing, and
 * claiming otherwise would be the fake-success this runtime exists to prevent.
 */
export function accountFor(session: ProductionSession): CostAccount {
  const adjustments = session.adjustments.length;
  const rendersPaid = session.finalArtifactPath ? 1 : 0;
  return {
    adjustments,
    rendersAvoided: adjustments,
    rendersPaid,
    statement: adjustments === 0
      ? `No adjustments were made, so nothing was avoided. ${rendersPaid} render(s) paid.`
      : `${adjustments} adjustment(s) were made on the preview surface. On a one-render-per-change path each would have cost a full render; here they cost none, and ${rendersPaid} final render was paid.`,
  };
}
