#!/usr/bin/env tsx
// Deterministic proof of the pure-TS CAM lane: 2.5D pocket/profile toolpaths → G-code, verified
// by ROUND-TRIPPING the emitted program through parseGcode (the plan is not trusted), plus the
// planar STL layer slicer → printer perimeters, and the adapter dry-run now emitting a REAL,
// hashed command plan when geometry is supplied (the legacy stub only when it is not).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  emitFdmGcode,
  emitMillingGcode,
  emitPrinterGcode,
  extrusionPerMm,
  fitArcs,
  moveExtents,
  parseGcode,
  planFdmPrint,
  planPocketToolpath,
  sampleMove,
  sliceStlLayers,
  verifyMillingGcode,
  verifyPrinterGcode,
  verifySupportClearance,
  type FdmPrintPlan,
  type MillingWallSpec,
  type PocketSpec,
  type Point2,
} from '../../server/src/runtime/fabrication/toolpath-gcode.js';
import { dispatchFabricationAdapterAction, simulateFabricationAdapter } from '../../server/src/runtime/fabrication-execution-adapters.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

// ── Pocket: 40×30 rectangle, 6mm tool, 5mm deep in 1.5mm steps ──────────────────
const pocket: PocketSpec = {
  boundary: [[0, 0], [40, 0], [40, 30], [0, 30]],
  operation: 'pocket', strategy: 'zigzag', toolDiameter: 6, stepover: 0.4,
  depth: 5, stepDown: 1.5, safeZ: 5, stockTopZ: 0, feedXY: 800, feedZ: 200, spindleRpm: 12000,
};
const plan = planPocketToolpath(pocket);
check('GC-01 zigzag pocket plans with 4 step-down levels ending exactly at -5', plan.ok && plan.levels.length === 4 && plan.levels[plan.levels.length - 1] === -5,
  `levels=${plan.levels.join(',')} passes=${plan.passes.length}`);
const gcode = emitMillingGcode(plan, 'gc-pocket');
const parsed = parseGcode(gcode.text);
check('GC-02 emitted program declares G21 + G90 and parses with zero errors', /^G21\b/m.test(gcode.text) && /^G90\b/m.test(gcode.text) && parsed.errors.length === 0 && parsed.units === 'mm',
  `lines=${gcode.lines.length} moves=${parsed.moves.length}`);
const verify = verifyMillingGcode(gcode.text, { stockMin: [0, 0], stockMax: [40, 30], targetZ: -5, safeZ: 5 });
check('GC-03 every feed move stays inside the pocket/stock bounds (parsed, not trusted)', verify.feedMovesWithinStock, JSON.stringify(parsed.feedBounds));
const fb = parsed.feedBounds!;
check('GC-04 the tool centre keeps ≥ r=3mm from every wall (feed bounds within [3,37]×[3,27])',
  fb.min[0] >= 3 - 1e-6 && fb.max[0] <= 37 + 1e-6 && fb.min[1] >= 3 - 1e-6 && fb.max[1] <= 27 + 1e-6, `x=[${fb.min[0]},${fb.max[0]}] y=[${fb.min[1]},${fb.max[1]}]`);
check('GC-05 full depth reached (deepest feed Z = -5) and never cut deeper', verify.reachedFullDepth && !verify.feedBelowStockBottom, `deepest=${verify.deepestZ}`);
check('GC-06 no rapid (G0) moves in XY or descends while below safe Z', verify.rapidsBelowSafeZ === 0 && verify.passed, `rapidsBelowSafeZ=${verify.rapidsBelowSafeZ}`);
const levelsSeen = new Set(parsed.moves.filter((m) => m.type === 'feed' && m.from[2] === m.to[2]).map((m) => m.to[2]));
check('GC-07 horizontal cutting happens at every step-down level (-1.5, -3, -4.5, -5)', [-1.5, -3, -4.5, -5].every((z) => levelsSeen.has(z)), [...levelsSeen].join(','));
check('GC-08 measured coverage ≥ 98% (the unreachable remainder is the round-tool corner, reported not hidden)',
  (plan.coverage ?? 0) >= 0.98 && (plan.coverage ?? 1) < 1 && plan.warnings.some((w) => w.startsWith('MEASURED_COVERAGE_')), `coverage=${plan.coverage?.toFixed(4)}`);

// A deliberately bad program: a rapid across the part at cutting depth must be caught.
const unsafe = `${gcode.text}G0 Z-2\nG0 X10 Y10\n`;
const unsafeVerify = verifyMillingGcode(unsafe, { stockMin: [0, 0], stockMax: [40, 30], targetZ: -5, safeZ: 5 });
check('GC-09 the verifier catches an injected rapid below safe Z (it is not a rubber stamp)', !unsafeVerify.passed && unsafeVerify.rapidsBelowSafeZ >= 1, unsafeVerify.issues.join(','));

// Offset strategy + profile.
const offsetPlan = planPocketToolpath({ ...pocket, strategy: 'offset' });
const offsetVerify = verifyMillingGcode(emitMillingGcode(offsetPlan).text, { stockMin: [0, 0], stockMax: [40, 30], targetZ: -5, safeZ: 5 });
check('GC-10 offset (concentric ring) strategy produces validated rings that also verify', offsetPlan.ok && offsetPlan.strategyUsed === 'offset' && offsetPlan.passes.length >= 2 && offsetVerify.passed,
  `rings=${offsetPlan.passes.length} coverage=${offsetPlan.coverage?.toFixed(3)}`);
const profile = planPocketToolpath({ ...pocket, operation: 'profile-outside' });
const profileBounds = parseGcode(emitMillingGcode(profile).text).feedBounds!;
check('GC-11 outside profile runs exactly one tool radius outside the part ([-3,43]×[-3,33])',
  profile.ok && Math.abs(profileBounds.min[0] + 3) < 1e-6 && Math.abs(profileBounds.max[0] - 43) < 1e-6 && Math.abs(profileBounds.max[1] - 33) < 1e-6,
  JSON.stringify(profileBounds));
