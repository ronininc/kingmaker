/**
 * Fabrication text->geometry lane — deterministic structured-prompt CSG generation.
 *
 * WHY THIS EXISTS
 * Previously a fabrication concept with no supplied STL was honestly refused: there was
 * no path from a text description to real geometry. This lane closes that gap using the
 * EXISTING Manifold (elalish/manifold, Apache-2.0) CSG kernel already wired into
 * fabrication-manifold.ts — no new geometry kernel is introduced, and OpenSCAD/FreeCAD
 * (tool-gated, subprocess-based) are never required.
 *
 * SCOPE / GOVERNANCE
 * - Parsing is a DETERMINISTIC structured-prompt grammar (regex over a fixed vocabulary
 *   of primitives + boolean operations + dimensions), not free-form natural language.
 *   Free-form NL parsing (an LLM-backed lane) is a documented follow-up — see
 *   `parseGeometryPrompt`'s UNRECOGNIZED reason — and is intentionally NOT implemented
 *   here so every accepted prompt maps to an unambiguous, auditable geometry spec.
 * - Real-machine actuation stays INTENTIONALLY HELD. This module never dispatches to a
 *   machine adapter. If the prompt text itself asks for machine actuation (e.g. "print
 *   this on the printer now"), that request is detected and reported back as
 *   EXECUTION_HELD_NO_BINDING — the same fail-closed posture as
 *   fabrication-execution-adapters.ts's dispatchFabricationAdapterAction — while the
 *   geometry itself is still generated. Nothing in this file can actuate hardware.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { getFabricationPreviewDir } from '../utils/runtime-paths.js';
import { detectManifoldAdapter } from './fabrication-manifold.js';
import { analyzeStlTopology } from './fabrication-stl-topology.js';
import { writeBinaryStl, type ManifoldMeshLike } from './fabrication-manifold.js';

// ── Deterministic structured-prompt grammar ─────────────────────────────────────

export interface ParsedPrimitiveCube { kind: 'cube'; sizeMm: [number, number, number] }
export interface ParsedPrimitiveSphere { kind: 'sphere'; diameterMm: number }
export interface ParsedPrimitiveCylinder { kind: 'cylinder'; diameterMm: number; heightMm: number }
export type ParsedPrimitive = ParsedPrimitiveCube | ParsedPrimitiveSphere | ParsedPrimitiveCylinder;

export interface ParsedBooleanOp {
  op: 'subtract' | 'add';
  shape: 'cylinder' | 'sphere' | 'cube';
  sizeMm: number; // diameter for cylinder/sphere, edge length for cube
  axis: 'x' | 'y' | 'z';
}

export interface ParsedGeometryPrompt {
  ok: true;
  primitive: ParsedPrimitive;
  booleans: ParsedBooleanOp[];
  requestedMachineActuation: boolean;
}

export interface UnparseablePrompt {
  ok: false;
  reason: 'NO_RECOGNIZED_PRIMITIVE' | 'DIMENSION_OUT_OF_BOUNDS';
  note: string;
}

export const GEOMETRY_GRAMMAR_SUMMARY =
  'Deterministic structured-prompt grammar only. Primitives: "<N>mm cube", "<W>x<D>x<H>mm box", '
  + '"<N>mm sphere", "<D>mm diameter, <H>mm tall cylinder". Optional boolean clause: '
  + '"with/plus/minus/subtract/union with/add a <N>mm hole|sphere|cube [through the x|y|z axis] '
  + '[through/at/from/on the center]" (a "hole" is always subtractive; sphere/cube default to union '
  + 'unless "minus"/"subtract" is used). Free-form natural-language parsing is a documented follow-up, '
  + 'not implemented in this lane.';

const CUBE_UNIFORM = /(?:^|\s)(\d+(?:\.\d+)?)\s*mm\s+cube\b/i;
const BOX_WDH = /(?:^|\s)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm\s+box\b/i;
const SPHERE = /(?:^|\s)(\d+(?:\.\d+)?)\s*mm\s+sphere\b/i;
const CYLINDER = /(?:^|\s)(\d+(?:\.\d+)?)\s*mm\s+diameter,?\s*(\d+(?:\.\d+)?)\s*mm\s+(?:tall|high|height)\s+cylinder\b/i;

const BOOLEAN_CLAUSE =
  /\b(with|plus|union(?:ed)?\s+with|minus|subtract(?:ing)?|add(?:ing)?)\s+an?\s+(\d+(?:\.\d+)?)\s*mm\s+(?:diameter\s+)?(hole|sphere|cube)\b(?:\s+through\s+the\s+(x|y|z)[- ]?axis)?(?:\s+(?:through|at|from|on)\s+the\s+center)?/i;

/** Coarse, deterministic keyword screen for machine-actuation language inside the prompt text itself. */
const MACHINE_ACTUATION =
  /\b(?:print|send|actuate|cut|fabricate|manufacture|start)\b[^.]{0,40}?\b(?:real\s+)?(?:machine|printer|cnc|3d\s*printer)\b/i;

