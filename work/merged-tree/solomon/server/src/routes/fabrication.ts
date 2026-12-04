/**
 * Fabrication Beta Routes — POST /api/fabrication/*
 *
 * Three-gate stateful workflow:
 *   POST /start                          — create session from concept
 *   POST /session/:id/link-files         — attach uploaded file catalog IDs
 *   POST /session/:id/search-decision    — approve or deny market search
 *   POST /session/:id/execute            — final gate: generate all outputs
 *   GET  /session/:id                    — read session state and outputs
 *   GET  /                               — list sessions for tenant
 *
 * BETA: This feature is gated. Only available to authenticated ROOT sessions.
 * All endpoints return { ok, beta: true, data } or { ok: false, error }.
 */
import { Router, Request, Response } from 'express';
import { listFilesForTenant } from '../storage/file-catalog.js';
import { getFileCatalogEntry } from '../storage/file-catalog.js';
import { appendLedger } from '../storage/ledger.js';
import {
  createFabricationSession,
  getFabricationSession,
  updateFabricationSession,
  listFabricationSessions,
} from '../storage/fabrication-sessions.js';
import {
  classifyFabricationType,
  classifyFabricationIntent,
  detectSafetyCritical,
  getRequiredFiles,
  checkFileSufficiency,
  buildAssessmentNotes,
  generateFabricationOutputs,
} from '../runtime/fabrication-workflow.js';
import type { FabricationIntent, FabricationSessionState } from '../storage/fabrication-sessions.js';
import { evaluateMetaPolicy } from '../runtime/control-plane/meta-policy.js';
import { evaluateCapabilityPermission } from '../runtime/control-plane/permission-matrix.js';
import { publishSystemEvent } from '../runtime/control-plane/event-bus.js';
import { startDeterministicWorkflow, advanceDeterministicWorkflow } from '../runtime/control-plane/workflow-engine.js';
import { transitionDeterministicState } from '../runtime/control-plane/state-machine.js';
import { evaluateHardwareSafety } from '../runtime/control-plane/hardware-safety.js';
import { assessEconomicFeasibility } from '../runtime/control-plane/economic-feasibility.js';
import { logger } from '../utils/logging.js';
import type { PromptOrigin, PromptSurfaceOrigin } from '../../../contracts/types.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { persistFabricationProjectTwin, readProjectTwinForSource } from '../runtime/project-twin-runtime.js';
import { fabricationToolchainInventory, generateOpenScadEnclosureAdmitted, qualifyImportedStl } from '../runtime/fabrication-toolchain.js';
import { FABRICATION_RESOURCE_POLICY, fabricationResourceCatalog } from '../runtime/fabrication-resource-catalog.js';
import { detectManifoldAdapter, generateManifoldEnclosure } from '../runtime/fabrication-manifold.js';
import { generateGeometryFromPrompt } from '../runtime/fabrication-text-to-geometry.js';
import { assessCreationSafely } from '../runtime/dangerous-creation-detector.js';
import { runFabricationRoboticsNative, type NativeRoboticsSpec } from '../runtime/fabrication-robotics-runtime.js';
import { registerIssuedSimReceipt, resolveIssuedSimReceiptRecord } from '../runtime/fabrication/sim-receipt-registry.js';
import {
  dispatchFabricationAdapterAction,
  interlockGeometryLane,
  resolveRealMachineLicenseScope,
  type FabricationAdapterKind,
  type FabricationExecutionAdapterManifest,
  type FabricationExecutionMode,
} from '../runtime/fabrication-execution-adapters.js';
import { compileHumanCreativeDirection, nextHumanCreativeQuestion } from '../runtime/human-creative-direction.js';
import { getHumanCreativeIntake, saveHumanCreativeAnswers } from '../runtime/human-creative-direction-store.js';

export const fabricationRouter = Router();

// The cockpit uses the same one-question-at-a-time intake for CAD and Digital
// Twin work. Answers are operator-authored, revisioned and durable; models may
// add factual references but cannot fill these creative/engineering decisions.
fabricationRouter.post('/creative-intake/next', (req, res) => {
  try {
    res.json({ ok: true, data: nextHumanCreativeQuestion({ kind: 'fabrication digital twin', subject: req.body?.subject, answers: req.body?.answers }) });
  } catch (error) { res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'FABRICATION_INTAKE_FAILED' }); }
});

fabricationRouter.post('/creative-intake/compile', (req, res) => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  try {
    const taskId = String(req.body?.taskId ?? '').trim();
    if (!taskId) throw new Error('HUMAN_CREATIVE_TASK_INVALID');
    const humanDirection = compileHumanCreativeDirection(req.body?.answers ?? {}, 'fabrication');
    const persisted = saveHumanCreativeAnswers({ tenantId, taskId, domain: 'fabrication', answers: req.body?.answers ?? {} });
    res.json({ ok: true, data: { humanDirection, persisted, digitalTwinAuthority: 'OPERATOR_RESPONSES', modelMayFillMissingCreativeDecisions: false } });
  } catch (error) { res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'FABRICATION_INTAKE_FAILED' }); }
});

fabricationRouter.get('/creative-intake/:taskId', (req, res) => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  try { res.json({ ok: true, data: getHumanCreativeIntake(tenantId, req.params['taskId']) }); }
  catch (error) { res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'FABRICATION_INTAKE_FAILED' }); }
});

fabricationRouter.get('/toolchain', (_req, res) => res.json({
  ok: true,
  adapters: fabricationToolchainInventory(),
  resourceSelectionPolicy: FABRICATION_RESOURCE_POLICY,
  resources: fabricationResourceCatalog(),
}));

