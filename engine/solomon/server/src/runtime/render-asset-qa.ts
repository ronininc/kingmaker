// RENDER-ASSET QA GATE — a structural quality gate for a GENERATED render asset (mesh / image / video),
// checked BEFORE the canonical media conductor seals it into evidence_commit. Today the conductor seals
// whatever the render produced; a degenerate, mis-oriented, or over-budget mesh reaches evidence with no
// gate. This closes that gap.
//
// The honest split (the whole point) — mirrors what a QA adapter can and cannot know:
//   • STRUCTURAL checks (format, hierarchy, triangle count, bounding box, scale, ground contact,
//     up-axis, animation structure) are objective and DECIDED HERE. Deterministic, CPU-only, no GPU —
//     runs on the 8GB M3 with zero model load ([[tss-8gb-systems-cost-map]]).
//   • SEMANTIC checks ("does this symmetric mesh face the correct way", "does it match the requested
//     style", "are there visual artifacts") CANNOT be decided from geometry. They are ESCALATED, never
//     auto-passed — surfaced for a vision model or the operator ([[tss-decision-reasoner-advisory-only]]).
//
// Governance: a structural FAILURE is a hard block (a broken mesh is objectively unusable — a certainty,
// like the one anti-theft veto). Semantic concerns are ADVISORY: warn -> commit -> advise, surfaced in
// the evidence box, never a silent auto-accept and never a silent block ([[tss-solomon-governance-doctrine]]).
// No fabrication: a check is 'ok' only when the geometry actually satisfies it.

import type { UpAxis } from './render-engine-registry.js';
export type { UpAxis } from './render-engine-registry.js';

export type QaAssetKind = 'mesh' | 'image' | 'video';

export interface MeshAsset {
  kind: 'mesh';
  triangles: number;
  vertices: number;
  /** Axis-aligned bounds in the asset's own units. */
  bbox: { min: [number, number, number]; max: [number, number, number] };
  hasNormals: boolean;
  hasUVs: boolean;
  /** Number of distinct materials/textures. 0 = untextured (UVs not required). */
  materials: number;
  /** The asset's up-axis as exported. Godot/three.js are y-up; Blender/O3DE are z-up. */
  upAxis: UpAxis;
  animationClips?: Array<{ name: string; frames: number }>;
  watertight?: boolean;
}

export interface ImageAsset {
  kind: 'image';
  width: number;
  height: number;
  hasAlpha: boolean;
}

export interface VideoAsset {
  kind: 'video';
  width: number;
  height: number;
  frames: number;
  /** Frame RATE. Optional: the produced-clip check runs on `frames`; `playable_fps` runs only when the
   *  real rate is known (some producers surface a frame COUNT but no rate — never invent one). */
  fps?: number;
}

export type QaAsset = MeshAsset | ImageAsset | VideoAsset;

/** Acceptance envelope. Sensible real-time-game defaults; the caller tightens per target engine. */
export interface QaBudget {
  /** Real-time triangle ceiling for one asset. */
  maxTriangles?: number;
  /** Largest allowed dimension of the bounding box (units). Guards against absurd scale. */
  maxScaleUnits?: number;
  /** Smallest allowed largest-dimension (units). Guards against a collapsed/zero mesh. */
  minScaleUnits?: number;
  /** How far the mesh floor may sit from y/z=0 and still count as "on the ground" (units). */
  groundToleranceUnits?: number;
  /** Assert the mesh sits on the ground. Default true (a single generated asset should). Set false for a
   *  whole SCENE mesh (a recombined round-trip scene need not be centered on the origin). */
  expectGrounded?: boolean;
  /** The up-axis the TARGET engine expects. A mismatch means the asset imports lying on its side. */
  expectUpAxis?: UpAxis;
  /** Minimum pixels on the short edge for an image/video to be usable. */
  minShortEdgePx?: number;
  /** Minimum frames for a video to be a clip rather than a still. */
  minFrames?: number;
}

const DEFAULT_BUDGET: Required<Omit<QaBudget, 'expectUpAxis'>> & { expectUpAxis?: UpAxis } = {
  maxTriangles: 200_000,
  maxScaleUnits: 1_000,
  minScaleUnits: 0.01,
  groundToleranceUnits: 0.05,
  expectGrounded: true,
  minShortEdgePx: 256,
  minFrames: 8,
  expectUpAxis: undefined,
};

export interface QaCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface QaVerdict {
  kind: QaAssetKind;
  /** All STRUCTURAL checks passed — the asset is objectively usable. */
  structuralPassed: boolean;
  checks: QaCheck[];
  /** Always true: geometry passing does NOT mean it looks right. What a vision model / operator must confirm. */
  semanticReviewNeeded: boolean;
  semanticChecks: string[];
  escalation: 'vision-model-or-operator';
  summary: string;
}

function axisIndex(up: UpAxis): number {
  return up === 'y' ? 1 : 2;
}

function largestDimension(bbox: MeshAsset['bbox']): number {
  const dx = bbox.max[0] - bbox.min[0];
  const dy = bbox.max[1] - bbox.min[1];
  const dz = bbox.max[2] - bbox.min[2];
  return Math.max(dx, dy, dz);
}

