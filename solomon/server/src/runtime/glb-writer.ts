// GLB WRITER — a pure-TypeScript glTF 2.0 binary (.glb) writer + decoder, a "meshopt-lite" pass, and
// procedural primitive generators (box, sphere, cylinder, extruded 2D outline).
//
// glb-mesh-stats.ts only READS a GLB's JSON chunk for QA. Titan had no way to EMIT a mesh without Blender
// or a cloud 3D provider, and no way to compose several meshes into one scene file. This module writes a
// spec-conformant container:
//   12-byte header ('glTF', version 2, total length)
//   JSON chunk (padded with 0x20 to 4 bytes)  — asset/scene/nodes/meshes/materials/accessors/bufferViews/buffers
//   BIN  chunk (padded with 0x00 to 4 bytes)  — POSITION (VEC3 f32, with REQUIRED min/max), NORMAL (VEC3 f32),
//                                               indices (u16 when every index fits, else u32)
// Every bufferView starts on a 4-byte boundary. Output is deterministic: the same meshes always produce
// byte-identical GLBs, so the sha256 is a stable content id (used by titan-scene-spine meshRef).
//
// MESHOPT-LITE is honest about what it is: position/normal QUANTIZATION to a grid + exact vertex DEDUPE +
// degenerate-triangle removal. It is NOT meshoptimizer and does NOT emit EXT_meshopt_compression —
// positions stay float32 in the file; the saving comes from fewer vertices. The report states the
// vertex/byte ratio and the maximum position error the quantization introduced.
//
// KHR_mesh_quantization (writeGlb `quantize` option) is the STORAGE-side compression: POSITION is written
// as UNSIGNED_SHORT integer grid coordinates (4 components, byteStride 8 — the 4th is padding so every
// vertex element stays 4-byte aligned as the spec requires) and NORMAL as normalized BYTE (stride 4).
// The dequantisation (uniform scale + offset — uniform so normals are not skewed by the node transform) is
// carried by a dedicated child node that holds the mesh; the original node keeps its TRS and children, so
// scene hierarchies are unchanged. The extension is declared in extensionsUsed AND extensionsRequired (a
// loader without it would misread the integers). decodeQuantizedGlb() dequantises back to float meshes so
// the round-trip error is measured, not asserted. This is NOT EXT_meshopt_compression (no bitstream codec).

import { createHash } from 'node:crypto';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface GlbMaterial {
  name?: string;
  baseColor: [number, number, number, number];
  metallic?: number;
  roughness?: number;
}

export interface MeshData {
  name?: string;
  /** Flat xyz triples. */
  positions: ArrayLike<number>;
  /** Flat xyz triples, same count as positions. Computed (flat-shaded per face average) when absent. */
  normals?: ArrayLike<number>;
  /** Triangle list. When absent the positions are a non-indexed triangle list. */
  indices?: ArrayLike<number>;
  material?: GlbMaterial;
}

export interface GlbNodeSpec {
  name?: string;
  /** Index into `meshes`; omit for a transform-only node. */
  mesh?: number;
  /** Child node indices (glTF hierarchy). Nodes that are nobody's child are the scene roots. */
  children?: number[];
  translation?: Vec3;
  rotation?: Quat;
  scale?: Vec3;
}

export interface GlbQuantizeOptions {
  /** Position grid bits per axis, 8..16 (stored as UNSIGNED_SHORT). Default 16. */
  positionBits?: number;
}

export interface GlbWriteInput {
  meshes: MeshData[];
  /** Defaults to one identity node per mesh. */
  nodes?: GlbNodeSpec[];
  generator?: string;
  /** Emit KHR_mesh_quantization storage (quantized POSITION/NORMAL). Omit for float32 (the default). */
  quantize?: GlbQuantizeOptions;
}

export const KHR_MESH_QUANTIZATION = 'KHR_mesh_quantization' as const;
const BYTE = 5120;
const SHORT = 5122;

/** Per-mesh dequantisation: mesh_local_pos = offset + scale * stored_integer (uniform scale). */
export interface MeshDequantization { offset: Vec3; scale: number; levels: number }

export interface QuantizedAttributes {
  vertexCount: number;
  /** xyz grid coordinates per vertex (no padding). mesh_pos = offset + scale * q. */
  positions: Uint16Array;
  offset: Vec3;
  /** Uniform grid step (float32-exact, so a decoder holding the float32 value dequantises identically). */
  scale: number;
  levels: number;
  /** Unit normals as signed-normalized bytes (xyz per vertex), or null when none were given. */
  normals: Int8Array | null;
  min: Vec3;
  max: Vec3;
}

/**
 * The KHR_mesh_quantization scheme this writer uses, as a reusable function (the Titan scene-evidence payload
 * ships geometry to the browser in exactly this encoding): a UNIFORM grid over the largest bbox extent (so
 * normals are not skewed by the dequantisation transform), an even interval count (the centre lands on a grid
 * point), offset/scale rounded to float32 first so the quantisation matches what a float32 decoder computes.
 */
