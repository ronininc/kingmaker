// Spatial Exploration route — makes the DimOS-synthesis loop real and governed:
// perceive (a per-node-persisted scene graph) → resolve focus ("that building") → run a
// typed skill → emit a compact DELTA the render target applies. Surface-agnostic: the
// caller supplies the focus (cursor/gaze/hand) and applies the delta to whatever render
// surface (screen/Godot/AR). Deterministic-first; the local model is a surgical fallback.
import { Router, type Request, type Response } from 'express';
import { requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { runSpatialTurn, type SceneGraph, type SpatialCommand } from '../spatial/spatial-exploration-engine.js';
import { saveScene, loadScene, listEnvironments, appendTurnHistory, getTurnHistory } from '../spatial/spatial-scene-store.js';
import { planStyleWithLlm } from '../spatial/spatial-style-planner.js';
import { runCodeTurn, extractSymbols, type CodeScene, type CodeCommand } from '../spatial/code-exploration-engine.js';
import { saveCodeScene, loadCodeScene, listCodeScenes } from '../spatial/code-scene-store.js';
import { spatialSceneToGodotRequest } from '../spatial/spatial-godot-adapter.js';
import { executeGodotRender } from '../runtime/godot/godot-adapter.js';
import { persistRun } from '../runtime/godot/godot-run-store.js';
import { dimosObservationToSceneGraph, type DimosObservation } from '../spatial/dimos-scene-adapter.js';
import { augmentSceneWithOpen3d, open3dToolchainReport } from '../spatial/open3d-spatial-runtime.js';
import { generateGameWorld } from '../spatial/game-world-generator.js';
import { produceTitanMediaArtifact } from '../runtime/titan-media-production.js';
import { openSourceEngineCoverage } from '../runtime/open-source-engine-coverage.js';

export const spatialRouter = Router();

// Godot is a compatibility renderer now; Babylon is the interactive primary. A
// missing/broken headless Godot process must therefore never impose its old 30s
// latency on every inspection. One observed failure opens a tenant-scoped circuit
// for ten minutes, while a real attempt is bounded to eight seconds.
const GODOT_COMPATIBILITY_TIMEOUT_MS = 8_000;
const GODOT_COMPATIBILITY_COOLDOWN_MS = 10 * 60_000;
const godotCompatibilitySuppressedUntil = new Map<string, number>();

export function spatialGodotCompatibilityAvailability(tenantId: string, at = Date.now()): {
  available: boolean;
  retryAfterMs: number;
} {
  const until = godotCompatibilitySuppressedUntil.get(tenantId) ?? 0;
  if (until <= at) {
    godotCompatibilitySuppressedUntil.delete(tenantId);
    return { available: true, retryAfterMs: 0 };
  }
  return { available: false, retryAfterMs: until - at };
}

export function recordSpatialGodotCompatibilityFailure(tenantId: string, at = Date.now()): void {
  godotCompatibilitySuppressedUntil.set(tenantId, at + GODOT_COMPATIBILITY_COOLDOWN_MS);
}

export function __resetSpatialGodotCompatibilityCircuit(): void {
  godotCompatibilitySuppressedUntil.clear();
}

// Fail-closed tenant resolution for EVERY spatial route. A missing/unknown/inactive tenant
// is a 403 — NEVER a silent fallback to a shared partition (which would let unauthenticated
// callers read/write one another's scenes). Matches every other tenant-scoped route; the
// tenant is validated once here and handlers read it via tenant(req).
type TenantScopedRequest = Request & { _tenantId?: string };
spatialRouter.use((req: Request, res: Response, next) => {
  try {
    (req as TenantScopedRequest)._tenantId = requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
    next();
  } catch (err) {
    sendTenantAccessDenied(res, err);
  }
});

function tenant(req: Request): string {
  return (req as TenantScopedRequest)._tenantId as string;
}

// Seed / replace an environment's scene graph (persisted in the isolated `spatial` node DB).
spatialRouter.post('/environment', (req, res) => {
  const tenantId = tenant(req);
  const body = (req.body ?? {}) as { environmentId?: unknown; objects?: unknown };
  const environmentId = typeof body.environmentId === 'string' ? body.environmentId.trim() : '';
  if (!environmentId || !Array.isArray(body.objects)) {
    return res.status(400).json({ ok: false, error: 'environmentId (string) and objects (array) are required' });
  }
  const graph: SceneGraph = { environmentId, objects: body.objects as SceneGraph['objects'] };
  saveScene(tenantId, graph);
  res.json({ ok: true, data: { environmentId, objectCount: graph.objects.length } });
});

spatialRouter.get('/environments', (req, res) => {
  res.json({ ok: true, data: { environments: listEnvironments(tenant(req)) } });
});

// DimOS perception enters as observation-only compact state. Importing a frame
// cannot invoke a physical skill; it merely makes the sensed scene available to
// Solomon's focus/delta loop and the on-demand Godot display.
spatialRouter.post('/dimos/observation', (req, res) => {
  try {
    const graph = dimosObservationToSceneGraph((req.body ?? {}) as DimosObservation);
    saveScene(tenant(req), graph);
    res.json({
      ok: true,
      data: { environmentId: graph.environmentId, objectCount: graph.objects.length, authority: 'OBSERVATION_ONLY', physicalActionPerformed: false },
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'DIMOS_OBSERVATION_INVALID' });
  }
});

// Open3D augments raw point clouds or a previously quarantined, governed local
// geometry artifact into compact observation objects. It is deliberately a
// perception lane only: the worker cannot invoke DimOS skills, connectors, or
// physical hardware, and the returned graph is never execution authority.
spatialRouter.get('/open3d/capability', (_req, res) => {
  const report = open3dToolchainReport();
  res.status(report.state === 'AVAILABLE' ? 200 : 503).json({
    ok: report.state === 'AVAILABLE',
    data: { ...report, physicalActionAllowed: false, connectorAuthority: false, networkRequired: false },
  });
});

spatialRouter.post('/open3d/augment', async (req, res) => {
  try {
    const environmentId = String(req.body?.environmentId ?? '').trim();
    const augmented = await augmentSceneWithOpen3d({
      environmentId,
      points: req.body?.points,
      artifactPath: typeof req.body?.artifactRef === 'string' ? req.body.artifactRef : undefined,
      voxelSize: req.body?.voxelSize,
      clusterEps: req.body?.clusterEps,
      minClusterPoints: req.body?.minClusterPoints,
    });
    saveScene(tenant(req), augmented.graph);
    res.json({
      ok: true,
      data: {
        environmentId: augmented.graph.environmentId,
        objectCount: augmented.graph.objects.length,
        proof: augmented.proof,
        authority: 'DERIVED_OBSERVATION',
        physicalActionPerformed: false,
      },
    });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error: error instanceof Error ? error.message : 'OPEN3D_AUGMENTATION_FAILED',
      physicalActionPerformed: false,
    });
  }
});