function checkMesh(asset: MeshAsset, budget: Required<Omit<QaBudget, 'expectUpAxis'>> & { expectUpAxis?: UpAxis }): QaCheck[] {
  const checks: QaCheck[] = [];
  const dim = largestDimension(asset.bbox);

  checks.push({
    name: 'non_degenerate',
    ok: asset.triangles > 0 && asset.vertices >= 3,
    detail: `${asset.triangles} triangles / ${asset.vertices} vertices`,
  });
  checks.push({
    name: 'bbox_nonzero',
    ok: dim > 0,
    detail: `largest dimension ${dim.toFixed(3)} units`,
  });
  checks.push({
    name: 'plausible_scale',
    ok: dim >= budget.minScaleUnits && dim <= budget.maxScaleUnits,
    detail: `${dim.toFixed(3)} within [${budget.minScaleUnits}, ${budget.maxScaleUnits}] units`,
  });
  if (budget.expectGrounded !== false) {
    const floor = asset.bbox.min[axisIndex(asset.upAxis)];
    checks.push({
      name: 'ground_contact',
      ok: Math.abs(floor) <= budget.groundToleranceUnits,
      detail: `floor at ${floor.toFixed(3)} on ${asset.upAxis}-axis (tolerance ${budget.groundToleranceUnits})`,
    });
  }
  if (budget.expectUpAxis) {
    checks.push({
      name: 'up_axis',
      ok: asset.upAxis === budget.expectUpAxis,
      detail: `asset is ${asset.upAxis}-up; target expects ${budget.expectUpAxis}-up`,
    });
  }
  checks.push({
    name: 'triangle_budget',
    ok: asset.triangles <= budget.maxTriangles,
    detail: `${asset.triangles} <= ${budget.maxTriangles} budget`,
  });
  checks.push({
    name: 'shading_ready',
    ok: asset.hasNormals,
    detail: asset.hasNormals ? 'normals present' : 'no normals — lighting will be flat',
  });
  checks.push({
    name: 'texture_ready',
    ok: asset.materials === 0 || asset.hasUVs,
    detail: asset.materials === 0 ? 'untextured (UVs not required)' : asset.hasUVs ? `${asset.materials} materials with UVs` : `${asset.materials} materials but NO UVs`,
  });
  if (asset.animationClips && asset.animationClips.length) {
    const bad = asset.animationClips.filter((c) => !(c.frames > 0)).map((c) => c.name);
    checks.push({
      name: 'animation_structure',
      ok: bad.length === 0,
      detail: bad.length ? `empty clips: ${bad.join(', ')}` : `${asset.animationClips.length} clip(s), all have frames`,
    });
  }
  return checks;
}

function checkImage(asset: ImageAsset, budget: typeof DEFAULT_BUDGET): QaCheck[] {
  const shortEdge = Math.min(asset.width, asset.height);
  return [
    { name: 'nonzero_dimensions', ok: asset.width > 0 && asset.height > 0, detail: `${asset.width}x${asset.height}` },
    { name: 'resolution_floor', ok: shortEdge >= budget.minShortEdgePx, detail: `short edge ${shortEdge}px >= ${budget.minShortEdgePx}px` },
  ];
}

function checkVideo(asset: VideoAsset, budget: typeof DEFAULT_BUDGET): QaCheck[] {
  const shortEdge = Math.min(asset.width, asset.height);
  const checks: QaCheck[] = [
    { name: 'nonzero_dimensions', ok: asset.width > 0 && asset.height > 0, detail: `${asset.width}x${asset.height}` },
    { name: 'resolution_floor', ok: shortEdge >= budget.minShortEdgePx, detail: `short edge ${shortEdge}px >= ${budget.minShortEdgePx}px` },
    { name: 'is_a_clip', ok: asset.frames >= budget.minFrames, detail: `${asset.frames} frames >= ${budget.minFrames}` },
  ];
  if (typeof asset.fps === 'number') {
    checks.push({ name: 'playable_fps', ok: asset.fps > 0, detail: `${asset.fps} fps` });
  }
  return checks;
}

const SEMANTIC_CHECKS: Record<QaAssetKind, string[]> = {
  mesh: ['faces the requested direction', 'matches the requested style', 'no missing/inside-out faces or clipping'],
  image: ['depicts the requested subject', 'matches the requested style', 'no obvious generation artifacts'],
  video: ['motion is natural and on-brief', 'no flicker/warping artifacts', 'matches the requested style'],
};

export function inspectAsset(asset: QaAsset, budget: QaBudget = {}): QaVerdict {
  const b = { ...DEFAULT_BUDGET, ...budget };
  const checks = asset.kind === 'mesh' ? checkMesh(asset, b)
    : asset.kind === 'image' ? checkImage(asset, b)
    : checkVideo(asset, b);
  const structuralPassed = checks.every((c) => c.ok);
  const failed = checks.filter((c) => !c.ok).map((c) => c.name);
  return {
    kind: asset.kind,
    structuralPassed,
    checks,
    semanticReviewNeeded: true,
    semanticChecks: SEMANTIC_CHECKS[asset.kind],
    escalation: 'vision-model-or-operator',
    summary: structuralPassed
      ? `structural QA passed (${checks.length} checks); semantic review still required before it reads as correct`
      : `structural QA FAILED: ${failed.join(', ')}`,
  };
}

export interface QaGateResult {
  /** Hard gate: false blocks the commit. Only a structural failure blocks. */
  allowed: boolean;
  verdict: QaVerdict;
  /** Human-facing reason for the evidence box. */
  reason: string;
}

/**
 * The gate the conductor calls before evidence_commit. Structural failure BLOCKS (objectively unusable).
 * Structural pass ALLOWS the commit but carries semanticReviewNeeded forward as an advisory the evidence
 * box must surface — warn -> commit -> advise, never a silent auto-accept of "it looks right".
 */
export function gateAssetForCommit(asset: QaAsset, budget: QaBudget = {}): QaGateResult {
  const verdict = inspectAsset(asset, budget);
  if (!verdict.structuralPassed) {
    return { allowed: false, verdict, reason: `Blocked from evidence: ${verdict.summary}.` };
  }
  return {
    allowed: true,
    verdict,
    reason: `Committed with advisory: ${verdict.summary}. Confirm: ${verdict.semanticChecks.join('; ')}.`,
  };
}