export function quantizeAttributes(positions: ArrayLike<number>, normals: ArrayLike<number> | null, positionBits = 16): QuantizedAttributes {
  const bits = Math.max(8, Math.min(16, Math.round(positionBits)));
  const vc = Math.floor(positions.length / 3);
  const min: Vec3 = [Infinity, Infinity, Infinity]; const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vc * 3; i += 3) for (let k = 0; k < 3; k += 1) { min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]); }
  const levels = (1 << bits) - 2;
  const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const scale = Math.fround(extent > 0 ? extent / levels : 1);
  const offset: Vec3 = [Math.fround(min[0]), Math.fround(min[1]), Math.fround(min[2])];
  const q = new Uint16Array(vc * 3);
  for (let v = 0; v < vc; v += 1) for (let k = 0; k < 3; k += 1) q[v * 3 + k] = Math.max(0, Math.min(65535, Math.round((positions[v * 3 + k] - offset[k]) / scale)));
  let qn: Int8Array | null = null;
  if (normals) {
    qn = new Int8Array(vc * 3);
    for (let v = 0; v < vc; v += 1) {
      const l = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]) || 1;
      for (let k = 0; k < 3; k += 1) qn[v * 3 + k] = Math.max(-127, Math.min(127, Math.round((normals[v * 3 + k] / l) * 127)));
    }
  }
  return { vertexCount: vc, positions: q, offset, scale, levels, normals: qn, min, max };
}

const DEFAULT_MATERIAL: GlbMaterial = { name: 'default', baseColor: [0.8, 0.8, 0.8, 1], metallic: 0, roughness: 0.8 };

function pad4(n: number): number { return (n + 3) & ~3; }

function round6(n: number): number { return Math.round(n * 1e6) / 1e6; }

/** Area-weighted smooth normals from a triangle list. */
export function computeNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const out = new Float32Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3; const b = indices[t + 1] * 3; const c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a]; const uy = positions[b + 1] - positions[a + 1]; const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a]; const vy = positions[c + 1] - positions[a + 1]; const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { out[i] += nx; out[i + 1] += ny; out[i + 2] += nz; }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= l; out[i + 1] /= l; out[i + 2] /= l;
  }
  return out;
}

function sequentialIndices(vertexCount: number): Uint32Array {
  const idx = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) idx[i] = i;
  return idx;
}

/** Validate a mesh; returns a reason string when it cannot be written honestly. */
export function validateMesh(mesh: MeshData): string | null {
  const n = mesh.positions.length;
  if (n === 0 || n % 3 !== 0) return 'positions must be a non-empty multiple of 3';
  for (let i = 0; i < n; i += 1) if (!Number.isFinite(mesh.positions[i])) return 'positions contain a non-finite value';
  if (mesh.normals && mesh.normals.length !== n) return 'normals must match positions length';
  const vc = n / 3;
  const indices = mesh.indices;
  if (indices) {
    if (indices.length === 0 || indices.length % 3 !== 0) return 'indices must be a non-empty multiple of 3';
    for (let i = 0; i < indices.length; i += 1) if (!Number.isInteger(indices[i]) || indices[i] < 0 || indices[i] >= vc) return `index ${indices[i]} out of range`;
  } else if (vc % 3 !== 0) return 'non-indexed vertex count must be a multiple of 3';
  return null;
}