const MAX_DIMENSION_MM = 2000;

function boundedDimensions(values: number[]): boolean {
  return values.every((value) => Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION_MM);
}

/** Deterministically parse a structured text prompt into a primitive + boolean-op geometry spec. */
export function parseGeometryPrompt(rawText: string): ParsedGeometryPrompt | UnparseablePrompt {
  const text = String(rawText ?? '').trim();
  const requestedMachineActuation = MACHINE_ACTUATION.test(text);

  // Find the boolean clause FIRST and restrict primitive matching to the text before it —
  // otherwise a boolean operand's own shape/size (e.g. "...plus a 6mm cube...") can be
  // mis-picked as the primitive when its regex happens to match anywhere in the full string.
  const boolMatch = text.match(BOOLEAN_CLAUSE);
  const primaryText = boolMatch && typeof boolMatch.index === 'number' ? text.slice(0, boolMatch.index) : text;

  let primitive: ParsedPrimitive | null = null;
  const boxMatch = primaryText.match(BOX_WDH);
  const cubeMatch = primaryText.match(CUBE_UNIFORM);
  const cylinderMatch = primaryText.match(CYLINDER);
  const sphereMatch = primaryText.match(SPHERE);

  if (boxMatch) {
    primitive = { kind: 'cube', sizeMm: [Number(boxMatch[1]), Number(boxMatch[2]), Number(boxMatch[3])] };
  } else if (cubeMatch) {
    const size = Number(cubeMatch[1]);
    primitive = { kind: 'cube', sizeMm: [size, size, size] };
  } else if (cylinderMatch) {
    primitive = { kind: 'cylinder', diameterMm: Number(cylinderMatch[1]), heightMm: Number(cylinderMatch[2]) };
  } else if (sphereMatch) {
    primitive = { kind: 'sphere', diameterMm: Number(sphereMatch[1]) };
  }

  if (!primitive) {
    return { ok: false, reason: 'NO_RECOGNIZED_PRIMITIVE', note: GEOMETRY_GRAMMAR_SUMMARY };
  }
  const primitiveDims = primitive.kind === 'cube' ? primitive.sizeMm
    : primitive.kind === 'sphere' ? [primitive.diameterMm]
    : [primitive.diameterMm, primitive.heightMm];
  if (!boundedDimensions(primitiveDims)) {
    return { ok: false, reason: 'DIMENSION_OUT_OF_BOUNDS', note: `Every parsed dimension must be a finite value between 0 and ${MAX_DIMENSION_MM} millimeters.` };
  }

  const booleans: ParsedBooleanOp[] = [];
  if (boolMatch) {
    const opWord = String(boolMatch[1]).toLowerCase();
    const size = Number(boolMatch[2]);
    const shapeWord = String(boolMatch[3]).toLowerCase() as 'hole' | 'sphere' | 'cube';
    const axis = (boolMatch[4]?.toLowerCase() as 'x' | 'y' | 'z' | undefined) ?? 'z';
    if (!boundedDimensions([size])) {
      return { ok: false, reason: 'DIMENSION_OUT_OF_BOUNDS', note: `The boolean-operation dimension must be a finite value between 0 and ${MAX_DIMENSION_MM} millimeters.` };
    }
    const op: 'subtract' | 'add' = shapeWord === 'hole' || /^(minus|subtract)/.test(opWord) ? 'subtract' : 'add';
    const shape: 'cylinder' | 'sphere' | 'cube' = shapeWord === 'hole' ? 'cylinder' : shapeWord;
    booleans.push({ op, shape, sizeMm: size, axis });
  }

  return { ok: true, primitive, booleans, requestedMachineActuation };
}