// Generate a real, bounded, playable world manifest. The result uses the same
// persisted scene graph and delta contract as observed spaces, but its authority
// is explicitly GENERATED_GAME_CONTENT so it can never be confused with a scan.
spatialRouter.post('/game/generate-area', (req, res) => {
  try {
    const generated = generateGameWorld({
      environmentId: req.body?.environmentId,
      goal: req.body?.goal,
      archetype: req.body?.archetype,
      seed: req.body?.seed,
      objectBudget: req.body?.objectBudget,
    });
    saveScene(tenant(req), generated.graph);
    res.json({ ok: true, data: { ...generated, persisted: true, physicalActionPerformed: false, externalSideEffect: false } });
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'GAME_WORLD_GENERATION_FAILED' });
  }
});

spatialRouter.get('/game/engine-coverage', (_req, res) => {
  res.json({ ok: true, data: openSourceEngineCoverage() });
});

spatialRouter.get('/environment/:id', (req, res) => {
  const graph = loadScene(tenant(req), String(req.params.id));
  if (!graph) return res.status(404).json({ ok: false, error: 'environment not found' });
  res.json({ ok: true, data: graph });
});

// Render is on-demand: it never delays the voice/task acknowledgment. The
// resulting verified godot:// artifact can be displayed by the Evidence Dashboard.
spatialRouter.post('/environment/:id/render', async (req, res) => {
  if (req.body?.renderRequested !== true) return res.status(403).json({ ok: false, error: 'RENDER_REQUEST_REQUIRED' });
  const tenantId = tenant(req);
  const graph = loadScene(tenantId, String(req.params.id));
  if (!graph) return res.status(404).json({ ok: false, error: 'environment not found' });
  const availability = spatialGodotCompatibilityAvailability(tenantId);
  if (!availability.available) {
    return res.status(503).json({
      ok: false,
      error: 'GODOT_COMPATIBILITY_RENDER_COOLDOWN',
      data: {
        environmentId: graph.environmentId,
        retryAfterMs: availability.retryAfterMs,
        primaryRenderer: 'BABYLON_WEBGL',
        compatibilityRenderer: 'GODOT_HEADLESS',
      },
    });
  }
  try {
    const request = spatialSceneToGodotRequest(graph, { tenantId, operatorId: String(req.body?.userId ?? 'operator'), source: req.body?.promptOrigin === 'voice' ? 'VOICE' : 'TYPED', twinVersion: getTurnHistory(tenantId, graph.environmentId).length + 1 });
    const run = await executeGodotRender(request, { timeoutMs: GODOT_COMPATIBILITY_TIMEOUT_MS });
    try { persistRun(run); } catch { /* render result remains truthful */ }
    if (run.status !== 'COMPLETED') {
      recordSpatialGodotCompatibilityFailure(tenantId);
    }
    res.status(run.status === 'COMPLETED' ? 200 : 422).json({ ok: run.status === 'COMPLETED', data: { environmentId: graph.environmentId, run } });
  } catch (error) {
    recordSpatialGodotCompatibilityFailure(tenantId);
    res.status(400).json({ ok: false, error: (error as Error).message });
  }
});