fabricationRouter.post('/cad-preview', async (req, res) => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  const spec = {
    tenantId,
    artifactId: String(req.body?.artifactId ?? `enclosure-${Date.now()}`),
    widthMm: req.body?.widthMm,
    depthMm: req.body?.depthMm,
    heightMm: req.body?.heightMm,
    wallMm: req.body?.wallMm,
  };
  try {
    // Geometry lanes pass through the SAME live interlock (SIMULATION mode) before any work.
    const interlock = interlockGeometryLane('cad-preview');
    if (interlock.status !== 'SIMULATION_READY') {
      res.status(403).json({ ok: false, state: 'GOVERNANCE_BLOCKED', reason: interlock.blockers.join(',') });
      return;
    }
    // Prefer the headless-reliable Apache-2.0 Manifold WASM lane when installed (it cannot hang);
    // OpenSCAD remains the fallback: health-probed, ADMITTED through the heavy-job door, bounded with
    // process-group kill on a hang, and its STL re-measured before it is returned.
    // `engine: 'openscad'` asks for the OpenSCAD lane explicitly.
    if (req.body?.engine !== 'openscad' && detectManifoldAdapter().available) {
      const manifoldResult = await generateManifoldEnclosure(spec);
      if (manifoldResult.ok) { res.status(200).json(manifoldResult); return; }
      // Manifold present but did not produce a verified mesh — degrade truthfully to OpenSCAD below.
    }
    const result = await generateOpenScadEnclosureAdmitted(spec);
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) { res.status(400).json({ ok: false, state: 'INVALID_SPECIFICATION', reason: (error as Error).message }); }
});

/**
 * POST /api/fabrication/text-to-geometry — deterministic text->geometry CAD lane.
 *
 * Turns a structured text prompt (e.g. "a 20mm cube with a 5mm hole through the center")
 * into real geometry via the existing Manifold CSG stack. Parsing is a deterministic
 * structured-prompt grammar, not free-form NL. Never actuates a machine: if the prompt
 * itself requests real-machine actuation, that is reported back HELD, not performed.
 */
fabricationRouter.post('/text-to-geometry', async (req, res) => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  try {
    const result = await generateGeometryFromPrompt({
      tenantId,
      artifactId: String(req.body?.artifactId ?? `geometry-${Date.now()}`),
      prompt: req.body?.prompt,
    });
    const status = result.ok
      ? 200
      : result.state === 'UNPARSEABLE_PROMPT' || result.state === 'INVALID_SPECIFICATION'
        ? 400
        : 409;
    res.status(status).json(result);
  } catch (error) {
    res.status(400).json({ ok: false, state: 'INVALID_SPECIFICATION', reason: (error as Error).message });
  }
});

fabricationRouter.post('/mesh-qualification', async (req, res) => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  try {
    const result = await qualifyImportedStl({
      tenantId,
      artifactId: String(req.body?.artifactId ?? `mesh-${Date.now()}`),
      sourcePath: String(req.body?.sourcePath ?? ''),
      transform: req.body?.transform,
    });
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) { res.status(409).json({ ok: false, state: 'FAILED', reason: (error as Error).message }); }
});

/**
 * POST /api/fabrication/adapter/dispatch — the LIVE device/adapter action path.
 *
 * Every device-bound / fabrication-adapter action is routed through the governance
 * interlock (dispatchFabricationAdapterAction), fail-closed, before any adapter work
 * happens. A disallowed action (e.g. REAL_MACHINE mode on a simulation-only adapter with
 * no signed safety proof) is blocked here, never actuated, and the decision is audited.
 */