// ── Manifold CSG construction ────────────────────────────────────────────────────

interface ManifoldSolid {
  translate: (v: [number, number, number]) => ManifoldSolid;
  rotate: (v: [number, number, number]) => ManifoldSolid;
  add: (other: ManifoldSolid) => ManifoldSolid;
  subtract: (other: ManifoldSolid) => ManifoldSolid;
  getMesh: () => ManifoldMeshLike;
  delete?: () => void;
}

interface ManifoldNamespace {
  cube: (size: [number, number, number], center?: boolean) => ManifoldSolid;
  sphere: (radius: number, circularSegments?: number) => ManifoldSolid;
  cylinder: (height: number, radiusLow: number, radiusHigh?: number, circularSegments?: number, center?: boolean) => ManifoldSolid;
}

const CIRCULAR_SEGMENTS = 48;

function buildPrimitiveSolid(M: ManifoldNamespace, primitive: ParsedPrimitive, disposables: Array<{ delete?: () => void }>): ManifoldSolid {
  const solid = primitive.kind === 'cube'
    ? M.cube(primitive.sizeMm, true)
    : primitive.kind === 'sphere'
      ? M.sphere(primitive.diameterMm / 2, CIRCULAR_SEGMENTS)
      : M.cylinder(primitive.heightMm, primitive.diameterMm / 2, primitive.diameterMm / 2, CIRCULAR_SEGMENTS, true);
  disposables.push(solid);
  return solid;
}

/** Extent of the primitive along a given axis — used to oversize a through-hole so it fully punctures both faces. */
function primitiveExtentAlongAxis(primitive: ParsedPrimitive, axis: 'x' | 'y' | 'z'): number {
  if (primitive.kind === 'cube') return primitive.sizeMm[axis === 'x' ? 0 : axis === 'y' ? 1 : 2];
  if (primitive.kind === 'sphere') return primitive.diameterMm;
  return axis === 'z' ? primitive.heightMm : primitive.diameterMm;
}

function buildBooleanSolid(
  M: ManifoldNamespace,
  booleanOp: ParsedBooleanOp,
  primitive: ParsedPrimitive,
  disposables: Array<{ delete?: () => void }>,
): ManifoldSolid {
  if (booleanOp.shape === 'cylinder') {
    // Oversize past both faces along the chosen axis so subtraction always fully punctures the solid.
    const overshootHeight = primitiveExtentAlongAxis(primitive, booleanOp.axis) + 4;
    let solid = M.cylinder(overshootHeight, booleanOp.sizeMm / 2, booleanOp.sizeMm / 2, CIRCULAR_SEGMENTS, true);
    disposables.push(solid);
    // Cylinder extrudes along Z by default; rotate onto X or Y as requested (sign is irrelevant — the
    // hole is symmetric through the center either way).
    if (booleanOp.axis === 'x') { solid = solid.rotate([0, 90, 0]); disposables.push(solid); }
    else if (booleanOp.axis === 'y') { solid = solid.rotate([90, 0, 0]); disposables.push(solid); }
    return solid;
  }
  if (booleanOp.shape === 'sphere') {
    const solid = M.sphere(booleanOp.sizeMm / 2, CIRCULAR_SEGMENTS);
    disposables.push(solid);
    return solid;
  }
  const solid = M.cube([booleanOp.sizeMm, booleanOp.sizeMm, booleanOp.sizeMm], true);
  disposables.push(solid);
  return solid;
}