/** Write a GLB. Throws GLB_INVALID_MESH:<reason> for malformed input — never emits a broken container. */
export function writeGlb(input: GlbWriteInput): Buffer {
  if (!input.meshes.length) throw new Error('GLB_INVALID_MESH: at least one mesh is required');
  const binParts: Buffer[] = [];
  let binLength = 0;
  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const materials: Array<Record<string, unknown>> = [];
  const materialKeys = new Map<string, number>();
  const meshes: Array<Record<string, unknown>> = [];

  const addView = (bytes: Buffer, target: number, byteStride?: number): number => {
    const offset = binLength;
    binParts.push(bytes);
    binLength += bytes.length;
    const padded = pad4(binLength);
    if (padded !== binLength) { binParts.push(Buffer.alloc(padded - binLength)); binLength = padded; }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...(byteStride ? { byteStride } : {}), target });
    return bufferViews.length - 1;
  };
  const quantize = input.quantize ? { positionBits: Math.max(8, Math.min(16, Math.round(input.quantize.positionBits ?? 16))) } : null;
  const dequant: MeshDequantization[] = [];

  input.meshes.forEach((mesh, meshIndex) => {
    const reason = validateMesh(mesh);
    if (reason) throw new Error(`GLB_INVALID_MESH: mesh ${meshIndex}: ${reason}`);
    const positions = Float32Array.from(mesh.positions);
    const vc = positions.length / 3;
    const indices = mesh.indices ? Uint32Array.from(mesh.indices) : sequentialIndices(vc);
    const normals = mesh.normals ? Float32Array.from(mesh.normals) : computeNormals(positions, indices);

    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]);
    }
    let posAcc: number; let nrmAcc: number;
    if (quantize) {
      const q = quantizeAttributes(positions, normals, quantize.positionBits);
      dequant.push({ offset: q.offset, scale: q.scale, levels: q.levels });
      const qpos = Buffer.alloc(vc * 8);
      const qmin = [Infinity, Infinity, Infinity]; const qmax = [-Infinity, -Infinity, -Infinity];
      for (let v = 0; v < vc; v += 1) for (let k = 0; k < 3; k += 1) {
        const value = q.positions[v * 3 + k];
        qpos.writeUInt16LE(value, v * 8 + k * 2);
        qmin[k] = Math.min(qmin[k], value); qmax[k] = Math.max(qmax[k], value);
      }
      const posView = addView(qpos, ARRAY_BUFFER, 8);
      // Non-normalized integer accessor: min/max are the stored integers (unambiguous per spec).
      accessors.push({ bufferView: posView, componentType: UNSIGNED_SHORT, count: vc, type: 'VEC3', min: qmin, max: qmax });
      posAcc = accessors.length - 1;
      const qnrm = Buffer.alloc(vc * 4);
      for (let v = 0; v < vc; v += 1) for (let k = 0; k < 3; k += 1) qnrm.writeInt8(q.normals![v * 3 + k], v * 4 + k);
      const nrmView = addView(qnrm, ARRAY_BUFFER, 4);
      accessors.push({ bufferView: nrmView, componentType: BYTE, normalized: true, count: vc, type: 'VEC3' });
      nrmAcc = accessors.length - 1;
    } else {
      // min/max must bound the STORED float32 values exactly (validators compare against f32).
      const posView = addView(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength), ARRAY_BUFFER);
      accessors.push({ bufferView: posView, componentType: FLOAT, count: vc, type: 'VEC3', min: min.map((v) => Math.fround(v)), max: max.map((v) => Math.fround(v)) });
      posAcc = accessors.length - 1;
      const nrmView = addView(Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength), ARRAY_BUFFER);
      accessors.push({ bufferView: nrmView, componentType: FLOAT, count: vc, type: 'VEC3' });
      nrmAcc = accessors.length - 1;
    }
    const small = vc <= 65535;
    const idxBytes = small ? Buffer.from(Uint16Array.from(indices).buffer) : Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength);
    const idxView = addView(idxBytes, ELEMENT_ARRAY_BUFFER);
    let imin = Infinity; let imax = -Infinity;
    for (const i of indices) { if (i < imin) imin = i; if (i > imax) imax = i; }
    accessors.push({ bufferView: idxView, componentType: small ? UNSIGNED_SHORT : UNSIGNED_INT, count: indices.length, type: 'SCALAR', min: [imin], max: [imax] });
    const idxAcc = accessors.length - 1;

    const m = mesh.material ?? DEFAULT_MATERIAL;
    const matJson = {
      name: m.name ?? `material-${materials.length}`,
      pbrMetallicRoughness: { baseColorFactor: m.baseColor.map(round6), metallicFactor: round6(m.metallic ?? 0), roughnessFactor: round6(m.roughness ?? 0.8) },
    };
    const key = JSON.stringify(matJson);
    let matIndex = materialKeys.get(key);
    if (matIndex === undefined) { materials.push(matJson); matIndex = materials.length - 1; materialKeys.set(key, matIndex); }

    meshes.push({ name: mesh.name ?? `mesh-${meshIndex}`, primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc }, indices: idxAcc, material: matIndex, mode: 4 }] });
  });

  const nodeSpecs = input.nodes ?? input.meshes.map((_, i) => ({ mesh: i } as GlbNodeSpec));
  const childOf = new Map<number, number>();
  const nodes: Array<Record<string, unknown>> = nodeSpecs.map((n, i) => {
    if (n.mesh !== undefined && (!Number.isInteger(n.mesh) || n.mesh < 0 || n.mesh >= meshes.length)) throw new Error(`GLB_INVALID_MESH: node ${i} references missing mesh ${n.mesh}`);
    for (const c of n.children ?? []) {
      if (!Number.isInteger(c) || c < 0 || c >= nodeSpecs.length || c === i) throw new Error(`GLB_INVALID_MESH: node ${i} has invalid child ${c}`);
      if (childOf.has(c)) throw new Error(`GLB_INVALID_MESH: node ${c} has two parents`);
      childOf.set(c, i);
    }
    return {
      name: n.name ?? `node-${i}`,
      ...(n.mesh !== undefined ? { mesh: n.mesh } : {}),
      ...(n.children?.length ? { children: [...n.children] } : {}),
      ...(n.translation ? { translation: n.translation.map(round6) } : {}),
      ...(n.rotation ? { rotation: n.rotation.map(round6) } : {}),
      ...(n.scale ? { scale: n.scale.map(round6) } : {}),
    };
  });
  // Cycle check: walking up from any node must terminate.
  for (let i = 0; i < nodes.length; i += 1) {
    let cur: number | undefined = i; let hops = 0;
    while (cur !== undefined) { cur = childOf.get(cur); hops += 1; if (hops > nodes.length) throw new Error('GLB_INVALID_MESH: node hierarchy has a cycle'); }
  }
  if (quantize) {
    // Move each mesh reference onto an appended child node that carries the dequantisation TRS. Appending
    // keeps every original node index (and therefore every caller's hierarchy) stable.
    const original = nodes.length;
    for (let i = 0; i < original; i += 1) {
      const meshIndex = nodes[i].mesh as number | undefined;
      if (meshIndex === undefined) continue;
      const dq = dequant[meshIndex];
      const child = nodes.length;
      nodes.push({ name: `${String(nodes[i].name)}#dequant`, mesh: meshIndex, translation: [...dq.offset], scale: [dq.scale, dq.scale, dq.scale] });
      delete nodes[i].mesh;
      nodes[i].children = [...((nodes[i].children as number[] | undefined) ?? []), child];
      childOf.set(child, i);
    }
  }

  const gltf = {
    asset: { version: '2.0', generator: input.generator ?? 'solomon-glb-writer' },
    ...(quantize ? { extensionsUsed: [KHR_MESH_QUANTIZATION], extensionsRequired: [KHR_MESH_QUANTIZATION] } : {}),
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i).filter((i) => !childOf.has(i)) }],
    nodes, meshes, materials, accessors, bufferViews,
    buffers: [{ byteLength: binLength }],
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(pad4(jsonRaw.length) - jsonRaw.length, 0x20)]);
  const bin = Buffer.concat(binParts, binLength);
  const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonChunk.length, 0); jh.writeUInt32LE(CHUNK_JSON, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(CHUNK_BIN, 4);
  return Buffer.concat([header, jh, jsonChunk, bh, bin]);
}

