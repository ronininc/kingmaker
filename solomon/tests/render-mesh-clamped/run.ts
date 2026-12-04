#!/usr/bin/env tsx
/**
 * RENDER-MESH CLAMPED-RESOLUTION HONESTY — hardware-free unit proofs.
 *
 * The Blender<->Godot re-bake collapses the requested resolution to a SINGLE square
 * texture scalar (the requested width, clamped to the 4096 ceiling). It never bakes
 * height independently. So a request whose width exceeds 4096, or whose height
 * differs from its width, is NOT produced at the requested dimensions — and the
 * successful result must report the dimensions the producer ACTUALLY used, not the
 * originally requested ones. Reporting the requested resolution would claim a quality
 * the artifact never had (evidence/UI lie).
 *
 * This proves the pure mapping `bakedResolutionForRequest` that `run()` now uses for
 * BOTH the re-bake resolution and the reported `producedResolution`. It needs no
 * Blender/Godot/GPU.
 *
 * FAILING-FIRST: revert `bakedResolutionForRequest` so it returns the request
 * verbatim (`return target ?? { width: 4096, height: 4096 }`) — equivalently, revert
 * `run()`'s `producedResolution: bakedResolution` back to
 * `producedResolution: request.targetResolution` — and RMC-01/02/03 fail: a 8192x8192
 * request would report 8192 (not the clamped 4096), and a 4096x2048 non-square
 * request would report height 2048 (not the width-baked 4096).
 *
 * Run: npx tsx tests/render-mesh-clamped/run.ts
 */
import assert from 'node:assert/strict';
import {
  bakedResolutionForRequest,
  REBAKE_RESOLUTION_CEILING,
} from '../../server/src/runtime/render-mesh-local.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`);
};

function main(): void {
  // ── RMC-01: an over-ceiling width is reported CLAMPED, never the request ──────
  // 8192 was requested but the re-bake can only produce a 4096 square texture.
  const overCeiling = bakedResolutionForRequest({ width: 8192, height: 8192 });
  check('RMC-01 >4096 request reports the clamped 4096 (not the requested 8192)',
    overCeiling.width === 4096 && overCeiling.height === 4096,
    `reported ${overCeiling.width}x${overCeiling.height}`);

  // ── RMC-02: a NON-SQUARE request reports the width-baked scalar on BOTH axes ──
  // Height is never baked independently, so a 4096x2048 request does NOT keep its
  // 2048 height — the honest produced height equals the width actually baked (4096).
  const nonSquare = bakedResolutionForRequest({ width: 4096, height: 2048 });
  check('RMC-02 non-square request reports the width-baked height, not the requested 2048',
    nonSquare.width === 4096 && nonSquare.height === 4096,
    `reported ${nonSquare.width}x${nonSquare.height}`);

  // ── RMC-03: a non-square request ABOVE the ceiling is both clamped and squared ─
  const nonSquareOver = bakedResolutionForRequest({ width: 6000, height: 1200 });
  check('RMC-03 non-square >4096 request is clamped AND squared to 4096x4096',
    nonSquareOver.width === 4096 && nonSquareOver.height === 4096,
    `reported ${nonSquareOver.width}x${nonSquareOver.height}`);

  // ── RMC-04: an in-range request is reported faithfully (no over-clamping) ─────
  const inRange = bakedResolutionForRequest({ width: 2048, height: 2048 });
  check('RMC-04 in-range square request is preserved (width used, not over-clamped)',
    inRange.width === 2048 && inRange.height === 2048,
    `reported ${inRange.width}x${inRange.height}`);

  // ── RMC-05: an in-range NON-square request still squares to its width ─────────
  // The producer only ever bakes one scalar (width); the height it "produced" is
  // that same scalar, so a 1600x900 request honestly reports 1600x1600.
  const inRangeNonSquare = bakedResolutionForRequest({ width: 1600, height: 900 });
  check('RMC-05 in-range non-square request reports width-baked square (1600x1600), not 900 height',
    inRangeNonSquare.width === 1600 && inRangeNonSquare.height === 1600,
    `reported ${inRangeNonSquare.width}x${inRangeNonSquare.height}`);

  // ── RMC-06: no target → the 4096 default the producer actually bakes at ───────
  const noTarget = bakedResolutionForRequest(undefined);
  check('RMC-06 absent target reports the 4096 default the re-bake actually uses',
    noTarget.width === REBAKE_RESOLUTION_CEILING && noTarget.height === REBAKE_RESOLUTION_CEILING,
    `reported ${noTarget.width}x${noTarget.height}`);

  // Sanity: the exported ceiling is the documented 4096.
  assert.equal(REBAKE_RESOLUTION_CEILING, 4096, 'ceiling must be 4096');

  const failed = results.filter((r) => !r.pass);
  console.log(`\nRENDER-MESH CLAMPED-RESOLUTION PROOFS: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) {
    console.error('FAILED:', failed.map((f) => f.test).join(', '));
    process.exit(1);
  }
}

main();
