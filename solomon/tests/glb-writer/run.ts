#!/usr/bin/env tsx
/**
 * GLB WRITER PROOF
 *
 * Proves the pure-TS glTF 2.0 binary writer emits a spec-shaped container and that everything round-trips:
 *   - header/chunk structure: 'glTF' v2, length == buffer length, JSON chunk (0x20 pad) then BIN (0x00 pad),
 *     both 4-byte aligned; every bufferView offset 4-aligned; POSITION min/max present and exact;
 *   - parseGlbBuffer (the existing QA reader) reads the writer's output: tris/verts/bbox/normals/materials;
 *   - decodeGlb recovers positions/normals/indices value-for-value (u16 and u32 index paths);
 *   - primitives (box, sphere, cylinder, extruded outline) are closed-ish, outward-facing (stored normals agree
 *     with geometric face normals), and deterministic (byte-identical GLB → stable sha256);
 *   - meshopt-lite welds duplicate seam/pole vertices, drops degenerate triangles, reports an honest ratio
 *     and a bounded quantization error;
 *   - multi-mesh + node hierarchy (children, TRS) and material dedupe; malformed input is refused;
 *   - GW-09 decodeGlb refuses what it cannot read — an extension-compressed (Draco-style) accessor with no
 *     bufferView, a dangling bufferView, a read past the BIN chunk, a primitive without POSITION, a JSON chunk
 *     longer than the file — with a GLB_DECODE reason, never a raw TypeError/RangeError; readGlbJson reads the
 *     JSON (e.g. extensionsRequired) without touching a buffer. Includes zero/negative/undersized byteStride,
 *     negative byteOffsets, a count far past its view (refused before allocating), non-array meshes/primitives/
 *     accessors, out-of-range and float indices, a mistyped POSITION and an external buffer.
 *   - GW-10 deterministic mutation fuzz over every structural field of a float and a KHR-quantized GLB: decodeGlb
 *     and decodeQuantizedGlb decode or refuse GLB_DECODE, never a raw TypeError/RangeError, never slowly.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGlbBuffer } from '../../server/src/runtime/glb-mesh-stats.js';
import {
  writeGlb, decodeGlb, decodeQuantizedGlb, glbSha256, meshoptLite, boxMesh, sphereMesh, cylinderMesh, extrudeOutline, triangulatePolygon,
  readGlbJson, KHR_MESH_QUANTIZATION, type MeshData,
} from '../../server/src/runtime/glb-writer.js';

let passed = 0;
const ok = (id: string, msg: string) => { console.log(`PASS ${id} ${msg}`); passed += 1; };

/** Every triangle's geometric normal must point the same way as its vertices' stored normals. */
function outwardFacing(mesh: MeshData): { agree: number; total: number } {
  const p = mesh.positions; const n = mesh.normals!; const idx = mesh.indices!;
  let agree = 0; let total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    if (Math.hypot(gx, gy, gz) < 1e-12) continue; // degenerate (sphere poles) — no facing
    total += 1;
    const sx = n[a] + n[b] + n[c], sy = n[a + 1] + n[b + 1] + n[c + 1], sz = n[a + 2] + n[b + 2] + n[c + 2];
    if (gx * sx + gy * sy + gz * sz > 0) agree += 1;
  }
  return { agree, total };
}

// GW-01 container structure
{
  const glb = writeGlb({ meshes: [boxMesh([2, 1, 0.5])] });
  assert.equal(glb.readUInt32LE(0), 0x46546c67);
  assert.equal(glb.readUInt32LE(4), 2);
  assert.equal(glb.readUInt32LE(8), glb.length);
  const jsonLen = glb.readUInt32LE(12);
  assert.equal(glb.readUInt32LE(16), 0x4e4f534a);
  assert.equal(jsonLen % 4, 0);
  const binLen = glb.readUInt32LE(20 + jsonLen);
  assert.equal(glb.readUInt32LE(24 + jsonLen), 0x004e4942);
  assert.equal(binLen % 4, 0);
  assert.equal(20 + jsonLen + 8 + binLen, glb.length);
  const gltf = JSON.parse(glb.toString('utf8', 20, 20 + jsonLen));
  assert.equal(gltf.asset.version, '2.0');
  assert.equal(gltf.buffers[0].byteLength, binLen);
  for (const v of gltf.bufferViews) assert.equal(v.byteOffset % 4, 0, 'bufferView offsets are 4-aligned');
  const pos = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
  assert.deepEqual(pos.min, [-1, -0.5, -0.25]);
  assert.deepEqual(pos.max, [1, 0.5, 0.25]);
  assert.equal(gltf.meshes[0].primitives[0].mode, 4);
  ok('GW-01', 'GLB header/JSON/BIN chunks, 4-byte alignment, POSITION min/max, asset 2.0');
}

