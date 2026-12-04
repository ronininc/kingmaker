/**
 * Solomon Twin Renderer — shared contract (TypeScript boundary).
 *
 * Canonical schema lives in contracts/godot-twin-renderer/*.schema.json. This
 * module mirrors it as a dependency-free validator so the server boundary and
 * the Godot boundary enforce the SAME rules. Validation fails closed: unknown
 * fields, traversal/script injection, oversized payloads, and out-of-range
 * geometry are rejected before Godot is ever invoked.
 */

import { sha256 } from '../../utils/hashing.js';
import { isRenderAuthority, type RenderAuthority } from './authority.js';

export const CONTRACT_SCHEMA_VERSION = '1.0.0';
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

// --- Mesh-import budget ceiling ---------------------------------------------
// A baked .glb (RenderObject.meshGlbPath) is imported into the LIVE Godot world
// at FULL resolution with no cap — a single over-detailed mesh can blow the 8GB
// render budget the moment it is parsed and lit. These ceilings bound that, in
// the SAME spirit as the existing input bounds (CSG <= 2,000,000 triangles,
// scenes <= 200 objects): a mesh within budget imports UNCHANGED; a mesh over
// budget is decimated to the triangle budget or, past the hard cap, rejected
// (a visible placeholder is drawn and the render is marked DEGRADED — never a
// silent success). The ceiling only ever LOWERS peak memory; it rejects meshes
// that would exceed the render budget anyway.
export const MESH_TRIANGLE_BUDGET = 2_000_000;          // in-budget ceiling (matches CSG)
export const MESH_TRIANGLE_HARD_CAP = 12_000_000;       // beyond this, decimation is refused → reject
export const MESH_GLB_BYTE_BUDGET = 64 * 1024 * 1024;   // soft file-size ceiling → needs an LOD
export const MESH_GLB_BYTE_HARD_CAP = 256 * 1024 * 1024; // hard file-size ceiling → reject before load

export type MeshBudgetAction = 'pass' | 'decimate' | 'reject';

export interface MeshBudgetVerdict {
  action: MeshBudgetAction;
  reason: string;
  byteSize: number;
  triangleCount: number | null;
  byteBudget: number;
  triangleBudget: number;
  /** Decimation target triangle count (only when action === 'decimate' and triangleCount known). */
  targetTriangles?: number;
  /** target/actual triangle ratio in (0,1) (only when a triangle target exists). */
  decimationRatio?: number;
}

/**
 * Classify a baked mesh against the import budget. Pure and deterministic — the
 * shared decision both the TS governed adapter and the Godot importer enforce so
 * an over-budget mesh can never be loaded at full resolution into the 8GB render
 * world. `triangleCount` may be null when only the file size is known pre-load
 * (the byte ceiling is enough to reject before a single byte is parsed).
 */
export function classifyMeshBudget(input: { byteSize: number; triangleCount?: number | null }): MeshBudgetVerdict {
  const byteSize = Number.isFinite(input.byteSize) ? Math.max(0, Math.floor(input.byteSize)) : 0;
  const triangleCount = typeof input.triangleCount === 'number' && Number.isFinite(input.triangleCount)
    ? Math.max(0, Math.floor(input.triangleCount))
    : null;
  const common = { byteSize, triangleCount, byteBudget: MESH_GLB_BYTE_BUDGET, triangleBudget: MESH_TRIANGLE_BUDGET };

  // Hard caps → reject before ever holding the geometry in memory.
  if (byteSize > MESH_GLB_BYTE_HARD_CAP) {
    return { ...common, action: 'reject', reason: `mesh file ${byteSize} bytes exceeds the hard cap ${MESH_GLB_BYTE_HARD_CAP}; it would blow the 8GB render budget` };
  }
  if (triangleCount !== null && triangleCount > MESH_TRIANGLE_HARD_CAP) {
    return { ...common, action: 'reject', reason: `mesh ${triangleCount} triangles exceeds the hard cap ${MESH_TRIANGLE_HARD_CAP}; decimation cannot bring it within the render budget` };
  }

  // Over the triangle budget (but under the hard cap) → decimate to the budget.
  if (triangleCount !== null && triangleCount > MESH_TRIANGLE_BUDGET) {
    return {
      ...common,
      action: 'decimate',
      reason: `mesh ${triangleCount} triangles exceeds the budget ${MESH_TRIANGLE_BUDGET}; decimate before import`,
      targetTriangles: MESH_TRIANGLE_BUDGET,
      decimationRatio: MESH_TRIANGLE_BUDGET / triangleCount,
    };
  }

  // Over the soft byte budget with unknown/low triangle count → still needs an LOD.
  if (byteSize > MESH_GLB_BYTE_BUDGET) {
    return { ...common, action: 'decimate', reason: `mesh file ${byteSize} bytes exceeds the soft budget ${MESH_GLB_BYTE_BUDGET}; a decimated LOD is required before import` };
  }

  return { ...common, action: 'pass', reason: 'mesh is within the import budget; imported unchanged' };
}