const lShape = planPocketToolpath({ ...pocket, boundary: [[0, 0], [40, 0], [40, 12], [15, 12], [15, 30], [0, 30]] });
const lVerify = verifyMillingGcode(emitMillingGcode(lShape).text, { stockMin: [0, 0], stockMax: [40, 30], targetZ: -5, safeZ: 5 });
// Minimum distance from the tool centre (sampled densely along every feed move) to a rectangle.
// Tolerance is the emitter's coordinate resolution (4 decimals = 0.0001 mm), not a fudge factor.
const minDistanceToRect = (text: string, rect: { min: [number, number]; max: [number, number] }): number => {
  let best = Infinity;
  for (const m of parseGcode(text).moves.filter((move) => move.type === 'feed')) {
    for (let s = 0; s <= 50; s += 1) {
      const x = m.from[0] + ((m.to[0] - m.from[0]) * s) / 50;
      const y = m.from[1] + ((m.to[1] - m.from[1]) * s) / 50;
      const dx = Math.max(rect.min[0] - x, 0, x - rect.max[0]);
      const dy = Math.max(rect.min[1] - y, 0, y - rect.max[1]);
      best = Math.min(best, Math.hypot(dx, dy));
    }
  }
  return best;
};
const lClearance = minDistanceToRect(emitMillingGcode(lShape).text, { min: [15, 12], max: [40, 30] });
check('GC-12 a non-convex L pocket keeps the tool centre ≥ r from the missing corner (sampled along every feed move)',
  lShape.ok && lVerify.passed && lClearance >= 3 - 1e-4, `passes=${lShape.passes.length} clearance=${lClearance.toFixed(4)}`);
const tooBig = planPocketToolpath({ ...pocket, toolDiameter: 35 });
check('GC-13 a tool too large for the pocket is NO_CLEARABLE_AREA (never a fake path)', !tooBig.ok && tooBig.state === 'NO_CLEARABLE_AREA');
const island = planPocketToolpath({ ...pocket, holes: [[[15, 10], [25, 10], [25, 20], [15, 20]]] });
const islandClearance = minDistanceToRect(emitMillingGcode(island).text, { min: [15, 10], max: [25, 20] });
check('GC-14 an island is left standing (tool centre stays ≥ r from it along every feed move)',
  island.ok && island.passes.length > 1 && islandClearance >= 3 - 1e-4, `passes=${island.passes.length} clearance=${islandClearance.toFixed(4)}`);

// ── Slicer on a 20×20×10 cube ────────────────────────────────────────────────────
function cubeStl(size: [number, number, number]): Buffer {
  const [x, y, z] = size;
  const v = (i: number): [number, number, number] => [(i & 1) ? x : 0, (i & 2) ? y : 0, (i & 4) ? z : 0];
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const lines = ['solid cube'];
  for (const [a, b, c, d] of faces) {
    for (const tri of [[a, b, c], [a, c, d]]) {
      lines.push('  facet normal 0 0 0', '    outer loop');
      for (const i of tri) lines.push(`      vertex ${v(i).join(' ')}`);
      lines.push('    endloop', '  endfacet');
    }
  }
  lines.push('endsolid cube');
  return Buffer.from(lines.join('\n'), 'utf8');
}
const cube = cubeStl([20, 20, 10]);
const slice = sliceStlLayers(cube, { layerHeight: 0.2 });
check('GC-15 slicing a 10mm-tall cube at 0.2mm gives exactly 50 layers', slice.ok && slice.layerCount === 50, `layers=${slice.layerCount}`);
check('GC-16 every layer has exactly one closed 4-corner perimeter loop and no open chains',
  slice.layers.every((layer) => layer.loops.length === 1 && layer.loops[0].length === 4 && layer.openChains === 0) && slice.loopCount === 50,
  `loops=${slice.loopCount} open=${slice.openChainCount}`);
const loopArea = (() => { const l = slice.layers[10].loops[0]; let s = 0; for (let i = 0; i < l.length; i += 1) { const [x1, y1] = l[i]; const [x2, y2] = l[(i + 1) % l.length]; s += x1 * y2 - x2 * y1; } return Math.abs(s / 2); })();
check('GC-17 a mid-height loop encloses exactly the 20×20 cross-section (400 mm²)', Math.abs(loopArea - 400) < 1e-6, `area=${loopArea}`);
// The legacy perimeter-only program is still available on request (mode:'perimeters-only').
const legacyPrinter = emitPrinterGcode(slice, { mode: 'perimeters-only' });
const printed = parseGcode(legacyPrinter.text);
const printTopZ = Math.max(...printed.moves.filter((m) => m.type === 'feed' && m.extrude !== null).map((m) => m.to[2]));
const extrudingMoves = printed.moves.filter((m) => m.type === 'feed' && (m.extrude ?? 0) > 0).length;
check('GC-18 legacy perimeter-only printer G-code round-trips: 50 layers × 4 extruding perimeter moves, top layer at Z=10',
  printed.errors.length === 0 && extrudingMoves === 200 && Math.abs(printTopZ - 10) < 1e-6, `extruding=${extrudingMoves} top=${printTopZ}`);
