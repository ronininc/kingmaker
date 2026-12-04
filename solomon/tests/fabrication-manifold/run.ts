#!/usr/bin/env tsx
/**
 * Fabrication MANIFOLD (bounded spec → CSG) proof.
 *
 * Proves the manifold-3d WASM lane is genuinely active and BOUNDED:
 *   - the adapter detects the installed manifold-3d package (AVAILABLE, not CONFIG_HOLD);
 *   - a multi-op spec (primitives + transforms + a boolean) yields a WATERTIGHT mesh
 *     whose signed volume — recomputed IN-PROCESS from the written STL (not merely
 *     "exists on disk") — is > 0 and AGREES with the kernel's own reported volume;
 *   - a subtract with the expected volume SIGN: outer-minus-inner is strictly smaller
 *     than the outer alone (the boolean really removed material, not a constant);
 *   - an UNKNOWN op FAILS CLOSED (REJECTED, no render claim);
 *   - an OVER-CAP spec (too many ops) is REJECTED, not built;
 *   - non-finite dimensions FAIL CLOSED;
 *   - the legacy enclosure entry point still produces a watertight mesh;
 *   - manufacturingReady is false on every produced result (no readiness claim).
 *
 * This proof runs unconditionally — the WASM kernel is in-process, needs no venv,
 * GPU, or display, and cannot hang. A GREEN result here is a real PASS, not a defer.
 */
import { existsSync, readFileSync } from 'node:fs';
import {
  detectManifoldAdapter,
  generateManifoldEnclosure,
  generateManifoldSpec,
  type FabricationSpecNode,
} from '../../server/src/runtime/fabrication-manifold.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

/**
 * In-process signed volume of a binary/ASCII STL — proves the file is a real, closed
 * mesh, not just bytes. Signed volume is the sum of tetra volumes v0·(v1×v2)/6; a
 * watertight solid has |volume| > 0 and it equals the kernel's own volume().
 */