export function glbSha256(glb: Buffer): string {
  return createHash('sha256').update(glb).digest('hex');
}

export interface DecodedPrimitive { mesh: number; positions: Float32Array; normals: Float32Array | null; indices: Uint32Array; material: number | null }
export interface DecodedGlb { gltf: Record<string, any>; primitives: DecodedPrimitive[] }

/** Full decode (JSON + BIN) of the subset this writer emits — used to prove round-trips byte-for-value. */
/**
 * The glTF JSON of a GLB — header and JSON chunk only, no geometry read. For a caller that must refuse a file
 * (e.g. a required extension it does not implement) BEFORE decoding buffers it cannot interpret.
 */
export function readGlbJson(buf: Buffer): Record<string, any> {
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLB_MAGIC || buf.readUInt32LE(4) !== 2) throw new Error('GLB_DECODE: not a glTF 2.0 binary');
  if (buf.readUInt32LE(8) !== buf.length) throw new Error('GLB_DECODE: header length does not match buffer');
  const jsonLen = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== CHUNK_JSON) throw new Error('GLB_DECODE: first chunk is not JSON');
  if (20 + jsonLen > buf.length) throw new Error('GLB_DECODE: JSON chunk runs past the end of the file');
  let gltf: unknown;
  try { gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)); } catch { throw new Error('GLB_DECODE: JSON chunk is not valid JSON'); }
  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) throw new Error('GLB_DECODE: JSON chunk is not an object');
  return gltf as Record<string, any>;
}

/** Every decoder refusal: a GLB_DECODE reason, never a raw TypeError / RangeError. */
function refuse(reason: string): never { throw new Error(`GLB_DECODE: ${reason}`); }