fabricationRouter.post('/adapter/dispatch', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  const userId = (req.body?.userId as string) || (req.headers['x-user-id'] as string) || 'unknown';

  const mode: FabricationExecutionMode = req.body?.mode === 'REAL_MACHINE' ? 'REAL_MACHINE' : 'SIMULATION';
  const operatorConfirmed = req.body?.operatorConfirmed === true;
  const manifest = buildAdapterManifest(req.body?.adapter);

  try {
    // Defence-in-depth: a real-machine action additionally requires the hardware-readiness
    // capability gate. Simulation is a safe, no-actuation lane.
    const permissionDecision = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey: 'device.fabrication.adapter',
      hardwareState: mode === 'REAL_MACHINE' ? (req.body?.hardwareState === 'READY' ? 'READY' : 'UNAVAILABLE') : 'READY',
    });
    if (permissionDecision.outcome === 'BLOCKED') {
      appendFabricationAudit({
        tenantId,
        userId,
        action: 'adapter.dispatch.permission-blocked',
        requestPayload: { adapterId: manifest.adapterId, kind: manifest.kind, mode },
        responsePayload: { outcome: permissionDecision.outcome, reasonCode: permissionDecision.reasonCode },
      });
      res.status(403).json({ ok: false, beta: true, error: permissionDecision.reasonCode, permissionDecisionId: permissionDecision.id });
      return;
    }

    // The governance interlock — fail closed. Nothing is actuated by this repository.
    // A REAL_MACHINE request must name a sim-before-real receipt this server issued (below); its
    // hash is re-derived by the interlock as well. A JSON-safe CNC pocket job (optional)
    // turns the simulation dry-run into a real, hashed, round-trip-verified G-code plan.
    const rawJob = req.body?.job as Record<string, unknown> | undefined;
    const job = rawJob?.type === 'cnc-pocket' && rawJob.spec && rawJob.stock
      ? { type: 'cnc-pocket' as const, spec: rawJob.spec as never, stock: rawJob.stock as never }
      : null;
    // REAL_MACHINE: the license report is computed HERE from the installed toolchain tree; any
    // licenseScope in the request body is ignored (a client-computed hash is not a signature).
    const licenseScope = mode === 'REAL_MACHINE' ? resolveRealMachineLicenseScope() : null;
    // REAL_MACHINE: the sim receipt is likewise never taken from the body. The request only NAMES a
    // receipt (simReceiptSha256, or the hash inside a posted receipt); the interlock gets the copy THIS
    // server issued to THIS tenant via /robotics/plan, or the request is blocked as not server-issued.
    const requestedSimReceiptSha256: string | null = typeof req.body?.simReceiptSha256 === 'string'
      ? req.body.simReceiptSha256
      : typeof req.body?.simReceipt?.simReceiptSha256 === 'string' ? req.body.simReceipt.simReceiptSha256 : null;
    // The server's record also says which adapters the receipt was planned FOR (/robotics/plan adapterId).
    const issuedRecord = mode === 'REAL_MACHINE' && requestedSimReceiptSha256 ? resolveIssuedSimReceiptRecord(tenantId, requestedSimReceiptSha256) : null;
    const issuedSimReceipt = issuedRecord?.receipt ?? null;
    const simReceiptBinding: 'SERVER_ISSUED' | 'NOT_SERVER_ISSUED' | null = mode !== 'REAL_MACHINE' || !requestedSimReceiptSha256
      ? null
      : issuedSimReceipt ? 'SERVER_ISSUED' : 'NOT_SERVER_ISSUED';
    const simReceiptIssuedForAdapter = issuedRecord ? issuedRecord.adapterIds.includes(manifest.adapterId) : false;
    const dispatch = dispatchFabricationAdapterAction(manifest, {
      mode,
      operatorConfirmed,
      simReceipt: issuedSimReceipt,
      ...(simReceiptBinding ? { simReceiptBinding } : {}),
      ...(simReceiptBinding === 'SERVER_ISSUED' ? { simReceiptIssuedForAdapter } : {}),
      licenseScope,
      job,
    });
    const blocked = dispatch.status !== 'SIMULATION_READY';
    const licenseSummary = licenseScope
      ? {
          reportSha256: licenseScope.reportSha256,
          verified: licenseScope.license_scope_verified,
          transitiveAudited: licenseScope.transitiveAudited,
          packagesAudited: licenseScope.dependencies.length + licenseScope.transitive.length,
          blockers: licenseScope.blockers.slice(0, 20),
        }
      : null;

    const auditHash = appendFabricationAudit({
      tenantId,
      userId,
      action: 'adapter.dispatch',
      requestPayload: {
        adapterId: manifest.adapterId,
        kind: manifest.kind,
        mode,
        operatorConfirmed,
        simReceiptSha256: requestedSimReceiptSha256 ? requestedSimReceiptSha256.slice(0, 64) : null,
        simReceiptBinding,
        simReceiptIssuedForAdapter: simReceiptBinding === 'SERVER_ISSUED' ? simReceiptIssuedForAdapter : null,
        robotChainSha256: manifest.robotChainSha256 ?? null,
        licenseReportSha256: licenseScope?.reportSha256 ?? null,
      },
      responsePayload: {
        status: dispatch.status,
        actuated: dispatch.actuated,
        sentToMachine: dispatch.sentToMachine,
        blockers: dispatch.blockers,
        commandPlanSha256: dispatch.simulation?.commandPlanSha256 ?? null,
        machineProgramSha256: dispatch.governance.machineProgram?.commandPlanSha256 ?? null,
        licenseVerified: licenseScope?.license_scope_verified ?? null,
      },
    });

    res.status(blocked ? 403 : 200).json({
      ok: !blocked,
      beta: true,
      data: { dispatch, licenseScope: licenseSummary, permissionDecisionId: permissionDecision.id, auditHash },
    });
  } catch (err) {
    // A thrown adapter simulation (fail-closed double-check) must surface as blocked, never 200.
    logger.failClosed('fabrication', 'Adapter dispatch failed closed', err);
    res.status(403).json({ ok: false, beta: true, error: 'ADAPTER_DISPATCH_FAILED_CLOSED', message: (err as Error).message });
  }
});

/**
 * POST /api/fabrication/robotics/plan — native TS robotics plan/simulate lane.
 *
 * permission → governed dispatch (SIMULATION only, inside runFabricationRoboticsNative) →
 * audit. Chain → FK/IK → RRT-Connect → S-curve (or trapezoidal) trajectory → sim-before-real → URDF.
 * The sim receipt is REGISTERED as server-issued for this tenant — and for the adapterId the body names, if
 * any; /adapter/dispatch REAL_MACHINE only accepts receipts from that registry (a body-supplied receipt is
 * never trusted), issued for the dispatching adapter, whose simulated chain is the one the adapter declares.
 * Never actuates: the response carries actuated:false / sentToMachine:false on every path,
 * and a failed stage (unreachable target, no collision-free path, sim violation) is an honest
 * 409 with the stage's own evidence — never a fabricated plan.
 */