function sha256(file: string): string { return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`; }

export interface TextToGeometryInput {
  tenantId: string;
  artifactId: string;
  prompt: unknown;
}

/**
 * Turn a deterministic structured text prompt into real geometry via the existing Manifold
 * CSG stack, and write a verified STL artifact. Fails CLOSED at every stage: an unparseable
 * prompt, a missing Manifold install, or an empty/unwritten mesh all return ok:false — this
 * never claims a geometry artifact that was not actually produced and verified on disk.
 */
export async function generateGeometryFromPrompt(input: TextToGeometryInput): Promise<Record<string, unknown>> {
  const promptText = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!promptText) {
    return { ok: false, state: 'INVALID_SPECIFICATION', reason: 'PROMPT_REQUIRED' };
  }

  const parsed = parseGeometryPrompt(promptText);
  if (!parsed.ok) {
    return { ok: false, state: 'UNPARSEABLE_PROMPT', reason: parsed.reason, note: parsed.note };
  }

  const detection = detectManifoldAdapter();
  if (!detection.available) {
    return { ok: false, state: 'CONFIG_HOLD', reason: detection.reason ?? 'MANIFOLD_NOT_INSTALLED', adapter: detection };
  }

  const safeTenant = String(input.tenantId || 'default').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80) || 'default';
  const safeArtifact = String(input.artifactId || 'geometry').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 100) || 'geometry';
  const out = path.join(getFabricationPreviewDir(), safeTenant, safeArtifact, 'cad-generated');
  mkdirSync(out, { recursive: true });
  const stl = path.join(out, 'geometry.stl');

  const disposables: Array<{ delete?: () => void }> = [];
  try {
    // Variable specifier (not a static literal) so TypeScript does not hard-require the optional
    // package at compile time — it is resolved at runtime only when installed, matching the
    // fabrication-manifold.ts enclosure lane.
    const specifier = 'manifold-3d';
    const mod = (await import(specifier)) as { default: () => Promise<{ setup: () => void; Manifold: ManifoldNamespace }> };
    const wasm = await mod.default();
    wasm.setup();
    const M = wasm.Manifold;

    let solid = buildPrimitiveSolid(M, parsed.primitive, disposables);
    for (const booleanOp of parsed.booleans) {
      const operand = buildBooleanSolid(M, booleanOp, parsed.primitive, disposables);
      solid = booleanOp.op === 'subtract' ? solid.subtract(operand) : solid.add(operand);
      disposables.push(solid);
    }

    const mesh = solid.getMesh();
    if (!mesh || !mesh.triVerts || mesh.triVerts.length < 3) {
      return { ok: false, state: 'FAILED', reason: 'MANIFOLD_EMPTY_MESH', adapter: detection };
    }
    const triangles = writeBinaryStl(stl, mesh);
    if (!existsSync(stl) || statSync(stl).size < 134 || triangles < 1) {
      return { ok: false, state: 'FAILED', reason: 'MANIFOLD_STL_NOT_WRITTEN', adapter: detection };
    }
    const topology = analyzeStlTopology(readFileSync(stl));

    // This module never actuates hardware. If the prompt itself asked for machine actuation,
    // report that request back as intentionally held — the geometry is still generated.
    const machineActuation = parsed.requestedMachineActuation
      ? {
          requested: true,
          status: 'EXECUTION_HELD_NO_BINDING' as const,
          actuated: false,
          sentToMachine: false,
          disclosure: 'Real-machine actuation is intentionally held: Solomon has no attested physical-machine binding. Only geometry was generated; nothing was sent to a machine.',
        }
      : { requested: false, status: 'NOT_REQUESTED' as const, actuated: false, sentToMachine: false };

    return {
      ok: true,
      state: 'PREVIEW_CAD_GENERATED',
      backend: 'manifold-wasm-text-to-geometry-v1',
      engine: 'manifold-3d',
      license: 'Apache-2.0',
      units: 'millimeters',
      prompt: promptText,
      parsedSpec: { primitive: parsed.primitive, booleans: parsed.booleans },
      meshMetrics: {
        vertices: topology.vertices,
        triangles: topology.triangles,
        manifold: topology.manifold,
        boundaryEdges: topology.boundaryEdges,
        nonManifoldEdges: topology.nonManifoldEdges,
      },
      artifacts: [{ kind: 'STL_MESH', path: stl, hash: sha256(stl) }],
      manufacturingReady: false,
      machineActuation,
      disclosure:
        'Real deterministic CSG mesh generated in-process by Manifold (Apache-2.0) from a deterministic structured-prompt grammar (not free-form NL). '
        + 'Manufacturing readiness still requires tolerances, material, process, fastener, load, and human engineering validation. '
        + 'Free-form natural-language parsing is a documented follow-up, not implemented in this lane.',
      adapter: detection,
    };
  } catch (error) {
    // Fail CLOSED — never claim a render that did not happen.
    return { ok: false, state: 'FAILED', reason: `MANIFOLD_RENDER_ERROR: ${(error as Error).message}`.slice(0, 500), adapter: detection };
  } finally {
    for (const item of disposables.reverse()) {
      try { item?.delete?.(); } catch { /* best-effort WASM disposal */ }
    }
  }
}