// --- Scene-aggregate mesh ceiling (broader scene complexity is GPU-bound) ----
// The per-mesh cap above bounds ANY single mesh, but a scene can hold up to 200
// objects: 200 individually-in-budget baked meshes still sum to far more geometry
// than the 8GB render world holds at once. This aggregate ceiling bounds that
// whole-scene complexity. Baked-GLB bytes are the deterministic pre-load proxy
// for peak GPU residency (geometry + textures expand ~2-4x once uploaded, so a
// conservative baked-byte ceiling keeps the uploaded footprint well under 8GB
// alongside the renderer, framebuffers and effects). When the aggregate of the
// in-budget baked meshes exceeds the ceiling, the SMALLEST meshes that fit are
// kept (maximising how many objects render at full resolution) and the overflow
// is deferred to a visible placeholder — the render is DEGRADED, never a silent
// over-budget load. Real per-mesh decimation (LOD generation) is not performed in
// this runtime, so an over-soft-budget mesh with no pre-baked LOD is likewise
// deferred to a placeholder rather than loaded at full resolution: the ceiling
// only ever holds or LOWERS peak GPU memory, and never a silent success.
export const MESH_SCENE_BYTE_CEILING = 512 * 1024 * 1024; // aggregate baked-mesh ceiling for one scene

/** How a single object's baked mesh is dispositioned once the whole scene is weighed. */
export type SceneMeshDisposition = 'load' | 'placeholder';

export interface SceneMeshItem {
  objectId: string;
  byteSize: number;
}

export interface SceneMeshVerdict {
  objectId: string;
  byteSize: number;
  /** 'load' keeps the baked mesh; 'placeholder' strips it (visible placeholder + DEGRADED). */
  disposition: SceneMeshDisposition;
  /** The per-mesh classification that drove a placeholder ('decimate'/'reject'), or 'pass' when the mesh only lost to the aggregate ceiling, or 'pass' when loaded. */
  action: MeshBudgetAction;
  reason: string;
}

export interface SceneMeshBudget {
  ceiling: number;
  /** Sum of every input mesh's bytes (before any deferral). */
  totalBytes: number;
  /** Sum of the bytes actually kept for full-resolution load. */
  loadedBytes: number;
  verdicts: SceneMeshVerdict[];
}

/**
 * Weigh a whole scene's baked meshes against BOTH the per-mesh cap and the
 * aggregate scene ceiling. Pure and deterministic (sorted by byteSize then
 * objectId), so the TS adapter and any proof enforce the exact same dispositions.
 *
 * Rules, in order:
 *  1. Any mesh the per-mesh classifier does not `pass` (reject, or decimate with
 *     no available LOD) is deferred to a placeholder up front — it can never be
 *     loaded at full resolution.
 *  2. Of the meshes that pass, keep the smallest that fit under MESH_SCENE_BYTE_CEILING
 *     (greedy ascending — maximises objects rendered); defer the overflow to a
 *     placeholder. A scene whose passing meshes already fit loads them all.
 */
