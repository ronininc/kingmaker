// REAL engine executors for multi-engine productions.
//
// production-jobs.ts owns the orchestration (decomposition, dependency order,
// honest status). This module is the only place that actually calls Titan,
// CodeGen and Fabrication, so the spine stays unit-testable while the real
// engines run here.
//
// Every executor obeys the same contract: return { ok, artifact } only when the
// engine genuinely produced something, and { ok:false, reason } with a truthful
// reason otherwise. An executor NEVER reports success for a degraded or absent
// artifact — production-jobs then skips downstream work rather than building on
// a phantom input.

import type { EngineExecutor, ProductionEngine, StageResult } from './production-jobs.js';
import { produceTitanMediaArtifact } from './titan-media-production.js';
import { runGovernedCodeGeneration } from './codegen-core.js';
import { qualifyStlTopologyLocally } from './fabrication-stl-topology.js';
import { upstreamArtifacts, codegenArtifactResult } from './production-artifact-contract.js';

// ── TITAN ──────────────────────────────────────────────────────────────────
// Renders the visual production. Titan already refuses media kinds it cannot
// genuinely produce (generative image/video need a GPU + weights this host does
// not have), and that refusal is surfaced verbatim rather than smoothed over.
export const titanExecutor: EngineExecutor = async (stage, job, signal): Promise<StageResult> => {
  const upstream = upstreamArtifacts(job, stage);
  // Honour cooperative cancellation. produceTitanMediaArtifact threads `signal` down to
  // runBlender, which SIGKILLs the whole DETACHED render process group on abort (see
  // render-process-stop.ts) — so a cancelled Titan render leaves no orphan Blender (or
  // its children) behind. This is the executor's half of the no-orphan contract that the
  // spine's AbortSignal was plumbed for.
  if (signal?.aborted) return { ok: false, reason: 'cancelled by operator before the Titan render started' };
  try {
    const result = await produceTitanMediaArtifact({
      mediaKind: 'scene_preview_png',
      tenantId: job.tenantId,
      scene: { title: job.request.slice(0, 120), summary: job.request.slice(0, 400) } as never,
      // Supply the source reference; visual fidelity needs a separate render proof.
      sourceUrl: upstream.FABRICATION,
      signal,
    });
    const path = result?.artifact?.artifactPath ?? result?.artifact?.artifactUrl ?? null;
    if (result?.productionStatus === 'PRODUCED' && path) return { ok: true, artifact: String(path) };
    return {
      ok: false,
      reason: String(result?.failureReason || `Titan did not produce this media kind (status ${result?.productionStatus ?? 'unknown'})`),
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Titan render threw' };
  }
};

// ── FABRICATION ────────────────────────────────────────────────────────────
// Qualifies supplied mesh topology. Structured text-to-geometry is implemented
// separately; this production executor currently requires an existing mesh.
export const fabricationExecutor: EngineExecutor = async (_stage, job): Promise<StageResult> => {
  const supplied = String((job as { sourceMeshPath?: string }).sourceMeshPath ?? '').trim();
  if (!supplied) {
    return {
      ok: false,
      reason: 'No source mesh supplied. This production executor requires an existing mesh; structured text-to-geometry is a separate lane.',
    };
  }
  try {
    const qualified = await qualifyStlTopologyLocally(supplied);
    if (!qualified.ok) return { ok: false, reason: `Invalid source mesh: ${qualified.reason}` };
    // Manifold with no boundary edges is the real watertight test. A mesh that
    // fails it is refused rather than passed downstream as usable geometry.
    const { manifold, boundaryEdges, nonManifoldEdges, triangles } = qualified.topology;
    if (manifold && boundaryEdges === 0) return { ok: true, artifact: supplied };
    return { ok: false, reason: `Mesh is not watertight: ${boundaryEdges} boundary edge(s), ${nonManifoldEdges} non-manifold edge(s) across ${triangles} triangles.` };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Fabrication qualification threw' };
  }
};

// ── CODEGEN ────────────────────────────────────────────────────────────────
// Builds the surface that presents the production, embedding whatever the other
// engines actually produced.
export const codegenExecutor: EngineExecutor = async (stage, job): Promise<StageResult> => {
  const upstream = upstreamArtifacts(job, stage);
  const embeds = Object.entries(upstream).map(([engine, path]) => `${engine}: ${path}`).join('; ');
  try {
    const result = await runGovernedCodeGeneration({
      tenantId: job.tenantId,
      userId: 'production-job',
      prompt: embeds ? `${job.request}\n\nEmbed these produced artifacts: ${embeds}` : job.request,
      // A readable name from the REQUEST — the job id is an internal handle and
      // must never become the customer-visible site title.
      // A STORE NAME, not a sentence fragment. Take the words BEFORE the first
      // commerce noun ("storefront", "store", "shop"…) so
      // "Ronin Tech storefront for smart glasses, watches" becomes "Ronin Tech".
      projectName: (() => {
        const cleaned = job.request.replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
        const cut = cleaned.split(/\b(?:storefront|store|shop|showroom|site|website|dropshipping|ecommerce)\b/i)[0].trim();
        const name = (cut || cleaned).split(' ').filter(Boolean).slice(0, 4).join(' ');
        return name.slice(0, 48) || 'Storefront';
      })(),
      promptOrigin: 'system',
    } as never);
    return codegenArtifactResult(result);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'CodeGen threw' };
  }
};

export const productionExecutors: Record<ProductionEngine, EngineExecutor> = {
  TITAN: titanExecutor,
  FABRICATION: fabricationExecutor,
  CODEGEN: codegenExecutor,
};