// GW-02 parseGlbBuffer reads it
{
  const glb = writeGlb({ meshes: [boxMesh([2, 1, 0.5], { name: 'red', baseColor: [1, 0, 0, 1] })] });
  const stats = parseGlbBuffer(glb);
  assert.ok(stats.ok);
  if (stats.ok) {
    assert.equal(stats.asset.triangles, 12);
    assert.equal(stats.asset.vertices, 24);
    assert.equal(stats.asset.hasNormals, true);
    assert.equal(stats.asset.materials, 1);
    assert.deepEqual(stats.asset.bbox, { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });
  }
  ok('GW-02', 'the existing QA reader (parseGlbBuffer) parses writer output: 12 tris / 24 verts / bbox / normals');
}

// GW-03 value round-trip incl. u32 index path
{
  const s = sphereMesh(1, 32, 16);
  const dec = decodeGlb(writeGlb({ meshes: [s] }));
  assert.deepEqual(Array.from(dec.primitives[0].positions), Array.from(Float32Array.from(s.positions)));
  assert.deepEqual(Array.from(dec.primitives[0].indices), Array.from(s.indices!));
  assert.equal(dec.gltf.accessors[dec.gltf.meshes[0].primitives[0].indices].componentType, 5123, 'small mesh uses u16 indices');
  // big mesh (> 65535 verts) → u32
  const big = sphereMesh(1, 300, 260);
  assert.ok(big.positions.length / 3 > 65535);
  const bigDec = decodeGlb(writeGlb({ meshes: [big] }));
  assert.equal(bigDec.gltf.accessors[bigDec.gltf.meshes[0].primitives[0].indices].componentType, 5125);
  assert.deepEqual(Array.from(bigDec.primitives[0].indices.subarray(-9)), Array.from(big.indices!).slice(-9));
  ok('GW-03', 'decodeGlb recovers positions/indices value-for-value (u16 and u32 index paths)');
}