export function classifySceneMeshBudget(items: SceneMeshItem[]): SceneMeshBudget {
  const normalized = items.map((it) => ({
    objectId: String(it.objectId),
    byteSize: Number.isFinite(it.byteSize) ? Math.max(0, Math.floor(it.byteSize)) : 0,
  }));
  const totalBytes = normalized.reduce((sum, it) => sum + it.byteSize, 0);

  // Deterministic order: smallest first, ties broken by objectId.
  const ordered = [...normalized].sort((a, b) => a.byteSize - b.byteSize || a.objectId.localeCompare(b.objectId));

  const verdicts: SceneMeshVerdict[] = [];
  let loadedBytes = 0;
  for (const it of ordered) {
    const perMesh = classifyMeshBudget({ byteSize: it.byteSize });
    if (perMesh.action !== 'pass') {
      // Reject, or an over-soft-budget mesh with no LOD to load in its place.
      verdicts.push({
        objectId: it.objectId,
        byteSize: it.byteSize,
        disposition: 'placeholder',
        action: perMesh.action,
        reason: perMesh.reason,
      });
      continue;
    }
    if (loadedBytes + it.byteSize > MESH_SCENE_BYTE_CEILING) {
      verdicts.push({
        objectId: it.objectId,
        byteSize: it.byteSize,
        disposition: 'placeholder',
        action: 'pass',
        reason: `scene aggregate ${loadedBytes + it.byteSize} bytes would exceed the ${MESH_SCENE_BYTE_CEILING}-byte scene ceiling; this mesh is deferred to a placeholder to hold the 8GB render budget`,
      });
      continue;
    }
    loadedBytes += it.byteSize;
    verdicts.push({
      objectId: it.objectId,
      byteSize: it.byteSize,
      disposition: 'load',
      action: 'pass',
      reason: 'mesh loads at full resolution within the per-mesh and scene budgets',
    });
  }

  return { ceiling: MESH_SCENE_BYTE_CEILING, totalBytes, loadedBytes, verdicts };
}

export const REQUEST_AUTHORITIES = ['DERIVED_VISUALIZATION', 'SIMULATED', 'RECONSTRUCTION', 'USER_SUPPLIED_MODEL', 'PLANNED'] as const;
export const RENDER_MODES = ['HEADLESS_CAPTURE', 'INTERACTIVE', 'MANIFEST_ONLY'] as const;
export const SCENE_TEMPLATES = ['evidence_workspace_v1'] as const;
export const ANCHOR_REGION_TYPES = ['PASSAGE', 'ROW', 'FIGURE', 'TABLE', 'CODE_BLOCK', 'OBJECT_REGION', 'SCREENSHOT_REGION', 'TIMELINE_EVENT'] as const;
export const DATA_CLASSIFICATIONS = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED', 'REDACTED'] as const;
/** Twin object types accepted for rendering — derived from DigitalTwinObjectType plus generic containers. */
export const ALLOWED_TWIN_TYPES = new Set([
  'web_article', 'pdf', 'dissertation', 'research_paper', 'spreadsheet', 'worksheet', 'spreadsheet_row',
  'crm_record', 'merchant', 'prospect', 'project', 'install', 'email', 'note', 'document',
  'code_file', 'api_reference', 'repair_item', 'capacity_decision', 'executive_brief', 'acquisition_profile',
  'evidence_object', 'source', 'entity', 'simulation_entity',
]);

export interface RenderObject {
  objectId: string;
  twinType: string;
  label: string;
  authority: string;
  provenanceRef: string;
  evidencePacketRefs?: string[];
  evidenceAnchorRefs?: string[];
  confidence?: number;
  missingInformation?: string[];
  conflictState?: 'none' | 'supports' | 'conflicts' | 'mixed';
  dataClassification?: (typeof DATA_CLASSIFICATIONS)[number];
  fallbackRepresentation?: string;
  /**
   * A Solomon-produced baked .glb/.gltf for this object, to be imported into the
   * live Godot world (the Blender<->Godot render round-trip). This is a real
   * local filesystem path the render cluster wrote — NOT external reference data —
   * so it may be absolute; it is still guarded against traversal and remote
   * schemes and must carry a .glb/.gltf extension. See isUnsafeMeshPath.
   */
  meshGlbPath?: string;
}

export interface NormalizedRegion { x: number; y: number; width: number; height: number }

export interface EvidenceAnchorInput {
  anchorId: string;
  sourceObjectId: string;
  evidencePacketId?: string;
  regionType: (typeof ANCHOR_REGION_TYPES)[number];
  normalizedRegion?: NormalizedRegion;
  excerpt?: string;
  authority: string;
  confidence?: number;
  supportOrConflict?: 'supports' | 'conflicts' | 'neutral';
  provenance?: string;
  redacted?: boolean;
  highlightStyle?: 'support' | 'conflict' | 'neutral' | 'uncertain' | 'missing';
}