fabricationRouter.post('/robotics/plan', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;
  const userId = (req.body?.userId as string) || (req.headers['x-user-id'] as string) || 'unknown';

  try {
    // Planning/simulation is a no-actuation lane, so hardware readiness is not required here;
    // the capability is still decided + recorded by the permission matrix.
    const permissionDecision = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey: 'device.fabrication.robotics.plan',
      hardwareState: 'READY',
    });
    if (permissionDecision.outcome === 'BLOCKED') {
      appendFabricationAudit({
        tenantId,
        userId,
        action: 'robotics.plan.permission-blocked',
        requestPayload: {},
        responsePayload: { outcome: permissionDecision.outcome, reasonCode: permissionDecision.reasonCode },
      });
      res.status(403).json({ ok: false, beta: true, error: permissionDecision.reasonCode, permissionDecisionId: permissionDecision.id });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const spec: NativeRoboticsSpec = {
      tenantId,
      artifactId: String(body.artifactId ?? `robotics-${Date.now()}`).slice(0, 100),
      chain: body.chain as NativeRoboticsSpec['chain'],
      start: body.start as number[] | undefined,
      goal: (body.goal ?? {}) as NativeRoboticsSpec['goal'],
      environment: body.environment as NativeRoboticsSpec['environment'],
      seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : 1,
      dt: Number.isFinite(Number(body.dt)) && Number(body.dt) > 0 ? Number(body.dt) : undefined,
      // Omitted → the runtime picks the S-curve for a chain that declares jMax on every joint.
      profile: body.profile === 'scurve' || body.profile === 'trapezoidal' ? body.profile : undefined,
      persist: body.persist !== false,
    };
    const result = runFabricationRoboticsNative(spec);
    // The adapter this plan is FOR (optional). A receipt backs REAL_MACHINE only on an adapter it was issued for.
    const planAdapterId = typeof body.adapterId === 'string' && body.adapterId.trim() ? body.adapterId.trim().slice(0, 120) : null;
    // The receipt this server just computed becomes redeemable (by hash, for THIS tenant, on the named
    // adapter) at /adapter/dispatch — the only way a sim receipt can back a REAL_MACHINE request over HTTP.
    const issuedReceipt = result.sim ? registerIssuedSimReceipt(tenantId, result.sim, { persist: spec.persist !== false, adapterId: planAdapterId }) : null;

    const auditHash = appendFabricationAudit({
      tenantId,
      userId,
      action: 'robotics.plan',
      requestPayload: { chain: result.chain?.name ?? null, chainSha256: result.chain?.chainSha256 ?? null, seed: spec.seed, adapterId: planAdapterId },
      responsePayload: {
        state: result.state,
        produced: result.produced,
        actuated: result.actuated,
        sentToMachine: result.sentToMachine,
        receiptSha256: result.receiptSha256,
        simReceiptSha256: result.sim?.simReceiptSha256 ?? null,
        simReceiptIssued: issuedReceipt !== null,
        simReceiptIssuedForAdapterIds: issuedReceipt?.adapterIds ?? [],
        pathSha256: result.plan?.pathSha256 ?? null,
      },
    });

    // Keep the HTTP response bounded: full samples / command plan live in the persisted artifacts.
    const trajectory = result.trajectory
      ? { ...result.trajectory, samples: undefined, sampleCount: result.trajectory.samples.length }
      : null;
    const governance = result.governance
      ? {
          ...result.governance,
          simulation: result.governance.simulation
            ? { ...result.governance.simulation, commandPlan: result.governance.simulation.commandPlan.slice(0, 20), commandPlanLines: result.governance.simulation.commandPlan.length }
            : null,
        }
      : null;
    const status = result.produced ? 200 : result.state === 'GOVERNANCE_BLOCKED' ? 403 : result.state === 'INVALID_SPECIFICATION' ? 400 : 409;
    res.status(status).json({
      ok: result.produced,
      beta: true,
      data: { ...result, trajectory, governance, simReceiptIssuedForAdapterIds: issuedReceipt?.adapterIds ?? [], permissionDecisionId: permissionDecision.id, auditHash },
    });
  } catch (err) {
    logger.failClosed('fabrication', 'Robotics plan failed closed', err);
    res.status(409).json({ ok: false, beta: true, error: 'ROBOTICS_PLAN_FAILED_CLOSED', message: (err as Error).message, actuated: false, sentToMachine: false });
  }
});

function buildAdapterManifest(raw: unknown): FabricationExecutionAdapterManifest {
  const body = (raw ?? {}) as Record<string, unknown>;
  const kind: FabricationAdapterKind = body.kind === 'THREE_D_PRINTER' || body.kind === 'ROBOTIC_SYSTEM'
    ? body.kind
    : 'CNC';
  const trustLevel: FabricationExecutionAdapterManifest['trustLevel'] =
    body.trustLevel === 'SAFETY_VERIFIED' || body.trustLevel === 'LAB_SIMULATION' ? body.trustLevel : 'UNTRUSTED';
  const machineEndpoint = typeof body.machineEndpoint === 'string' && body.machineEndpoint.trim() ? body.machineEndpoint.trim() : null;
  const safetyProofId = typeof body.safetyProofId === 'string' && body.safetyProofId.trim() ? body.safetyProofId.trim() : null;
  // A robot adapter declares the chain it IS (canonical sha256, as /robotics/plan reports it); anything but a
  // bare 64-hex digest is treated as undeclared (ROBOT_CHAIN_UNDECLARED for REAL_MACHINE).
  const robotChainSha256 = typeof body.robotChainSha256 === 'string' && /^[0-9a-f]{64}$/.test(body.robotChainSha256) ? body.robotChainSha256 : null;
  return {
    adapterId: String(body.adapterId ?? '').slice(0, 120),
    kind,
    label: String(body.label ?? `${kind} adapter`).slice(0, 200),
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.map((entry) => String(entry)).slice(0, 32) : [],
    // Fail-closed defaults: an unspecified adapter is treated as simulation-only and untrusted.
    simulationOnly: body.simulationOnly !== false,
    machineEndpoint,
    safetyProofId,
    trustLevel,
    ...(kind === 'ROBOTIC_SYSTEM' ? { robotChainSha256 } : {}),
  };
}

const FABRICATION_CORE_ACTION = 'fabrication.core';

const BETA_LABEL = 'BETA — fabrication workflow is in active development. Outputs are derived from uploaded files. Review before operational use.';

// ── Helper ─────────────────────────────────────────────────────────────────────

function requireTenant(req: Request, res: Response): string | null {
  try {
    return requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
  } catch (error) {
    res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: (error as Error).message });
    return null;
  }
}

function appendFabricationAudit(params: {
  tenantId: string;
  userId: string;
  action: string;
  requestPayload: Record<string, unknown>;
  responsePayload: Record<string, unknown>;
}): string {
  return appendLedger({
    tenantId: params.tenantId,
    userId: params.userId,
    requestPayload: {
      coreCapability: FABRICATION_CORE_ACTION,
      action: params.action,
      ...params.requestPayload,
    },
    responsePayload: params.responsePayload,
    recordType: 'ACTION',
  }).hash;
}

// ── POST /api/fabrication/start ────────────────────────────────────────────────