// The default printer program is the FULL plan (perimeters + infill + solid layers + supports).
const printer = emitPrinterGcode(slice);
const tetra = sliceStlLayers(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fabrication', 'simple-tetrahedron.stl')), { layerHeight: 0.1 });
check('GC-19 a tetrahedron slices into shrinking triangular loops (one per layer)',
  tetra.ok && tetra.layers.every((layer) => layer.loops.length === 1 && layer.loops[0].length === 3), `layers=${tetra.layerCount}`);
check('GC-20 an empty/non-mesh buffer is INVALID_SOURCE, not an empty "success"', sliceStlLayers(Buffer.from('not an stl')).state === 'INVALID_SOURCE');

// ── Adapter dry-run: real hashed command plan when geometry is supplied ──────────
const cnc = { adapterId: 'gc-cnc', kind: 'CNC' as const, label: 'Sim CNC', capabilities: ['dry_run'], simulationOnly: true, machineEndpoint: null, safetyProofId: null, trustLevel: 'LAB_SIMULATION' as const };
const stub = simulateFabricationAdapter(cnc);
check('GC-21 without geometry the legacy stub is still returned, now labelled STUB_NO_GEOMETRY (backward compatible)',
  stub.commandPlan.length === 3 && stub.commandPlan[0].startsWith('GCODE_DRY_RUN') && stub.planSource === 'STUB_NO_GEOMETRY');
const withJob = dispatchFabricationAdapterAction(cnc, { mode: 'SIMULATION', operatorConfirmed: false, job: { type: 'cnc-pocket', spec: pocket, stock: { min: [0, 0], max: [40, 30] }, jobName: 'gc-pocket' } });
check('GC-22 with a pocket job the dry-run plan IS the verified G-code, hashed (sha256 matches the program)',
  withJob.status === 'SIMULATION_READY' && withJob.simulation?.planSource === 'GEOMETRY' && withJob.simulation?.commandPlanSha256 === gcode.sha256 && withJob.simulation?.gcodeVerification?.passed === true && withJob.sentToMachine === false,
  String(withJob.simulation?.commandPlanSha256).slice(0, 16));
const printerAdapter = { ...cnc, adapterId: 'gc-printer', kind: 'THREE_D_PRINTER' as const };
const printJob = simulateFabricationAdapter(printerAdapter, { type: 'print-slice', stl: cube, layerHeight: 0.2 });
check('GC-23 a printer dry-run with an STL emits the full sliced program (hash matches) and it round-trip verifies',
  printJob.planSource === 'GEOMETRY' && printJob.commandPlanSha256 === printer.sha256 && printJob.printVerification?.passed === true && printJob.printVerification?.eRatioConsistent === true,
  JSON.stringify(printJob.printVerification?.issues ?? null));
let mismatchThrew = false;
try { simulateFabricationAdapter(printerAdapter, { type: 'cnc-pocket', spec: pocket, stock: { min: [0, 0], max: [40, 30] } }); } catch { mismatchThrew = true; }
check('GC-24 a job that does not match the adapter kind fails closed', mismatchThrew);
check('GC-25 G-code emission is deterministic (same spec ⇒ same sha256)', emitMillingGcode(planPocketToolpath(pocket), 'gc-pocket').sha256 === gcode.sha256);

// ══ G-code depth: arcs (G2/G3), FDM perimeters/infill/solid layers, overhangs → supports, E-values ══

type V3 = [number, number, number];
function facetsToStl(tris: Array<[V3, V3, V3]>): Buffer {
  const out = ['solid t'];
  for (const tri of tris) { out.push('facet normal 0 0 0', 'outer loop'); for (const v of tri) out.push(`vertex ${v.join(' ')}`); out.push('endloop', 'endfacet'); }
  out.push('endsolid t');
  return Buffer.from(out.join('\n'), 'utf8');
}
/** A hexahedron from 8 corners (bit 0 = +x, bit 1 = +y, bit 2 = top), triangulated. */
function hexahedron(corner: (i: number) => V3): Array<[V3, V3, V3]> {
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const tris: Array<[V3, V3, V3]> = [];
  for (const [a, b, c, d] of faces) tris.push([corner(a), corner(b), corner(c)], [corner(a), corner(c), corner(d)]);
  return tris;
}
const box = (min: V3, max: V3) => hexahedron((i) => [(i & 1) ? max[0] : min[0], (i & 2) ? max[1] : min[1], (i & 4) ? max[2] : min[2]]);
function cylinderTris(r: number, h: number, segments: number): Array<[V3, V3, V3]> {
  const tris: Array<[V3, V3, V3]> = [];
  for (let i = 0; i < segments; i += 1) {
    const a0 = (2 * Math.PI * i) / segments;
    const a1 = (2 * Math.PI * (i + 1)) / segments;
    const p0: V3 = [r * Math.cos(a0), r * Math.sin(a0), 0];
    const p1: V3 = [r * Math.cos(a1), r * Math.sin(a1), 0];
    const q0: V3 = [p0[0], p0[1], h];
    const q1: V3 = [p1[0], p1[1], h];
    tris.push([p0, p1, q1], [p0, q1, q0], [[0, 0, 0], p1, p0], [[0, 0, h], q0, q1]);
  }
  return tris;
}
const ngon = (cx: number, cy: number, r: number, k: number): Point2[] => Array.from({ length: k }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / k), cy + r * Math.sin((2 * Math.PI * i) / k)] as Point2);

// ── Arc fitting ────────────────────────────────────────────────────────────────
const ring64 = [...ngon(0, 0, 10, 64), [10, 0] as Point2];
const sagitta = 10 * (1 - Math.cos(Math.PI / 64));
const fitLoose = fitArcs(ring64, 0.02);
const fitTight = fitArcs(ring64, sagitta * 0.5);
check('GC-26 arc fitting is tolerance-bounded: a 64-gon becomes 1 arc (+1 closing chord) at 0.02mm, and NO arc when the tolerance is below the chord sagitta',
  fitLoose.arcs === 1 && fitLoose.lines === 1 && fitLoose.pointsAbsorbed === 63 && fitLoose.maxDeviation <= 0.02 && Math.abs(fitLoose.maxDeviation - sagitta) < 1e-6
    && fitTight.arcs === 0 && fitTight.lines === 64,
  `loose=${fitLoose.arcs}/${fitLoose.lines} dev=${fitLoose.maxDeviation.toFixed(5)} sagitta=${sagitta.toFixed(5)} tight=${fitTight.arcs}/${fitTight.lines}`);

// ── Parser understands G2/G3: exact extents (not endpoints), R-form, radius mismatch ──
const arcProgram = parseGcode('G21\nG90\nG17\nG0 X10 Y0 Z0\nG3 X-10 Y0 I-10 J0 F600\nG3 X10 Y0 I10 J0\nG2 X-10 Y0 I-10 J0\nG2 X0 Y0 R10\n');
const [ccwTop, ccwBottom, cwBottom, rForm] = arcProgram.moves.slice(1);
const rCenterY = -Math.sqrt(100 - 25);
check('GC-27 the parser models G2/G3 by direction: CCW 0→π bulges to y=+10, CCW π→2π to y=−10, CW 0→−π to y=−10 (every endpoint at y=0); R-form centres on the correct side',
  arcProgram.errors.length === 0 && arcProgram.arcMoves === 4
    && Math.abs(moveExtents(ccwTop).max[1] - 10) < 1e-9 && Math.abs(moveExtents(ccwBottom).min[1] + 10) < 1e-9
    && Math.abs(moveExtents(cwBottom).min[1] + 10) < 1e-9 && cwBottom.arc!.clockwise && Math.abs(cwBottom.arc!.sweep + Math.PI) < 1e-9
    && Math.abs(ccwTop.length - Math.PI * 10) < 1e-9
    && Math.abs(rForm.arc!.center[0] + 5) < 1e-9 && Math.abs(rForm.arc!.center[1] - rCenterY) < 1e-9 && Math.abs(moveExtents(rForm).max[1] - (10 + rCenterY)) < 1e-9
    && Math.abs(arcProgram.feedBounds!.max[1] - 10) < 1e-9 && Math.abs(arcProgram.feedBounds!.min[1] + 10) < 1e-9,
  `top=${moveExtents(ccwTop).max[1]} bottom=${moveExtents(ccwBottom).min[1]} cw=${moveExtents(cwBottom).min[1]} rCenter=${rForm.arc?.center.map((v) => v.toFixed(4)).join(',')}`);
const badArc = parseGcode('G90\nG1 X0 Y0\nG2 X10 Y0 I3 J0\n');
check('GC-28 an arc whose end is not on its circle is a parse error (ARC_RADIUS_MISMATCH), never silently drawn',
  badArc.errors.some((e) => e.reason.startsWith('ARC_RADIUS_MISMATCH')), badArc.errors.map((e) => e.reason).join(','));