export function decodeGlb(buf: Buffer): DecodedGlb {
  const gltf = readGlbJson(buf);
  const jsonLen = buf.readUInt32LE(12);
  const binHeader = 20 + jsonLen;
  let bin: Buffer = Buffer.alloc(0);
  if (binHeader + 8 <= buf.length) {
    const binLen = buf.readUInt32LE(binHeader);
    if (buf.readUInt32LE(binHeader + 4) !== CHUNK_BIN) throw new Error('GLB_DECODE: second chunk is not BIN');
    bin = buf.subarray(binHeader + 8, binHeader + 8 + binLen);
  }
  const COMPONENT_BYTES: Record<number, number> = { [BYTE]: 1, 5121: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2, [UNSIGNED_INT]: 4, [FLOAT]: 4 };
  const TYPE_COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const INDEX_COMPONENT_TYPES = new Set([5121, UNSIGNED_SHORT, UNSIGNED_INT]);
  const accessors: unknown[] = gltf.accessors === undefined ? [] : Array.isArray(gltf.accessors) ? gltf.accessors : refuse('accessors is not an array');
  const bufferViews: unknown[] = gltf.bufferViews === undefined ? [] : Array.isArray(gltf.bufferViews) ? gltf.bufferViews : refuse('bufferViews is not an array');
  /** An optional non-negative integer glTF field (byteOffset & co.): its value, the default when absent, else a refusal. */
  const offsetField = (value: unknown, what: string): number => {
    if (value === undefined) return 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) refuse(`${what} must be a non-negative integer (got ${JSON.stringify(value)})`);
    return value as number;
  };
  /** Reads an accessor honouring byteStride. Integer attributes are returned as their stored integer value,
   *  or as the spec's normalized float when `normalized` is set (signed: max(c / MAX, -1)).
   *  Every structural assumption is checked and refused with a GLB_DECODE reason BEFORE anything is allocated
   *  or read — a compressed (Draco/meshopt), sparse, truncated or hostile file (zero/negative stride, negative
   *  offset, a count larger than its bufferView can hold) must never surface as a raw TypeError / RangeError,
   *  and must never make the decoder allocate more elements than the BIN chunk could actually contain. */
  const readAcc = (accIndex: number, expectType: string): { values: number[]; componentType: number } => {
    const acc = accessors[accIndex] as Record<string, any> | undefined;
    if (!acc || typeof acc !== 'object' || Array.isArray(acc)) refuse(`accessor ${accIndex} does not exist`);
    if (acc.sparse !== undefined) refuse(`accessor ${accIndex} is sparse (not supported)`);
    if (acc.bufferView === undefined) refuse(`accessor ${accIndex} has no bufferView (sparse, zero-filled or extension-compressed data is not supported)`);
    if (!Number.isSafeInteger(acc.bufferView) || acc.bufferView < 0) refuse(`accessor ${accIndex} has an invalid bufferView index`);
    const view = bufferViews[acc.bufferView] as Record<string, any> | undefined;
    if (!view || typeof view !== 'object' || Array.isArray(view)) refuse(`accessor ${accIndex} names bufferView ${acc.bufferView}, which does not exist`);
    if (view.buffer !== undefined && view.buffer !== 0) refuse(`bufferView ${acc.bufferView} names buffer ${JSON.stringify(view.buffer)}; only the GLB BIN chunk (buffer 0) is supported`);
    const size = COMPONENT_BYTES[acc.componentType];
    if (!size) refuse(`unsupported componentType ${acc.componentType}`);
    const comps = TYPE_COMPONENTS[acc.type];
    if (!comps) refuse(`accessor ${accIndex} has unsupported type ${JSON.stringify(acc.type)}`);
    if (acc.type !== expectType) refuse(`accessor ${accIndex} is ${acc.type}, expected ${expectType}`);
    const element = size * comps;
    const viewOffset = offsetField(view.byteOffset, `bufferView ${acc.bufferView} byteOffset`);
    const viewLength = view.byteLength;
    if (typeof viewLength !== 'number' || !Number.isSafeInteger(viewLength) || viewLength < 1) refuse(`bufferView ${acc.bufferView} byteLength must be a positive integer`);
    const viewEnd = viewOffset + viewLength;
    if (viewEnd > bin.length) refuse(`bufferView ${acc.bufferView} runs past the BIN chunk`);
    const accOffset = offsetField(acc.byteOffset, `accessor ${accIndex} byteOffset`);
    const base = viewOffset + accOffset;
    if (accOffset % size !== 0 || base % size !== 0) refuse(`accessor ${accIndex} is not aligned to its ${size}-byte component`);
    let stride = element;
    if (view.byteStride !== undefined) {
      // glTF 2.0: byteStride is an integer in [4, 252], a multiple of 4, and an element must fit inside it.
      // 0 or a negative stride would make every element alias the same bytes (or walk backwards off the buffer).
      const s = view.byteStride;
      if (typeof s !== 'number' || !Number.isSafeInteger(s) || s < 4 || s > 252 || s % 4 !== 0) refuse(`bufferView ${acc.bufferView} byteStride ${JSON.stringify(s)} is invalid (integer 4..252, multiple of 4)`);
      if (s < element) refuse(`bufferView ${acc.bufferView} byteStride ${s} is smaller than accessor ${accIndex}'s ${element}-byte element`);
      stride = s;
    }
    const count = acc.count;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) refuse(`accessor ${accIndex} has an invalid count`);
    // The number of elements the view can actually hold from `base` — checked BEFORE allocating `count` elements.
    const fits = base + element > viewEnd ? 0 : Math.floor((viewEnd - base - element) / stride) + 1;
    if (count > fits) refuse(`accessor ${accIndex} reads past its bufferView / the BIN chunk (${count} elements, room for ${fits})`);
    const out = new Array<number>(count * comps);
    for (let e = 0; e < count; e += 1) for (let c = 0; c < comps; c += 1) {
      const o = base + e * stride + c * size;
      let v: number;
      switch (acc.componentType) {
        case FLOAT: v = bin.readFloatLE(o); break;
        case UNSIGNED_INT: v = bin.readUInt32LE(o); break;
        case UNSIGNED_SHORT: v = bin.readUInt16LE(o); if (acc.normalized) v /= 65535; break;
        case SHORT: v = bin.readInt16LE(o); if (acc.normalized) v = Math.max(v / 32767, -1); break;
        case 5121: v = bin.readUInt8(o); if (acc.normalized) v /= 255; break;
        default: v = bin.readInt8(o); if (acc.normalized) v = Math.max(v / 127, -1); break;
      }
      out[e * comps + c] = v;
    }
    return { values: out, componentType: acc.componentType };
  };
  const index = (value: unknown, what: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) refuse(`${what} is not an accessor index`);
    return value as number;
  };
  const meshes: unknown[] = gltf.meshes === undefined ? [] : Array.isArray(gltf.meshes) ? gltf.meshes : refuse('meshes is not an array');
  const primitives: DecodedPrimitive[] = [];
  meshes.forEach((m: any, mi: number) => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) refuse(`mesh ${mi} is not an object`);
    const prims: unknown[] = m.primitives === undefined ? [] : Array.isArray(m.primitives) ? m.primitives : refuse(`mesh ${mi} primitives is not an array`);
    prims.forEach((p: any, pi: number) => {
      if (!p || typeof p !== 'object' || !p.attributes || typeof p.attributes !== 'object') refuse(`mesh ${mi} primitive ${pi} has no attributes object`);
      if (p.attributes.POSITION === undefined) refuse(`mesh ${mi} has a primitive without a POSITION accessor`);
      const positions = Float32Array.from(readAcc(index(p.attributes.POSITION, `mesh ${mi} primitive ${pi} POSITION`), 'VEC3').values);
      const vertexCount = positions.length / 3;
      let normals: Float32Array | null = null;
      if (p.attributes.NORMAL !== undefined) {
        normals = Float32Array.from(readAcc(index(p.attributes.NORMAL, `mesh ${mi} primitive ${pi} NORMAL`), 'VEC3').values);
        if (normals.length !== positions.length) refuse(`mesh ${mi} primitive ${pi} NORMAL count differs from POSITION count`);
      }
      let indices: Uint32Array;
      if (p.indices !== undefined) {
        const read = readAcc(index(p.indices, `mesh ${mi} primitive ${pi} indices`), 'SCALAR');
        if (!INDEX_COMPONENT_TYPES.has(read.componentType)) refuse(`mesh ${mi} primitive ${pi} indices use componentType ${read.componentType} (must be an unsigned integer type)`);
        indices = Uint32Array.from(read.values);
        for (let i = 0; i < indices.length; i += 1) if (indices[i] >= vertexCount) refuse(`mesh ${mi} primitive ${pi} index ${indices[i]} is past its ${vertexCount} vertices`);
      } else indices = sequentialIndices(vertexCount);
      primitives.push({ mesh: mi, positions, normals, indices, material: typeof p.material === 'number' ? p.material : null });
    });
  });
  return { gltf, primitives };
}