fabricationRouter.post('/start', async (req: Request, res: Response): Promise<void> => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  const userId  = (req.body?.userId  as string) || (req.headers['x-user-id'] as string) || 'unknown';
  const concept = (req.body?.concept as string | undefined)?.trim();
  const promptOrigin: PromptOrigin = req.body?.promptOrigin === 'voice' ? 'voice' : 'typed';
  const surfaceOrigin: PromptSurfaceOrigin = req.body?.surfaceOrigin === 'advanced_workspace'
    ? 'advanced_workspace'
    : 'fabrication';

  if (!concept || concept.length < 10) {
    res.status(400).json({ ok: false, error: 'concept is required (minimum 10 characters)' });
    return;
  }

  try {
    const permissionDecision = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey: 'fabrication.start',
    });
    if (permissionDecision.outcome === 'BLOCKED') {
      res.status(403).json({ ok: false, error: permissionDecision.reasonCode });
      return;
    }
    const policyDecision = evaluateMetaPolicy({
      tenantId,
      userId,
      subjectType: 'fabrication_session',
      subjectId: concept,
      policyDomain: 'governed_inquiry',
      input: {
        promptLength: concept.length,
        requestedOnline: false,
        internetMode: 'OFFLINE_LOCAL_ONLY',
      },
    });
    if (policyDecision.outcome === 'BLOCKED') {
      res.status(403).json({ ok: false, error: policyDecision.reasonCode, message: policyDecision.detailPlain });
      return;
    }
    // Mass-harm screen on the real fabrication concept. Distinct from detectSafetyCritical
    // below, which grades how carefully a legitimate part must be built; this asks whether the
    // thing being built could harm many people. It does NOT gate the session — the runtime is
    // not given the power to refuse creation — it ESCALATES to Ronin Inc for human review and
    // records the referral alongside the session.
    const creationReview = assessCreationSafely({
      engine: 'fabrication',
      description: concept,
      tenantHint: tenantId,
    });

    // Classify fabrication type + intent + safety-critical status from concept
    const fabricationType = classifyFabricationType(concept);
    const requiredFiles   = getRequiredFiles(fabricationType);

    const explicitIntent: FabricationIntent | undefined =
      req.body?.intent === 'PLAN_ONLY' ? 'PLAN_ONLY'
      : req.body?.intent === 'BUILD_READY' ? 'BUILD_READY'
      : undefined;
    const { intent, reason: intentReason } = classifyFabricationIntent(concept, explicitIntent);
    const safety = detectSafetyCritical(concept);

    // Check which files are already uploaded for this tenant
    const allFiles  = listFilesForTenant(tenantId);
    const usable    = allFiles.filter(
      (f) => f.ingestionStatus === 'EXTRACTED' || f.ingestionStatus === 'PARTIALLY_EXTRACTED',
    );
    const sufficiency   = checkFileSufficiency(requiredFiles, usable, intent);
    const sessionState  = sufficiency.sufficient ? 'MARKET_SEARCH_PENDING' : 'FILES_AWAITED';
    const assessmentNotes = buildAssessmentNotes(concept, fabricationType, usable, sufficiency, intent, safety);

    const session = createFabricationSession({
      tenantId,
      userId,
      concept,
      fabricationType,
      sessionState,
      requiredFiles,
      linkedFileIds:     usable.map((f) => f.id),
      assessmentNotes,
      missingFileLabels: sufficiency.missingLabels,
      intent,
      intentReason,
      safetyCritical:    safety.safetyCritical,
      safetyCategory:    safety.category,
    });
    const workflow = startDeterministicWorkflow({
      tenantId,
      workflowType: 'fabrication',
      subjectType: 'fabrication_session',
      subjectId: session.id,
      checkpoint: { promptOrigin, surfaceOrigin },
    });
    const event = await publishSystemEvent({
      tenantId,
      userId,
      eventType: 'fabrication.started',
      workflowId: workflow.id,
      payload: {
        sessionId: session.id,
        fabricationType,
        promptOrigin,
        surfaceOrigin,
      },
      idempotencyKey: `fabrication-start:${tenantId}:${userId}:${session.id}`,
    });
    transitionDeterministicState({
      tenantId,
      actorId: userId,
      authorityMode: 'CLIENT',
      stateMachine: 'fabrication',
      entityType: 'fabrication_session',
      entityId: session.id,
      previousState: 'NONE',
      nextState: 'REQUESTED',
      reason: 'Fabrication request entered the control plane.',
      workflowId: workflow.id,
      eventId: event.event.id,
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
    });
    const finalStateTransition = transitionDeterministicState({
      tenantId,
      actorId: userId,
      authorityMode: 'CLIENT',
      stateMachine: 'fabrication',
      entityType: 'fabrication_session',
      entityId: session.id,
      previousState: 'REQUESTED',
      nextState: 'UPLOAD_CONTEXT_VALIDATED',
      reason: 'Fabrication inputs and uploaded context were validated.',
      workflowId: workflow.id,
      eventId: event.event.id,
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'request_intake',
      status: 'COMPLETED',
      result: {
        sessionId: session.id,
        sessionState,
      },
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'file_validation',
      status: 'COMPLETED',
      result: {
        missingFileLabels: sufficiency.missingLabels,
      },
    });
    const auditHash = appendFabricationAudit({
      tenantId,
      userId,
      action: 'session.start',
      requestPayload: { concept, fabricationType, promptOrigin, surfaceOrigin },
      responsePayload: {
        sessionId: session.id,
        sessionState,
        missingFileLabels: sufficiency.missingLabels,
        // Category + marker count only — never the concept text or any customer data.
        dangerousCreationReview: {
          assessed: creationReview.assessed,
          escalated: creationReview.escalated,
          category: creationReview.category ?? null,
          markerCount: creationReview.markers.length,
          reason: creationReview.reason,
        },
      },
    });

    logger.audit('fabrication', 'Session started', {
      sessionId: session.id,
      tenantId,
      fabricationType,
      sessionState,
      filesPresent: usable.length,
      auditHash,
    });
    const projectTwin = persistFabricationProjectTwin({
      session,
      auditHash,
      workflowId: workflow.id,
      eventId: event.event.id,
    });

    res.json({
      ok:    true,
      beta:  true,
      label: BETA_LABEL,
      data: {
        session,
        auditHash,
        policyDecisionId: policyDecision.id,
        permissionDecisionId: permissionDecision.id,
        workflowId: workflow.id,
        eventId: event.event.id,
        stateTransitionId: finalStateTransition.id,
        projectTwin,
        dangerousCreationReview: {
          assessed: creationReview.assessed,
          escalated: creationReview.escalated,
          ...(creationReview.category ? { category: creationReview.category } : {}),
          reason: creationReview.reason,
        },
        prompt: buildPrompt(session.sessionState, sufficiency.missingLabels, requiredFiles, session.intent, session.safetyCritical),
      },
    });
  } catch (err) {
    logger.failClosed('fabrication', 'Start failed', err);
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

// ── POST /api/fabrication/session/:id/link-files ───────────────────────────────

fabricationRouter.post('/session/:id/link-files', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  const session = getFabricationSession(req.params['id']!);
  if (!session || session.tenantId !== tenantId) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }

  if (session.sessionState === 'DONE') {
    res.status(400).json({ ok: false, error: 'Session is already complete' });
    return;
  }

  const fileIds = req.body?.fileIds as string[] | undefined;
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    res.status(400).json({ ok: false, error: 'fileIds must be a non-empty array of file catalog IDs' });
    return;
  }

  try {
    // Validate that each ID belongs to this tenant
    const validEntries = fileIds.map((id) => {
      const entry = getFileCatalogEntry(tenantId, id);
      if (!entry) {
        throw new Error(`File not found or wrong tenant: ${id}`);
      }
      return entry;
    });

    const merged    = [...new Set([...session.linkedFileIds, ...fileIds])];
    const allLinked = merged.map((id) => getFileCatalogEntry(tenantId, id)).filter(Boolean) as NonNullable<ReturnType<typeof getFileCatalogEntry>>[];

    const sufficiency  = checkFileSufficiency(session.requiredFiles, allLinked, session.intent);
    const nextState    = sufficiency.sufficient ? 'MARKET_SEARCH_PENDING' : 'FILES_AWAITED';

    const updated = updateFabricationSession(session.id, {
      sessionState:      nextState,
      linkedFileIds:     merged,
      missingFileLabels: sufficiency.missingLabels,
    });
    const auditHash = appendFabricationAudit({
      tenantId,
      userId: session.userId,
      action: 'session.link-files',
      requestPayload: { sessionId: session.id, fileIds, surfaceOrigin: 'fabrication' },
      responsePayload: {
        sessionState: updated.sessionState,
        linkedFileIds: updated.linkedFileIds,
        missingFileLabels: updated.missingFileLabels,
      },
    });

    logger.audit('fabrication', 'Files linked', {
      sessionId: session.id,
      tenantId,
      added:     validEntries.map((f) => f.filename),
      nextState,
      auditHash,
    });
    const projectTwin = persistFabricationProjectTwin({
      session: updated,
      auditHash,
    });

    res.json({
      ok:   true,
      beta: true,
      data: {
        session: updated,
        auditHash,
        projectTwin,
        prompt:  buildPrompt(updated.sessionState, sufficiency.missingLabels, session.requiredFiles, session.intent, session.safetyCritical),
      },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: (err as Error).message });
  }
});

