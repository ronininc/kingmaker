import { simTrajectorySha256, verifySimReceipt, type SimBeforeRealReceipt } from './fabrication/sim-before-real.js';
import { evaluateFabricationToolchainLicenseScope, verifyLicenseScopeReport, type LicenseScopeReport } from './fabrication/license-gate.js';
import {
  emitMillingGcode,
  emitPrinterGcode,
  planPocketToolpath,
  sliceStlLayers,
  verifyMillingGcode,
  verifyPrinterGcode,
  verifySupportClearance,
  type MillingVerification,
  type PocketSpec,
  type Point2,
  type PrinterGcodeOptions,
  type PrinterVerification,
} from './fabrication/toolpath-gcode.js';
import { sha256Hex } from './fabrication/seeded-rng.js';

export type FabricationAdapterKind = 'CNC' | 'THREE_D_PRINTER' | 'ROBOTIC_SYSTEM';
export type FabricationExecutionMode = 'SIMULATION' | 'REAL_MACHINE';

export interface FabricationExecutionAdapterManifest {
  adapterId: string;
  kind: FabricationAdapterKind;
  label: string;
  capabilities: string[];
  simulationOnly: boolean;
  machineEndpoint: string | null;
  safetyProofId: string | null;
  trustLevel: 'UNTRUSTED' | 'LAB_SIMULATION' | 'SAFETY_VERIFIED';
  /**
   * ROBOTIC_SYSTEM only: canonicalSha256 of the kinematic chain this robot IS (the chainSha256 /robotics/plan
   * reports). REAL_MACHINE requires it, and the sim-before-real receipt must have simulated exactly this chain
   * (ROBOT_CHAIN_UNDECLARED / SIM_RECEIPT_CHAIN_MISMATCH) — a receipt for another arm is not evidence for this one.
   */
  robotChainSha256?: string | null;
}

export interface FabricationAdapterGovernanceDecision {
  status: 'SIMULATION_READY' | 'EXECUTION_BLOCKED' | 'EXECUTION_READY';
  realMachineExecutionAllowed: boolean;
  requiredProof: string[];
  blockers: string[];
  disclosure: string;
  /**
   * REAL_MACHINE on a CNC / printer: the machine's OWN dry run — the job's G-code generated and round-trip
   * verified (walls, stock, depth, rapids / print bounds, E-ratio, support clearance). Absent otherwise.
   */
  machineProgram?: { verified: boolean; commandPlanSha256: string | null; reason: string | null };
}

export interface FabricationAdapterSimulation {
  adapterId: string;
  kind: FabricationAdapterKind;
  commandPlan: string[];
  sentToMachine: false;
  auditEvent: string;
  /**
   * Additive (backward compatible): where the plan came from. GEOMETRY = a real command plan
   * generated from supplied geometry (G-code / joint trajectory); STUB_NO_GEOMETRY = the legacy
   * three-line dry-run placeholder, emitted only when no job geometry was supplied.
   */
  planSource?: 'GEOMETRY' | 'STUB_NO_GEOMETRY';
  /** SHA-256 of the command plan lines joined by "\n" plus a trailing newline. */
  commandPlanSha256?: string;
  /** Round-trip verification of a generated milling program (CNC pocket jobs only). */
  gcodeVerification?: MillingVerification;
  /** Round-trip verification of a generated printer program (print-slice jobs only). */
  printVerification?: PrinterVerification;
  planSummary?: Record<string, unknown>;
}

/**
 * Optional geometry for a simulation dry-run. When supplied, the simulation emits a REAL,
 * hashed command plan instead of the legacy placeholder lines. The job type must match the
 * adapter kind (a CNC adapter cannot be handed a robot trajectory) — a mismatch fails closed.
 */
export type FabricationAdapterJob =
  | { type: 'cnc-pocket'; spec: PocketSpec; stock: { min: Point2; max: Point2 }; jobName?: string; arcTolerance?: number }
  | { type: 'print-slice'; stl: Buffer; layerHeight?: number; options?: PrinterGcodeOptions }
  | { type: 'robot-trajectory'; samples: Array<{ t: number; q: number[]; qd?: number[]; qdd?: number[]; qddd?: number[] }>; jointNames?: string[] };