export interface QuantizedMeshDecode { mesh: number; positions: Float64Array; normals: Float64Array | null; indices: Uint32Array; dequantization: MeshDequantization | null }

/**
 * Decode a GLB and DEQUANTISE KHR_mesh_quantization meshes back to float mesh-local positions using the
 * dequant node this writer emits (the node that references the mesh: translation = offset, uniform scale).
 * Refuses integer POSITION without the extension in extensionsRequired, and a quantized mesh with no
 * dequant node — the integers alone are not a mesh. Float meshes pass through (dequantization: null).
 */
export function decodeQuantizedGlb(buf: Buffer): { quantized: boolean; meshes: QuantizedMeshDecode[] } {
  const { gltf, primitives } = decodeGlb(buf);
  if (gltf.extensionsRequired !== undefined && !Array.isArray(gltf.extensionsRequired)) refuse('extensionsRequired is not an array');
  const required: string[] = (gltf.extensionsRequired ?? []).map(String);
  if (gltf.nodes !== undefined && !Array.isArray(gltf.nodes)) refuse('nodes is not an array');
  const posAccessor = (mesh: number) => gltf.accessors[gltf.meshes[mesh].primitives[0].attributes.POSITION];
  const quantized = primitives.some((p) => posAccessor(p.mesh).componentType !== FLOAT);
  if (quantized && !required.includes(KHR_MESH_QUANTIZATION)) throw new Error('GLB_DECODE: integer POSITION without KHR_mesh_quantization in extensionsRequired');
  const meshes = primitives.map((p): QuantizedMeshDecode => {
    const posAcc = posAccessor(p.mesh);
    if (posAcc.componentType === FLOAT) return { mesh: p.mesh, positions: Float64Array.from(p.positions), normals: p.normals ? Float64Array.from(p.normals) : null, indices: p.indices, dequantization: null };
    const node = (gltf.nodes ?? []).find((n: any) => n && n.mesh === p.mesh && String(n.name ?? '').endsWith('#dequant'));
    if (!node) throw new Error(`GLB_DECODE: quantized mesh ${p.mesh} has no dequantisation node`);
    const vec3 = (v: unknown, dflt: Vec3, what: string): Vec3 => {
      if (v === undefined) return dflt;
      if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) refuse(`quantized mesh ${p.mesh} dequantisation ${what} is not three finite numbers`);
      return v as Vec3;
    };
    const offset = vec3(node.translation, [0, 0, 0], 'translation');
    const s = vec3(node.scale, [1, 1, 1], 'scale');
    if (s[0] !== s[1] || s[1] !== s[2]) throw new Error('GLB_DECODE: non-uniform dequantisation scale');
    if (!Array.isArray(posAcc.max) || !posAcc.max.length || !posAcc.max.every((x: unknown) => typeof x === 'number' && Number.isFinite(x))) refuse(`quantized mesh ${p.mesh} POSITION has no numeric max (required by glTF)`);
    const positions = new Float64Array(p.positions.length);
    for (let i = 0; i < positions.length; i += 1) positions[i] = offset[i % 3] + s[0] * p.positions[i];
    let normals: Float64Array | null = null;
    if (p.normals) {
      normals = new Float64Array(p.normals.length);
      for (let i = 0; i < normals.length; i += 3) {
        const l = Math.hypot(p.normals[i], p.normals[i + 1], p.normals[i + 2]) || 1;
        for (let k = 0; k < 3; k += 1) normals[i + k] = p.normals[i + k] / l;
      }
    }
    return { mesh: p.mesh, positions, normals, indices: p.indices, dequantization: { offset, scale: s[0], levels: Math.max(...(posAcc.max as number[])) } };
  });
  return { quantized, meshes };
}

// ── meshopt-lite ─────────────────────────────────────────────────────────────────────────────────────

export interface MeshoptLiteOptions {
  /** Position grid resolution in bits per axis over the mesh bbox (default 16). */
  positionBits?: number;
  /** Normal quantization bits per component (default 10). */
  normalBits?: number;
}

