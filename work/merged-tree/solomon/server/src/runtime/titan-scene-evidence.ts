// TITAN SCENE EVIDENCE — the data path that puts a Titan scene on the Evidence Square as an INTERACTIVE
// Babylon pane, with no new route.
//
// A Titan result already reaches the console through the engine-pane feed (engine-pane-reporter →
// evidence-feed → the wall the Evidence Square polls). This module packages a composed scene so it can ride
// that SAME feed as one frame detail (`detail.titanScene`):
//
//   objects  — toBabylonObjects() of the composed stage (hierarchy, TRS, materials, variants, keyframes)
//   meshes   — geometry for every meshRef, KHR_mesh_quantization-encoded (u16 grid positions + i8 normals,
//              base64) so a few thousand vertices cost tens of KB, bounded by a vertex and byte budget.
//              A mesh past the budget is sent as its BOUNDS and labelled a proxy — the pane draws it as a
//              wireframe box and says so; it never pretends the proxy is the geometry.
//   tenantId — the tenant the scene was produced for. The wall is one per process, so this is enforced on the
//              SERVER: the pane Titan opens is tenant-owned and the read routes (/api/elicitation/wall, /pane,
//              /api/twin/board[/delta]) send it — and any payload declaring another tenant — only to that
//              tenant (evidence-feed wallForViewer). The client's own tenant check is a second line, not the gate.
//
// sceneEvidenceFromGlb() lifts any produced glTF binary (e.g. Titan's Blender 3d_model export) into a scene
// document + mesh library first, so every GLB Titan produces can be inspected in the pane, not only scenes
// authored in the spine.

import { decodeGlb, quantizeAttributes, readGlbJson, type GlbMaterial, type MeshData, type Quat, type Vec3 } from './glb-writer.js';
import type { EngineReporter } from './engine-pane-reporter.js';
import {
  TITAN_SCENE_SCHEMA, flattenScene, hashSceneDoc, meshBounds, registerMesh, toBabylonObjects,
  type BabylonObjectDescriptor, type MeshLibrary, type PrimOpinion, type SceneDoc, type SceneRegistry,
} from './titan-scene-spine.js';

export const TITAN_SCENE_EVIDENCE_SCHEMA = 'solomon-titan-scene-evidence-v1' as const;
export const DEFAULT_SCENE_EVIDENCE_MAX_VERTICES = 24_000;
export const DEFAULT_SCENE_EVIDENCE_MAX_BYTES = 480 * 1024;

export interface InlineMeshPayload {
  kind: 'inline';
  encoding: 'khr-mesh-quantization-v1';
  vertexCount: number;
  indexCount: number;
  /** base64 of u16 little-endian xyz per vertex (no padding). mesh_pos = offset + scale * q. */
  positions: string;
  dequant: { offset: Vec3; scale: number };
  /** base64 of i8 xyz per vertex (normalized: value / 127), or null. */
  normals: string | null;
  /** base64 of u16 or u32 little-endian triangle indices. */
  indices: string;
  indexType: 'u16' | 'u32';
  bounds: { min: Vec3; max: Vec3 };
}

export interface ProxyMeshPayload {
  kind: 'bounds';
  vertexCount: number;
  bounds: { min: Vec3; max: Vec3 };
  reason: string;
}

export interface TitanSceneEvidence {
  schema: typeof TITAN_SCENE_EVIDENCE_SCHEMA;
  tenantId: string;
  scene: { name: string; sha256: string };
  handedness: 'right';
  timeRange: { start: number; end: number } | null;
  objects: BabylonObjectDescriptor[];
  meshes: Record<string, InlineMeshPayload | ProxyMeshPayload>;
  stats: { prims: number; meshes: number; inlineMeshes: number; proxyMeshes: number; inlineVertices: number; encodedBytes: number };
  /** The produced file itself, when one exists and is servable. */
  glbUrl?: string;
  note: string;
}

export interface SceneEvidenceOptions {
  tenantId: string;
  scenes?: SceneRegistry;
  maxVertices?: number;
  maxEncodedBytes?: number;
  glbUrl?: string;
}

const b64 = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64');

function toLittleEndianBytes(values: Uint16Array | Uint32Array): Buffer {
  const out = Buffer.alloc(values.length * values.BYTES_PER_ELEMENT);
  if (values instanceof Uint16Array) values.forEach((v, i) => out.writeUInt16LE(v, i * 2));
  else values.forEach((v, i) => out.writeUInt32LE(v, i * 4));
  return out;
}