// GW-04 primitives are outward-facing, deterministic
{
  const prims: MeshData[] = [
    boxMesh([1, 2, 3]), sphereMesh(0.7, 20, 12), cylinderMesh(0.4, 1.5, 18),
    extrudeOutline([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 0.5), // L-shape (concave)
    extrudeOutline([[0, 0], [0, 1], [1, 1], [1, 0]], 1), // clockwise input is normalised
  ];
  for (const m of prims) {
    const f = outwardFacing(m);
    assert.equal(f.agree, f.total, `${m.name}: ${f.agree}/${f.total} faces outward`);
    assert.ok(f.total > 0);
    assert.equal(glbSha256(writeGlb({ meshes: [m] })), glbSha256(writeGlb({ meshes: [m] })), 'deterministic bytes');
  }
  const lTris = triangulatePolygon([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]);
  assert.equal(lTris.length / 3, 4, 'a hexagon triangulates into n-2 = 4 triangles');
  const lStats = parseGlbBuffer(writeGlb({ meshes: [prims[3]] }));
  assert.ok(lStats.ok && lStats.asset.triangles === 4 * 2 + 6 * 2, 'L extrusion: 2 caps × 4 + 6 walls × 2 tris');
  ok('GW-04', 'box/sphere/cylinder/concave-extrusion are outward-facing, triangulated n-2, byte-deterministic');
}

// GW-05 meshopt-lite
{
  const s = sphereMesh(1, 24, 16);
  const { mesh, report } = meshoptLite(s);
  assert.equal(report.verticesBefore, 25 * 17);
  assert.equal(report.verticesAfter, 24 * 15 + 2, 'seam column and pole rings welded: 24×15 + 2 poles');
  assert.ok(report.trianglesAfter < report.trianglesBefore, 'degenerate pole triangles removed');
  assert.equal(report.trianglesAfter, 24 * 16 * 2 - 2 * 24);
  assert.ok(report.ratio > 0 && report.ratio < 1, `ratio ${report.ratio}`);
  assert.ok(report.maxPositionError <= 2 / ((1 << 16) - 1), `quantization error bounded (${report.maxPositionError})`);
  assert.match(report.method, /no EXT_meshopt_compression/);
  const f = outwardFacing(mesh);
  assert.equal(f.agree, f.total, 'welding keeps faces outward');
  const stats = parseGlbBuffer(writeGlb({ meshes: [mesh] }));
  assert.ok(stats.ok && stats.asset.vertices === report.verticesAfter);
  // a box has no duplicate (position, normal) pairs → nothing to weld, ratio 1
  assert.equal(meshoptLite(boxMesh()).report.ratio, 1);
  ok('GW-05', `meshopt-lite welds seam/pole vertices (${report.verticesBefore}→${report.verticesAfter}), ratio ${report.ratio}, bounded error`);
}

// GW-06 multi-mesh, hierarchy, material dedupe, refusals
{
  const red = { name: 'red', baseColor: [1, 0, 0, 1] as [number, number, number, number] };
  const glb = writeGlb({
    meshes: [boxMesh([1, 1, 1], red), sphereMesh(0.5, 12, 8, red), cylinderMesh()],
    nodes: [
      { name: 'root', children: [1, 2], translation: [0, 1, 0] },
      { name: 'box', mesh: 0, translation: [2, 0, 0], rotation: [0, 0.7071068, 0, 0.7071068] },
      { name: 'ball', mesh: 1, scale: [2, 2, 2], children: [3] },
      { name: 'can', mesh: 2 },
    ],
  });
  const g = decodeGlb(glb).gltf;
  assert.deepEqual(g.scenes[0].nodes, [0], 'only the root is a scene root');
  assert.deepEqual(g.nodes[0].children, [1, 2]);
  assert.equal(g.nodes[0].mesh, undefined, 'transform-only node');
  assert.equal(g.materials.length, 2, 'identical materials are deduped (red + default)');
  const stats = parseGlbBuffer(glb);
  assert.ok(stats.ok && stats.asset.materials === 2);
  assert.throws(() => writeGlb({ meshes: [] }), /at least one mesh/);
  assert.throws(() => writeGlb({ meshes: [{ positions: [0, 0, 0, 1, 1] }] }), /multiple of 3/);
  assert.throws(() => writeGlb({ meshes: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 7] }] }), /out of range/);
  assert.throws(() => writeGlb({ meshes: [{ positions: [0, 0, 0, NaN, 0, 0, 0, 1, 0] }] }), /non-finite/);
  assert.throws(() => writeGlb({ meshes: [boxMesh()], nodes: [{ mesh: 0, children: [1] }, { children: [0] }] }), /cycle|two parents/);
  assert.throws(() => extrudeOutline([[0, 0], [1, 1], [2, 2]], 1), /zero area/);
  ok('GW-06', 'multi-mesh + node hierarchy + TRS + material dedupe; malformed meshes/cycles/zero-area refused');
}