export interface MeshoptLiteReport {
  method: 'meshopt-lite (quantize + exact vertex dedupe + degenerate removal; float32 storage, no EXT_meshopt_compression)';
  verticesBefore: number;
  verticesAfter: number;
  trianglesBefore: number;
  trianglesAfter: number;
  /** Estimated raw attribute+index bytes (f32 pos+normal, u16/u32 indices) before/after. */
  bytesBefore: number;
  bytesAfter: number;
  /** bytesAfter / bytesBefore (lower is better). */
  ratio: number;
  /** Largest per-axis distance a vertex moved when snapped to the grid. */
  maxPositionError: number;
}

function meshBytes(vertices: number, indexCount: number): number {
  return vertices * 24 + indexCount * (vertices <= 65535 ? 2 : 4);
}

export function meshoptLite(mesh: MeshData, opts: MeshoptLiteOptions = {}): { mesh: MeshData; report: MeshoptLiteReport } {
  const reason = validateMesh(mesh);
  if (reason) throw new Error(`GLB_INVALID_MESH: ${reason}`);
  const pBits = Math.max(4, Math.min(24, opts.positionBits ?? 16));
  const nBits = Math.max(4, Math.min(16, opts.normalBits ?? 10));
  const pos = Float32Array.from(mesh.positions);
  const vc = pos.length / 3;
  const idx = mesh.indices ? Uint32Array.from(mesh.indices) : sequentialIndices(vc);
  const nrm = mesh.normals ? Float32Array.from(mesh.normals) : computeNormals(pos, idx);
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k += 1) { min[k] = Math.min(min[k], pos[i + k]); max[k] = Math.max(max[k], pos[i + k]); }
  // An EVEN number of grid intervals puts the bbox centre exactly on a grid point, so values that are
  // equal up to float noise around a symmetric mesh's centre plane (e.g. sin(2π) ≈ -2e-16 vs 0) do not
  // straddle a rounding tie and fail to weld.
  const levels = (1 << pBits) - 2;
  const step = [0, 1, 2].map((k) => (max[k] - min[k]) / levels || 1);
  const nLevels = (1 << (nBits - 1)) - 1;

  const remap = new Uint32Array(vc);
  const keyToNew = new Map<string, number>();
  const outPos: number[] = []; const outNrm: number[] = [];
  let maxErr = 0;
  for (let v = 0; v < vc; v += 1) {
    const q = [0, 1, 2].map((k) => Math.round((pos[v * 3 + k] - min[k]) / step[k]));
    const qn = [0, 1, 2].map((k) => Math.round(nrm[v * 3 + k] * nLevels));
    const key = `${q.join(',')}|${qn.join(',')}`;
    let target = keyToNew.get(key);
    if (target === undefined) {
      target = outPos.length / 3;
      keyToNew.set(key, target);
      for (let k = 0; k < 3; k += 1) {
        const snapped = min[k] + q[k] * step[k];
        maxErr = Math.max(maxErr, Math.abs(snapped - pos[v * 3 + k]));
        outPos.push(snapped);
      }
      const l = Math.hypot(qn[0], qn[1], qn[2]) || 1;
      outNrm.push(qn[0] / l, qn[1] / l, qn[2] / l);
    } else {
      for (let k = 0; k < 3; k += 1) maxErr = Math.max(maxErr, Math.abs(outPos[target * 3 + k] - pos[v * 3 + k]));
    }
    remap[v] = target;
  }
  const outIdx: number[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = remap[idx[t]]; const b = remap[idx[t + 1]]; const c = remap[idx[t + 2]];
    if (a === b || b === c || a === c) continue; // degenerate after welding
    outIdx.push(a, b, c);
  }
  if (!outIdx.length) throw new Error('GLB_INVALID_MESH: meshopt-lite collapsed every triangle (positionBits too low)');
  const verticesAfter = outPos.length / 3;
  const bytesBefore = meshBytes(vc, idx.length);
  const bytesAfter = meshBytes(verticesAfter, outIdx.length);
  return {
    mesh: { ...mesh, positions: Float32Array.from(outPos), normals: Float32Array.from(outNrm), indices: Uint32Array.from(outIdx) },
    report: {
      method: 'meshopt-lite (quantize + exact vertex dedupe + degenerate removal; float32 storage, no EXT_meshopt_compression)',
      verticesBefore: vc, verticesAfter, trianglesBefore: idx.length / 3, trianglesAfter: outIdx.length / 3,
      bytesBefore, bytesAfter, ratio: Math.round((bytesAfter / bytesBefore) * 10000) / 10000, maxPositionError: maxErr,
    },
  };
}

// ── procedural primitives ────────────────────────────────────────────────────────────────────────────