// ── Milling with arcs: a round pocket ─────────────────────────────────────────
const roundPocket: PocketSpec = { boundary: ngon(15, 15, 12, 64), operation: 'pocket', strategy: 'offset', toolDiameter: 4, stepover: 0.4, depth: 3, stepDown: 1, safeZ: 5, feedXY: 800, feedZ: 200 };
const roundPlan = planPocketToolpath(roundPocket);
const roundLinear = emitMillingGcode(roundPlan, 'round');
const roundArcs = emitMillingGcode(roundPlan, 'round', { arcTolerance: 0.02 });
const roundVerify = verifyMillingGcode(roundArcs.text, { stockMin: [3, 3], stockMax: [27, 27], targetZ: -3, safeZ: 5 });
// Tool-centre clearance to the round wall, sampled ALONG every arc (not just its endpoints).
const wallInscribed = 12 * Math.cos(Math.PI / 64);
let worstClearance = Infinity;
for (const m of parseGcode(roundArcs.text).moves.filter((move) => move.type === 'feed')) {
  for (const p of sampleMove(m, 24)) worstClearance = Math.min(worstClearance, wallInscribed - Math.hypot(p[0] - 15, p[1] - 15));
}
check('GC-29 a round pocket emits G2/G3 arcs (far fewer lines), verifies by round-trip, and keeps wall clearance ≥ r − maxDeviation along every arc',
  roundPlan.ok && roundArcs.arcFit.arcs > 0 && roundArcs.lines.length < roundLinear.lines.length / 2 && roundVerify.passed && roundVerify.arcMoves > 0
    && roundArcs.arcFit.maxDeviation <= 0.02 && worstClearance >= 2 - roundArcs.arcFit.maxDeviation - 1e-3,
  `lines ${roundLinear.lines.length}→${roundArcs.lines.length} arcs=${roundArcs.arcFit.arcs} maxDev=${roundArcs.arcFit.maxDeviation.toFixed(4)} clearance=${worstClearance.toFixed(4)}`);
const excursion = `${emitMillingGcode(plan, 'x').text}G0 X35 Y5\nG1 Z-1 F100\nG3 X35 Y25 I0 J10 F800\nG0 Z5\n`;
const excursionVerify = verifyMillingGcode(excursion, { stockMin: [0, 0], stockMax: [40, 30], targetZ: -5, safeZ: 5 });
check('GC-30 the verifier bounds arcs by their EXTREMES: an arc with both endpoints inside the stock that bulges out to x=45 is caught',
  !excursionVerify.passed && excursionVerify.issues.includes('FEED_MOVE_OUTSIDE_STOCK'), excursionVerify.issues.join(','));

// ── FDM: E-values from filament / nozzle / line width / layer height ──────────
const e175 = extrusionPerMm({ lineWidth: 0.45, layerHeight: 0.2, filamentDiameter: 1.75 });
const bead = (0.45 - 0.2) * 0.2 + Math.PI * 0.1 ** 2;
const e285 = extrusionPerMm({ lineWidth: 0.45, layerHeight: 0.2, filamentDiameter: 2.85 });
check('GC-31 E per mm = stadium bead area ((w−h)h + π(h/2)²) ÷ filament area; 2.85mm filament scales it by exactly (1.75/2.85)²',
  Math.abs(e175.beadAreaMm2 - bead) < 1e-12 && Math.abs(e175.ePerMm - bead / (Math.PI * 0.875 ** 2)) < 1e-12 && Math.abs(e285.ePerMm / e175.ePerMm - (1.75 / 2.85) ** 2) < 1e-12,
  `e/mm=${e175.ePerMm.toFixed(6)}`);
let widthBelowHeightRejected = false;
try { emitPrinterGcode(slice, { lineWidth: 0.1 }); } catch (error) { widthBelowHeightRejected = /LINE_WIDTH_BELOW_LAYER_HEIGHT/.test((error as Error).message); }
check('GC-32 a line width below the layer height (no valid bead) fails closed as INVALID_OPTIONS', widthBelowHeightRejected);

// ── FDM on the cube: perimeters, solid top/bottom, sparse infill, E round-trip ──
const cubePlan = planFdmPrint(slice);
const cubeProgram = emitFdmGcode(cubePlan);
const cubeVerify = verifyPrinterGcode(cubeProgram.text, { bedMin: [10, 10], bedMax: [30, 30], maxZ: 10, ePerMm: cubePlan.extrusion!.ePerMm });
const solidPattern = cubePlan.layers.map((l) => (l.hasSolidInfill ? 'S' : '.')).join('');
check('GC-33 the cube plans 2 inset perimeters on every layer (100 shells, none dropped) and the external shell sits exactly ½ line width inside the wall',
  cubePlan.ok && cubePlan.stats.perimeterPaths === 100 && cubePlan.stats.perimetersDropped === 0
    && cubePlan.layers.every((l) => { const outer = l.paths.filter((p) => p.role === 'perimeter')[1]; const xs = outer.points.map((p) => p[0]); return Math.abs(Math.min(...xs) - 0.225) < 1e-9 && Math.abs(Math.max(...xs) - 19.775) < 1e-9; }),
  `perimeters=${cubePlan.stats.perimeterPaths}`);
check('GC-34 solid infill on exactly the 3 bottom and 4 top layers; sparse infill (no solid) on the 43 layers between',
  solidPattern === `SSS${'.'.repeat(43)}SSSS` && cubePlan.layers.slice(3, 46).every((l) => l.sparseInfillLength > 0 && l.solidInfillLength === 0), solidPattern);
check('GC-35 the full cube program round-trips: on the part footprint, layer-monotonic, top at Z=10, every E proportional to its path length',
  cubeVerify.passed && cubeVerify.maxExtrudeZ === 10 && cubeVerify.eRatioConsistent === true, JSON.stringify(cubeVerify.issues));
check('GC-36 commanded filament (parsed ΣE) equals path length × E/mm (plan) to within output rounding',
  Math.abs(cubeVerify.filamentMm - cubePlan.stats.filamentMm) < 1e-5 * cubeVerify.extrudingMoves + 1e-3 && Math.abs(cubeVerify.filamentMm - cubeProgram.extrudedFilamentMm) < 1e-6,
  `parsed=${cubeVerify.filamentMm.toFixed(4)} plan=${cubePlan.stats.filamentMm.toFixed(4)}`);
const dense = planFdmPrint(slice, { infillDensity: 0.4 });
const sparseRatio = dense.stats.sparseInfillLength / cubePlan.stats.sparseInfillLength;
const grid = planFdmPrint(slice, { infillPattern: 'grid' });
const gridMid = grid.layers[20].paths.filter((p) => p.role === 'sparse-infill');
const dirs = new Set(gridMid.map((p) => Math.round((Math.atan2(p.points[1][1] - p.points[0][1], p.points[1][0] - p.points[0][0]) * 180) / Math.PI + 360) % 180));
check('GC-37 infill density is real: 40% lays ≈2× the sparse infill of 20%; grid infill crosses in two directions on one layer',
  sparseRatio > 1.8 && sparseRatio < 2.2 && dirs.size === 2, `ratio=${sparseRatio.toFixed(3)} gridDirections=${[...dirs].join(',')}`);