// GW-07 KHR_mesh_quantization: quantized storage declared, spec-aligned, and a MEASURED round-trip
{
  const s = sphereMesh(1.25, 32, 20);
  const box = boxMesh([4, 1, 0.5]);
  const floatGlb = writeGlb({ meshes: [s, box] });
  const qGlb = writeGlb({ meshes: [s, box], quantize: {} });
  const g = decodeGlb(qGlb).gltf;
  assert.deepEqual(g.extensionsUsed, [KHR_MESH_QUANTIZATION]);
  assert.deepEqual(g.extensionsRequired, [KHR_MESH_QUANTIZATION], 'integers are unreadable without the extension → required');
  const prim = g.meshes[0].primitives[0];
  const posAcc = g.accessors[prim.attributes.POSITION];
  const nrmAcc = g.accessors[prim.attributes.NORMAL];
  assert.equal(posAcc.componentType, 5123, 'POSITION stored as UNSIGNED_SHORT');
  assert.ok(!posAcc.normalized, 'non-normalized integer positions (min/max are the stored integers)');
  assert.equal(nrmAcc.componentType, 5120, 'NORMAL stored as BYTE');
  assert.equal(nrmAcc.normalized, true, 'NORMAL must be normalized per KHR_mesh_quantization');
  assert.equal(g.bufferViews[posAcc.bufferView].byteStride, 8, 'VEC3 u16 padded to an 8-byte stride (4-byte vertex alignment)');
  assert.equal(g.bufferViews[nrmAcc.bufferView].byteStride, 4);
  for (const v of g.bufferViews) assert.equal(v.byteOffset % 4, 0);
  assert.ok(posAcc.min.every((v: number) => Number.isInteger(v) && v >= 0) && posAcc.max.every((v: number) => Number.isInteger(v) && v <= 65535));
  // mesh moved onto a #dequant child; original node keeps no mesh; roots unchanged
  assert.deepEqual(g.scenes[0].nodes, [0, 1]);
  assert.equal(g.nodes[0].mesh, undefined);
  const dq = g.nodes[g.nodes[0].children[0]];
  assert.equal(dq.mesh, 0);
  assert.match(dq.name, /#dequant$/);
  assert.ok(dq.scale[0] === dq.scale[1] && dq.scale[1] === dq.scale[2], 'uniform dequant scale (normals are not skewed)');
  // round-trip: dequantised positions within half a grid step per axis; normals within 1/127-ish angle
  const back = decodeQuantizedGlb(qGlb);
  assert.equal(back.quantized, true);
  let maxPosErr = 0; let maxNrmErr = 0;
  [s, box].forEach((m, mi) => {
    const d = back.meshes[mi];
    const step = d.dequantization!.scale;
    for (let i = 0; i < m.positions.length; i += 1) {
      const err = Math.abs(d.positions[i] - m.positions[i]);
      maxPosErr = Math.max(maxPosErr, err / step);
    }
    for (let i = 0; i < m.normals!.length; i += 3) {
      const dot = d.normals![i] * m.normals![i] + d.normals![i + 1] * m.normals![i + 1] + d.normals![i + 2] * m.normals![i + 2];
      maxNrmErr = Math.max(maxNrmErr, Math.acos(Math.min(1, dot)));
    }
    assert.deepEqual(Array.from(d.indices), Array.from(m.indices!), 'indices are lossless');
  });
  assert.ok(maxPosErr <= 0.5 + 1e-3, `position error ≤ half a grid step (${maxPosErr.toFixed(4)} steps)`);
  assert.ok(maxNrmErr < 0.012, `normal angular error < 0.012 rad (${maxNrmErr.toFixed(5)})`);
  // the quantized file is genuinely smaller (attribute bytes 12+12 → 8+4 per vertex)
  assert.ok(qGlb.length < floatGlb.length * 0.75, `quantized ${qGlb.length} B vs float ${floatGlb.length} B`);
  // the existing QA reader still parses it (counts are unchanged; bbox is in the quantized domain by design)
  const qs = parseGlbBuffer(qGlb);
  assert.ok(qs.ok && qs.asset.triangles === s.indices!.length / 3 + 12);
  // deterministic, float path unaffected, lower bits = coarser but bounded
  assert.equal(glbSha256(writeGlb({ meshes: [s, box], quantize: {} })), glbSha256(qGlb));
  assert.equal(decodeQuantizedGlb(floatGlb).quantized, false);
  const coarse = decodeQuantizedGlb(writeGlb({ meshes: [s], quantize: { positionBits: 10 } })).meshes[0];
  assert.equal(coarse.dequantization!.levels <= 1022, true);
  // hierarchy with quantization: children preserved, dequant child appended
  const h = decodeGlb(writeGlb({ meshes: [box, s], nodes: [{ name: 'root', mesh: 0, children: [1], translation: [1, 2, 3] }, { name: 'kid', mesh: 1 }], quantize: {} })).gltf;
  assert.deepEqual(h.nodes[0].children.slice(0, 1), [1], 'original child kept first');
  assert.deepEqual(h.nodes[0].translation, [1, 2, 3]);
  assert.equal(h.nodes.length, 4);
  // a quantized file that forgets extensionsRequired is refused by the round-trip decoder
  const json = JSON.parse(qGlb.toString('utf8', 20, 20 + qGlb.readUInt32LE(12)));
  delete json.extensionsRequired;
  const raw = Buffer.from(JSON.stringify(json)); const padded = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4, 0x20)]);
  const binPart = qGlb.subarray(20 + qGlb.readUInt32LE(12));
  const hdr = Buffer.alloc(20); hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(20 + padded.length + binPart.length, 8); hdr.writeUInt32LE(padded.length, 12); hdr.writeUInt32LE(0x4e4f534a, 16);
  assert.throws(() => decodeQuantizedGlb(Buffer.concat([hdr, padded, binPart])), /extensionsRequired/);
  ok('GW-07', `KHR_mesh_quantization: u16 positions + i8 normals, declared required, ${floatGlb.length}→${qGlb.length} B, max pos err ${maxPosErr.toFixed(3)} step, normal err ${maxNrmErr.toFixed(4)} rad`);
}

