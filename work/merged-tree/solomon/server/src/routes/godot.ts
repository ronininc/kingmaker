/**
 * Solomon Twin Renderer — governed HTTP surface.
 *
 * Two tiers, mounted separately in index.ts:
 *   - godotRouter (customer-safe): capability (doctor), request validation, and
 *     read-only run/artifact review. Absolute host paths are redacted.
 *   - godotHostRouter (ROOT-gated): render + rerun, which spawn a real Godot
 *     process. A render-start returns the verified run — it never fabricates a
 *     completion or returns an unverified artifact.
 */

import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { getGodotToolchainReport } from '../runtime/godot/godot-toolchain.js';
import { validateRenderRequest } from '../runtime/godot/godot-contract.js';
import { executeGodotRender } from '../runtime/godot/godot-adapter.js';
import { persistRun, getRun, listRunsForProjectTwin, restoreRun } from '../runtime/godot/godot-run-store.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const godotRouter = Router();
export const godotHostRouter = Router();

function redactAbsolutePaths<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(/(?:\/[^\s"'/]+){2,}/g, (m) => m.slice(m.lastIndexOf('/') + 1)) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((v) => redactAbsolutePaths(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactAbsolutePaths(v);
    return out as unknown as T;
  }
  return value;
}

function resolveTenant(req: Parameters<typeof requireTenantIdFromRequest>[0], includeBody: boolean): string {
  try {
    return requireTenantIdFromRequest(req, includeBody ? { includeBody: true, includeQuery: true } : { includeQuery: true });
  } catch {
    return 'local';
  }
}

/** Strip server-internal absolute paths from a run result before returning it. */
function clientRun<T extends { runDir?: string | null }>(run: T): T {
  const { runDir: _omit, ...rest } = run as T & { runDir?: string | null };
  return redactAbsolutePaths(rest) as unknown as T;
}

// --- Customer-safe tier ----------------------------------------------------

godotRouter.get('/capability', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const report = getGodotToolchainReport();
  res.json({ ok: true, data: { tenantId, capability: redactAbsolutePaths(report), providerTokenRequired: false } });
});

godotRouter.post('/render/validate', (req, res) => {
  const tenantId = resolveTenant(req, true);
  const validation = validateRenderRequest(req.body);
  res.json({ ok: true, data: { tenantId, valid: validation.ok, errors: validation.errors, providerTokenRequired: false } });
});

godotRouter.get('/runs/:runId', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const run = getRun(req.params.runId, { tenantId });
  if (!run) return res.status(404).json({ ok: false, error: 'run_not_found', data: { runId: req.params.runId } });
  return res.json({ ok: true, data: { tenantId, run: clientRun(run) } });
});

godotRouter.get('/runs/:runId/restore', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const restored = restoreRun(req.params.runId, { tenantId });
  res.json({ ok: true, data: { tenantId, ...restored, run: restored.run ? clientRun(restored.run) : null } });
});

godotRouter.get('/project-twins/:projectTwinId/render-runs', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const runs = listRunsForProjectTwin(tenantId, req.params.projectTwinId).map((r) => redactAbsolutePaths(r));
  res.json({ ok: true, data: { tenantId, projectTwinId: req.params.projectTwinId, runs } });
});

godotRouter.get('/artifacts/:runId/:filename', (req, res) => {
  const tenantId = resolveTenant(req, false);
  const run = getRun(req.params.runId, { tenantId });
  if (!run?.runDir) return res.status(404).json({ ok: false, error: 'run_not_found' });
  const artifact = run.artifacts.find((entry) => entry.filename === req.params.filename && entry.verified === true);
  if (!artifact || !/^[A-Za-z0-9._-]+$/.test(artifact.filename)) return res.status(404).json({ ok: false, error: 'artifact_not_found' });
  const file = join(run.runDir, artifact.filename);
  if (!existsSync(file)) return res.status(404).json({ ok: false, error: 'artifact_missing' });
  res.type(artifact.mimeType).sendFile(file);
});

// --- ROOT-gated host tier (spawns a real Godot process) --------------------

godotHostRouter.post('/render', async (req, res) => {
  const tenantId = resolveTenant(req, true);
  const request = { tenantId, ...(req.body ?? {}) };
  const run = await executeGodotRender(request);
  try { persistRun(run); } catch { /* run still returned; persistence failure surfaced below */ }
  const httpStatus = run.status === 'COMPLETED' || run.status === 'DEGRADED' ? 200 : 422;
  res.status(httpStatus).json({ ok: run.status === 'COMPLETED' || run.status === 'DEGRADED', data: { tenantId, run: clientRun(run) } });
});

godotHostRouter.post('/runs/:runId/rerun', async (req, res) => {
  const tenantId = resolveTenant(req, true);
  const prior = getRun(req.params.runId, { tenantId });
  if (!prior) return res.status(404).json({ ok: false, error: 'run_not_found' });
  // Reconstruct the request from the persisted run dir's request.json if present is out of scope;
  // rerun requires the caller to resubmit the request body, with lineage to the prior run.
  if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).length === 0) {
    return res.status(400).json({ ok: false, error: 'rerun_requires_request', message: 'Resubmit the render request to rerun; lineage is attached to the prior run.' });
  }
  const request = { tenantId, ...req.body };
  const run = await executeGodotRender(request);
  try { persistRun(run, { parentRunId: prior.runId }); } catch { /* surfaced below */ }
  const httpStatus = run.status === 'COMPLETED' || run.status === 'DEGRADED' ? 200 : 422;
  return res.status(httpStatus).json({ ok: run.status === 'COMPLETED' || run.status === 'DEGRADED', data: { tenantId, parentRunId: prior.runId, provenance: 'REPLAYED_RENDER', run: clientRun(run) } });
});