function stlVolumeInProcess(path: string): number {
  const buffer = readFileSync(path);
  const isBinary = buffer.length >= 84 && 84 + 50 * buffer.readUInt32LE(80) === buffer.length;
  const tri = (a: number[], b: number[], c: number[]): number =>
    (a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  if (isBinary) {
    const count = buffer.readUInt32LE(80);
    let volume = 0;
    let offset = 84;
    for (let i = 0; i < count; i += 1) {
      offset += 12; // skip facet normal
      const v: number[][] = [];
      for (let j = 0; j < 3; j += 1) {
        v.push([buffer.readFloatLE(offset), buffer.readFloatLE(offset + 4), buffer.readFloatLE(offset + 8)]);
        offset += 12;
      }
      offset += 2; // attribute byte count
      volume += tri(v[0], v[1], v[2]);
    }
    return Math.abs(volume);
  }
  const vertices: number[][] = [];
  for (const line of buffer.toString('utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^vertex\s+(\S+)\s+(\S+)\s+(\S+)/);
    if (m) vertices.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  let volume = 0;
  for (let i = 0; i + 2 < vertices.length; i += 3) volume += tri(vertices[i], vertices[i + 1], vertices[i + 2]);
  return Math.abs(volume);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  FABRICATION MANIFOLD (bounded spec → CSG) PROOF');
  console.log('============================================================\n');

  // ── 1. adapter detects the installed package ───────────────────────────────────
  const detection = detectManifoldAdapter();
  check(
    'FM-01 manifold-3d is installed and detected AVAILABLE (not CONFIG_HOLD)',
    detection.available === true && detection.state === 'AVAILABLE' && !!detection.packagePath,
    `available=${detection.available} state=${detection.state} pkg=${detection.packagePath ? 'resolved' : 'null'}`,
  );

  // ── 2. a multi-op spec yields a watertight mesh with the expected volume ────────
  // A box (40×30×20 = 24000) with a cylindrical bore removed, then translated + rotated.
  // The removed cylinder (r=6, h=40 through the box) removes < the full box, so the
  // net volume is positive and strictly less than the solid box's 24000.
  const boredBoxVolume = 40 * 30 * 20;
  const spec: FabricationSpecNode = {
    op: 'rotate',
    degrees: [0, 0, 15],
    shape: {
      op: 'translate',
      offset: [5, 0, 0],
      shape: {
        op: 'subtract',
        shapes: [
          { op: 'cube', size: [40, 30, 20], center: true },
          { op: 'cylinder', height: 40, radius: 6, segments: 48, center: true },
        ],
      },
    },
  };
  const bored = await generateManifoldSpec({ tenantId: 'proof', artifactId: 'bored-box', spec });
  const boredOk = bored.ok === true;
  const boredStl = boredOk ? (bored.artifacts as Array<{ path: string }>)[0].path : '';
  const boredMetrics = (bored.meshMetrics ?? {}) as { volume?: number; triangles?: number; watertight?: boolean; genus?: number };
  const inProcessBored = boredOk && existsSync(boredStl) ? stlVolumeInProcess(boredStl) : 0;

  check(
    'FM-02 multi-op spec (primitive + boolean + transforms) produced a real STL on disk',
    boredOk && existsSync(boredStl) && (bored.operations as number) >= 4 && bored.manufacturingReady === false,
    `ok=${bored.ok} state=${bored.state} ops=${String(bored.operations)} stl=${existsSync(boredStl)} manufacturingReady=${String(bored.manufacturingReady)}`,
  );
  check(
    'FM-03 mesh is watertight and its in-process STL volume AGREES with the kernel volume (>0)',
    boredMetrics.watertight === true
      && Number(boredMetrics.volume) > 0
      && inProcessBored > 0
      && Math.abs(inProcessBored - Number(boredMetrics.volume)) / Number(boredMetrics.volume) < 0.01,
    `watertight=${String(boredMetrics.watertight)} kernelVol=${Number(boredMetrics.volume).toFixed(3)} inProcessVol=${inProcessBored.toFixed(3)} tris=${String(boredMetrics.triangles)}`,
  );
  check(
    'FM-04 the subtract genuinely removed material: net volume is >0 and strictly < the solid box',
    Number(boredMetrics.volume) > 0 && Number(boredMetrics.volume) < boredBoxVolume - 1,
    `netVol=${Number(boredMetrics.volume).toFixed(3)} solidBox=${boredBoxVolume}`,
  );

  // ── 3. a solid box alone, to confirm the sign/scale is real (not a constant) ────
  const solidBox = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'solid-box',
    spec: { op: 'cube', size: [40, 30, 20], center: true },
  });
  const solidVol = Number((solidBox.meshMetrics as { volume?: number })?.volume);
  check(
    'FM-05 a plain box reports ~its analytic volume, proving volumes are measured not faked',
    solidBox.ok === true && Math.abs(solidVol - boredBoxVolume) / boredBoxVolume < 0.001,
    `boxVol=${solidVol.toFixed(3)} expected=${boredBoxVolume}`,
  );
  check(
    'FM-06 the bored box is strictly LIGHTER than the solid box by a material margin',
    Number(boredMetrics.volume) > 0 && solidVol - Number(boredMetrics.volume) > 100,
    `solid=${solidVol.toFixed(3)} bored=${Number(boredMetrics.volume).toFixed(3)} removed=${(solidVol - Number(boredMetrics.volume)).toFixed(3)}`,
  );

  // ── 4. extrude/revolve build real closed solids ────────────────────────────────
  const revolve = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'ring',
    // A rectangular profile on the +X side revolved 360° → a solid annulus (torus-like ring).
    spec: { op: 'revolve', polygon: [[2, 0], [5, 0], [5, 8], [2, 8]], segments: 64, degrees: 360 },
  });
  const revStl = revolve.ok ? (revolve.artifacts as Array<{ path: string }>)[0].path : '';
  const revVol = Number((revolve.meshMetrics as { volume?: number })?.volume);
  check(
    'FM-07 revolve produces a watertight solid whose in-process STL volume agrees with the kernel',
    revolve.ok === true
      && (revolve.meshMetrics as { watertight?: boolean }).watertight === true
      && revVol > 0
      && existsSync(revStl)
      && Math.abs(stlVolumeInProcess(revStl) - revVol) / revVol < 0.01,
    `ok=${revolve.ok} vol=${revVol.toFixed(3)} inProcess=${revolve.ok && existsSync(revStl) ? stlVolumeInProcess(revStl).toFixed(3) : 'n/a'}`,
  );

  // extrude a closed 2D profile into a prism — proves the profile is passed as Polygons ([ring]),
  // not a bare ring (which the WASM binding would read as one-point-per-polygon and fail).
  const extrude = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'prism',
    spec: { op: 'extrude', polygon: [[0, 0], [10, 0], [10, 6], [0, 6]], height: 4 },
  });
  const exStl = extrude.ok ? (extrude.artifacts as Array<{ path: string }>)[0].path : '';
  const exVol = Number((extrude.meshMetrics as { volume?: number })?.volume);
  check(
    'FM-15 extrude builds a watertight prism whose volume ~= the analytic 10×6×4 = 240',
    extrude.ok === true
      && (extrude.meshMetrics as { watertight?: boolean }).watertight === true
      && existsSync(exStl)
      && Math.abs(exVol - 240) / 240 < 0.02
      && Math.abs(stlVolumeInProcess(exStl) - exVol) / exVol < 0.01,
    `ok=${extrude.ok} state=${extrude.state} vol=${exVol.toFixed(3)} inProcess=${extrude.ok && existsSync(exStl) ? stlVolumeInProcess(exStl).toFixed(3) : 'n/a'}`,
  );

  // The SAME 40-sphere union as FM-14 but at DEFAULT resolution (segments omitted) must RENDER: the
  // complexity estimate charges SEG_DEFAULT for an omitted value, so an ordinary spec is not falsely rejected.
  const defaultSpheres: FabricationSpecNode[] = [];
  for (let i = 0; i < 40; i += 1) defaultSpheres.push({ op: 'sphere', radius: 1 } as unknown as FabricationSpecNode);
  const defaultUnion = await generateManifoldSpec({ tenantId: 'proof', artifactId: 'default-spheres', spec: { op: 'union', shapes: defaultSpheres } });
  check(
    'FM-16 a 40-sphere union at DEFAULT resolution RENDERS (omitted segments estimated at SEG_DEFAULT, not over-charged like FM-14)',
    defaultUnion.ok === true
      && (defaultUnion.meshMetrics as { watertight?: boolean }).watertight === true
      && Number((defaultUnion.meshMetrics as { volume?: number })?.volume) > 0,
    `ok=${defaultUnion.ok} state=${defaultUnion.state} vol=${Number((defaultUnion.meshMetrics as { volume?: number })?.volume).toFixed(3)} reason=${String(defaultUnion.reason ?? '')}`,
  );

  // ── 5. FAIL CLOSED: unknown op ─────────────────────────────────────────────────
  const unknown = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'attack-unknown',
    spec: { op: 'exec_shell', shapes: [{ op: 'cube', size: 10 }] } as unknown as FabricationSpecNode,
  });
  check(
    'FM-08 an unknown op FAILS CLOSED (REJECTED, no render, no ok:true)',
    unknown.ok === false && unknown.state === 'REJECTED' && String(unknown.reason).includes('UNKNOWN_OP'),
    `ok=${unknown.ok} state=${unknown.state} reason=${String(unknown.reason)}`,
  );

  // A known op wrapping an unknown child must also be rejected (deep allow-list enforcement).
  const nestedUnknown = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'attack-nested',
    spec: { op: 'union', shapes: [{ op: 'cube', size: 10 }, { op: 'raw_mesh_import', path: '/etc/passwd' }] } as unknown as FabricationSpecNode,
  });
  check(
    'FM-09 an unknown op nested under a known boolean is ALSO rejected (deep allow-list)',
    nestedUnknown.ok === false && nestedUnknown.state === 'REJECTED' && String(nestedUnknown.reason).includes('UNKNOWN_OP'),
    `ok=${nestedUnknown.ok} state=${nestedUnknown.state} reason=${String(nestedUnknown.reason)}`,
  );

  // ── 6. CAP: an over-cap spec (too many ops) is REJECTED, not built ──────────────
  // 100 children is small in bytes but exceeds the per-node child cap, so this proves the
  // operation-count bound specifically — not merely the 64KB serialized-size guard.
  const manyChildren: FabricationSpecNode[] = [];
  for (let i = 0; i < 100; i += 1) manyChildren.push({ op: 'cube', size: 1 });
  const overCap = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'attack-overcap',
    spec: { op: 'union', shapes: manyChildren },
  });
  check(
    'FM-10 an over-cap spec (too many ops) is REJECTED before the kernel runs (DoS op-count bound holds)',
    overCap.ok === false && overCap.state === 'REJECTED'
      && (String(overCap.reason).includes('TOO_MANY_CHILDREN') || String(overCap.reason).includes('OPS_EXCEEDED')),
    `ok=${overCap.ok} state=${overCap.state} reason=${String(overCap.reason)}`,
  );

  // A deeply nested spec must also be rejected by the depth cap.
  let deep: FabricationSpecNode = { op: 'cube', size: 1 };
  for (let i = 0; i < 200; i += 1) deep = { op: 'translate', offset: [0, 0, 1], shape: deep };
  const overDepth = await generateManifoldSpec({ tenantId: 'proof', artifactId: 'attack-depth', spec: deep });
  check(
    'FM-11 a spec deeper than the depth cap is REJECTED (recursion bound holds)',
    overDepth.ok === false && overDepth.state === 'REJECTED' && String(overDepth.reason).includes('DEPTH'),
    `ok=${overDepth.ok} state=${overDepth.state} reason=${String(overDepth.reason)}`,
  );

  // ── 7. FAIL CLOSED: non-finite dimension ───────────────────────────────────────
  const nanDim = await generateManifoldSpec({
    tenantId: 'proof',
    artifactId: 'attack-nan',
    spec: { op: 'cube', size: [Number.POSITIVE_INFINITY, 10, 10] } as unknown as FabricationSpecNode,
  });
  check(
    'FM-12 a non-finite dimension FAILS CLOSED (never coerced to a silent 0-volume render)',
    nanDim.ok === false && nanDim.state === 'REJECTED' && String(nanDim.reason).includes('NON_FINITE'),
    `ok=${nanDim.ok} state=${nanDim.state} reason=${String(nanDim.reason)}`,
  );

  // ── 7b. AGGREGATE COMPLEXITY: many primitives UNDER the node cap can still overwhelm the kernel ──
  // 40 spheres at max segments clears the child cap (<64), the node cap, and the byte cap — but each
  // is ~65k triangles, so ~2.6M total, tripping the aggregate tessellation budget (~31 spheres = 2M).
  const manySpheres: FabricationSpecNode[] = [];
  for (let i = 0; i < 40; i += 1) manySpheres.push({ op: 'sphere', radius: 1, segments: 256 } as unknown as FabricationSpecNode);
  const overComplex = await generateManifoldSpec({ tenantId: 'proof', artifactId: 'attack-complexity', spec: { op: 'union', shapes: manySpheres } });
  check(
    'FM-14 a sub-node-cap but high-tessellation spec is REJECTED by the aggregate complexity budget',
    overComplex.ok === false && overComplex.state === 'REJECTED' && String(overComplex.reason).includes('COMPLEXITY'),
    `ok=${overComplex.ok} state=${overComplex.state} reason=${String(overComplex.reason)}`,
  );

  // ── 8. the legacy enclosure entry point still works through the interpreter ─────
  const enclosure = await generateManifoldEnclosure({ tenantId: 'proof', artifactId: 'enclosure', widthMm: 80, depthMm: 50, heightMm: 40, wallMm: 3 });
  const encStl = enclosure.ok ? (enclosure.artifacts as Array<{ path: string }>)[0].path : '';
  const encMetrics = (enclosure.meshMetrics ?? {}) as { volume?: number; watertight?: boolean };
  check(
    'FM-13 the enclosure entry point still produces a watertight mesh (interpreter-backed, no regression)',
    enclosure.ok === true
      && encMetrics.watertight === true
      && Number(encMetrics.volume) > 0
      && existsSync(encStl)
      && enclosure.manufacturingReady === false
      && Math.abs(stlVolumeInProcess(encStl) - Number(encMetrics.volume)) / Number(encMetrics.volume) < 0.01,
    `ok=${enclosure.ok} watertight=${String(encMetrics.watertight)} vol=${Number(encMetrics.volume).toFixed(3)} manufacturingReady=${String(enclosure.manufacturingReady)}`,
  );

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  FABRICATION MANIFOLD: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log(`  MANIFOLD SPEC→CSG LANE: ${failed === 0 ? 'PROVEN (active, bounded, fail-closed)' : 'FAILED'}`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error('UNEXPECTED', error); process.exit(1); });