// GW-09 structural refusals: never a raw TypeError / RangeError from a blind accessor read
{
  const rawGlb = (json: object, bin = Buffer.alloc(0), lieAboutJsonLength = 0): Buffer => {
    let j = Buffer.from(JSON.stringify(json)); j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
    const head = Buffer.alloc(12); const jh = Buffer.alloc(8);
    jh.writeUInt32LE(j.length + lieAboutJsonLength, 0); jh.writeUInt32LE(0x4e4f534a, 4);
    const parts = [head, jh, j];
    if (bin.length) { const b = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]); const bh = Buffer.alloc(8); bh.writeUInt32LE(b.length, 0); bh.writeUInt32LE(0x004e4942, 4); parts.push(bh, b); }
    const out = Buffer.concat(parts); out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
    return out;
  };
  const scene = { asset: { version: '2.0' }, nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 };
  const draco = rawGlb({ ...scene, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'],
    accessors: [{ componentType: 5126, count: 3, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 4 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } } }] }] }, Buffer.alloc(4));
  const refusals: Array<[string, Buffer, RegExp]> = [
    ['Draco-style accessor with no bufferView', draco, /^GLB_DECODE: accessor 0 has no bufferView/],
    ['dangling bufferView', rawGlb({ ...scene, accessors: [{ bufferView: 3, componentType: 5126, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] }), /^GLB_DECODE: accessor 0 names bufferView 3, which does not exist/],
    ['read past the BIN chunk', rawGlb({ ...scene, accessors: [{ bufferView: 0, componentType: 5126, count: 300, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 36 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] }, Buffer.alloc(36)), /^GLB_DECODE: accessor 0 reads past its bufferView/],
    ['primitive without POSITION', rawGlb({ ...scene, meshes: [{ primitives: [{ attributes: {} }] }] }), /^GLB_DECODE: mesh 0 has a primitive without a POSITION accessor/],
    ['JSON chunk longer than the file', rawGlb(scene, Buffer.alloc(0), 64), /^GLB_DECODE: JSON chunk runs past the end/],
  ];
  // Round-2 reviewer cases: a real writeGlb box whose JSON is rewritten (the BIN is untouched). Each used to be a
  // raw RangeError (Invalid array length / ERR_OUT_OF_RANGE) or TypeError (forEach / not iterable).
  const box = writeGlb({ meshes: [boxMesh()] });
  const boxJson = readGlbJson(box);
  const boxBin = box.subarray(28 + box.readUInt32LE(12));
  const rewrite = (mut: (g: any, pos: any) => void): Buffer => { const g = JSON.parse(JSON.stringify(boxJson)); mut(g, g.accessors[g.meshes[0].primitives[0].attributes.POSITION]); return rawGlb(g, boxBin); };
  refusals.push(
    ['byteStride 0 with count 2e9 (was RangeError Invalid array length)', rewrite((g, a) => { g.bufferViews[a.bufferView].byteStride = 0; a.count = 2e9; }), /^GLB_DECODE: bufferView \d+ byteStride 0 is invalid/],
    ['negative byteStride', rewrite((g, a) => { g.bufferViews[a.bufferView].byteStride = -12; }), /^GLB_DECODE: bufferView \d+ byteStride -12 is invalid/],
    ['byteStride smaller than the element', rewrite((g, a) => { g.bufferViews[a.bufferView].byteStride = 4; }), /^GLB_DECODE: bufferView \d+ byteStride 4 is smaller than accessor/],
    ['valid stride, count far past the view (checked before allocating)', rewrite((g, a) => { g.bufferViews[a.bufferView].byteStride = 12; a.count = 2e9; }), /^GLB_DECODE: accessor \d+ reads past its bufferView .*room for 24/],
    ['negative bufferView.byteOffset (was ERR_OUT_OF_RANGE)', rewrite((g, a) => { g.bufferViews[a.bufferView].byteOffset = -8; }), /^GLB_DECODE: bufferView \d+ byteOffset must be a non-negative integer/],
    ['negative accessor.byteOffset (was ERR_OUT_OF_RANGE)', rewrite((_g, a) => { a.byteOffset = -12; }), /^GLB_DECODE: accessor \d+ byteOffset must be a non-negative integer/],
    ['meshes is an object (was TypeError forEach)', rewrite((g) => { g.meshes = { a: 1 }; }), /^GLB_DECODE: meshes is not an array/],
    ['primitives is an object (was TypeError not iterable)', rewrite((g) => { g.meshes[0].primitives = { x: 1 }; }), /^GLB_DECODE: mesh 0 primitives is not an array/],
    ['accessors is an object', rewrite((g) => { g.accessors = { 0: g.accessors[0] }; }), /^GLB_DECODE: accessors is not an array/],
    ['index past the vertex count', rewrite((g) => { const ia = g.accessors[g.meshes[0].primitives[0].indices]; ia.byteOffset = 0; g.bufferViews[ia.bufferView] = { ...g.bufferViews[g.accessors[g.meshes[0].primitives[0].attributes.POSITION].bufferView] }; ia.componentType = 5125; ia.count = 3; }), /^GLB_DECODE: mesh 0 primitive 0 index \d+ is past its 24 vertices/],
    ['float indices', rewrite((g) => { g.accessors[g.meshes[0].primitives[0].indices].componentType = 5126; }), /^GLB_DECODE: .*(indices use componentType 5126|reads past|not aligned)/],
    ['POSITION declared SCALAR', rewrite((_g, a) => { a.type = 'SCALAR'; }), /^GLB_DECODE: accessor \d+ is SCALAR, expected VEC3/],
    ['bufferView in an external buffer', rewrite((g, a) => { g.bufferViews[a.bufferView].buffer = 1; }), /^GLB_DECODE: bufferView \d+ names buffer 1/],
  );
  for (const [label, glb, reason] of refusals) {
    let message = '';
    try { decodeGlb(glb); } catch (error) { message = (error as Error).message; assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), `${label}: not a raw ${(error as Error).name}`); }
    assert.match(message, reason, `${label}: refused with a GLB_DECODE reason (${message})`);
  }
  assert.deepEqual(readGlbJson(draco).extensionsRequired, ['KHR_draco_mesh_compression'], 'readGlbJson reads extensionsRequired without decoding buffers');
  ok('GW-09', `decodeGlb refuses ${refusals.length} malformed/compressed structures with GLB_DECODE reasons (no raw TypeError/RangeError); readGlbJson reads the JSON alone`);
}