// Export the exact persisted world through Titan's real Blender process lane.
// This is deliberately operator-gated because it starts a heavyweight local
// renderer, even though it has no network or physical side effect.
spatialRouter.post('/environment/:id/export', async (req, res) => {
  if (req.body?.operatorConfirmed !== true) return res.status(403).json({ ok: false, error: 'OPERATOR_CONFIRMATION_REQUIRED' });
  const mediaKind = String(req.body?.mediaKind ?? '');
  if (mediaKind !== 'video' && mediaKind !== '3d_model') return res.status(400).json({ ok: false, error: 'MEDIA_KIND_MUST_BE_VIDEO_OR_3D_MODEL' });
  const graph = loadScene(tenant(req), String(req.params.id));
  if (!graph) return res.status(404).json({ ok: false, error: 'environment not found' });
  const color = (value: unknown): [number, number, number] => {
    const raw = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.slice(1) : '55c7e8';
    return [0, 2, 4].map((offset) => Number.parseInt(raw.slice(offset, offset + 2), 16) / 255) as [number, number, number];
  };
  const objects = graph.objects.slice(0, 32).map((object) => {
    const extent = object.props?.extent as Record<string, unknown> | undefined;
    return {
      name: object.label ?? object.id,
      kind: /orb|sphere|person|character/i.test(object.kind) ? 'sphere' : /portal|cylinder/i.test(object.kind) ? 'cylinder' : 'cube',
      position: [object.position.x, object.position.z, object.position.y + Math.max(0.2, Number(extent?.y ?? 1) / 2)],
      scale: [Math.max(0.05, Number(extent?.x ?? object.style.scale ?? 1) / 2), Math.max(0.05, Number(extent?.z ?? object.style.scale ?? 1) / 2), Math.max(0.05, Number(extent?.y ?? object.style.scale ?? 1) / 2)],
      color: color(object.style.accent),
    };
  });
  const production = await produceTitanMediaArtifact({
    mediaKind,
    tenantId: tenant(req),
    proofId: `spatial-export:${graph.environmentId}`,
    scene: { title: graph.environmentId, beats: graph.objects.map((object) => object.label ?? object.id).slice(0, 12), objects },
    width: req.body?.width,
    height: req.body?.height,
    frames: req.body?.frames,
  });
  res.status(production.productionStatus === 'PRODUCED' ? 200 : 422).json({
    ok: production.productionStatus === 'PRODUCED',
    data: { environmentId: graph.environmentId, production, sourceObjectCount: graph.objects.length, exportedObjectCount: objects.length, externalSideEffect: false },
  });
});