export interface RenderRequest {
  schemaVersion: string;
  requestId: string;
  missionId: string;
  projectTwinId: string;
  tenantId?: string;
  twinVersion: number;
  requestedAt: string;
  requestedBy: { operatorId: string; source: 'VOICE' | 'TYPED' | 'SYSTEM' };
  mode: (typeof RENDER_MODES)[number];
  authority: (typeof REQUEST_AUTHORITIES)[number];
  sceneTemplate: (typeof SCENE_TEMPLATES)[number];
  objects: RenderObject[];
  evidenceAnchors: EvidenceAnchorInput[];
  simulation?: null | Record<string, unknown>;
  capturePlan: { resolution: { width: number; height: number }; captures: Array<'overview' | 'per_anchor'> };
  outputPolicy: { formats: Array<'png' | 'json'>; maxBytes: number };
  governance: { providerTokenRequired: false; networkAccess: 'DENIED'; dataClassification?: string };
  hardwareProfile?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface ContractValidation<T> {
  ok: boolean;
  errors: string[];
  value: T | null;
}

const KNOWN_TOP_LEVEL = new Set([
  'schemaVersion', 'requestId', 'missionId', 'projectTwinId', 'tenantId', 'twinVersion', 'requestedAt',
  'requestedBy', 'mode', 'authority', 'sceneTemplate', 'objects', 'evidenceAnchors', 'simulation',
  'capturePlan', 'outputPolicy', 'governance', 'hardwareProfile', 'metadata',
]);
const KNOWN_OBJECT_FIELDS = new Set([
  'objectId', 'twinType', 'label', 'authority', 'provenanceRef', 'evidencePacketRefs', 'evidenceAnchorRefs',
  'confidence', 'missingInformation', 'conflictState', 'dataClassification', 'fallbackRepresentation', 'meshGlbPath',
]);
const KNOWN_ANCHOR_FIELDS = new Set([
  'anchorId', 'sourceObjectId', 'evidencePacketId', 'regionType', 'normalizedRegion', 'excerpt',
  'authority', 'confidence', 'supportOrConflict', 'provenance', 'redacted', 'highlightStyle',
]);

/**
 * Mesh-path safety for `RenderObject.meshGlbPath`. Unlike a provenance reference,
 * this is a real local file the render cluster produced and Godot must read, so
 * an ABSOLUTE local path is allowed. Traversal (`..`), remote/file schemes, and
 * a non-glTF extension are still rejected.
 */
export function isUnsafeMeshPath(value: string): boolean {
  const v = String(value ?? '').trim();
  if (!v) return true;
  if (v.includes('..')) return true;
  if (/^(file|http|https|ftp|ssh|smb|data):/i.test(v)) return true;
  if (/[\u0000-\u001f]/.test(v)) return true; // reject control characters
  if (!/\.(glb|gltf)$/i.test(v)) return true; // must be a glTF binary/text asset
  return false;
}

/** Reference/path safety — reject traversal, absolute paths, and remote schemes. */
export function isUnsafeReference(value: string): boolean {
  const v = String(value ?? '');
  if (v.includes('..')) return true;
  if (/^\//.test(v)) return true; // absolute filesystem path
  if (/^[a-zA-Z]:[\\/]/.test(v)) return true; // windows absolute
  if (/^(file|http|https|ftp|ssh|smb|data):/i.test(v)) return true; // remote / file schemes (not governed here)
  return false;
}

function isString(v: unknown): v is string { return typeof v === 'string'; }
function isFiniteNum(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }

export function validateRenderRequest(input: unknown): ContractValidation<RenderRequest> {
  const errors: string[] = [];
  const push = (m: string) => errors.push(m);

  // Payload-size guard first.
  try {
    const size = Buffer.byteLength(JSON.stringify(input ?? null), 'utf8');
    if (size > MAX_REQUEST_BYTES) push(`payload exceeds MAX_REQUEST_BYTES (${size} > ${MAX_REQUEST_BYTES})`);
  } catch {
    push('request is not JSON-serializable');
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['request must be an object'], value: null };
  }
  const r = input as Record<string, unknown>;

  for (const key of Object.keys(r)) {
    if (!KNOWN_TOP_LEVEL.has(key)) push(`unknown field: ${key}`);
  }

  if (r.schemaVersion === undefined) push('schemaVersion is required');
  else if (r.schemaVersion !== CONTRACT_SCHEMA_VERSION) push(`unsupported schemaVersion: ${String(r.schemaVersion)}`);

  for (const f of ['requestId', 'missionId', 'projectTwinId', 'requestedAt']) {
    if (!isString(r[f]) || !(r[f] as string).trim()) push(`${f} is required`);
  }
  if (!Number.isInteger(r.twinVersion) || (r.twinVersion as number) < 0) push('twinVersion must be a non-negative integer');

  const by = r.requestedBy as Record<string, unknown> | undefined;
  if (!by || typeof by !== 'object') push('requestedBy is required');
  else {
    if (!isString(by.operatorId) || !(by.operatorId as string).trim()) push('requestedBy.operatorId is required');
    if (!['VOICE', 'TYPED', 'SYSTEM'].includes(String(by.source))) push('requestedBy.source is invalid');
  }

  if (!(RENDER_MODES as readonly string[]).includes(String(r.mode))) push(`invalid mode: ${String(r.mode)}`);
  if (!(REQUEST_AUTHORITIES as readonly string[]).includes(String(r.authority))) push(`invalid authority: ${String(r.authority)}`);
  if (!(SCENE_TEMPLATES as readonly string[]).includes(String(r.sceneTemplate))) push(`invalid sceneTemplate: ${String(r.sceneTemplate)}`);

  // Objects
  const objects = r.objects;
  const objectIds = new Set<string>();
  if (!Array.isArray(objects)) push('objects must be an array');
  else {
    if (objects.length > 200) push('objects exceeds maxItems (200)');
    objects.forEach((o, i) => {
      if (!o || typeof o !== 'object') { push(`objects[${i}] must be an object`); return; }
      const obj = o as Record<string, unknown>;
      for (const key of Object.keys(obj)) if (!KNOWN_OBJECT_FIELDS.has(key)) push(`objects[${i}] unknown field: ${key}`);
      for (const f of ['objectId', 'twinType', 'label', 'authority']) if (!isString(obj[f]) || !(obj[f] as string).trim()) push(`objects[${i}].${f} is required`);
      if (isString(obj.objectId)) objectIds.add(obj.objectId as string);
      if (isString(obj.twinType) && !ALLOWED_TWIN_TYPES.has(obj.twinType as string)) push(`objects[${i}] unsupported twinType: ${String(obj.twinType)}`);
      if (obj.provenanceRef !== undefined && isString(obj.provenanceRef) && isUnsafeReference(obj.provenanceRef as string)) push(`objects[${i}].provenanceRef is unsafe`);
      if (obj.meshGlbPath !== undefined && (!isString(obj.meshGlbPath) || isUnsafeMeshPath(obj.meshGlbPath as string))) push(`objects[${i}].meshGlbPath is unsafe or not a .glb/.gltf path`);
      if (obj.confidence !== undefined && (!isFiniteNum(obj.confidence) || (obj.confidence as number) < 0 || (obj.confidence as number) > 1)) push(`objects[${i}].confidence out of range`);
      if (obj.conflictState !== undefined && !['none', 'supports', 'conflicts', 'mixed'].includes(String(obj.conflictState))) push(`objects[${i}].conflictState invalid`);
    });
  }

  // Evidence anchors
  const anchors = r.evidenceAnchors;
  if (!Array.isArray(anchors)) push('evidenceAnchors must be an array');
  else {
    if (anchors.length > 500) push('evidenceAnchors exceeds maxItems (500)');
    anchors.forEach((a, i) => {
      if (!a || typeof a !== 'object') { push(`evidenceAnchors[${i}] must be an object`); return; }
      const an = a as Record<string, unknown>;
      for (const key of Object.keys(an)) if (!KNOWN_ANCHOR_FIELDS.has(key)) push(`evidenceAnchors[${i}] unknown field: ${key}`);
      for (const f of ['anchorId', 'sourceObjectId', 'authority']) if (!isString(an[f]) || !(an[f] as string).trim()) push(`evidenceAnchors[${i}].${f} is required`);
      if (!(ANCHOR_REGION_TYPES as readonly string[]).includes(String(an.regionType))) push(`evidenceAnchors[${i}] invalid regionType: ${String(an.regionType)}`);
      if (isString(an.sourceObjectId) && objectIds.size > 0 && !objectIds.has(an.sourceObjectId as string)) push(`evidenceAnchors[${i}].sourceObjectId references unknown object: ${String(an.sourceObjectId)}`);
      const reg = an.normalizedRegion as Record<string, unknown> | undefined;
      if (reg !== undefined) {
        if (!reg || typeof reg !== 'object') push(`evidenceAnchors[${i}].normalizedRegion invalid`);
        else {
          for (const c of ['x', 'y', 'width', 'height']) {
            const val = reg[c];
            if (!isFiniteNum(val) || (val as number) < 0 || (val as number) > 1) push(`evidenceAnchors[${i}].normalizedRegion.${c} out of range [0,1]`);
          }
          if (isFiniteNum(reg.x) && isFiniteNum(reg.width) && (reg.x as number) + (reg.width as number) > 1.0001) push(`evidenceAnchors[${i}].normalizedRegion exceeds right edge`);
          if (isFiniteNum(reg.y) && isFiniteNum(reg.height) && (reg.y as number) + (reg.height as number) > 1.0001) push(`evidenceAnchors[${i}].normalizedRegion exceeds bottom edge`);
        }
      }
      if (an.provenance !== undefined && isString(an.provenance) && isUnsafeReference(an.provenance as string)) push(`evidenceAnchors[${i}].provenance is unsafe`);
    });
  }

  // Capture plan
  const cap = r.capturePlan as Record<string, unknown> | undefined;
  if (!cap || typeof cap !== 'object') push('capturePlan is required');
  else {
    const res = cap.resolution as Record<string, unknown> | undefined;
    if (!res || !Number.isInteger(res.width) || !Number.isInteger(res.height)) push('capturePlan.resolution is required');
    else {
      if ((res.width as number) < 64 || (res.width as number) > 3840) push('capturePlan.resolution.width out of bounds');
      if ((res.height as number) < 64 || (res.height as number) > 2160) push('capturePlan.resolution.height out of bounds');
    }
    if (!Array.isArray(cap.captures) || cap.captures.length < 1) push('capturePlan.captures must be a non-empty array');
    else if (!(cap.captures as unknown[]).every((c) => c === 'overview' || c === 'per_anchor')) push('capturePlan.captures has invalid entries');
  }

  // Output policy
  const out = r.outputPolicy as Record<string, unknown> | undefined;
  if (!out || typeof out !== 'object') push('outputPolicy is required');
  else {
    if (!Array.isArray(out.formats) || out.formats.length < 1 || !(out.formats as unknown[]).every((x) => x === 'png' || x === 'json')) push('outputPolicy.formats invalid');
    if (!Number.isInteger(out.maxBytes) || (out.maxBytes as number) < 1024 || (out.maxBytes as number) > 268435456) push('outputPolicy.maxBytes out of bounds');
  }

  // Governance — no provider token, no network
  const gov = r.governance as Record<string, unknown> | undefined;
  if (!gov || typeof gov !== 'object') push('governance is required');
  else {
    if (gov.providerTokenRequired !== false) push('governance.providerTokenRequired must be false');
    if (gov.networkAccess !== 'DENIED') push('governance.networkAccess must be DENIED');
  }

  // Simulation (optional) authority must be SIMULATED and match request authority.
  if (r.simulation !== undefined && r.simulation !== null) {
    const sim = r.simulation as Record<string, unknown>;
    if (sim.authority !== 'SIMULATED') push('simulation.authority must be SIMULATED');
    if (!Number.isInteger(sim.seed)) push('simulation.seed must be an integer');
    if (!Number.isInteger(sim.maxSteps) || (sim.maxSteps as number) < 1) push('simulation.maxSteps invalid');
    if (r.authority !== 'SIMULATED') push('request.authority must be SIMULATED when simulation is present');
  }

  return { ok: errors.length === 0, errors, value: errors.length === 0 ? (input as RenderRequest) : null };
}

/** Canonical input hash — stable across key ordering. */
export function computeInputHash(request: RenderRequest): string {
  return sha256(request);
}

export function requestAuthorityToResultAuthority(request: RenderRequest): RenderAuthority {
  const a = request.authority;
  if (a === 'SIMULATED') return 'SIMULATED';
  if (a === 'RECONSTRUCTION') return 'RECONSTRUCTION';
  if (isRenderAuthority(a)) return 'DERIVED_VISUALIZATION';
  return 'DERIVED_VISUALIZATION';
}
