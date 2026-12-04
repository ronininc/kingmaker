// GLB MESH STATS — extract the geometry facts the asset-QA gate needs (triangle count, vertex count,
// bounding box, normals/UVs presence, material count, up-axis, animation clips) from a binary glTF (.glb),
// so the canonical media conductor can structurally QA the mesh a Blender⇄Godot round-trip produces —
// not just the video. Closes the "mesh QA deferred" honesty gap in render-asset-qa's conductor wiring.
//
// METADATA-ONLY parse (no BIN decode): a valid glTF is Y-up by specification, POSITION accessors are
// spec-required to carry min/max, and index/vertex counts live in the accessor headers — so every stat we
// need comes straight from the JSON chunk. That keeps this pure, fast, and 8GB-friendly, and never touches
// the (potentially large) binary buffer. If a non-conformant exporter omits POSITION min/max the bbox is
// reported unknown (zeroed) with an honest note rather than fabricated — the gate then flags it, never a
// silent pass. GLB container format: 12-byte header (magic 'glTF', version, length) + JSON chunk (+ BIN).

import { readFileSync } from 'node:fs';
import type { MeshAsset } from './render-asset-qa.js';

const GLB_MAGIC = 0x46546c67; // 'glTF' little-endian
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'

export type GlbStats =
  | { ok: true; asset: MeshAsset; note: string }
  | { ok: false; error: string };

/** Parse GLB bytes to mesh stats. Non-throwing: a malformed/unsupported buffer returns ok:false + reason. */
export function parseGlbBuffer(buf: Buffer): GlbStats {
  if (buf.length < 12) return { ok: false, error: 'buffer too small for a GLB header' };
  if (buf.readUInt32LE(0) !== GLB_MAGIC) return { ok: false, error: 'not a GLB (bad magic)' };
  const version = buf.readUInt32LE(4);
  if (version !== GLB_VERSION) return { ok: false, error: `unsupported GLB version ${version}` };
  if (buf.length < 20) return { ok: false, error: 'truncated before the first chunk' };
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== CHUNK_JSON) return { ok: false, error: 'first GLB chunk is not JSON' };
  const jsonStart = 20;
  const jsonEnd = jsonStart + chunkLen;
  if (jsonEnd > buf.length) return { ok: false, error: 'JSON chunk length exceeds the buffer' };
  let gltf: Record<string, unknown>;
  try {
    gltf = JSON.parse(buf.toString('utf8', jsonStart, jsonEnd)) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, error: `glTF JSON parse failed: ${(e as Error).message}` };
  }
  return statsFromGltf(gltf);
}

type Accessor = { count?: number; min?: number[]; max?: number[] };
type Primitive = { attributes?: Record<string, number>; indices?: number; material?: number; mode?: number };
type Mesh = { primitives?: Primitive[] };
type Animation = { name?: string; samplers?: Array<{ input?: number }> };

function statsFromGltf(gltf: Record<string, unknown>): GlbStats {
  const accessors = (Array.isArray(gltf.accessors) ? gltf.accessors : []) as Accessor[];
  const meshes = (Array.isArray(gltf.meshes) ? gltf.meshes : []) as Mesh[];
  const accCount = (i: number | undefined): number =>
    typeof i === 'number' && accessors[i] && typeof accessors[i].count === 'number' ? (accessors[i].count as number) : 0;

  let triangles = 0;
  let vertices = 0;
  let hasNormals = false;
  let hasUVs = false;
  let min: [number, number, number] | null = null;
  let max: [number, number, number] | null = null;
  let sawBounds = false;

  for (const mesh of meshes) {
    for (const p of mesh.primitives ?? []) {
      const attrs = p.attributes ?? {};
      const posIdx = attrs.POSITION;
      const vCount = accCount(posIdx);
      vertices += vCount;
      if ('NORMAL' in attrs) hasNormals = true;
      if ('TEXCOORD_0' in attrs) hasUVs = true;
      const mode = typeof p.mode === 'number' ? p.mode : 4; // 4 = TRIANGLES (default)
      const idxCount = p.indices != null ? accCount(p.indices) : vCount;
      if (mode === 4) triangles += Math.floor(idxCount / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, idxCount - 2); // TRIANGLE_STRIP / FAN
      // modes 0..3 (points/lines) contribute no triangles.
      const acc = typeof posIdx === 'number' ? accessors[posIdx] : undefined;
      if (acc && Array.isArray(acc.min) && Array.isArray(acc.max) && acc.min.length >= 3 && acc.max.length >= 3) {
        sawBounds = true;
        min = min ? [Math.min(min[0], acc.min[0]), Math.min(min[1], acc.min[1]), Math.min(min[2], acc.min[2])] : [acc.min[0], acc.min[1], acc.min[2]];
        max = max ? [Math.max(max[0], acc.max[0]), Math.max(max[1], acc.max[1]), Math.max(max[2], acc.max[2])] : [acc.max[0], acc.max[1], acc.max[2]];
      }
    }
  }

  const materials = Array.isArray(gltf.materials) ? gltf.materials.length : 0;
  const animations = (Array.isArray(gltf.animations) ? gltf.animations : []) as Animation[];
  const animationClips = animations.map((a, i) => ({
    name: typeof a.name === 'string' ? a.name : `anim-${i}`,
    frames: (a.samplers ?? []).reduce((m, s) => Math.max(m, accCount(s.input)), 0),
  }));

  const bbox = min && max ? { min, max } : { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] };
  const asset: MeshAsset = {
    kind: 'mesh',
    triangles,
    vertices,
    bbox,
    hasNormals,
    hasUVs,
    materials,
    upAxis: 'y', // glTF is Y-up by specification
    ...(animationClips.length ? { animationClips } : {}),
  };
  const note = sawBounds
    ? `parsed ${meshes.length} mesh(es): ${triangles} tris / ${vertices} verts, ${materials} material(s), y-up (glTF)`
    : `parsed ${meshes.length} mesh(es) but no POSITION bounds — bbox unknown (zeroed, will flag)`;
  return { ok: true, asset, note };
}

/** Read a .glb from disk and return its mesh stats. Non-throwing — a missing/unreadable file returns ok:false. */
export function readGlbMeshStats(path: string): GlbStats {
  let buf: Buffer;
  try {
    buf = readFileSync(path);
  } catch (e) {
    return { ok: false, error: `cannot read glb: ${(e as Error).message}` };
  }
  return parseGlbBuffer(buf);
}