function encodeMesh(mesh: MeshData): InlineMeshPayload {
  const vc = mesh.positions.length / 3;
  const q = quantizeAttributes(mesh.positions, mesh.normals ?? null);
  const posBytes = toLittleEndianBytes(q.positions);
  const indices = mesh.indices ? Array.from(mesh.indices) : Array.from({ length: vc }, (_, i) => i);
  const small = vc <= 65535;
  const idx = small ? Uint16Array.from(indices) : Uint32Array.from(indices);
  return {
    kind: 'inline', encoding: 'khr-mesh-quantization-v1', vertexCount: vc, indexCount: indices.length,
    positions: posBytes.toString('base64'), dequant: { offset: q.offset, scale: q.scale },
    normals: q.normals ? b64(q.normals) : null,
    indices: toLittleEndianBytes(idx).toString('base64'), indexType: small ? 'u16' : 'u32',
    bounds: { min: q.min, max: q.max },
  };
}

/**
 * Package a composed scene for the Evidence Square pane. Refuses (throws) an unresolved meshRef exactly like
 * toGlb — a scene is never shown with invented geometry. Meshes are inlined in first-use order until the
 * vertex or byte budget is spent; the rest ride as labelled bounds proxies.
 */
export function buildTitanSceneEvidence(doc: SceneDoc, library: MeshLibrary, opts: SceneEvidenceOptions): TitanSceneEvidence {
  if (!opts.tenantId || !String(opts.tenantId).trim()) throw new Error('SCENE_EVIDENCE_TENANT_REQUIRED');
  const flat = flattenScene(doc, { scenes: opts.scenes });
  const unresolved = flat.filter((p) => p.meshRef && !library.has(p.meshRef)).map((p) => p.path);
  if (unresolved.length) throw new Error(`SCENE_MESH_REF_UNRESOLVED:${unresolved.join(',')}`);
  const babylon = toBabylonObjects(doc, { scenes: opts.scenes });
  const maxVertices = opts.maxVertices ?? DEFAULT_SCENE_EVIDENCE_MAX_VERTICES;
  const maxBytes = opts.maxEncodedBytes ?? DEFAULT_SCENE_EVIDENCE_MAX_BYTES;
  const meshes: TitanSceneEvidence['meshes'] = {};
  let inlineVertices = 0; let encodedBytes = 0; let inlineMeshes = 0; let proxyMeshes = 0;
  for (const p of flat) {
    if (!p.meshRef || meshes[p.meshRef]) continue;
    const mesh = library.get(p.meshRef)!;
    const vc = mesh.positions.length / 3;
    const bounds = meshBounds(mesh);
    if (inlineVertices + vc <= maxVertices) {
      const encoded = encodeMesh(mesh);
      const size = encoded.positions.length + (encoded.normals?.length ?? 0) + encoded.indices.length;
      if (encodedBytes + size <= maxBytes) {
        meshes[p.meshRef] = encoded; inlineVertices += vc; encodedBytes += size; inlineMeshes += 1;
        continue;
      }
    }
    meshes[p.meshRef] = { kind: 'bounds', vertexCount: vc, bounds, reason: `over the pane budget (${maxVertices} vertices / ${Math.round(maxBytes / 1024)}KB) — shown as its bounding box` };
    proxyMeshes += 1;
  }
  return {
    schema: TITAN_SCENE_EVIDENCE_SCHEMA,
    tenantId: String(opts.tenantId),
    scene: { name: doc.name, sha256: hashSceneDoc(doc) },
    handedness: 'right',
    timeRange: babylon.timeRange,
    objects: babylon.objects,
    meshes,
    stats: { prims: flat.length, meshes: inlineMeshes + proxyMeshes, inlineMeshes, proxyMeshes, inlineVertices, encodedBytes },
    ...(opts.glbUrl ? { glbUrl: opts.glbUrl } : {}),
    note: `${babylon.note} Geometry is KHR_mesh_quantization-encoded; ${proxyMeshes ? `${proxyMeshes} mesh(es) over budget are bounding-box proxies.` : 'every mesh is inline.'}`,
  };
}

// ── GLB → scene document ─────────────────────────────────────────────────────────────────────────────