export interface FabricationAdapterRequest {
  mode: FabricationExecutionMode;
  operatorConfirmed: boolean;
  /**
   * Sim-before-real receipt (runSimBeforeReal). REQUIRED for REAL_MACHINE on a ROBOTIC_SYSTEM: missing →
   * SIM_BEFORE_REAL_MISSING; a forged/edited receipt → SIM_RECEIPT_INVALID; a genuine but failing one →
   * SIM_FAILED; one for another chain → SIM_RECEIPT_CHAIN_MISMATCH. On a CNC / printer a robot receipt is
   * not evidence and is refused (SIM_RECEIPT_WRONG_ADAPTER_KIND). Ignored in SIMULATION mode.
   */
  simReceipt?: SimBeforeRealReceipt | null;
  /**
   * Provenance of simReceipt at a SERVER BOUNDARY. A receipt's hash is tamper evidence, not a signature
   * (anyone can re-hash an edited body), so an HTTP route must resolve the receipt from the server-issued
   * registry (resolveIssuedSimReceipt) and pass the SERVER's copy. 'NOT_SERVER_ISSUED' — the request
   * named a receipt this server never issued for this tenant — blocks REAL_MACHINE
   * (SIM_RECEIPT_NOT_SERVER_ISSUED). In-process callers that computed the receipt themselves omit it.
   */
  simReceiptBinding?: 'SERVER_ISSUED' | 'NOT_SERVER_ISSUED';
  /**
   * With simReceiptBinding 'SERVER_ISSUED': whether the server issued that receipt FOR this adapter (the
   * adapterId named at /robotics/plan). Anything but true blocks REAL_MACHINE (SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER).
   */
  simReceiptIssuedForAdapter?: boolean;
  /**
   * License-gate report (evaluateFabricationToolchainLicenseScope). REQUIRED for REAL_MACHINE: missing →
   * LICENSE_SCOPE_MISSING; an edited report (hash re-derived) → LICENSE_SCOPE_INVALID; a direct-only
   * (non-transitive) audit → LICENSE_TRANSITIVE_NOT_AUDITED; a genuine report with a non-allowlisted
   * package anywhere in the tree → LICENSE_SCOPE_UNVERIFIED. Callers on a server boundary must compute
   * it server-side (resolveRealMachineLicenseScope), never accept one from a request body.
   */
  licenseScope?: LicenseScopeReport | null;
  /**
   * Geometry job. SIMULATION: optional (turns the stub dry-run into a real hashed plan). REAL_MACHINE on a CNC
   * or printer: REQUIRED — its program must generate and round-trip verify (MACHINE_PROGRAM_MISSING /
   * MACHINE_PROGRAM_UNVERIFIED). REAL_MACHINE on a robot: optional; when present its samples must be exactly
   * the trajectory the receipt simulated (SIM_RECEIPT_TRAJECTORY_MISMATCH). A job of another machine's type is
   * JOB_KIND_MISMATCH.
   */
  job?: FabricationAdapterJob | null;
}

// dry_run_passed / sim_before_real_passed are machine-specific: a ROBOTIC_SYSTEM proves them with a
// sim-before-real receipt for ITS chain; a CNC / printer with its own job program, generated and round-trip
// verified by the interlock (a robot receipt is never evidence for a mill or a printer).
export const FABRICATION_ADAPTER_REQUIRED_PROOF = [
  'operator_identity_verified',
  'license_scope_verified',
  'machine_endpoint_allowlisted',
  'emergency_stop_verified',
  'work_envelope_verified',
  'material_and_tooling_verified',
  'dry_run_passed',
  'signed_safety_case_attached',
  'sim_before_real_passed',
];

/** The job type each adapter kind executes. */
const JOB_TYPE_FOR_KIND: Record<FabricationAdapterKind, FabricationAdapterJob['type']> = {
  CNC: 'cnc-pocket',
  THREE_D_PRINTER: 'print-slice',
  ROBOTIC_SYSTEM: 'robot-trajectory',
};