export function boxMesh(size: Vec3 = [1, 1, 1], material?: GlbMaterial): MeshData {
  const [hx, hy, hz] = size.map((s) => s / 2);
  const faces: Array<{ n: Vec3; corners: Vec3[] }> = [
    { n: [1, 0, 0], corners: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], corners: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], corners: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
  ];
  const positions: number[] = []; const normals: number[] = []; const indices: number[] = [];
  faces.forEach((f, i) => {
    for (const c of f.corners) { positions.push(...c); normals.push(...f.n); }
    const b = i * 4;
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return { name: 'box', positions, normals, indices, material };
}

/** UV sphere. Seam and pole vertices are duplicated on purpose (as UV-sphere generators do), so
 *  meshopt-lite has real work to demonstrate. */
export function sphereMesh(radius = 0.5, segments = 24, rings = 16, material?: GlbMaterial): MeshData {
  const positions: number[] = []; const normals: number[] = []; const indices: number[] = [];
  for (let r = 0; r <= rings; r += 1) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s <= segments; s += 1) {
      const theta = (s / segments) * Math.PI * 2;
      const nx = Math.sin(phi) * Math.cos(theta); const ny = Math.cos(phi); const nz = Math.sin(phi) * Math.sin(theta);
      positions.push(nx * radius, ny * radius, nz * radius); normals.push(nx, ny, nz);
    }
  }
  const row = segments + 1;
  for (let r = 0; r < rings; r += 1) for (let s = 0; s < segments; s += 1) {
    const a = r * row + s; const b = a + row;
    indices.push(a, a + 1, b, a + 1, b + 1, b);
  }
  return { name: 'sphere', positions, normals, indices, material };
}

export function cylinderMesh(radius = 0.5, height = 1, segments = 24, material?: GlbMaterial): MeshData {
  const positions: number[] = []; const normals: number[] = []; const indices: number[] = [];
  const h = height / 2;
  for (let s = 0; s <= segments; s += 1) {
    const t = (s / segments) * Math.PI * 2; const x = Math.cos(t); const z = Math.sin(t);
    positions.push(x * radius, -h, z * radius, x * radius, h, z * radius); normals.push(x, 0, z, x, 0, z);
  }
  for (let s = 0; s < segments; s += 1) { const a = s * 2; indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  for (const [y, ny] of [[h, 1], [-h, -1]] as const) {
    const centre = positions.length / 3;
    positions.push(0, y, 0); normals.push(0, ny, 0);
    const ringStart = positions.length / 3;
    for (let s = 0; s <= segments; s += 1) {
      const t = (s / segments) * Math.PI * 2;
      positions.push(Math.cos(t) * radius, y, Math.sin(t) * radius); normals.push(0, ny, 0);
    }
    for (let s = 0; s < segments; s += 1) {
      if (ny > 0) indices.push(centre, ringStart + s + 1, ringStart + s);
      else indices.push(centre, ringStart + s, ringStart + s + 1);
    }
  }
  return { name: 'cylinder', positions, normals, indices, material };
}

function signedArea(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) { const [x1, y1] = pts[i]; const [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
  return a / 2;
}

/** Ear-clipping triangulation of a simple polygon (CCW). Returns index triples into `pts`. */
export function triangulatePolygon(pts: Array<[number, number]>): number[] {
  const n = pts.length;
  if (n < 3) throw new Error('GLB_INVALID_MESH: outline needs at least 3 points');
  const order = [...Array(n).keys()];
  if (signedArea(pts) < 0) order.reverse();
  const out: number[] = [];
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const inTri = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]) =>
    cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  let guard = 0;
  while (order.length > 3 && guard < n * n) {
    guard += 1;
    let clipped = false;
    for (let i = 0; i < order.length; i += 1) {
      const ia = order[(i + order.length - 1) % order.length]; const ib = order[i]; const ic = order[(i + 1) % order.length];
      if (cross(pts[ia], pts[ib], pts[ic]) <= 0) continue; // reflex
      const blocked = order.some((j) => j !== ia && j !== ib && j !== ic && inTri(pts[j], pts[ia], pts[ib], pts[ic]));
      if (blocked) continue;
      out.push(ia, ib, ic);
      order.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error('GLB_INVALID_MESH: outline is not a simple polygon (ear clipping failed)');
  }
  out.push(order[0], order[1], order[2]);
  return out;
}

/** Extrude a 2D outline (x,z plane) upward along +Y by `depth`. Flat-shaded walls, triangulated caps. */
export function extrudeOutline(outline: Array<[number, number]>, depth = 1, material?: GlbMaterial): MeshData {
  const pts = signedArea(outline) < 0 ? [...outline].reverse() : outline;
  if (Math.abs(signedArea(pts)) < 1e-12) throw new Error('GLB_INVALID_MESH: outline has zero area');
  const tris = triangulatePolygon(pts);
  const positions: number[] = []; const normals: number[] = []; const indices: number[] = [];
  // caps (outline in x/z; CCW in (x,z) means the +Y face must wind (a,c,b) to face up with right-handed coords)
  for (const [y, ny] of [[depth, 1], [0, -1]] as const) {
    const base = positions.length / 3;
    for (const [x, z] of pts) { positions.push(x, y, z); normals.push(0, ny, 0); }
    for (let t = 0; t < tris.length; t += 3) {
      if (ny > 0) indices.push(base + tris[t], base + tris[t + 2], base + tris[t + 1]);
      else indices.push(base + tris[t], base + tris[t + 1], base + tris[t + 2]);
    }
  }
  // walls
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, z1] = pts[i]; const [x2, z2] = pts[(i + 1) % pts.length];
    const ex = x2 - x1; const ez = z2 - z1; const l = Math.hypot(ex, ez) || 1;
    const n: Vec3 = [ez / l, 0, -ex / l];
    const b = positions.length / 3;
    positions.push(x1, 0, z1, x2, 0, z2, x2, depth, z2, x1, depth, z1);
    for (let k = 0; k < 4; k += 1) normals.push(...n);
    indices.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  return { name: 'extrusion', positions, normals, indices, material };
}