function matrixToTrs(m: number[]): { translation: Vec3; rotation: Quat; scale: Vec3 } {
  // glTF matrices are COLUMN-major.
  const col = (c: number): Vec3 => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
  const cols = [col(0), col(1), col(2)];
  const scale = cols.map((c) => Math.hypot(c[0], c[1], c[2]) || 1) as Vec3;
  const r = cols.map((c, i) => c.map((v) => v / scale[i])) as [Vec3, Vec3, Vec3];
  if (r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1]) - r[1][0] * (r[0][1] * r[2][2] - r[0][2] * r[2][1]) + r[2][0] * (r[0][1] * r[1][2] - r[0][2] * r[1][1]) < 0) { scale[0] = -scale[0]; r[0] = r[0].map((v) => -v) as Vec3; }
  // rotation matrix R[row][col] = r[col][row]
  const R = (row: number, c: number) => r[c][row];
  const tr = R(0, 0) + R(1, 1) + R(2, 2);
  let q: Quat;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(R(2, 1) - R(1, 2)) / s, (R(0, 2) - R(2, 0)) / s, (R(1, 0) - R(0, 1)) / s, 0.25 * s]; }
  else if (R(0, 0) > R(1, 1) && R(0, 0) > R(2, 2)) { const s = Math.sqrt(1 + R(0, 0) - R(1, 1) - R(2, 2)) * 2; q = [0.25 * s, (R(0, 1) + R(1, 0)) / s, (R(0, 2) + R(2, 0)) / s, (R(2, 1) - R(1, 2)) / s]; }
  else if (R(1, 1) > R(2, 2)) { const s = Math.sqrt(1 + R(1, 1) - R(0, 0) - R(2, 2)) * 2; q = [(R(0, 1) + R(1, 0)) / s, 0.25 * s, (R(1, 2) + R(2, 1)) / s, (R(0, 2) - R(2, 0)) / s]; }
  else { const s = Math.sqrt(1 + R(2, 2) - R(0, 0) - R(1, 1)) * 2; q = [(R(0, 2) + R(2, 0)) / s, (R(1, 2) + R(2, 1)) / s, 0.25 * s, (R(1, 0) - R(0, 1)) / s]; }
  const l = Math.hypot(...q) || 1;
  return { translation: [m[12], m[13], m[14]], rotation: q.map((v) => v / l) as Quat, scale };
}

function primName(raw: unknown, fallback: string): string {
  let n = String(raw ?? '').replace(/[^A-Za-z0-9_]/g, '_');
  if (!n) n = fallback;
  if (!/^[A-Za-z_]/.test(n)) n = `_${n}`;
  return n.slice(0, 64);
}

/**
 * Lift a glTF 2.0 binary into a single-layer SceneDoc (defaultPrim /Root) + mesh library. Node TRS (or a
 * matrix, decomposed) become xform opinions, each triangle primitive a meshRef (content sha), its PBR base
 * colour the material. Non-triangle primitives are skipped and listed; required extensions this decoder does
 * not implement are refused rather than misread.
 */