// GW-10 deterministic mutation fuzz: every structural field of a real float GLB and a real KHR-quantized GLB is
// replaced, one at a time, by each hostile value. decodeGlb / decodeQuantizedGlb must either decode or refuse
// with GLB_DECODE — never a raw TypeError/RangeError — and never spend real time (no count-sized allocation).
{
  const reframe = (json: object, bin: Buffer): Buffer => {
    let j = Buffer.from(JSON.stringify(json)); j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
    const head = Buffer.alloc(12); const jh = Buffer.alloc(8); const bh = Buffer.alloc(8);
    jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
    const out = Buffer.concat([head, jh, j, bh, bin]); out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
    return out;
  };
  const hostile: unknown[] = [-1, -8, 0, 1, 1.5, 3, 7, 256, 2e9, Number.MAX_SAFE_INTEGER, '4', null, true, {}, [], [0], { 0: 1 }];
  const sources = [writeGlb({ meshes: [boxMesh(), sphereMesh(0.5, 8, 6)] }), writeGlb({ meshes: [boxMesh([1, 2, 3])], quantize: {} })];
  let trials = 0; let decoded = 0; let refused = 0; let slowest = 0;
  for (const src of sources) {
    const json = readGlbJson(src);
    const bin = src.subarray(28 + src.readUInt32LE(12));
    // Every (path → field) the decoder reads: top-level arrays, each accessor / bufferView / mesh / primitive field.
    const targets: Array<(g: any) => [any, string]> = [
      (g) => [g, 'accessors'], (g) => [g, 'bufferViews'], (g) => [g, 'meshes'], (g) => [g, 'nodes'], (g) => [g, 'extensionsRequired'],
      ...json.accessors.flatMap((_: unknown, i: number) => ['bufferView', 'byteOffset', 'componentType', 'count', 'type', 'normalized', 'max', 'sparse'].map((f) => (g: any) => [g.accessors[i], f] as [any, string])),
      ...json.accessors.map((_: unknown, i: number) => (g: any) => [g.accessors, String(i)] as [any, string]),
      ...json.bufferViews.flatMap((_: unknown, i: number) => ['buffer', 'byteOffset', 'byteLength', 'byteStride'].map((f) => (g: any) => [g.bufferViews[i], f] as [any, string])),
      ...json.meshes.flatMap((m: any, mi: number) => [
        (g: any) => [g.meshes, String(mi)] as [any, string], (g: any) => [g.meshes[mi], 'primitives'] as [any, string],
        ...m.primitives.flatMap((_: unknown, pi: number) => [
          (g: any) => [g.meshes[mi].primitives, String(pi)] as [any, string], (g: any) => [g.meshes[mi].primitives[pi], 'attributes'] as [any, string],
          (g: any) => [g.meshes[mi].primitives[pi], 'indices'] as [any, string], (g: any) => [g.meshes[mi].primitives[pi].attributes, 'POSITION'] as [any, string],
          (g: any) => [g.meshes[mi].primitives[pi].attributes, 'NORMAL'] as [any, string],
        ]),
      ]),
      ...(json.nodes ?? []).flatMap((_: unknown, i: number) => ['translation', 'scale', 'name', 'mesh'].map((f) => (g: any) => [g.nodes[i], f] as [any, string])),
    ];
    for (const target of targets) for (const value of hostile) {
      const g = JSON.parse(JSON.stringify(json));
      const [holder, field] = target(g);
      holder[field] = value;
      const glb = reframe(g, bin);
      for (const decode of [decodeGlb, decodeQuantizedGlb] as Array<(b: Buffer) => unknown>) {
        trials += 1;
        const t0 = performance.now();
        try { decode(glb); decoded += 1; } catch (error) {
          const e = error as Error;
          assert.ok(!(e instanceof TypeError) && !(e instanceof RangeError), `${field}=${JSON.stringify(value)}: raw ${e.name}: ${e.message}`);
          assert.match(e.message, /^GLB_DECODE: /, `${field}=${JSON.stringify(value)}: refused with a GLB_DECODE reason (${e.message})`);
          refused += 1;
        }
        slowest = Math.max(slowest, performance.now() - t0);
      }
    }
  }
  assert.ok(refused > 0 && decoded > 0, `the fuzz exercised both outcomes (decoded ${decoded}, refused ${refused})`);
  assert.ok(slowest < 250, `no hostile count/stride makes the decoder allocate or loop for long (slowest ${slowest.toFixed(1)} ms)`);
  ok('GW-10', `mutation fuzz: ${trials} decodes of hostile fields → ${refused} GLB_DECODE refusals, ${decoded} clean decodes, 0 raw TypeError/RangeError, slowest ${slowest.toFixed(1)} ms`);
}