// ── Holes and thin walls ──────────────────────────────────────────────────────
const tube = sliceStlLayers(facetsToStl([...cylinderTris(10, 4, 48), ...cylinderTris(5, 4, 48)]), { layerHeight: 0.2 });
const tubePlan = planFdmPrint(tube);
const holeShellsOutside = tubePlan.layers.every((l) => {
  const rings = l.paths.filter((p) => p.role === 'perimeter').map((p) => p.points.map((q) => Math.hypot(q[0], q[1])));
  const inner = rings.filter((r) => Math.max(...r) < 7.5);
  const outer = rings.filter((r) => Math.min(...r) > 7.5);
  return inner.length === 2 && outer.length === 2 && inner.every((r) => Math.min(...r) >= 5 + 0.225 - 1e-6) && outer.every((r) => Math.max(...r) <= 10 - 0.225 + 1e-6);
});
check('GC-38 a hole (tube) is recognised by even-odd nesting: hole shells are offset OUTWARD into the material, outer shells inward',
  tubePlan.ok && holeShellsOutside && tubePlan.stats.perimetersDropped === 0, `perimeters=${tubePlan.stats.perimeterPaths}`);
const thin = planFdmPrint(sliceStlLayers(facetsToStl(box([0, 0, 0], [20, 0.6, 2])), { layerHeight: 0.2 }));
check('GC-39 a 0.6mm wall cannot fit a second 0.45mm shell: it is DROPPED and counted per layer, never faked',
  thin.ok && thin.stats.perimeterPaths === 10 && thin.stats.perimetersDropped === 10 && thin.warnings.some((w) => /THIN_WALL/.test(w)), `paths=${thin.stats.perimeterPaths} dropped=${thin.stats.perimetersDropped}`);

// ── Overhangs → supports ──────────────────────────────────────────────────────
const tShape = sliceStlLayers(facetsToStl([...box([10, 10, 0], [20, 20, 10]), ...box([0, 0, 10], [30, 30, 12])]), { layerHeight: 0.2 });
const tPlan = planFdmPrint(tShape, { supportSpacing: 1 });
const oh = tPlan.overhangs!;
check('GC-40 a 30×30 slab on a 10×10 pillar: the 800 mm² ring under the slab is detected at the slab\'s first layer as ONE region',
  tPlan.ok && oh.overhangCells === 800 && oh.overhangAreaMm2 === 800 && oh.regionCount === 1 && oh.regions[0].layer === 50, JSON.stringify({ cells: oh.overhangCells, regions: oh.regionCount, layer: oh.regions[0]?.layer }));
const supportPts = tPlan.layers.flatMap((l) => l.paths.filter((p) => p.role === 'support').flatMap((p) => p.points.map((q) => ({ z: l.printZ, q }))));
const supportLayers = new Set(tPlan.layers.filter((l) => l.supportLength > 0).map((l) => l.index));
check('GC-41 vertical support columns (800, all resting on the bed) fill layers 0–49 only, and never enter the pillar',
  oh.supportColumns === 800 && oh.supportColumnsOnBed === 800 && supportLayers.size === 50 && Math.min(...supportLayers) === 0 && Math.max(...supportLayers) === 49
    && supportPts.every(({ q }) => !(q[0] > 10 - 1e-9 && q[0] < 20 + 1e-9 && q[1] > 10 - 1e-9 && q[1] < 20 + 1e-9)),
  `columns=${oh.supportColumns} layers=${supportLayers.size}`);
const tProgram = emitFdmGcode(tPlan);
const tVerify = verifyPrinterGcode(tProgram.text, { bedMin: [10, 10], bedMax: [40, 40], maxZ: 12, ePerMm: tPlan.extrusion!.ePerMm });
check('GC-42 the supported T program round-trips (supports on the footprint, layer-monotonic, E proportional)', tVerify.passed, JSON.stringify(tVerify.issues));
const tNoSupport = planFdmPrint(tShape, { supportSpacing: 1, supports: false });
check('GC-43 with supports disabled the overhang is STILL reported (with a warning) and no support path is emitted',
  tNoSupport.overhangs!.overhangCells === 800 && tNoSupport.stats.supportLength === 0 && tNoSupport.warnings.includes('OVERHANGS_DETECTED_SUPPORTS_DISABLED'));
// A frustum whose walls lean OUT at `deg` from vertical (bottom 10×10, 5mm tall).
const frustum = (deg: number) => {
  const e = 5 * Math.tan((deg * Math.PI) / 180);
  return sliceStlLayers(facetsToStl(hexahedron((i) => {
    const top = (i & 4) !== 0;
    const lo = top ? -e : 0;
    const hi = top ? 10 + e : 10;
    return [(i & 1) ? hi : lo, (i & 2) ? hi : lo, top ? 5 : 0];
  })), { layerHeight: 0.2 });
};
const gentle = planFdmPrint(frustum(30), { supportSpacing: 0.5 });
const steep = planFdmPrint(frustum(60), { supportSpacing: 0.5 });
check('GC-44 the overhang angle threshold is real: 30° walls (step 0.115mm/layer < 0.2mm allowance) need no support; 60° walls (0.346mm/layer) are flagged',
  gentle.overhangs!.overhangCells === 0 && steep.overhangs!.overhangCells > 0 && steep.overhangs!.supportColumns > 0,
  `30°=${gentle.overhangs!.overhangCells} 60°=${steep.overhangs!.overhangCells} cells`);

// ── Printer arcs on a cylinder ───────────────────────────────────────────────
const cylinder = sliceStlLayers(facetsToStl(cylinderTris(10, 5, 64)), { layerHeight: 0.2 });
const cylLinear = emitFdmGcode(planFdmPrint(cylinder));
const cylArcPlan = planFdmPrint(cylinder, { arcTolerance: 0.02 });
const cylArcs = emitFdmGcode(cylArcPlan);
const cylVerify = verifyPrinterGcode(cylArcs.text, { bedMin: [0, 0], bedMax: [40, 40], maxZ: 5, ePerMm: cylArcPlan.extrusion!.ePerMm });
check('GC-45 cylinder perimeters print as G2/G3 arcs (2 per layer), the program shrinks, round-trips with E computed from ARC length, and total filament stays within 0.1%',
  cylArcs.arcFit.arcs === 2 * cylinder.layerCount && cylArcs.lines.length < cylLinear.lines.length && cylVerify.passed && cylVerify.arcMoves === cylArcs.arcFit.arcs
    && Math.abs(cylArcs.extrudedFilamentMm / cylLinear.extrudedFilamentMm - 1) < 1e-3,
  `arcs=${cylArcs.arcFit.arcs} lines ${cylLinear.lines.length}→${cylArcs.lines.length} E ${cylLinear.extrudedFilamentMm.toFixed(3)}→${cylArcs.extrudedFilamentMm.toFixed(3)}`);
