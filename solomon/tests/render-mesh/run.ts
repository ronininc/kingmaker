#!/usr/bin/env tsx
/**
 * RENDER-MESH ROUND-TRIP — hardware-free unit proofs.
 *
 * The full Blender<->Godot round-trip needs live Blender + Godot + a GPU render
 * surface to prove end to end. These tests prove everything that does NOT need
 * hardware:
 *   (a) the PURE mesh-recombine matcher (node_id / exact / normalized / unmatched,
 *       one-material-per-node, coverage) — the logic that marries Godot's scene to
 *       Blender's re-baked materials,
 *   (b) the PURE GLB/glTF structural inspector used to verify every produced .glb,
 *   (c) the render-surface probe honouring the explicit override, and
 *   (d) the cluster's fail-closed available(): FALSE when a toolchain binary is
 *       absent or no render surface is present — it NEVER fakes availability.
 *
 * Run: npx tsx tests/render-mesh/run.ts
 */
import assert from 'node:assert/strict';
import {
  matchMeshNodes,
  normalizeMeshName,
  buildCombinedAssetDescriptor,
  type GodotSceneNode,
  type RebakedMaterial,
} from '../../server/src/runtime/mesh-recombine.js';
import {
  inspectGlb,
  probeRenderSurface,
  createLocalRenderMeshCluster,
  glbHasGeometry,
  godotImportSucceeded,
  recombineSucceeded,
} from '../../server/src/runtime/render-mesh-local.js';
import { spatialSceneToGodotRequest } from '../../server/src/spatial/spatial-godot-adapter.js';
import { executeGodotRender } from '../../server/src/runtime/godot/godot-adapter.js';
import type { SceneGraph } from '../../server/src/spatial/spatial-exploration-engine.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`);
};

/** Build a minimal but VALID binary glTF (.glb) buffer for the inspector tests. */
function buildTestGlb(gltf: Record<string, unknown>): Buffer {
  let json = Buffer.from(JSON.stringify(gltf), 'utf8');
  // Pad JSON chunk to a 4-byte boundary with spaces (per the GLB spec).
  while (json.length % 4 !== 0) json = Buffer.concat([json, Buffer.from(' ')]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4); // version
  header.writeUInt32LE(12 + 8 + json.length, 8); // total length
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32LE(json.length, 0);
  chunkHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'
  return Buffer.concat([header, chunkHeader, json]);
}