export function sceneDocFromGlb(glb: Buffer, name: string): { doc: SceneDoc; library: MeshLibrary; skipped: string[] } {
  // Refuse a required extension this decoder does not implement from the JSON alone, BEFORE any buffer is read:
  // a Draco/meshopt primitive's accessors have no bufferView, and decoding them blindly is a crash, not a refusal.
  const header = readGlbJson(glb);
  const required: unknown[] = Array.isArray(header.extensionsRequired) ? header.extensionsRequired : [];
  const unsupported = required.map(String).filter((e) => e !== 'KHR_mesh_quantization');
  if (unsupported.length) throw new Error(`SCENE_GLB_EXTENSION_UNSUPPORTED:${unsupported.join(',')}`);
  const { gltf, primitives } = decodeGlb(glb);
  const library: MeshLibrary = new Map();
  const skipped: string[] = [];
  const perMesh = new Map<number, Array<{ meshRef: string; material: GlbMaterial | null }>>();
  const counter = new Map<number, number>();
  for (const p of primitives) {
    const k = counter.get(p.mesh) ?? 0; counter.set(p.mesh, k + 1);
    const spec = gltf.meshes[p.mesh].primitives[k];
    if (spec.mode !== undefined && spec.mode !== 4) { skipped.push(`mesh ${p.mesh} primitive ${k}: mode ${spec.mode} is not a triangle list`); continue; }
    const materials: unknown[] = Array.isArray(gltf.materials) ? gltf.materials : [];
    const rawMat = typeof p.material === 'number' ? materials[p.material] : undefined;
    const mat = rawMat && typeof rawMat === 'object' && !Array.isArray(rawMat) ? rawMat as Record<string, any> : undefined;
    const pbr = mat?.pbrMetallicRoughness && typeof mat.pbrMetallicRoughness === 'object' ? mat.pbrMetallicRoughness : {};
    const material: GlbMaterial | null = mat ? {
      name: String(mat.name ?? `material_${p.material}`),
      baseColor: (Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor : [1, 1, 1, 1]) as [number, number, number, number],
      metallic: typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 1,
      roughness: typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 1,
    } : null;
    const meshRef = registerMesh(library, { name: gltf.meshes[p.mesh].name, positions: p.positions, normals: p.normals ?? undefined, indices: p.indices });
    perMesh.set(p.mesh, [...(perMesh.get(p.mesh) ?? []), { meshRef, material }]);
  }
  const opinions: PrimOpinion[] = [{ path: '/Root' }];
  // Structural shapes are checked, not assumed: a hostile or truncated file is refused with a reason
  // (GLB_DECODE: …), never a raw TypeError from iterating a non-array or reading a string as a vector.
  const bad = (reason: string): never => { throw new Error(`GLB_DECODE: ${reason}`); };
  const nodes: any[] = gltf.nodes === undefined ? [] : Array.isArray(gltf.nodes) ? gltf.nodes : bad('nodes is not an array');
  const numbers = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  const nodeIndex = (v: unknown, what: string): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < nodes.length ? v : bad(`${what} ${JSON.stringify(v)} is not a node index`));
  const visit = (index: number, parent: string, seen: Set<number>, siblings: Set<string>) => {
    if (seen.has(index)) throw new Error('SCENE_GLB_NODE_CYCLE');
    seen.add(index);
    const node = nodes[index];
    if (!node || typeof node !== 'object' || Array.isArray(node)) bad(`node ${index} is not an object`);
    if (node.matrix !== undefined && !numbers(node.matrix, 16)) bad(`node ${index} matrix is not 16 finite numbers`);
    if (node.translation !== undefined && !numbers(node.translation, 3)) bad(`node ${index} translation is not 3 finite numbers`);
    if (node.rotation !== undefined && !numbers(node.rotation, 4)) bad(`node ${index} rotation is not 4 finite numbers`);
    if (node.scale !== undefined && !numbers(node.scale, 3)) bad(`node ${index} scale is not 3 finite numbers`);
    if (node.children !== undefined && !Array.isArray(node.children)) bad(`node ${index} children is not an array`);
    let base = primName(node.name, `node${index}`); let n = base; let i = 2;
    while (siblings.has(n)) n = `${base}_${i++}`;
    siblings.add(n);
    const path = `${parent}/${n}`;
    const xform = node.matrix !== undefined
      ? matrixToTrs(node.matrix)
      : { ...(node.translation ? { translation: node.translation as Vec3 } : {}), ...(node.rotation ? { rotation: node.rotation as Quat } : {}), ...(node.scale ? { scale: node.scale as Vec3 } : {}) };
    const prims = typeof node.mesh === 'number' ? perMesh.get(node.mesh) ?? [] : [];
    opinions.push({ path, ...(Object.keys(xform).length ? { xform } : {}), ...(prims[0] ? { meshRef: prims[0].meshRef, ...(prims[0].material ? { material: prims[0].material } : {}) } : {}) });
    const childNames = new Set<string>();
    prims.slice(1).forEach((pr, j) => { const c = `Primitive${j + 1}`; childNames.add(c); opinions.push({ path: `${path}/${c}`, meshRef: pr.meshRef, ...(pr.material ? { material: pr.material } : {}) }); });
    for (const child of node.children ?? []) visit(nodeIndex(child, `node ${index} child`), path, seen, childNames);
  };
  const scenes: unknown[] = gltf.scenes === undefined ? [] : Array.isArray(gltf.scenes) ? gltf.scenes : bad('scenes is not an array');
  const sceneIdx = gltf.scene ?? 0;
  const scene = typeof sceneIdx === 'number' ? scenes[sceneIdx] as Record<string, any> | undefined : bad('scene is not an index');
  const sceneNodes = scene && typeof scene === 'object' ? scene.nodes : undefined;
  if (sceneNodes !== undefined && !Array.isArray(sceneNodes)) bad('scene nodes is not an array');
  const roots: number[] = (sceneNodes ?? nodes.map((_, i) => i)).map((r: unknown) => nodeIndex(r, 'scene root'));
  const rootNames = new Set<string>();
  for (const r of roots) visit(r, '/Root', new Set<number>(), rootNames);
  const doc: SceneDoc = { schemaVersion: TITAN_SCENE_SCHEMA, name, defaultPrim: '/Root', layers: [{ id: 'glb-import', opinions }] };
  return { doc, library, skipped };
}

/** GLB → scene doc → bounded pane payload, in one step (what Titan does for every produced GLB). */
export function sceneEvidenceFromGlb(glb: Buffer, opts: SceneEvidenceOptions & { name: string }): { evidence: TitanSceneEvidence; skipped: string[] } {
  const { doc, library, skipped } = sceneDocFromGlb(glb, opts.name);
  return { evidence: buildTitanSceneEvidence(doc, library, opts), skipped };
}

/** Put the scene on the Evidence Square: one frame on the engine pane, carrying the payload. */
export function publishTitanSceneEvidence(reporter: EngineReporter, evidence: TitanSceneEvidence, text?: string): void {
  reporter.frame(text ?? `Interactive scene ready · ${evidence.stats.prims} prims · ${evidence.stats.inlineMeshes} meshes${evidence.stats.proxyMeshes ? ` (+${evidence.stats.proxyMeshes} proxies)` : ''}`, { titanScene: evidence });
}