check('GC-46 the FDM planner is deterministic (same slice + options ⇒ same sha256)', emitPrinterGcode(tShape, { supportSpacing: 1 }).sha256 === tProgram.sha256);

// ── Supports never pass through thin walls (ribs/fins thinner than the support grid pitch) ──
// A support run joins grid-cell CENTRES; a wall between two centres used to be crossed. Default options
// (2 mm pitch, 0.45 mm XY gap) on a 30×30×2 slab carried by a 0.8 mm fin at x 15.6–16.4.
const supportSegments = (plan: FdmPrintPlan) => plan.layers.flatMap((layer) => layer.paths.filter((p) => p.role === 'support')
  .flatMap((p) => p.points.slice(1).map((q, k) => ({ layer: layer.index, z: layer.printZ, a: p.points[k], b: q }))));
const finSlice = sliceStlLayers(facetsToStl([...box([15.6, 0, 0], [16.4, 30, 10]), ...box([0, 0, 10], [30, 30, 12])]), { layerHeight: 0.2 });
const finPlan = planFdmPrint(finSlice);
const finSegs = supportSegments(finPlan);
const finCrossing = finSegs.filter(({ z, a, b }) => z <= 10 + 1e-9 && Math.min(a[0], b[0]) < 16.4 + 0.45 - 1e-6 && Math.max(a[0], b[0]) > 15.6 - 0.45 + 1e-6);
const finLeft = finSegs.some(({ layer, a, b }) => layer === 0 && Math.max(a[0], b[0]) < 15.6);
const finRight = finSegs.some(({ layer, a, b }) => layer === 0 && Math.min(a[0], b[0]) > 16.4);
const finClearance = verifySupportClearance(finSlice, finPlan);
check('GC-47 a 0.8 mm fin under an overhang: supports are printed on BOTH sides, and NO support segment crosses the fin or comes within the 0.45 mm XY gap (independent geometric check)',
  finPlan.ok && (finPlan.overhangs?.supportColumns ?? 0) > 0 && finSegs.length > 0 && finLeft && finRight && finCrossing.length === 0
    && finPlan.stats.supportRunsClipped > 0 && finPlan.warnings.some((w) => /SUPPORT_RUNS_CLIPPED_AT_PART_/.test(w)),
  `columns=${finPlan.overhangs?.supportColumns} segments=${finSegs.length} crossing=${finCrossing.length} clippedRuns=${finPlan.stats.supportRunsClipped}${finCrossing[0] ? ` first=${JSON.stringify(finCrossing[0])}` : ''}`);
const finProgram = emitFdmGcode(finPlan);
const finVerify = verifyPrinterGcode(finProgram.text, { bedMin: [10, 10], bedMax: [40, 40], maxZ: 12, ePerMm: finPlan.extrusion!.ePerMm });
check('GC-48 verifySupportClearance (exact segment/wall intersection + even-odd containment against the SLICE) passes the fin plan, and the program round-trips',
  finClearance.passed && finClearance.violationCount === 0 && finClearance.supportSegmentsChecked === finSegs.length
    && (finClearance.minClearance ?? 0) >= 0.45 * (1 - 1e-6) - 1e-9 && finVerify.passed,
  `segments=${finClearance.supportSegmentsChecked} minClearance=${finClearance.minClearance?.toFixed(6)} gap=${finClearance.requiredGap} issues=${JSON.stringify(finVerify.issues)}`);
// A SLANTED 0.9 mm rib (15.1,2)→(16.9,28) under the slab: in some grid rows its axis falls midway between two
// support-cell centres (both clear of it), which is exactly where a centre-to-centre run used to cut through.
// Independent check: every support point, sampled every 0.02 mm along each segment, lies OUTSIDE the rib's
// footprint rectangle and ≥ the 0.45 mm XY gap from it.
const ribEnds: Array<[number, number]> = [[15.1, 2], [16.9, 28]];
const ribLen = Math.hypot(ribEnds[1][0] - ribEnds[0][0], ribEnds[1][1] - ribEnds[0][1]);
const ribN: [number, number] = [-(ribEnds[1][1] - ribEnds[0][1]) / ribLen, (ribEnds[1][0] - ribEnds[0][0]) / ribLen];
const ribCorner = (i: number): [number, number] => {
  const c = ribEnds[i & 1];
  const side = (i & 2) ? 0.45 : -0.45;
  return [c[0] + side * ribN[0], c[1] + side * ribN[1]];
};
const rib = hexahedron((i) => [...ribCorner(i), (i & 4) ? 10 : 0] as V3);
const ribRect: Point2[] = [ribCorner(0), ribCorner(1), ribCorner(3), ribCorner(2)];
const ribSlice = sliceStlLayers(facetsToStl([...rib, ...box([0, 0, 10], [30, 30, 12])]), { layerHeight: 0.2 });
const ribPlan = planFdmPrint(ribSlice);
const ribSegs = supportSegments(ribPlan);
const insideRect = (p: Point2) => {
  let sign = 0;
  for (let k = 0; k < 4; k += 1) {
    const [a, b] = [ribRect[k], ribRect[(k + 1) % 4]];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (cross === 0) continue;
    if (sign === 0) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
  }
  return true;
};
const distToRect = (p: Point2) => Math.min(...ribRect.map((a, k) => {
  const b = ribRect[(k + 1) % 4];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)));
  return Math.hypot(p[0] - (a[0] + t * (b[0] - a[0])), p[1] - (a[1] + t * (b[1] - a[1])));
}));
let ribMin = Infinity;
let ribInside = 0;
let ribRowsSpanning = 0;
for (const { z, a, b } of ribSegs) {
  if (z > 10 + 1e-9) continue;
  // Runs that START left of the rib and END right of it in the same row (only possible if it was split
  // around the rib → such a segment must not exist at all).
  const axisX = ribEnds[0][0] + ((ribEnds[1][0] - ribEnds[0][0]) * (a[1] - ribEnds[0][1])) / (ribEnds[1][1] - ribEnds[0][1]);
  if (a[1] > ribEnds[0][1] && a[1] < ribEnds[1][1] && Math.min(a[0], b[0]) < axisX && Math.max(a[0], b[0]) > axisX) ribRowsSpanning += 1;
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.02));
  for (let k = 0; k <= steps; k += 1) {
    const p: Point2 = [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps];
    if (insideRect(p)) ribInside += 1;
    ribMin = Math.min(ribMin, distToRect(p));
  }
}
const ribClearance = verifySupportClearance(ribSlice, ribPlan);
check('GC-49 a slanted 0.9 mm rib: supports exist on both sides, no support point is inside the rib or within the 0.45 mm gap of it, no run spans it, and verifySupportClearance agrees',
  ribPlan.ok && ribSegs.length > 0 && ribInside === 0 && ribRowsSpanning === 0 && ribMin >= 0.45 - 1e-6 && ribClearance.passed && ribPlan.stats.supportRunsClipped > 0,
  `segments=${ribSegs.length} inside=${ribInside} spanning=${ribRowsSpanning} minDistToRib=${ribMin.toFixed(4)} clippedRuns=${ribPlan.stats.supportRunsClipped} verifier=${ribClearance.violationCount}`);