export function evaluateFabricationAdapterGovernance(
  manifest: FabricationExecutionAdapterManifest,
  request: FabricationAdapterRequest,
): FabricationAdapterGovernanceDecision {
  const blockers: string[] = [];
  let machineProgram: FabricationAdapterGovernanceDecision['machineProgram'];
  if (!manifest.adapterId.trim()) blockers.push('ADAPTER_ID_MISSING');
  if (manifest.capabilities.length === 0) blockers.push('CAPABILITIES_MISSING');
  if (request.mode === 'REAL_MACHINE') {
    if (manifest.simulationOnly) blockers.push('SIMULATION_ONLY_ADAPTER');
    if (!manifest.machineEndpoint) blockers.push('MACHINE_ENDPOINT_MISSING');
    if (!manifest.safetyProofId) blockers.push('SAFETY_PROOF_MISSING');
    if (manifest.trustLevel !== 'SAFETY_VERIFIED') blockers.push(`TRUST_LEVEL_${manifest.trustLevel}`);
    if (!request.operatorConfirmed) blockers.push('OPERATOR_CONFIRMATION_MISSING');
    const job = request.job ?? null;
    if (job && JOB_TYPE_FOR_KIND[manifest.kind] !== job.type) blockers.push('JOB_KIND_MISMATCH');
    if (manifest.kind === 'ROBOTIC_SYSTEM') {
      // Sim-before-real: a real-machine request must carry a genuine, passing kinodynamic, jerk-bounded
      // sim receipt FOR THIS ROBOT. The receipt hash is RE-DERIVED here, so an edited "passed:true" is
      // refused; at a server boundary the receipt must also be one the server itself issued for this adapter.
      if (!manifest.robotChainSha256) blockers.push('ROBOT_CHAIN_UNDECLARED');
      if (request.simReceiptBinding === 'NOT_SERVER_ISSUED') {
        blockers.push('SIM_RECEIPT_NOT_SERVER_ISSUED');
      } else if (!request.simReceipt) {
        blockers.push('SIM_BEFORE_REAL_MISSING');
      } else {
        const sim = verifySimReceipt(request.simReceipt);
        if (!sim.valid) blockers.push('SIM_RECEIPT_INVALID');
        else if (!sim.passed) blockers.push('SIM_FAILED');
        else {
          // A kinematic-only receipt never checked a single joint torque: not enough for a real machine.
          if (!sim.dynamicsModelled) blockers.push('SIM_DYNAMICS_NOT_MODELLED');
          // Nor is one whose jerk was never checked (no declared jMax, or samples without jerk state).
          if (!sim.jerkBounded) blockers.push('SIM_JERK_NOT_BOUNDED');
          // Relevance: the receipt simulated THIS robot's chain, was issued for THIS adapter, and (when a
          // trajectory job is supplied) simulated exactly that trajectory.
          if (manifest.robotChainSha256 && request.simReceipt.chainSha256 !== manifest.robotChainSha256) blockers.push('SIM_RECEIPT_CHAIN_MISMATCH');
          if (request.simReceiptBinding === 'SERVER_ISSUED' && request.simReceiptIssuedForAdapter !== true) blockers.push('SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER');
          if (job?.type === 'robot-trajectory' && simTrajectorySha256(job.samples) !== request.simReceipt.trajectorySha256) blockers.push('SIM_RECEIPT_TRAJECTORY_MISMATCH');
        }
      }
    } else {
      // A CNC or printer is not a robot: a robot sim-before-real receipt says nothing about it. Its dry run
      // is its OWN job program, generated here and round-trip verified.
      if (request.simReceipt || request.simReceiptBinding) blockers.push('SIM_RECEIPT_WRONG_ADAPTER_KIND');
      if (!job) {
        blockers.push('MACHINE_PROGRAM_MISSING');
        machineProgram = { verified: false, commandPlanSha256: null, reason: 'MACHINE_PROGRAM_MISSING' };
      } else if (JOB_TYPE_FOR_KIND[manifest.kind] === job.type) {
        try {
          const generated = geometryCommandPlan(manifest, job);
          machineProgram = { verified: true, commandPlanSha256: hashPlan(generated.commandPlan), reason: null };
        } catch (error) {
          blockers.push('MACHINE_PROGRAM_UNVERIFIED');
          machineProgram = { verified: false, commandPlanSha256: null, reason: String((error as Error).message ?? error).slice(0, 300) };
        }
      }
    }
    // License gate: REQUIRED, re-verified here (hash re-derived, transitive tree audited).
    if (!request.licenseScope) {
      blockers.push('LICENSE_SCOPE_MISSING');
    } else {
      const license = verifyLicenseScopeReport(request.licenseScope);
      if (!license.valid) blockers.push('LICENSE_SCOPE_INVALID');
      else if (license.reason === 'LICENSE_TRANSITIVE_NOT_AUDITED') blockers.push('LICENSE_TRANSITIVE_NOT_AUDITED');
      else if (!license.verified) blockers.push('LICENSE_SCOPE_UNVERIFIED');
    }
  }

  if (blockers.length > 0) {
    return {
      status: 'EXECUTION_BLOCKED',
      realMachineExecutionAllowed: false,
      requiredProof: FABRICATION_ADAPTER_REQUIRED_PROOF,
      blockers,
      disclosure: 'Real machine execution is blocked until every safety and governance proof is present.',
      ...(machineProgram ? { machineProgram } : {}),
    };
  }

  if (request.mode === 'SIMULATION') {
    return {
      status: 'SIMULATION_READY',
      realMachineExecutionAllowed: false,
      requiredProof: FABRICATION_ADAPTER_REQUIRED_PROOF,
      blockers: [],
      disclosure: 'Simulation can produce a dry-run command plan but cannot actuate hardware.',
    };
  }

  return {
    status: 'EXECUTION_READY',
    realMachineExecutionAllowed: true,
    requiredProof: FABRICATION_ADAPTER_REQUIRED_PROOF,
    blockers: [],
    disclosure: 'Execution readiness requires external safety evidence; this repository proof does not perform machine actuation.',
    ...(machineProgram ? { machineProgram } : {}),
  };
}