// Run ONE spatial command against an environment: resolve focus → skill → delta, persist.
spatialRouter.post('/turn', async (req, res) => {
  const tenantId = tenant(req);
  const body = (req.body ?? {}) as { environmentId?: unknown; command?: unknown };
  const environmentId = typeof body.environmentId === 'string' ? body.environmentId.trim() : '';
  const command = body.command as SpatialCommand | undefined;
  if (!environmentId || !command || typeof command.intent !== 'string' || !command.focus) {
    return res.status(400).json({ ok: false, error: 'environmentId and command{intent, focus} are required' });
  }
  const graph = loadScene(tenantId, environmentId);
  if (!graph) return res.status(404).json({ ok: false, error: 'environment not found' });

  let result = runSpatialTurn(graph, command);
  let escalated = false;
  // Deterministic-first, model-surgical: only when the deterministic style map couldn't
  // resolve a restyle intent do we call the local model, then re-run through the SAME
  // engine with the resolved style so there is one execution + governance path.
  // Gate escalation on the EFFECTIVE (inferred) skill — mirror the engine's own inference
  // (spatial-exploration-engine.ts) so a "move" intent with no explicit skill is never
  // force-re-run as a restyle (which would recolour and durably save the wrong object).
  const inferredSkill = command.skill ?? (/\b(move|put|place|relocate|reposition)\b/i.test(command.intent) ? 'move' : 'restyle');
  if (!result.ok && result.reason === 'INTENT_NEEDS_LLM' && result.resolvedObjectId && inferredSkill === 'restyle') {
    const style = await planStyleWithLlm(command.intent);
    if (style) { escalated = true; result = runSpatialTurn(graph, { ...command, skill: 'restyle', args: { ...(command.args ?? {}), style } }); }
  }

  if (result.ok && result.delta) {
    saveScene(tenantId, graph); // persist the mutated compact state
    appendTurnHistory(tenantId, environmentId, { objectId: result.resolvedObjectId, delta: result.delta, escalatedToModel: escalated });
  }
  res.json({ ok: result.ok, data: { ...result, escalatedToModel: escalated } });
});

spatialRouter.get('/environment/:id/history', (req, res) => {
  res.json({ ok: true, data: { history: getTurnHistory(tenant(req), String(req.params.id)) } });
});

// ── CODE environment — the same loop over a codebase ──────────────────────────
// Seed a file (source becomes a "scene" of code symbols), then point at a symbol and say
// "rename it to X" / "add a field Y" — a deterministic AST refactor is applied and the
// changed source returned as a compact delta. Wires the local-coding-runtime.
spatialRouter.post('/code/environment', (req, res) => {
  const tenantId = tenant(req);
  const body = (req.body ?? {}) as { environmentId?: unknown; fileName?: unknown; source?: unknown };
  const environmentId = typeof body.environmentId === 'string' ? body.environmentId.trim() : '';
  const source = typeof body.source === 'string' ? body.source : '';
  if (!environmentId || !source) return res.status(400).json({ ok: false, error: 'environmentId (string) and source (string) are required' });
  const scene: CodeScene = { environmentId, fileName: typeof body.fileName === 'string' ? body.fileName : 'file.ts', source, symbols: extractSymbols(source) };
  saveCodeScene(tenantId, scene);
  res.json({ ok: true, data: { environmentId, fileName: scene.fileName, symbols: scene.symbols } });
});

spatialRouter.get('/code/environments', (req, res) => {
  res.json({ ok: true, data: { environments: listCodeScenes(tenant(req)) } });
});

spatialRouter.get('/code/environment/:id', (req, res) => {
  const scene = loadCodeScene(tenant(req), String(req.params.id));
  if (!scene) return res.status(404).json({ ok: false, error: 'code environment not found' });
  res.json({ ok: true, data: scene });
});

spatialRouter.post('/code/turn', (req, res) => {
  const tenantId = tenant(req);
  const body = (req.body ?? {}) as { environmentId?: unknown; command?: unknown };
  const environmentId = typeof body.environmentId === 'string' ? body.environmentId.trim() : '';
  const command = body.command as CodeCommand | undefined;
  if (!environmentId || !command || typeof command.intent !== 'string' || !command.focus) {
    return res.status(400).json({ ok: false, error: 'environmentId and command{intent, focus} are required' });
  }
  const scene = loadCodeScene(tenantId, environmentId);
  if (!scene) return res.status(404).json({ ok: false, error: 'code environment not found' });
  const result = runCodeTurn(scene, command);
  if (result.ok && result.delta) saveCodeScene(tenantId, scene);
  res.json({ ok: result.ok, data: result });
});