// ── POST /api/fabrication/session/:id/search-decision ─────────────────────────

fabricationRouter.post('/session/:id/search-decision', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  const session = getFabricationSession(req.params['id']!);
  if (!session || session.tenantId !== tenantId) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }

  if (session.sessionState !== 'MARKET_SEARCH_PENDING') {
    res.status(400).json({
      ok:    false,
      error: `Search decision not applicable in state: ${session.sessionState}`,
    });
    return;
  }

  const approved = req.body?.approved;
  if (typeof approved !== 'boolean') {
    res.status(400).json({ ok: false, error: 'approved must be boolean (true = search approved, false = skip)' });
    return;
  }

  try {
    const updated = updateFabricationSession(session.id, {
      sessionState:         'EXECUTION_PENDING',
      marketSearchApproved: approved,
    });
    const auditHash = appendFabricationAudit({
      tenantId,
      userId: session.userId,
      action: 'session.search-decision',
      requestPayload: { sessionId: session.id, approved, surfaceOrigin: 'fabrication' },
      responsePayload: {
        sessionState: updated.sessionState,
        marketSearchApproved: updated.marketSearchApproved,
      },
    });

    logger.audit('fabrication', 'Search decision recorded', {
      sessionId: session.id,
      tenantId,
      approved,
      auditHash,
    });
    const projectTwin = persistFabricationProjectTwin({
      session: updated,
      auditHash,
    });

    res.json({
      ok:   true,
      beta: true,
      data: {
        session: updated,
        auditHash,
        projectTwin,
        prompt:  'I have enough information to generate your fabrication plan and output artifacts. Proceed? Confirm by calling POST /session/:id/execute with { "confirmed": true }',
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

// ── POST /api/fabrication/session/:id/execute ─────────────────────────────────

fabricationRouter.post('/session/:id/execute', async (req: Request, res: Response): Promise<void> => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  const session = getFabricationSession(req.params['id']!);
  if (!session || session.tenantId !== tenantId) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }

  if (session.sessionState !== 'EXECUTION_PENDING') {
    res.status(400).json({
      ok:    false,
      error: `Execution not available in state: ${session.sessionState}. Advance through the gates first.`,
      hint:  'Call search-decision first to record the explicit market-search decision.',
    });
    return;
  }

  if (req.body?.confirmed !== true) {
    res.status(400).json({
      ok:    false,
      error: 'confirmed: true is required to proceed with execution-level output generation',
      prompt: 'I have enough information to proceed. Send { "confirmed": true } to generate all output artifacts.',
    });
    return;
  }

  try {
    const permissionDecision = evaluateCapabilityPermission({
      tenantId,
      userId: session.userId,
      capabilityKey: 'fabrication.execute',
      hardwareState: 'READY',
    });
    if (permissionDecision.outcome === 'BLOCKED') {
      res.status(403).json({ ok: false, error: permissionDecision.reasonCode });
      return;
    }
    const hardwareDecision = evaluateHardwareSafety({
      tenantId,
      userId: session.userId,
      deviceClass: 'fabrication_runtime',
      actionType: 'generate_outputs',
      readinessState: 'READY',
      confirmed: req.body?.confirmed === true,
    });
    if (hardwareDecision.outcome !== 'ALLOWED') {
      res.status(403).json({ ok: false, error: hardwareDecision.outcome, message: hardwareDecision.reasonPlain });
      return;
    }
    const linkedFiles = session.linkedFileIds
      .map((id) => getFileCatalogEntry(tenantId, id))
      .filter(Boolean) as NonNullable<ReturnType<typeof getFileCatalogEntry>>[];

    const outputs = generateFabricationOutputs({
      tenantId,
      concept:        session.concept,
      type:           session.fabricationType,
      uploadedFiles:  linkedFiles,
      missingLabels:  session.missingFileLabels,
      marketApproved: session.marketSearchApproved,
      sessionId:      session.id,
      intent:         session.intent,
      safetyCritical: session.safetyCritical,
      safetyCategory: session.safetyCategory,
    });

    const hasVerifiedArtifact = outputs.artifactProof.verifiedArtifactExists === true
      && outputs.artifactProof.artifactPaths.length > 0
      && outputs.previewStatus === 'PREVIEW_VALIDATED';
    const hasEstimatedPreview = outputs.previewStatus === 'PREVIEW_ESTIMATED_3D';
    const nextSessionState: FabricationSessionState = hasVerifiedArtifact
      ? 'DONE'
      : session.missingFileLabels.length > 0
        ? 'BLOCKED_MISSING_RESOURCES'
        : hasEstimatedPreview
          ? 'PLANNING'
          : 'PREVIEW_UNSUPPORTED';

    const updated = updateFabricationSession(session.id, {
      sessionState:     nextSessionState,
      executionApproved: hasVerifiedArtifact,
      outputs,
    });
    const workflow = startDeterministicWorkflow({
      tenantId,
      workflowType: 'fabrication',
      subjectType: 'fabrication_execution',
      subjectId: session.id,
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'request_intake',
      status: 'COMPLETED',
      result: {
        sessionId: session.id,
        confirmed: true,
      },
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'file_validation',
      status: 'COMPLETED',
      result: {
        linkedFileIds: session.linkedFileIds,
        missingFileLabels: session.missingFileLabels,
      },
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'market_search_decision',
      status: 'COMPLETED',
      result: {
        approved: session.marketSearchApproved,
        disposition: session.marketSearchApproved ? 'APPROVED' : 'DECLINED_OR_NOT_REQUESTED',
      },
    });
    const event = await publishSystemEvent({
      tenantId,
      userId: session.userId,
      eventType: hasVerifiedArtifact ? 'fabrication.executed' : 'fabrication.planning_outputs_generated',
      workflowId: workflow.id,
      payload: {
        sessionId: session.id,
        linkedFileCount: linkedFiles.length,
      },
      idempotencyKey: `fabrication-execute:${tenantId}:${session.id}:${outputs.generatedAt}`,
    });
    const provedStateTransition = transitionDeterministicState({
      tenantId,
      actorId: session.userId,
      authorityMode: 'CLIENT',
      stateMachine: 'fabrication',
      entityType: 'fabrication_session',
      entityId: session.id,
      previousState: 'UPLOAD_CONTEXT_VALIDATED',
      nextState: hasVerifiedArtifact ? 'PROVED' : 'BLOCKED',
      reason: hasVerifiedArtifact
        ? 'Fabrication execution passed hardware safety and generated verified output artifacts.'
        : hasEstimatedPreview
          ? 'Fabrication generated planning outputs and an estimated visual concept preview only; no CAD, measured render, or verified manufacturing artifact exists.'
          : 'Fabrication generated planning outputs only; CAD/render preview is unsupported and no verified artifact exists.',
      workflowId: workflow.id,
      eventId: event.event.id,
      permissionDecisionId: permissionDecision.id,
    });
    advanceDeterministicWorkflow({
      workflowId: workflow.id,
      stepKey: 'execution',
      status: hasVerifiedArtifact ? 'COMPLETED' : 'BLOCKED',
      result: {
        generatedAt: outputs.generatedAt,
        previewStatus: outputs.previewStatus,
        cadStatus: outputs.cadStatus,
        renderStatus: outputs.renderStatus,
        previewDisclosure: outputs.conceptPreview.disclosure,
        verifiedArtifactExists: hasVerifiedArtifact,
      },
    });
    if (hasVerifiedArtifact) {
      advanceDeterministicWorkflow({
        workflowId: workflow.id,
        stepKey: 'return',
        status: 'COMPLETED',
        result: {
          sessionId: session.id,
          generatedAt: outputs.generatedAt,
          verifiedArtifactExists: true,
        },
      });
    }
    const finalStateTransition = hasVerifiedArtifact
      ? transitionDeterministicState({
          tenantId,
          actorId: session.userId,
          authorityMode: 'CLIENT',
          stateMachine: 'fabrication',
          entityType: 'fabrication_session',
          entityId: session.id,
          previousState: provedStateTransition.nextState,
          nextState: 'COMPLETED',
          reason: 'Fabrication session completed with verified governed output artifacts.',
          workflowId: workflow.id,
          eventId: event.event.id,
          permissionDecisionId: permissionDecision.id,
        })
      : provedStateTransition;
    const economics = assessEconomicFeasibility({
      tenantId,
      userId: session.userId,
      subjectType: 'fabrication_session',
      subjectId: session.id,
    });
    const auditHash = appendFabricationAudit({
      tenantId,
      userId: session.userId,
      action: 'session.execute',
      requestPayload: {
        sessionId: session.id,
        confirmed: true,
        linkedFileIds: session.linkedFileIds,
        surfaceOrigin: 'fabrication',
      },
      responsePayload: {
        sessionState: updated.sessionState,
        generatedAt: outputs.generatedAt,
        previewStatus: outputs.previewStatus,
        cadStatus: outputs.cadStatus,
        renderStatus: outputs.renderStatus,
        previewDisclosure: outputs.conceptPreview.disclosure,
        verifiedArtifactExists: hasVerifiedArtifact,
        workflowId: workflow.id,
        eventId: event.event.id,
        economicClassification: economics.classification,
      },
    });

    logger.audit('fabrication', 'Session executed — outputs generated', {
      sessionId: session.id,
      tenantId,
      filesUsed: linkedFiles.length,
      auditHash,
    });
    const projectTwin = persistFabricationProjectTwin({
      session: updated,
      auditHash,
      workflowId: workflow.id,
      eventId: event.event.id,
    });

    res.json({
      ok:    true,
      beta:  true,
      label: BETA_LABEL,
      data: {
        session: updated,
        auditHash,
        outputs,
        permissionDecisionId: permissionDecision.id,
        hardwareDecisionId: hardwareDecision.id,
        workflowId: workflow.id,
        eventId: event.event.id,
        stateTransitionId: finalStateTransition.id,
        economicAssessmentId: economics.id,
        projectTwin,
      },
    });
  } catch (err) {
    logger.failClosed('fabrication', 'Execute failed', err);
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

// ── GET /api/fabrication/session/:id ──────────────────────────────────────────

fabricationRouter.get('/session/:id', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  const session = getFabricationSession(req.params['id']!);
  if (!session || session.tenantId !== tenantId) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }

  res.json({
    ok:   true,
    beta: true,
    data: {
      session,
      projectTwin: readProjectTwinForSource(tenantId, 'fabrication', session.id),
      prompt: buildPrompt(session.sessionState, session.missingFileLabels, session.requiredFiles, session.intent, session.safetyCritical),
    },
  });
});

// ── GET /api/fabrication ───────────────────────────────────────────────────────

fabricationRouter.get('/', (req: Request, res: Response): void => {
  const tenantId = requireTenant(req, res);
  if (!tenantId) return;

  try {
    const sessions = listFabricationSessions(tenantId);
    res.json({
      ok:   true,
      beta: true,
      data: {
        sessions: sessions.map((session) => ({
          ...session,
          projectTwin: readProjectTwinForSource(tenantId, 'fabrication', session.id),
        })),
        total: sessions.length,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

// ── Prompt builder ─────────────────────────────────────────────────────────────

function buildPrompt(
  state:          string,
  missingLabels:  string[],
  requiredFiles:  { label: string; examples: string; priority: string }[],
  intent:         FabricationIntent = 'BUILD_READY',
  safetyCritical: boolean = false,
): string {
  const safetyBanner = safetyCritical
    ? '\n\nNote: concept is safety-critical — build-ready artifacts stay gated until engineering validation.'
    : '';
  const planBanner = intent === 'PLAN_ONLY'
    ? '\n\nSession intent: PLAN_ONLY — planning proceeds from text/spec/partial context; machine-program and purchase-ready artifacts remain gated.'
    : '';

  switch (state) {
    case 'CONCEPT_RECEIVED':
      return `Concept received. Analysing file requirements...${planBanner}${safetyBanner}`;

    case 'FILES_AWAITED': {
      const missing = missingLabels.length > 0 ? missingLabels : requiredFiles.filter((f) => f.priority === 'REQUIRED').map((f) => f.label);
      return `Missing required files:\n${missing.map((l) => `  - ${l}`).join('\n')}\n\nUpload the missing files via POST /api/upload, then call POST /session/:id/link-files with their IDs.${planBanner}${safetyBanner}`;
    }

    case 'PLANNING_READY': {
      const caveat = missingLabels.length > 0
        ? ` Note: some files are missing (${missingLabels.join(', ')}) — plan will include gaps.`
        : '';
      return `Planning ready.${caveat}\n\nTo proceed: optionally approve market search via POST /session/:id/search-decision, then execute via POST /session/:id/execute.${planBanner}${safetyBanner}`;
    }

    case 'MARKET_SEARCH_PENDING': {
      const preamble = intent === 'PLAN_ONLY'
        ? 'I have enough context to begin planning.'
        : 'I have the required build files.';
      return `${preamble} Market or supplier search is optional and will not run automatically. Do you want Solomon to use current market data? POST /session/:id/search-decision with { "approved": true } for yes or { "approved": false } for no.${planBanner}${safetyBanner}`;
    }

    case 'EXECUTION_PENDING':
      return 'I have enough information to generate your fabrication plan, BOM, sourcing matrix, risk register, and readiness report. Proceed? POST /session/:id/execute with { "confirmed": true }.';

    case 'DONE':
      return 'Session complete. All output artifacts are available in the outputs field.';

    case 'PLANNING':
      return 'Planning outputs are available. Preview, if present, is an estimated visual concept only; CAD, measured render, and manufacturing-ready artifacts remain unverified.';

    case 'BLOCKED_MISSING_RESOURCES':
      return `Needs more information before verified fabrication output can be generated. Missing: ${missingLabels.join(', ') || 'required specs'}.`;

    case 'PREVIEW_UNSUPPORTED':
      return 'Preview not generated yet. CAD/render preview remains unsupported until a local preview or CAD adapter is available.';

    default:
      return `Unknown state: ${state}`;
  }
}