// ── License scope for real-machine requests (server-side; test seam) ─────────────────────

let licenseScopeProvider: () => LicenseScopeReport = () => evaluateFabricationToolchainLicenseScope();

/**
 * The license report a REAL_MACHINE request is judged by: the fabrication toolchain's installed
 * packages AND their full dependency tree, computed server-side (a report in a request body is never
 * trusted — its hash is not a signature).
 */
export function resolveRealMachineLicenseScope(): LicenseScopeReport {
  return licenseScopeProvider();
}

/** TEST ONLY: substitute the license-scope provider (e.g. a hermetic fake package tree). Null restores the real one. */
export function __setFabricationLicenseScopeProviderForTests(provider: (() => LicenseScopeReport) | null): void {
  licenseScopeProvider = provider ?? (() => evaluateFabricationToolchainLicenseScope());
}

export interface FabricationAdapterDispatchResult {
  status: 'SIMULATION_READY' | 'EXECUTION_BLOCKED' | 'EXECUTION_HELD_NO_BINDING';
  /** Invariant: this repository never actuates a physical machine from software. */
  actuated: false;
  sentToMachine: false;
  governance: FabricationAdapterGovernanceDecision;
  simulation: FabricationAdapterSimulation | null;
  blockers: string[];
  disclosure: string;
}

/**
 * LIVE governance interlock for every device-bound / adapter action.
 *
 * This is the single runtime entry point the fabrication route calls before any adapter
 * work happens. Governance is evaluated FIRST and the action fails closed:
 *   - EXECUTION_BLOCKED  → no command plan is produced, no machine is contacted.
 *   - SIMULATION_READY   → an audit-only dry-run plan is produced (sentToMachine:false).
 *   - EXECUTION_READY    → governance would permit a real machine, but Solomon has no
 *                          attested physical machine binding, so the action is HELD, never
 *                          actuated. (Additive strictness — this never loosens governance.)
 */
export function dispatchFabricationAdapterAction(
  manifest: FabricationExecutionAdapterManifest,
  request: FabricationAdapterRequest,
): FabricationAdapterDispatchResult {
  const governance = evaluateFabricationAdapterGovernance(manifest, request);

  if (governance.status === 'EXECUTION_BLOCKED') {
    return {
      status: 'EXECUTION_BLOCKED',
      actuated: false,
      sentToMachine: false,
      governance,
      simulation: null,
      blockers: governance.blockers,
      disclosure: 'Adapter action blocked by the live governance interlock; no command plan was produced and no machine was contacted.',
    };
  }

  if (governance.status === 'SIMULATION_READY') {
    return {
      status: 'SIMULATION_READY',
      actuated: false,
      sentToMachine: false,
      governance,
      // simulateFabricationAdapter re-checks governance and throws fail-closed if the
      // decision is anything other than SIMULATION_READY — a defence-in-depth double check.
      simulation: simulateFabricationAdapter(manifest, request.job ?? null),
      blockers: [],
      disclosure: governance.disclosure,
    };
  }

  return {
    status: 'EXECUTION_HELD_NO_BINDING',
    actuated: false,
    sentToMachine: false,
    governance,
    simulation: null,
    blockers: ['NO_PHYSICAL_MACHINE_BINDING'],
    disclosure: 'Governance permitted execution readiness, but Solomon has no attested physical machine binding; the action is held rather than actuated.',
  };
}

function hashPlan(lines: string[]): string {
  return sha256Hex(`${lines.join('\n')}\n`);
}

