#!/usr/bin/env tsx
// 3D TILES TRANSFORM PROOF — the multi-tile ECEF placement math. Deterministic. Proves matrix compose,
// that recentering a set of ECEF tiles brings them near the origin while PRESERVING relative distances
// (both the tile-transform and the b3dm RTC_CENTER positioning paths), that the local frame is ENU-
// upright (ECEF up → +Z), and that the tileset traversal composes transforms root→tile.

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }
const dist = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mag = (a: number[]): number => Math.hypot(a[0], a[1], a[2]);

async function main(): Promise<void> {
  const t = await import('../../server/src/runtime/three-d-tiles-transform.js');
  const tiles = await import('../../server/src/runtime/three-d-tiles.js');

  // ── 1. matrix basics ─────────────────────────────────────────────────────────
  const A = t.translationMat4([1, 2, 3]);
  check('MAT-01', JSON.stringify(t.multiplyMat4(t.identityMat4(), A)) === JSON.stringify(A), 'I·A = A');
  const comp = t.multiplyMat4(t.translationMat4([1, 2, 3]), t.translationMat4([10, 20, 30]));
  check('MAT-02', t.getTranslation(comp)[0] === 11 && t.getTranslation(comp)[1] === 22 && t.getTranslation(comp)[2] === 33, 'translation matrices compose additively');
  const p = t.transformPoint(t.translationMat4([1, 2, 3]), [10, 20, 30]);
  check('MAT-03', p[0] === 11 && p[1] === 22 && p[2] === 33, 'transformPoint applies translation');

  // ── 2. recenter preserves relative distance + lands near origin ──────────────
  const A_ECEF: [number, number, number] = [1215011.93, -4736309.34, 4081602.0]; // the real building.b3dm anchor
  const B_ECEF: [number, number, number] = [1215011.93 + 30, -4736309.34, 4081602.0]; // 30 m away in ECEF-x
  // one tile positioned by TRANSFORM, one by RTC_CENTER — both must recenter identically.
  const rec = t.recenterTiles([
    { worldTransform: t.translationMat4(A_ECEF), rtcCenter: null },
    { worldTransform: t.identityMat4(), rtcCenter: B_ECEF },
  ]);
  const p0 = t.transformPoint(rec.placements[0].localMatrix, [0, 0, 0]);
  const p1 = t.transformPoint(rec.placements[1].localMatrix, [0, 0, 0]);
  check('RECENTER-01', mag(p0) < 20 && mag(p1) < 20, `both tiles land within ~20 m of Blender origin (was ~6.37e6 m), got |p0|=${mag(p0).toFixed(2)} |p1|=${mag(p1).toFixed(2)}`);
  check('RECENTER-02', Math.abs(dist(p0, p1) - 30) < 1e-3, `relative distance preserved (30 m), got ${dist(p0, p1).toFixed(4)}`);
  check('RECENTER-03', dist(rec.originEcef, [(A_ECEF[0] + B_ECEF[0]) / 2, A_ECEF[1], A_ECEF[2]]) < 1e-3, 'the recenter origin is the centroid of the anchors');

  // ── 3. ENU-upright: ECEF up at the origin maps to local +Z ───────────────────
  const up: [number, number, number] = [rec.originEcef[0], rec.originEcef[1], rec.originEcef[2]];
  const upN = mag(up); const upUnit: [number, number, number] = [up[0] / upN, up[1] / upN, up[2] / upN];
  const enuInv = t.transposeRotation(t.enuToEcefRotation(rec.origin.lat, rec.origin.lon));
  const localUp = t.transformPoint(enuInv, upUnit);
  check('ENU-01', localUp[2] > 0.999 && Math.abs(localUp[0]) < 1e-3 && Math.abs(localUp[1]) < 1e-3, `ECEF up rotates to local +Z (upright), got ${JSON.stringify(localUp.map((v) => +v.toFixed(3)))}`);

  // ── 4. traversal composes transforms root→tile ──────────────────────────────
  const T = t.translationMat4([100, 0, 0]);
  const U = t.translationMat4([0, 50, 0]);
  const tileset = tiles.parseTileset({
    geometricError: 100,
    root: {
      boundingVolume: { region: [-0.1, -0.1, 0.1, 0.1, 0, 10].map((v, i) => (i < 4 ? v * Math.PI / 180 : v)) },
      geometricError: 100,
      children: [
        { boundingVolume: { region: [-0.05, -0.05, 0.05, 0.05, 0, 10].map((v, i) => (i < 4 ? v * Math.PI / 180 : v)) }, geometricError: 1, transform: T, content: { uri: 'a.b3dm' }, children: [
          { boundingVolume: { region: [-0.05, -0.05, 0.05, 0.05, 0, 10].map((v, i) => (i < 4 ? v * Math.PI / 180 : v)) }, geometricError: 0, transform: U, content: { uri: 'a-child.b3dm' } },
        ] },
      ],
    },
  })!;
  const sel = tiles.selectTilesForBbox(tileset, { west: -0.02, south: -0.02, east: 0.02, north: 0.02 }, { maxGeometricError: 0.5 });
  const child = sel.find((s) => s.uri === 'a-child.b3dm')!;
  check('COMPOSE-01', t.getTranslation(child.worldTransform)[0] === 100 && t.getTranslation(child.worldTransform)[1] === 50, `grandchild worldTransform = T·U (translation 100,50), got ${JSON.stringify(t.getTranslation(child.worldTransform))}`);
  const withBase = tiles.selectTilesForBbox(tileset, { west: -0.02, south: -0.02, east: 0.02, north: 0.02 }, { maxGeometricError: 0.5, baseTransform: t.translationMat4([1000, 0, 0]) });
  check('COMPOSE-02', t.getTranslation(withBase.find((s) => s.uri === 'a-child.b3dm')!.worldTransform)[0] === 1100, 'baseTransform (nested tileset) composes onto the root: 1000 + 100 = 1100');

  console.log(`\n3D TILES TRANSFORM: ${n}/${n} passed — ECEF tiles recenter near origin with relative distances + ENU-upright preserved; traversal composes transforms.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