// The verifier is not a rubber stamp: the pre-fix run shape (centre-to-centre straight through the fin), a
// dash inside the fin and a line 0.2 mm off its wall are each caught with the right kind.
const inject = (plan: FdmPrintPlan, a: Point2, b: Point2): FdmPrintPlan => ({
  ...plan,
  layers: plan.layers.map((layer, i) => (i === 0 ? { ...layer, paths: [...layer.paths, { role: 'support' as const, closed: false, points: [a, b] }] } : layer)),
});
const kindsFor = (a: Point2, b: Point2) => verifySupportClearance(finSlice, inject(finPlan, a, b)).violations.map((v) => v.kind);
const throughFin = kindsFor([1, 1], [29, 1]);
const insideFin = kindsFor([15.8, 5], [16.2, 5]);
const hugging = kindsFor([16.6, 3], [20, 3]);
check('GC-50 the support verifier catches a run through the fin (CROSSES_PART_WALL), a dash inside it (INSIDE_PART) and a line 0.2 mm off its wall (WITHIN_XY_GAP)',
  throughFin.includes('SUPPORT_CROSSES_PART_WALL') && insideFin.includes('SUPPORT_INSIDE_PART') && hugging.includes('SUPPORT_WITHIN_XY_GAP'),
  JSON.stringify({ throughFin, insideFin, hugging }));
const finJob = simulateFabricationAdapter(printerAdapter, { type: 'print-slice', stl: facetsToStl([...box([15.6, 0, 0], [16.4, 30, 10]), ...box([0, 0, 10], [30, 30, 12])]), layerHeight: 0.2 });
const finJobClearance = (finJob.planSummary as { supportClearance?: { passed: boolean; supportSegmentsChecked: number } } | undefined)?.supportClearance;
check('GC-51 the printer adapter dry-run runs the support-clearance check on every print-slice job (fin: passed over every support segment)',
  finJob.planSource === 'GEOMETRY' && finJob.printVerification?.passed === true && finJobClearance?.passed === true && finJobClearance.supportSegmentsChecked === finSegs.length,
  JSON.stringify(finJobClearance ?? null));

// ══ Review round 2: arc tolerance is a wall-gouge budget; the verifier checks the WALLS, not only the stock ══
// 40×30 pocket at [30..70]×[35..65] in 100×100 stock, 6 mm tool: the tool centre must stay in [33..67]×[38..62].
const wallPocket: PocketSpec = { ...pocket, boundary: [[30, 35], [70, 35], [70, 65], [30, 65]], depth: 3 };
const wallPlan = planPocketToolpath(wallPocket);
const wallExpect = { stockMin: [0, 0] as Point2, stockMax: [100, 100] as Point2, targetZ: -3, safeZ: 5 };
const wallSpec = { boundary: wallPocket.boundary, operation: 'pocket' as const, toolRadius: 3 };
let hugeTolError = '';
try { emitMillingGcode(wallPlan, 'wall', { arcTolerance: 30 }); } catch (error) { hugeTolError = (error as Error).message; }
let hugeTolAdapterError = '';
try { simulateFabricationAdapter(cnc, { type: 'cnc-pocket', spec: wallPocket, stock: { min: [0, 0], max: [100, 100] }, arcTolerance: 30 }); } catch (error) { hugeTolAdapterError = (error as Error).message; }
const atLimit = emitMillingGcode(wallPlan, 'wall', { arcTolerance: 0.05 });
check('GC-52 an arc tolerance above min(0.05 mm, 10 % of r) is REFUSED (never clamped): arcTolerance 30 on a 6 mm tool → GCODE_EMIT_REFUSED ARC_TOLERANCE_EXCEEDS_LIMIT, and the CNC adapter dry-run fails closed; 0.05 is accepted',
  /GCODE_EMIT_REFUSED: ARC_TOLERANCE_EXCEEDS_LIMIT/.test(hugeTolError) && /FAIL_CLOSED|ARC_TOLERANCE_EXCEEDS_LIMIT/.test(hugeTolAdapterError) && atLimit.arcFit.tolerance === 0.05,
  `${hugeTolError.slice(0, 90)} | adapter: ${hugeTolAdapterError.slice(0, 60)}`);
// A hand-written program (the emitter can no longer produce it): one G3 whose chord runs along the r-offset
// row y=38 but whose bulge dips to y=36 — 1 mm off the wall, inside both the stock AND the pocket outline.
// Only a wall-aware check can see it; the exact arc↔segment distance is 1.000 at the arc's interior bottom.
const bulge = `G21\nG90\nG0 Z5\nG0 X36 Y38\nG1 Z-3 F200\nG3 X64 Y38 I14 J48 F800\nG0 Z5\n`;
const bulgeStockOnly = verifyMillingGcode(bulge, wallExpect);
const bulgeWall = verifyMillingGcode(bulge, { ...wallExpect, wall: wallSpec });
let bulgeSampled = Infinity;
for (const m of parseGcode(bulge).moves.filter((move) => move.type === 'feed')) for (const p of sampleMove(m, 2000)) bulgeSampled = Math.min(bulgeSampled, p[1] - 35);
check('GC-53 an arc bulging 2 mm into the r = 3 mm wall clearance PASSES the stock-only check (the pre-fix verifier) but FAILS the wall-aware one (FEED_MOVE_GOUGES_WALL) at the exact clearance 1.000 mm',
  bulgeStockOnly.passed && !bulgeWall.passed && bulgeWall.issues.includes('FEED_MOVE_GOUGES_WALL') && bulgeWall.wallChecked
    && Math.abs((bulgeWall.minWallClearance ?? -1) - 1) < 1e-9 && Math.abs(bulgeSampled - 1) < 1e-4 && bulgeWall.wallViolations === 1,
  `stockOnly=${bulgeStockOnly.passed} wall=${bulgeWall.issues.join(',')} exact=${bulgeWall.minWallClearance} sampled=${bulgeSampled.toFixed(6)} required=${bulgeWall.requiredWallClearance}`);