function geometryCommandPlan(
  manifest: FabricationExecutionAdapterManifest,
  job: FabricationAdapterJob,
): Pick<FabricationAdapterSimulation, 'commandPlan' | 'gcodeVerification' | 'printVerification' | 'planSummary'> {
  if (job.type === 'cnc-pocket') {
    if (manifest.kind !== 'CNC') throw new Error(`FAIL_CLOSED: job ${job.type} does not match adapter kind ${manifest.kind}`);
    const plan = planPocketToolpath(job.spec);
    if (!plan.ok) throw new Error(`FAIL_CLOSED: toolpath plan ${plan.state}: ${plan.reason ?? ''}`);
    // emitMillingGcode REFUSES an arc tolerance above maxMillingArcTolerance(r) (→ FAIL_CLOSED here).
    const gcode = emitMillingGcode(plan, job.jobName ?? manifest.adapterId, { arcTolerance: job.arcTolerance });
    const verification = verifyMillingGcode(gcode.text, {
      stockMin: job.stock.min,
      stockMax: job.stock.max,
      targetZ: plan.stockTopZ - job.spec.depth,
      safeZ: plan.safeZ,
      // The part walls too, not only the stock: every feed line/arc must keep the tool centre ≥ r − tolerance
      // from the boundary (and islands), on the cutting side.
      wall: { boundary: job.spec.boundary, holes: job.spec.holes, operation: plan.operation, toolRadius: plan.toolRadius },
    });
    // A plan that fails its own round-trip verification is never returned as a dry-run plan.
    if (!verification.passed) throw new Error(`FAIL_CLOSED: generated G-code failed verification: ${verification.issues.join(',')}`);
    return {
      commandPlan: gcode.lines,
      gcodeVerification: verification,
      planSummary: { operation: plan.operation, strategy: plan.strategyUsed, levels: plan.levels.length, passes: plan.passes.length, coverage: plan.coverage, warnings: plan.warnings, arcFit: gcode.arcFit },
    };
  }
  if (job.type === 'print-slice') {
    if (manifest.kind !== 'THREE_D_PRINTER') throw new Error(`FAIL_CLOSED: job ${job.type} does not match adapter kind ${manifest.kind}`);
    const slice = sliceStlLayers(job.stl, { layerHeight: job.layerHeight });
    if (!slice.ok) throw new Error(`FAIL_CLOSED: slice ${slice.state}: ${slice.reason ?? ''}`);
    const gcode = emitPrinterGcode(slice, job.options ?? {});
    const { plan } = gcode;
    const [ox, oy] = plan.bedOffset;
    const bounds = slice.bounds!;
    // Round-trip the program: every extruding move (arcs by exact extents) on the part's bed footprint,
    // layer-monotonic, below the part top, and E proportional to path length under the stadium model.
    const printVerification = verifyPrinterGcode(gcode.text, {
      bedMin: [bounds.min[0] + ox, bounds.min[1] + oy],
      bedMax: [bounds.max[0] + ox, bounds.max[1] + oy],
      maxZ: bounds.max[2] - bounds.min[2],
      ePerMm: plan.extrusion?.ePerMm,
    });
    if (!printVerification.passed) throw new Error(`FAIL_CLOSED: generated printer G-code failed verification: ${printVerification.issues.join(',')}`);
    // Independent support check against the SLICE (not the planner's clipping): no support segment may
    // cross or enter the part, or come closer than the XY gap.
    const supportClearance = verifySupportClearance(slice, plan);
    if (!supportClearance.passed) {
      throw new Error(`FAIL_CLOSED: support paths violate the part (${supportClearance.violationCount}: ${supportClearance.violations.slice(0, 3).map((v) => `${v.kind}@layer${v.layer}`).join(',')})`);
    }
    return {
      commandPlan: gcode.lines,
      printVerification,
      planSummary: {
        layers: slice.layerCount, loops: slice.loopCount, openChains: slice.openChainCount, triangles: slice.triangles,
        mode: plan.mode, stats: plan.stats, extrusion: plan.extrusion, warnings: plan.warnings.slice(0, 20), arcFit: gcode.arcFit,
        overhangs: plan.overhangs ? { overhangCells: plan.overhangs.overhangCells, overhangAreaMm2: plan.overhangs.overhangAreaMm2, regionCount: plan.overhangs.regionCount, supportColumns: plan.overhangs.supportColumns, gridSpacing: plan.overhangs.gridSpacing } : null,
        supportClearance: { passed: true, supportSegmentsChecked: supportClearance.supportSegmentsChecked, minClearance: supportClearance.minClearance, requiredGap: supportClearance.requiredGap },
      },
    };
  }
  if (manifest.kind !== 'ROBOTIC_SYSTEM') throw new Error(`FAIL_CLOSED: job ${job.type} does not match adapter kind ${manifest.kind}`);
  if (!Array.isArray(job.samples) || job.samples.length === 0) throw new Error('FAIL_CLOSED: robot trajectory job has no samples');
  const names = job.jointNames ?? job.samples[0].q.map((_, i) => `j${i + 1}`);
  const lines = [
    `ROBOT_PATH_DRY_RUN: joints=${names.join(',')} samples=${job.samples.length} (SIMULATION/PLAN only; never sent to a machine)`,
    ...job.samples.map((sample) => `ROBOT_PATH_DRY_RUN: t=${sample.t.toFixed(4)} q=[${sample.q.map((value) => value.toFixed(6)).join(',')}]`),
  ];
  return { commandPlan: lines, planSummary: { samples: job.samples.length, joints: names.length } };
}

