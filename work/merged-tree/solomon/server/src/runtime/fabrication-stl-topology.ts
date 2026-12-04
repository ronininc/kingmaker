// Pure-TypeScript STL topology checker — a model-free, Blender-free lane for
// inspecting an imported mesh. Parses ASCII or binary STL, builds edge adjacency,
// and reports triangle/vertex/edge counts, boundary + non-manifold edges (so
// watertightness = printability precondition), signed volume, and bounds. This is
// mesh INSPECTION only; render/transform/manufacturing qualification still require
// the Blender lane. Deterministic and offline.

import { readFileSync, existsSync, statSync } from 'node:fs';

export interface StlTopology {
  triangles: number;
  vertices: number;
  edges: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  manifold: boolean;
  volumeCubicUnits: number | null;
  bounds: { minimum: number[]; maximum: number[]; dimensions: number[] };
}

type Vec3 = [number, number, number];
type Tri = [Vec3, Vec3, Vec3];

function parseAsciiStl(text: string): Tri[] {
  const coords: Vec3[] = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) coords.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  const tris: Tri[] = [];
  for (let i = 0; i + 2 < coords.length; i += 3) tris.push([coords[i], coords[i + 1], coords[i + 2]]);
  return tris;
}

function parseBinaryStl(buffer: Buffer, count: number): Tri[] {
  const tris: Tri[] = [];
  let o = 84;
  for (let i = 0; i < count; i += 1) {
    o += 12; // skip the per-facet normal
    const v: Vec3[] = [];
    for (let k = 0; k < 3; k += 1) { v.push([buffer.readFloatLE(o), buffer.readFloatLE(o + 4), buffer.readFloatLE(o + 8)]); o += 12; }
    o += 2; // attribute byte count
    tris.push([v[0], v[1], v[2]]);
  }
  return tris;
}

/** Parse STL bytes to triangles. Binary is detected by the exact size law
 *  (84 + 50*count), which is unambiguous even when a binary header starts "solid". */
export function parseStlTriangles(buffer: Buffer): Tri[] {
  if (buffer.length >= 84) {
    const count = buffer.readUInt32LE(80);
    if (count > 0 && buffer.length === 84 + count * 50) return parseBinaryStl(buffer, count);
  }
  return parseAsciiStl(buffer.toString('utf8'));
}

/** Compute deterministic mesh topology from STL bytes. */
export function analyzeStlTopology(buffer: Buffer): StlTopology {
  const tris = parseStlTriangles(buffer);
  const vertexId = new Map<string, number>();
  const vid = (p: Vec3): number => {
    const key = `${p[0].toFixed(5)},${p[1].toFixed(5)},${p[2].toFixed(5)}`;
    let id = vertexId.get(key);
    if (id === undefined) { id = vertexId.size; vertexId.set(key, id); }
    return id;
  };
  const edgeUse = new Map<string, number>();
  const ek = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let volume6 = 0;
  for (const [p0, p1, p2] of tris) {
    for (const p of [p0, p1, p2]) for (let a = 0; a < 3; a += 1) { if (p[a] < min[a]) min[a] = p[a]; if (p[a] > max[a]) max[a] = p[a]; }
    const a = vid(p0), b = vid(p1), c = vid(p2);
    for (const [x, y] of [[a, b], [b, c], [c, a]] as Array<[number, number]>) edgeUse.set(ek(x, y), (edgeUse.get(ek(x, y)) ?? 0) + 1);
    // Signed tetra volume via the divergence theorem: (1/6) Σ v0·(v1×v2).
    volume6 += p0[0] * (p1[1] * p2[2] - p1[2] * p2[1])
      - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0])
      + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0]);
  }
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const use of edgeUse.values()) { if (use === 1) boundaryEdges += 1; else if (use > 2) nonManifoldEdges += 1; }
  const dims: Vec3 = tris.length ? [max[0] - min[0], max[1] - min[1], max[2] - min[2]] : [0, 0, 0];
  return {
    triangles: tris.length,
    vertices: vertexId.size,
    edges: edgeUse.size,
    boundaryEdges,
    nonManifoldEdges,
    manifold: tris.length > 0 && boundaryEdges === 0 && nonManifoldEdges === 0,
    volumeCubicUnits: tris.length ? Math.abs(volume6) / 6 : null,
    bounds: {
      minimum: tris.length ? min : [0, 0, 0],
      maximum: tris.length ? max : [0, 0, 0],
      dimensions: dims,
    },
  };
}

/** Inspect an STL file locally with no Blender — Fabrication's model-free fallback. */
export function qualifyStlTopologyLocally(sourcePath: string):
  | { ok: true; state: 'TOPOLOGY_ONLY'; topology: StlTopology; disclosure: string }
  | { ok: false; state: 'INVALID_SOURCE'; reason: string } {
  if (!sourcePath.toLowerCase().endsWith('.stl') || !existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    return { ok: false, state: 'INVALID_SOURCE', reason: 'SOURCE_MUST_BE_EXISTING_STL' };
  }
  if (statSync(sourcePath).size > 128 * 1024 * 1024) {
    return { ok: false, state: 'INVALID_SOURCE', reason: 'SOURCE_STL_TOO_LARGE' };
  }
  return {
    ok: true,
    state: 'TOPOLOGY_ONLY',
    topology: analyzeStlTopology(readFileSync(sourcePath)),
    disclosure: 'Deterministic local mesh topology only (no Blender). Render, transform, slicing, material, tolerance, and manufacturing qualification are NOT performed here.',
  };
}