const strayLine = verifyMillingGcode(`G21\nG90\nG0 Z5\nG0 X40 Y20\nG1 Z-3 F200\nG1 X60 Y20 F800\nG0 Z5\n`, { ...wallExpect, wall: wallSpec });
check('GC-54 a cut entirely OUTSIDE the pocket outline (inside the stock) is FEED_MOVE_OUTSIDE_CUT_REGION',
  !strayLine.passed && strayLine.issues.includes('FEED_MOVE_OUTSIDE_CUT_REGION'), strayLine.issues.join(','));
// Every legitimate program in this suite ALSO passes the wall-aware check (it is not a false-positive generator).
const legit: Array<[string, string, MillingWallSpec, Point2, Point2, number]> = [
  ['zigzag', gcode.text, { boundary: pocket.boundary, toolRadius: 3 }, [0, 0], [40, 30], -5],
  ['offset', emitMillingGcode(offsetPlan).text, { boundary: pocket.boundary, toolRadius: 3 }, [0, 0], [40, 30], -5],
  ['L-shape', emitMillingGcode(lShape).text, { boundary: [[0, 0], [40, 0], [40, 12], [15, 12], [15, 30], [0, 30]], toolRadius: 3 }, [0, 0], [40, 30], -5],
  ['island', emitMillingGcode(island).text, { boundary: pocket.boundary, holes: [[[15, 10], [25, 10], [25, 20], [15, 20]]], toolRadius: 3 }, [0, 0], [40, 30], -5],
  ['profile-outside', emitMillingGcode(profile).text, { boundary: pocket.boundary, operation: 'profile-outside', toolRadius: 3 }, [-5, -5], [45, 35], -5],
  ['round arcs 0.02', roundArcs.text, { boundary: roundPocket.boundary, toolRadius: 2 }, [3, 3], [27, 27], -3],
  ['wall pocket arcs 0.05', atLimit.text, wallSpec, [0, 0], [100, 100], -3],
];
const legitResults = legit.map(([name, text, wall, stockMin, stockMax, targetZ]) => ({ name, v: verifyMillingGcode(text, { stockMin, stockMax, targetZ, safeZ: 5, wall }) }));
const roundLegit = legitResults.find((entry) => entry.name === 'round arcs 0.02')!.v;
check('GC-55 zigzag, offset, L-shape, island, outside-profile and arc-fitted programs all pass the wall-aware verifier (tool centre ≥ r − tolerance, exact distances); the round arc pocket\'s exact clearance agrees with the sampled one',
  legitResults.every((entry) => entry.v.passed && entry.v.wallChecked && entry.v.wallViolations === 0)
    && Math.abs((roundLegit.minWallClearance ?? 0) - worstClearance) < 2e-3,
  `${legitResults.map((entry) => `${entry.name}:${entry.v.passed ? 'ok' : entry.v.issues.join('+')}@${entry.v.minWallClearance?.toFixed(4)}`).join(' ')} (round, sampled vs inscribed circle: ${worstClearance.toFixed(4)})`);
const wallDry = dispatchFabricationAdapterAction(cnc, { mode: 'SIMULATION', operatorConfirmed: false, job: { type: 'cnc-pocket', spec: wallPocket, stock: { min: [0, 0], max: [100, 100] }, arcTolerance: 0.05 } });
check('GC-56 the CNC adapter dry-run verifies every pocket program against the pocket WALLS (wallChecked, clearance ≥ r − tolerance)',
  wallDry.status === 'SIMULATION_READY' && wallDry.simulation?.gcodeVerification?.wallChecked === true && (wallDry.simulation?.gcodeVerification?.minWallClearance ?? 0) >= 3 - 0.05 - 1e-4,
  `minWallClearance=${wallDry.simulation?.gcodeVerification?.minWallClearance}`);

// supportXYGap below half a line width is refused up front (the planner and the verifier could not both honour it).
const gapFin = facetsToStl([...box([15.6, 0, 0], [16.4, 30, 10]), ...box([0, 0, 10], [30, 30, 12])]);
const zeroGapPlan = planFdmPrint(finSlice, { supportXYGap: 0, supportSpacing: 2 });
let zeroGapError = '';
try { simulateFabricationAdapter(printerAdapter, { type: 'print-slice', stl: gapFin, layerHeight: 0.2, options: { supportXYGap: 0, supportSpacing: 2 } }); } catch (error) { zeroGapError = (error as Error).message; }
const minGap = 0.5 * 0.45;
const minGapPlan = planFdmPrint(finSlice, { supportXYGap: minGap, supportSpacing: 2 });
const minGapClearance = verifySupportClearance(finSlice, minGapPlan);
const minGapJob = simulateFabricationAdapter(printerAdapter, { type: 'print-slice', stl: gapFin, layerHeight: 0.2, options: { supportXYGap: minGap, supportSpacing: 2 } });
check('GC-57 supportXYGap 0 is INVALID_OPTIONS (SUPPORT_XY_GAP_BELOW_HALF_LINE_WIDTH) with a clear reason — not a support-clearance FAIL_CLOSED; at exactly lineWidth/2 the planner and the independent verifier agree (supports clipped, dry-run passes)',
  !zeroGapPlan.ok && zeroGapPlan.state === 'INVALID_OPTIONS' && /SUPPORT_XY_GAP_BELOW_HALF_LINE_WIDTH/.test(zeroGapPlan.reason ?? '') && /SUPPORT_XY_GAP_BELOW_HALF_LINE_WIDTH/.test(zeroGapError)
    && minGapPlan.ok && minGapPlan.stats.supportRunsClipped > 0 && minGapClearance.passed && minGapClearance.supportSegmentsChecked > 0 && (minGapClearance.minClearance ?? 0) >= minGap * (1 - 1e-6) - 1e-9
    && minGapJob.printVerification?.passed === true,
  `zero=${zeroGapPlan.state}:${zeroGapPlan.reason} | min gap ${minGap}: clipped=${minGapPlan.stats.supportRunsClipped} segments=${minGapClearance.supportSegmentsChecked} minClearance=${minGapClearance.minClearance?.toFixed(4)}`);
const fdmHugeArc = planFdmPrint(cylinder, { arcTolerance: 5 });
check('GC-58 an FDM arc tolerance above min(0.05 mm, 10 % of the line width) is INVALID_OPTIONS (ARC_TOLERANCE_EXCEEDS_LIMIT); 0.02 still plans',
  !fdmHugeArc.ok && /ARC_TOLERANCE_EXCEEDS_LIMIT/.test(fdmHugeArc.reason ?? '') && cylArcPlan.ok, `${fdmHugeArc.state}:${fdmHugeArc.reason}`);

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `fabrication gcode checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('FABRICATION_GCODE_PASS\n');