export function simulateFabricationAdapter(
  manifest: FabricationExecutionAdapterManifest,
  job: FabricationAdapterJob | null = null,
): FabricationAdapterSimulation {
  const decision = evaluateFabricationAdapterGovernance(manifest, { mode: 'SIMULATION', operatorConfirmed: false });
  if (decision.status !== 'SIMULATION_READY') {
    throw new Error(`FAIL_CLOSED: adapter simulation blocked: ${decision.blockers.join(',')}`);
  }

  if (job) {
    const generated = geometryCommandPlan(manifest, job);
    return {
      adapterId: manifest.adapterId,
      kind: manifest.kind,
      commandPlan: generated.commandPlan,
      sentToMachine: false,
      auditEvent: `${manifest.adapterId}:simulation-only:${new Date().toISOString()}`,
      planSource: 'GEOMETRY',
      commandPlanSha256: hashPlan(generated.commandPlan),
      ...(generated.gcodeVerification ? { gcodeVerification: generated.gcodeVerification } : {}),
      ...(generated.printVerification ? { printVerification: generated.printVerification } : {}),
      ...(generated.planSummary ? { planSummary: generated.planSummary } : {}),
    };
  }

  // No geometry supplied: the legacy placeholder plan, now explicitly labelled as a stub.
  const commandPrefix = manifest.kind === 'CNC'
    ? 'GCODE_DRY_RUN'
    : manifest.kind === 'THREE_D_PRINTER'
      ? 'SLICER_DRY_RUN'
      : 'ROBOT_PATH_DRY_RUN';

  const commandPlan = [
    `${commandPrefix}: load simulated job envelope`,
    `${commandPrefix}: validate no machine endpoint is contacted`,
    `${commandPrefix}: emit audit-only completion`,
  ];
  return {
    adapterId: manifest.adapterId,
    kind: manifest.kind,
    commandPlan,
    sentToMachine: false,
    auditEvent: `${manifest.adapterId}:simulation-only:${new Date().toISOString()}`,
    planSource: 'STUB_NO_GEOMETRY',
    commandPlanSha256: hashPlan(commandPlan),
  };
}

/** SIMULATION-only manifest used to put the geometry lanes behind the live interlock. */
const GEOMETRY_PREVIEW_MANIFEST: FabricationExecutionAdapterManifest = {
  adapterId: 'solomon-geometry-preview',
  kind: 'CNC',
  label: 'Solomon geometry preview lane (mesh/CAD generation only)',
  capabilities: ['geometry-preview'],
  simulationOnly: true,
  machineEndpoint: null,
  safetyProofId: null,
  trustLevel: 'LAB_SIMULATION',
};

/**
 * Geometry-lane interlock. Mesh/CAD generation (Manifold enclosure, build123d CAD) produces
 * files, never motion — but it still passes through the SAME live interlock in SIMULATION
 * mode, so a future change that makes the interlock stricter gates geometry too, and the
 * decision is available to audit. Callers proceed only on SIMULATION_READY.
 */
export function interlockGeometryLane(lane: string): FabricationAdapterDispatchResult {
  return dispatchFabricationAdapterAction(
    { ...GEOMETRY_PREVIEW_MANIFEST, label: `${GEOMETRY_PREVIEW_MANIFEST.label} :: ${String(lane).slice(0, 80)}` },
    { mode: 'SIMULATION', operatorConfirmed: false },
  );
}