// GW-08 INDEPENDENT decoder: Blender's own glTF importer (which implements KHR_mesh_quantization) reads the
// quantized file and reproduces the world-space bounds. Runs only where a real Blender exists; otherwise it is
// reported as SKIP and NOT counted as a pass.
{
  const blender = [process.env.SOLOMON_BLENDER_BIN, '/usr/bin/blender', '/usr/local/bin/blender', '/opt/homebrew/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender'].find((c) => c && existsSync(c));
  if (!blender) console.log('SKIP GW-08 Blender not installed — independent KHR_mesh_quantization import not run');
  else {
    const dir = mkdtempSync(join(tmpdir(), 'glb-khrq-'));
    const file = join(dir, 'q.glb');
    writeFileSync(file, writeGlb({ meshes: [sphereMesh(1.25, 32, 20), boxMesh([4, 1, 0.5])], nodes: [{ name: 'ball', mesh: 0, translation: [0, 2, 0] }, { name: 'slab', mesh: 1 }], quantize: {} }));
    const py = [
      'import bpy, json',
      'bpy.ops.wm.read_factory_settings(use_empty=True)',
      `bpy.ops.import_scene.gltf(filepath=${JSON.stringify(file)})`,
      'out = {}',
      'for o in bpy.data.objects:',
      '    if o.type == "MESH":',
      '        ws = [o.matrix_world @ v.co for v in o.data.vertices]',
      '        out[o.data.name] = [len(ws), [min(w[i] for w in ws) for i in range(3)], [max(w[i] for w in ws) for i in range(3)]]',
      'print("KHRQ_RESULT" + json.dumps(out))',
    ].join('\n');
    const r = spawnSync(blender, ['-b', '--factory-startup', '--python-expr', py], { encoding: 'utf8', timeout: 120_000 });
    rmSync(dir, { recursive: true, force: true });
    const line = String(r.stdout).split('\n').find((l) => l.startsWith('KHRQ_RESULT'));
    assert.ok(line, `Blender did not import the quantized GLB: ${String(r.stderr).slice(-600)} ${String(r.stdout).slice(-600)}`);
    const res = JSON.parse(line!.slice('KHRQ_RESULT'.length)) as Record<string, [number, number[], number[]]>;
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 2e-3);
    // Blender converts glTF Y-up to Z-up: (x, y, z)_gltf → (x, -z, y)_blender
    const ball = res.sphere; const slab = res.box;
    assert.ok(ball && slab, `meshes imported: ${Object.keys(res).join(',')}`);
    assert.ok(near(ball[1], [-1.25, -1.25, 0.75]) && near(ball[2], [1.25, 1.25, 3.25]), `ball bounds ${JSON.stringify(ball)}`);
    assert.ok(near(slab[1], [-2, -0.25, -0.5]) && near(slab[2], [2, 0.25, 0.5]), `slab bounds ${JSON.stringify(slab)}`);
    ok('GW-08', `Blender's glTF importer (independent KHR_mesh_quantization decoder) reproduces world bounds (${ball[0]}+${slab[0]} verts)`);
  }
}

const expected = existsSync('/usr/bin/blender') || existsSync('/usr/local/bin/blender') || existsSync('/opt/homebrew/bin/blender') || existsSync('/Applications/Blender.app/Contents/MacOS/Blender') || Boolean(process.env.SOLOMON_BLENDER_BIN && existsSync(process.env.SOLOMON_BLENDER_BIN)) ? 10 : 9;
console.log(`GLB_WRITER_PASS ${passed}/${expected}`);
if (passed !== expected) process.exit(1);