async function main(): Promise<void> {
  // ── Chunk 1: pure name normalization ──────────────────────────────────────
  check('RM-01 normalizeMeshName strips Blender/Godot dup suffixes',
    normalizeMeshName('Detective Coat.001') === 'detective coat'
    && normalizeMeshName('Detective_Coat 2') === 'detective coat'
    && normalizeMeshName('Detective-Coat_3') === 'detective coat',
    `${normalizeMeshName('Detective Coat.001')} | ${normalizeMeshName('Detective_Coat 2')}`);

  check('RM-02 normalizeMeshName is idempotent + case-insensitive',
    normalizeMeshName(normalizeMeshName('LAMP Glass')) === 'lamp glass');

  // ── Chunk 2: pure matcher ─────────────────────────────────────────────────
  const nodes: GodotSceneNode[] = [
    { nodeId: 'obj-1', name: 'Detective', interactivity: { clickable: true } },
    { nodeId: 'obj-2', name: 'Street Lamp' },
    { nodeId: 'obj-3', name: 'Rain Streak.001' },
    { nodeId: 'obj-4', name: 'Orphan Node' },
  ];
  const materials: RebakedMaterial[] = [
    { key: 'obj-1', materialName: 'CoatMat' },          // matches by node_id
    { key: 'Street Lamp', materialName: 'LampMat' },    // matches by exact name
    { key: 'rain streak', materialName: 'RainMat' },    // matches obj-3 by normalized name
    { key: 'leftover', materialName: 'UnusedMat' },     // matches nothing
  ];
  const m = matchMeshNodes(nodes, materials);
  check('RM-03 node_id match wins first', m.nodes[0].matchStrategy === 'node_id' && m.nodes[0].material?.materialName === 'CoatMat', m.nodes[0].matchStrategy);
  check('RM-04 exact name match', m.nodes[1].matchStrategy === 'exact_name' && m.nodes[1].material?.materialName === 'LampMat', m.nodes[1].matchStrategy);
  check('RM-05 normalized name match', m.nodes[2].matchStrategy === 'normalized_name' && m.nodes[2].material?.materialName === 'RainMat', m.nodes[2].matchStrategy);
  check('RM-06 unmatched node has null material', m.nodes[3].matchStrategy === 'unmatched' && m.nodes[3].material === null, m.nodes[3].matchStrategy);
  check('RM-07 interactivity metadata preserved', (m.nodes[0].interactivity as { clickable?: boolean })?.clickable === true, '');
  check('RM-08 coverage counts only matched', m.matchedCount === 3 && m.totalNodes === 4 && Math.abs(m.coverage - 0.75) < 1e-9, `matched=${m.matchedCount}/${m.totalNodes} coverage=${m.coverage}`);
  check('RM-09 orphaned material reported', m.unmatchedMaterials.length === 1 && m.unmatchedMaterials[0].materialName === 'UnusedMat', `orphans=${m.unmatchedMaterials.length}`);

  // A material is consumed once: two nodes with the same normalized name, one material.
  const dupNodes: GodotSceneNode[] = [
    { nodeId: 'a', name: 'Wall' },
    { nodeId: 'b', name: 'wall' },
  ];
  const oneMat: RebakedMaterial[] = [{ key: 'Wall', materialName: 'WallMat' }];
  const dup = matchMeshNodes(dupNodes, oneMat);
  check('RM-10 one material is never shared across nodes', dup.matchedCount === 1 && dup.nodes[1].material === null, `matched=${dup.matchedCount}`);

  check('RM-11 empty inputs → zero coverage, no throw', matchMeshNodes([], []).coverage === 0);

  // ── Chunk 3: combined descriptor ──────────────────────────────────────────
  const fixedNow = () => new Date('2026-08-19T00:00:00.000Z');
  const fullDesc = buildCombinedAssetDescriptor({
    godotNodes: [{ nodeId: 'x', name: 'X' }],
    rebakedMaterials: [{ key: 'x', materialName: 'XMat' }],
    assembledGlbPath: '/tmp/assembled.glb', rebakedGlbPath: '/tmp/rebaked.glb', finalAssetPath: '/tmp/rebaked.glb',
    now: fixedNow,
  });
  check('RM-12 descriptor fullyTextured when every node matched', fullDesc.fullyTextured === true && fullDesc.schema === 'solomon.mesh-recombine.v1', String(fullDesc.fullyTextured));
  check('RM-13 descriptor producedAt is deterministic via injected clock', fullDesc.producedAt === '2026-08-19T00:00:00.000Z', fullDesc.producedAt);
  const partialDesc = buildCombinedAssetDescriptor({
    godotNodes: [{ nodeId: 'x', name: 'X' }, { nodeId: 'y', name: 'Y' }],
    rebakedMaterials: [{ key: 'x', materialName: 'XMat' }],
    assembledGlbPath: '/a.glb', rebakedGlbPath: '/b.glb', finalAssetPath: '/b.glb',
  });
  check('RM-14 partial re-bake is NOT reported as fully textured', partialDesc.fullyTextured === false && partialDesc.match.coverage === 0.5, String(partialDesc.match.coverage));

  // ── Chunk 4: GLB structural inspector (pure) ──────────────────────────────
  const glb = buildTestGlb({
    asset: { version: '2.0' },
    nodes: [{ name: 'Detective', mesh: 0 }, { name: 'Lamp', mesh: 1 }],
    meshes: [{ primitives: [{ material: 0 }] }, { primitives: [{ material: 1 }] }],
    materials: [{ name: 'CoatMat' }, { name: 'GlassMat' }],
  });
  const insp = inspectGlb(glb);
  check('RM-15 inspectGlb parses a valid GLB', insp.ok && insp.version === 2 && insp.meshCount === 2, `ok=${insp.ok} v=${insp.version} meshes=${insp.meshCount}`);
  check('RM-16 inspectGlb reads node + material names', insp.nodeNames.join(',') === 'Detective,Lamp' && insp.materialNames.join(',') === 'CoatMat,GlassMat', insp.nodeNames.join(','));
  check('RM-17 inspectGlb maps node -> material via mesh primitive', insp.nodes[0].materialName === 'CoatMat' && insp.nodes[1].materialName === 'GlassMat', `${insp.nodes[0].materialName}/${insp.nodes[1].materialName}`);
  check('RM-18 inspectGlb rejects non-GLB bytes', inspectGlb(Buffer.from('not a glb at all!!!')).ok === false);
  check('RM-19 inspectGlb rejects a too-small buffer', inspectGlb(Buffer.alloc(4)).ok === false);
  // Corrupt the JSON chunk type marker → must fail closed, not throw.
  const badChunk = Buffer.from(glb); badChunk.writeUInt32LE(0xdeadbeef, 16);
  check('RM-20 inspectGlb rejects a non-JSON first chunk', inspectGlb(badChunk).ok === false);

  // End-to-end pure link: match the two sample glbs' node/material names.
  const godotNodesFromGlb: GodotSceneNode[] = insp.nodes.map((n) => ({ nodeId: n.name, name: n.name }));
  const rebakedFromGlb: RebakedMaterial[] = insp.nodes.filter((n) => n.materialName).map((n) => ({ key: n.name, materialName: n.materialName as string }));
  const glbMatch = matchMeshNodes(godotNodesFromGlb, rebakedFromGlb);
  check('RM-21 recombine over real glb node/material names is 100% covered', glbMatch.coverage === 1 && glbMatch.matchedCount === 2, `coverage=${glbMatch.coverage}`);

  // ── Chunk 5: render-surface probe + fail-closed available() ────────────────
  check('RM-22 probeRenderSurface honours explicit override 0/1',
    probeRenderSurface({ SOLOMON_RENDER_SURFACE: '1' } as NodeJS.ProcessEnv).present === true
    && probeRenderSurface({ SOLOMON_RENDER_SURFACE: '0' } as NodeJS.ProcessEnv).present === false);

  const cluster = createLocalRenderMeshCluster();

  // Restore an env var to its prior state — DELETING it when it was unset, so we
  // never leave the poison string "undefined" behind (which would break the real
  // Godot/Blender resolution used by the live test below).
  const restoreEnv = (key: string, val: string | undefined) => { if (val === undefined) delete process.env[key]; else process.env[key] = val; };

  // available() must be FALSE when no render surface is present, even with real binaries.
  const savedSurface = process.env.SOLOMON_RENDER_SURFACE;
  process.env.SOLOMON_RENDER_SURFACE = '0';
  const availNoSurface = await cluster.available();
  restoreEnv('SOLOMON_RENDER_SURFACE', savedSurface);
  check('RM-23 available() is FALSE with no render surface (fail-closed)', availNoSurface === false, `available=${availNoSurface}`);

  // available() must be FALSE when the Godot binary cannot be resolved.
  const savedGodot = process.env.SOLOMON_GODOT_BIN;
  process.env.SOLOMON_GODOT_BIN = '/nonexistent/godot-binary-that-is-not-here';
  process.env.SOLOMON_RENDER_SURFACE = '1'; // isolate the Godot factor
  const availNoGodot = await cluster.available();
  restoreEnv('SOLOMON_GODOT_BIN', savedGodot);
  restoreEnv('SOLOMON_RENDER_SURFACE', savedSurface);
  check('RM-24 available() is FALSE when Godot binary is absent (fail-closed)', availNoGodot === false, `available=${availNoGodot}`);

  // ── Chunk 6: stage-honesty gates (the fake-pass fix, pure) ─────────────────
  // godot_import must NOT report success when the baked mesh did not enter Godot.
  check('RM-25 godotImportSucceeded FALSE when COMPLETED but 0 meshes imported (the fake-pass)',
    godotImportSucceeded('COMPLETED', 0) === false);
  check('RM-26 godotImportSucceeded TRUE only with a real import',
    godotImportSucceeded('COMPLETED', 1) === true && godotImportSucceeded('DEGRADED', 2) === true);
  check('RM-27 godotImportSucceeded FALSE when Godot did not run',
    godotImportSucceeded('FAILED', 5) === false && godotImportSucceeded('BLOCKED', 3) === false);
  // mesh_recombine must be gated on real coverage.
  check('RM-28 recombineSucceeded FALSE at 0 coverage, TRUE otherwise',
    recombineSucceeded(0, 10) === false && recombineSucceeded(0, 0) === false && recombineSucceeded(4, 10) === true);
  // glbHasGeometry gates the bake/export stages.
  const emptyGlb = buildTestGlb({ asset: { version: '2.0' }, nodes: [], meshes: [], materials: [] });
  check('RM-29 glbHasGeometry FALSE for a valid but mesh-less glb', inspectGlb(emptyGlb).ok === true && glbHasGeometry(inspectGlb(emptyGlb)) === false);
  check('RM-30 glbHasGeometry TRUE for a glb with meshes', glbHasGeometry(insp) === true);
  // inspectGlb hardening: version must be 2, header length must equal byte length.
  const badVer = Buffer.from(glb); badVer.writeUInt32LE(1, 4);
  check('RM-31 inspectGlb rejects non-v2 glTF', inspectGlb(badVer).ok === false);
  const badLen = Buffer.from(glb); badLen.writeUInt32LE(glb.length + 8, 8);
  check('RM-32 inspectGlb rejects a header length != actual bytes', inspectGlb(badLen).ok === false);

  // ── Chunk 7: LIVE forced-failure honesty (needs Godot + render surface) ────
  // Feed a well-formed but NONEXISTENT baked glb path. Godot must draw a placeholder,
  // report importedMeshCount=0 and DEGRADED, and the import gate must be ok:false —
  // NOT a green primitive. Skipped honestly on a host without Godot/surface.
  const surfaceNow = probeRenderSurface();
  if (!surfaceNow.present) {
    console.log(`  SKIP RM-33 live forced-failure (no render surface: ${surfaceNow.detail})`);
  } else {
    const missingGlb = '/tmp/solomon-forced-missing-baked-mesh.glb';
    const graph: SceneGraph = {
      environmentId: 'render-mesh:forced-failure',
      objects: [{ id: 'forced-obj', kind: 'baked_mesh', position: { x: 0, y: 0, z: 0 }, style: { scale: 1 }, props: { meshGlbPath: missingGlb } }],
    };
    const req = spatialSceneToGodotRequest(graph, { tenantId: 'proof-forced', source: 'SYSTEM' });
    req.metadata = { ...(req.metadata ?? {}), exportAssembledGlb: true, assembledGlbFilename: 'assembled.glb' };
    req.outputPolicy = { ...req.outputPolicy, maxBytes: 96 * 1024 * 1024 };
    const run = await executeGodotRender(req, { timeoutMs: 180_000 });
    if (run.status === 'BLOCKED') {
      console.log(`  SKIP RM-33 live forced-failure (Godot unavailable: ${run.errors.join('; ')})`);
    } else {
      const assembled = run.artifacts.find((a) => a.artifactType === 'assembled_scene_glb');
      const importedMeshCount = Number(assembled?.importedMeshCount ?? -1);
      const gate = godotImportSucceeded(run.status, importedMeshCount);
      const degradedFlagged = run.status === 'DEGRADED' && run.degradedCapabilities.some((c) => c.includes('mesh_import_failed'));
      check('RM-33 LIVE forced import-failure is honest: importedMeshCount=0, gate ok:false, DEGRADED + flagged',
        importedMeshCount === 0 && gate === false && degradedFlagged === true,
        `status=${run.status} importedMeshCount=${importedMeshCount} gate=${gate} degraded=${JSON.stringify(run.degradedCapabilities)}`);
    }
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  const failed = results.filter((r) => !r.pass);
  console.log(`\nRENDER-MESH UNIT PROOFS: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) {
    console.error('FAILED:', failed.map((f) => f.test).join(', '));
    process.exit(1);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
