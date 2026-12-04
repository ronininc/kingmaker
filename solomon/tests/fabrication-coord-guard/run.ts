#!/usr/bin/env tsx
/**
 * Fabrication COORD-RANGE GUARD proof (finding fabrication:coord-range-guard).
 *
 * The binary-STL writer emits every vertex coordinate through writeFloatLE, which
 * silently coerces a non-finite or out-of-Float32-range value to ±Infinity / NaN —
 * yet the render path used to report watertight:true regardless. Cumulative transforms
 * (nested `scale` up to SCALE_MAX per level, many levels deep) can push a derived
 * vertex past the Float32 max (~3.4e38), so this is reachable from a bounded spec.
 *
 * Root fix: assertFiniteMeshCoords() runs on the DERIVED mesh AFTER getMesh() and
 * BEFORE writeBinaryStl(), throwing so no infinity-bearing STL is written and no
 * watertight claim is made. This proof exercises that real exported guard against a
 * mesh whose coordinates are (a) non-finite and (b) oversize, and confirms a clean
 * mesh still passes.
 *
 * Runs unconditionally — the guard is pure, needs no WASM/venv/GPU. GREEN is a real PASS.
 */
import { assertFiniteMeshCoords } from '../../server/src/runtime/fabrication-manifold.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function rejects(mesh: unknown): boolean {
  try {
    assertFiniteMeshCoords(mesh as never);
    return false;
  } catch {
    return true;
  }
}

// A single unit triangle (3 verts × 3 coords), all finite and in range — the good case.
function cleanMesh(): Record<string, unknown> {
  return {
    numProp: 3,
    numVert: 3,
    vertProperties: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    triVerts: [0, 1, 2],
  };
}

console.log('\nFabrication coord-range guard:');

// 1. A clean, finite, in-range mesh is accepted (no false rejection).
check('clean mesh accepted', !rejects(cleanMesh()), 'finite in-range coords do not throw');

// 2. A non-finite (Infinity) coordinate is rejected — writeFloatLE would emit +Infinity.
const infMesh = cleanMesh();
(infMesh.vertProperties as number[])[3] = Number.POSITIVE_INFINITY;
check('infinite coord rejected', rejects(infMesh), 'Infinity vertex coord throws, no STL written');

// 3. A NaN coordinate is rejected.
const nanMesh = cleanMesh();
(nanMesh.vertProperties as number[])[7] = Number.NaN;
check('NaN coord rejected', rejects(nanMesh), 'NaN vertex coord throws, no STL written');

// 4. An oversize but finite coordinate beyond the Float32 max is rejected — writeFloatLE
//    would round it to +Infinity while the mesh would otherwise report watertight.
const bigMesh = cleanMesh();
(bigMesh.vertProperties as number[])[6] = 1e39; // > 3.4028e38
check('oversize coord rejected', rejects(bigMesh), 'coord > Float32 max throws, no STL written');

// 5. Guard honours the property stride (numProp > 3): the oversize value sits in the
//    position block of the second vertex and is still caught.
const stridedBad: Record<string, unknown> = {
  numProp: 6, // xyz + 3 extra props per vertex
  numVert: 2,
  vertProperties: [0, 0, 0, 9, 9, 9, 1e40, 0, 0, 9, 9, 9],
  triVerts: [0, 1, 0],
};
check('strided oversize coord rejected', rejects(stridedBad), 'respects numProp stride when scanning position coords');

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) {
  console.error(`FAIL: ${failed.map((r) => r.test).join(', ')}`);
  process.exit(1);
}
console.log('PASS: coord-range guard rejects non-finite / out-of-Float32-range mesh coordinates');
