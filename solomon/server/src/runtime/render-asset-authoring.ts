// RENDER ASSET AUTHORING — upgrade the asset library's seed placeholders to real Blender-authored
// .glb meshes. This is the first supply path for the library's real payload (construction-first: the
// library is the work). Each spec is built by the Blender asset_authoring.py script, verified as a
// real .glb, and registered as provenance 'authored' (an INSERT OR REPLACE upgrade of the seed id;
// the store's re-seed uses INSERT OR IGNORE, so authored meshes stick).
//
// Fails closed + honest: no Blender / no script / an empty output → the asset is NOT upgraded (it
// stays a procedural seed), never a faked mesh.

import { describeHeavyRefusal } from './heavy-job-admission.js';
import { pacedExecFile, runPacedHeavyJob } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { existsSync, statSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getRenderAssetsDir } from '../utils/runtime-paths.js';
import { registerAsset } from './render-asset-store.js';
import type { AssetCategory } from './render-asset-store.js';

// The ONE Blender resolver lives in blender-resolver.ts; re-exported here for existing importers.
export { resolveBlenderBin } from './blender-resolver.js';
import { resolveBlenderBin } from './blender-resolver.js';

function resolveAuthoringScript(): string | null {
  const candidates = [
    resolve(process.cwd(), 'server', 'voice-sidecar', 'asset_authoring.py'),
    resolve(process.cwd(), 'voice-sidecar', 'asset_authoring.py'),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

export interface AuthorSpec {
  id: string;
  /** The Blender builder kind in asset_authoring.py. */
  kind: string;
  category: AssetCategory;
  name: string;
  tags: string[];
  meta?: Record<string, unknown>;
}

/** The base parts to author. Ids match the seed catalog so these UPGRADE the placeholders in place.
 *  (The world-primitive seeds — box/cylinder/prism/plane/cone — stay procedural: they ARE primitives.) */
export const AUTHORED_SPECS: AuthorSpec[] = [
  // buildings
  { id: 'bldg-lowrise', kind: 'lowrise', category: 'building', name: 'Low-rise block', tags: ['building', 'lowrise', 'concrete'], meta: { dims: [18, 18, 8] } },
  { id: 'bldg-midrise', kind: 'midrise', category: 'building', name: 'Mid-rise slab', tags: ['building', 'midrise', 'concrete'], meta: { dims: [24, 18, 22] } },
  { id: 'bldg-tower-glass', kind: 'tower-glass', category: 'building', name: 'Glass tower', tags: ['building', 'tower', 'glass', 'office'], meta: { dims: [18, 18, 120] } },
  { id: 'bldg-house-gable', kind: 'house-gable', category: 'building', name: 'Gable house', tags: ['building', 'house', 'residential', 'brick'], meta: { dims: [9, 12, 6] } },
  { id: 'bldg-warehouse', kind: 'warehouse', category: 'building', name: 'Warehouse', tags: ['building', 'industrial', 'metal'], meta: { dims: [40, 60, 11] } },
  // vehicles
  { id: 'veh-sedan', kind: 'sedan', category: 'vehicle', name: 'Sedan car', tags: ['vehicle', 'car'], meta: { dims: [1.8, 4.6, 1.5] } },
  { id: 'veh-bus', kind: 'bus', category: 'vehicle', name: 'City bus', tags: ['vehicle', 'bus', 'transit'], meta: { dims: [2.5, 12, 3.2] } },
  { id: 'veh-truck', kind: 'truck', category: 'vehicle', name: 'Box truck', tags: ['vehicle', 'truck'], meta: { dims: [2.5, 8, 3.5] } },
  // characters
  { id: 'char-humanoid', kind: 'humanoid', category: 'character', name: 'Generic humanoid', tags: ['character', 'humanoid'], meta: { height: 1.75 } },
  { id: 'char-worker', kind: 'worker', category: 'character', name: 'Worker (hi-vis)', tags: ['character', 'humanoid', 'worker'], meta: { height: 1.8 } },
  // vegetation
  { id: 'veg-tree-broadleaf', kind: 'tree-broadleaf', category: 'vegetation', name: 'Broadleaf tree', tags: ['vegetation', 'tree'], meta: { height: 8 } },
  { id: 'veg-tree-conifer', kind: 'tree-conifer', category: 'vegetation', name: 'Conifer tree', tags: ['vegetation', 'tree'], meta: { height: 10 } },
  // street furniture
  { id: 'sf-streetlight', kind: 'streetlight', category: 'streetfurniture', name: 'Street light', tags: ['streetfurniture', 'light'], meta: { height: 9 } },
  { id: 'sf-bench', kind: 'bench', category: 'streetfurniture', name: 'Bench', tags: ['streetfurniture', 'seating'], meta: {} },
];

export interface AuthorResult {
  blenderAvailable: boolean;
  authored: string[];
  failed: Array<{ id: string; reason: string }>;
}

/** Author each spec into a real .glb via Blender and register it as an 'authored' upgrade. Returns
 *  what was authored and what failed (honest — a failed build never registers a mesh). */
export async function authorBaseAssets(specs: AuthorSpec[] = AUTHORED_SPECS, env: NodeJS.ProcessEnv = process.env): Promise<AuthorResult> {
  const blender = resolveBlenderBin(env);
  const script = resolveAuthoringScript();
  if (!blender || !script) {
    return { blenderAvailable: false, authored: [], failed: specs.map((s) => ({ id: s.id, reason: !blender ? 'blender not installed' : 'authoring script not found' })) };
  }
  const dir = getRenderAssetsDir();
  mkdirSync(dir, { recursive: true });
  const authored: string[] = [];
  const failed: Array<{ id: string; reason: string }> = [];
  for (const spec of specs) {
    const out = join(dir, `${spec.id}.glb`);
    // Each Blender GLB authoring pass is a render-class spike: admitted through the unified door, one at
    // a time (the lease is released before the next spec is admitted), and paced: pressure slows Blender, a
    // full slot makes it wait. Async, so the server's event loop is never blocked for the 3 min it may run;
    // the limit counts running time only. A refusal that remains (CONFIG_HOLD) fails that spec honestly.
    const admitted = await runPacedHeavyJob({ kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb, owner: `render-asset-authoring:${spec.id}` },
      () => pacedExecFile(blender, ['--background', '--factory-startup', '--python', script, '--', '--kind', spec.kind, '--output', out], { timeout: 180_000, maxBuffer: 8_000_000 })
        .then(() => ({ status: 0 as number | null, stderr: '' }), (error: { code?: unknown; stderr?: string; message?: string }) => ({ status: typeof error.code === 'number' ? error.code : null, stderr: String(error.stderr || error.message || '') })));
    if (!admitted.ok) { failed.push({ id: spec.id, reason: `not started — ${describeHeavyRefusal(admitted.refusal)}` }); continue; }
    const run = admitted.value;
    if (run.status === 0 && existsSync(out) && statSync(out).size > 0) {
      registerAsset({
        id: spec.id, category: spec.category, name: spec.name, format: 'glb',
        sourcePath: out, provenance: 'authored', license: 'authored-by-solomon (procedural)',
        tags: spec.tags, meta: spec.meta ?? {},
      });
      authored.push(spec.id);
    } else {
      failed.push({ id: spec.id, reason: run.status !== 0 ? `blender exit ${run.status}: ${String(run.stderr ?? '').slice(0, 160)}` : 'no .glb produced' });
    }
  }
  return { blenderAvailable: true, authored, failed };
}
