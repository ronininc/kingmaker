import { spawn } from 'node:child_process';
import { describeHeavyRefusal } from './heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';
import { getFabricationPreviewDir, getRuntimeRoot, safeTenantSegment } from '../utils/runtime-paths.js';
import {
  dispatchFabricationAdapterAction,
  type FabricationAdapterDispatchResult,
  type FabricationExecutionAdapterManifest,
} from './fabrication-execution-adapters.js';
import {
  clampToLimits,
  forwardKinematics,
  maxReachBound,
  planarTwoLinkChain,
  sixDofArmChain,
  solveInverseKinematics,
  translation,
  validateChain,
  withinJointLimits,
  type DhJoint,
  type IkResult,
  type KinematicChain,
  type Mat3,
  type Vec3,
} from './fabrication/kinematics.js';
import { planJointMotion, type MotionPlanResult } from './fabrication/motion-planner.js';
import { timeParameterizePath, type TrajectoryResult } from './fabrication/trajectory.js';
import {
  isConfigurationClear,
  runSimBeforeReal,
  type SimBeforeRealReceipt,
  type SimEnvironment,
  type SimObstacle,
} from './fabrication/sim-before-real.js';
import { emitUrdf, type UrdfEmitResult, type UrdfLinkMesh } from './fabrication/urdf-emitter.js';
import { evaluateLicenseScope, type LicenseScopeReport } from './fabrication/license-gate.js';
import { canonicalSha256, sha256Hex } from './fabrication/seeded-rng.js';

// ── Bounded, deterministic robotics spec ─────────────────────────────────────────
// Every field is optional; the worker clamps each to a safe range and falls back to a
// fixed default, so the lane is deterministic even for an empty spec.
export interface FabricationRoboticsSpec {
  tenantId?: string;
  artifactId?: string;
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  wallMm?: number;
  link1?: number;
  link2?: number;
  joint1?: number;
  joint2?: number;
}

export interface FabricationRoboticsCad {
  backend: string;
  units: string;
  dimensions: { width: number; depth: number; height: number; wall: number };
  stepPath: string;
  stepSha256: string;
  stlPath: string;
  stlSha256: string;
  volume: number;
}

export interface FabricationRoboticsMesh {
  backend: string;
  watertight: boolean;
  volume: number;
  triangles: number;
  vertices: number;
}

export interface FabricationRoboticsKinematics {
  backend: string;
  links: number;
  linkLengths: number[];
  jointConfig: number[];
  pinocchioForwardKinematics: number[];
  ikpyForwardKinematics: number[];
  fkEngineAgreement: number;
  target: number[];
  ikSolution: number[];
  solvedEndEffector: number[];
  ikResidual: number;
  perturbedTarget: number[];
  perturbedResidual: number;
}

interface FabricationRoboticsWorkerReceipt {
  ok: boolean;
  backend?: string;
  outDir?: string;
  cad?: FabricationRoboticsCad;
  mesh?: FabricationRoboticsMesh;
  kinematics?: FabricationRoboticsKinematics;
  actuated?: boolean;
  sentToMachine?: boolean;
  networkUsed?: boolean;
  error?: string;
}

export type FabricationRoboticsState =
  | 'PRODUCED'
  | 'NO_FABRICATION_RUNTIME'
  | 'CONFIG_HOLD'
  | 'GOVERNANCE_BLOCKED'
  | 'WORKER_FAILED'
  | 'TIMED_OUT'
  | 'INVALID_RECEIPT'
  | 'ADMISSION_REFUSED';

interface FabricationRoboticsBase {
  /** Invariant: this lane simulates/plans only — it never actuates a machine. */
  actuated: false;
  sentToMachine: false;
  governance: FabricationAdapterDispatchResult;
  disclosure: string;
}

export interface FabricationRoboticsProduced extends FabricationRoboticsBase {
  produced: true;
  state: 'PRODUCED';
  backend: string;
  outDir: string;
  cad: FabricationRoboticsCad;
  mesh: FabricationRoboticsMesh;
  kinematics: FabricationRoboticsKinematics;
  networkUsed: false;
}

export interface FabricationRoboticsHeld extends FabricationRoboticsBase {
  produced: false;
  state: Exclude<FabricationRoboticsState, 'PRODUCED'>;
  reason: string;
}

export type FabricationRoboticsResult = FabricationRoboticsProduced | FabricationRoboticsHeld;

/** Hard upper bound on a single bounded worker run (imports + CAD + FK/IK). */
const WORKER_TIMEOUT_MS = 180_000;

/** SIM/PLAN-only manifest for the robotics lane. It is structurally simulation-only. */
const ROBOTICS_SIMULATION_MANIFEST: FabricationExecutionAdapterManifest = {
  adapterId: 'solomon-robotics-sim',
  kind: 'ROBOTIC_SYSTEM',
  label: 'Solomon fabrication robotics simulation lane',
  capabilities: ['cad-parametric', 'mesh-inspection', 'forward-kinematics', 'inverse-kinematics'],
  simulationOnly: true,
  machineEndpoint: null,
  safetyProofId: null,
  trustLevel: 'LAB_SIMULATION',
};

/**
 * Resolve the fabrication venv interpreter.
 *   1. SOLOMON_FABRICATION_PY (explicit override), else
 *   2. the homedir managed-runtimes convention used by engine-installation.ts.
 */
function resolveFabricationPython(): string | null {
  const override = String(process.env.SOLOMON_FABRICATION_PY ?? '').trim();
  const homeConvention = path.join(
    homedir(),
    'Library',
    'Application Support',
    'solomon-desktop',
    'runtimes',
    'fabrication-venv',
    'bin',
    'python',
  );
  return [override, homeConvention].find((candidate) => candidate && existsSync(candidate)) ?? null;
}

/** Resolve the worker script — module-relative first (survives an overridden runtime root). */
function resolveWorker(): string | null {
  const override = String(process.env.SOLOMON_FABRICATION_ROBOTICS_WORKER ?? '').trim();
  let moduleRelative = '';
  try {
    moduleRelative = fileURLToPath(new URL('../../voice-sidecar/fabrication_robotics_worker.py', import.meta.url));
  } catch {
    moduleRelative = '';
  }
  const candidates = [
    override,
    moduleRelative,
    path.join(getRuntimeRoot(), 'server', 'voice-sidecar', 'fabrication_robotics_worker.py'),
    path.join(getRuntimeRoot(), 'voice-sidecar', 'fabrication_robotics_worker.py'),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}


function parseReceipt(stdout: string): FabricationRoboticsWorkerReceipt | null {
  for (const line of stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean).reverse()) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as FabricationRoboticsWorkerReceipt;
      if (typeof parsed.ok === 'boolean') return parsed;
    } catch {
      /* worker/library progress is not always JSON */
    }
  }
  return null;
}

function held(
  state: Exclude<FabricationRoboticsState, 'PRODUCED'>,
  reason: string,
  governance: FabricationAdapterDispatchResult,
): FabricationRoboticsHeld {
  return {
    produced: false,
    state,
    reason,
    actuated: false,
    sentToMachine: false,
    governance,
    disclosure: 'Fabrication robotics lane failed closed; nothing was fabricated and no machine was contacted.',
  };
}

/**
 * Governed TS bridge for the fabrication ROBOTICS lane.
 *
 * Order of operations (fail-closed at every step):
 *   1. Route through the live fabrication governance interlock in SIMULATION mode. Any
 *      status other than SIMULATION_READY holds the request (never actuates).
 *   2. Resolve the venv interpreter + worker; a missing venv is an explicit
 *      NO_FABRICATION_RUNTIME hold (produced:false), never a fabricated success.
 *   3. Spawn the bounded, offline worker under a HARD timeout; a timeout or non-zero
 *      exit is a hold, not a pass.
 *   4. Structurally validate the receipt and re-assert the actuated:false /
 *      sentToMachine:false / networkUsed:false safety invariants before reporting PRODUCED.
 *
 * Device actuation is intentionally unreachable here: this lane can only plan/simulate.
 * Real machine actuation stays EXECUTION_BLOCKED behind the governance interlock and an
 * operator gate.
 */
/** CadQuery (OpenCASCADE) + Trimesh + Pinocchio + ikpy in one Python process — an estimate (override SOLOMON_BUDGET_FAB_ROBOTICS_MB). */
const ROBOTICS_WORKER_ESTIMATE_MB = Math.max(64, Number(process.env.SOLOMON_BUDGET_FAB_ROBOTICS_MB) || 700);

/** Bounded async spawn: collects stdout (capped), SIGKILL at the deadline (running time: paced pauses do not count). */
function runWorkerProcess(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number):
  Promise<{ status: number | null; signal: NodeJS.Signals | null; timedOut: boolean; stdout: string; stderr: string; errorMessage?: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (result: { status: number | null; signal: NodeJS.Signals | null; errorMessage?: string }) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, timedOut, stdout, stderr });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    } catch (error) {
      finish({ status: null, signal: null, errorMessage: (error as Error).message });
      return;
    }
    paceChild(child);
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } });
    child.stdout?.on('data', (chunk) => { if (stdout.length < 8_000_000) stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { if (stderr.length < 64_000) stderr += String(chunk); });
    child.on('error', (error) => { timer.clear(); finish({ status: null, signal: null, errorMessage: error.message }); });
    child.on('close', (code, signal) => { timer.clear(); finish({ status: code, signal }); });
  });
}

export async function runFabricationRobotics(spec: FabricationRoboticsSpec = {}): Promise<FabricationRoboticsResult> {
  // 1. Governance FIRST — simulation is the only mode this lane ever requests.
  const governance = dispatchFabricationAdapterAction(ROBOTICS_SIMULATION_MANIFEST, {
    mode: 'SIMULATION',
    operatorConfirmed: false,
  });
  if (governance.status !== 'SIMULATION_READY') {
    return held('GOVERNANCE_BLOCKED', `governance:${governance.status}:${governance.blockers.join(',')}`, governance);
  }

  // 2. Resolve runtime + worker.
  const python = resolveFabricationPython();
  if (!python) {
    return held('NO_FABRICATION_RUNTIME', 'FABRICATION_VENV_NOT_RESOLVED', governance);
  }
  const worker = resolveWorker();
  if (!worker) {
    return held('CONFIG_HOLD', 'FABRICATION_ROBOTICS_WORKER_NOT_FOUND', governance);
  }

  const tenant = safeTenantSegment(spec.tenantId, 'default', 80);
  const artifact = safeTenantSegment(spec.artifactId, 'robotics', 100);
  const outDir = path.join(getFabricationPreviewDir(), tenant, artifact, 'robotics', `run-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });
  const requestPath = path.join(outDir, 'request.json');
  writeFileSync(requestPath, JSON.stringify({ ...spec, outDir }), 'utf8');

  // 3. Spawn bounded + offline under a hard timeout — ONLY inside an admitted heavy-job lease
  //    (the OpenCASCADE + Pinocchio worker is a GB-class process on an 8GB box). Paced: a busy Mac slows the
  //    worker down and a full slot makes it wait; neither refuses it.
  const admitted = await runPacedHeavyJob(
    { kind: 'render', estimatedMb: ROBOTICS_WORKER_ESTIMATE_MB, owner: `fabrication-robotics:${artifact}`, lane: 'background', waitDeadlineMs: 120_000, maxHoldMs: WORKER_TIMEOUT_MS + 60_000 },
    () => runWorkerProcess(python, [worker, '--request', requestPath, '--out-dir', outDir], {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: process.env.HOME ?? homedir(),
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      // Keep the venv strictly offline even if a library consults these.
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      PYTHONNOUSERSITE: '1',
    }, WORKER_TIMEOUT_MS),
  );
  if (!admitted.ok) {
    return held('ADMISSION_REFUSED', describeHeavyRefusal(admitted.refusal), governance);
  }
  const execution = admitted.value;

  if (execution.timedOut) {
    return held('TIMED_OUT', `WORKER_TIMED_OUT_AFTER_${WORKER_TIMEOUT_MS}MS`, governance);
  }

  const receipt = parseReceipt(String(execution.stdout ?? ''));
  if (!receipt) {
    const detail = String(execution.errorMessage ?? (execution.stderr || `EXIT_${execution.status}`)).slice(0, 400);
    return held('INVALID_RECEIPT', `WORKER_RECEIPT_UNPARSEABLE: ${detail}`, governance);
  }
  if (!receipt.ok) {
    return held('WORKER_FAILED', String(receipt.error ?? `WORKER_EXIT_${execution.status}`).slice(0, 400), governance);
  }

  // 4. Structural + safety validation. Any gap fails closed rather than reporting a pass.
  const { cad, mesh, kinematics } = receipt;
  const structurallyComplete = Boolean(
    cad && typeof cad.stepPath === 'string' && typeof cad.stlPath === 'string' && Number.isFinite(cad.volume)
    && mesh && typeof mesh.watertight === 'boolean' && Number.isFinite(mesh.volume)
    && kinematics && Number.isFinite(kinematics.ikResidual) && Number.isFinite(kinematics.perturbedResidual),
  );
  if (!structurallyComplete || !cad || !mesh || !kinematics) {
    return held('INVALID_RECEIPT', 'WORKER_RECEIPT_INCOMPLETE', governance);
  }
  if (!existsSync(cad.stepPath) || !existsSync(cad.stlPath)) {
    return held('INVALID_RECEIPT', 'WORKER_ARTIFACTS_MISSING_ON_DISK', governance);
  }
  // Re-assert the safety invariants the worker claims; anything else fails closed.
  if (receipt.actuated !== false || receipt.sentToMachine !== false || receipt.networkUsed !== false) {
    return held('INVALID_RECEIPT', 'WORKER_SAFETY_INVARIANT_VIOLATED', governance);
  }

  return {
    produced: true,
    state: 'PRODUCED',
    backend: String(receipt.backend ?? 'solomon-fabrication-robotics-worker-v1'),
    outDir: String(receipt.outDir ?? outDir),
    cad,
    mesh,
    kinematics,
    actuated: false,
    sentToMachine: false,
    networkUsed: false,
    governance,
    disclosure:
      'Solomon built a parametric CAD part, inspected its mesh, and solved a deterministic FK/IK round-trip entirely offline. '
      + 'This is a SIM/PLAN-only robotics proof — no device was actuated and no machine was contacted.',
  };
}

// ══════════════════════════════════════════════════════════════════════════════════
// NATIVE (pure-TypeScript) robotics lane: chain → FK/IK → plan → trajectory → sim → URDF.
//
// No Python venv, no native deps, no network, no GPU — runs on an 8GB box. Every stage is
// bounded and deterministic (seeded), and every stage can fail closed with an honest state:
// an unreachable IK target, a planner that cannot find a collision-free path, or a trajectory
// the sim-before-real check rejects is reported produced:false — never smoothed into a pass.
// The lane only ever requests SIMULATION from the live interlock: it plans, it never actuates.
// ══════════════════════════════════════════════════════════════════════════════════

export interface NativeRoboticsSpec {
  tenantId?: string;
  artifactId?: string;
  /** Preset name or a custom standard-DH chain. Default: 'six-dof-arm'. */
  chain?: 'six-dof-arm' | 'planar-2r' | KinematicChain;
  /** Start configuration. Default: joint-range midpoint. */
  start?: number[];
  /** Goal as a joint configuration OR a Cartesian target (solved by IK). */
  goal: { q?: number[]; position?: Vec3; rotation?: Mat3 };
  environment?: SimEnvironment;
  seed?: number;
  dt?: number;
  linkMeshes?: Record<number, UrdfLinkMesh>;
  /**
   * Time-parameterization. Default: the jerk-limited S-curve when EVERY joint declares jMax (both reference
   * chains do), otherwise the synchronized trapezoid. An explicit 'trapezoidal' on a chain that declares
   * jMax fails the sim honestly (JERK_STATE_MISSING / JERK_LIMIT): a trapezoid's jerk is unbounded.
   */
  profile?: 'trapezoidal' | 'scurve';
  /** Write URDF / trajectory / receipts under the tenant's fabrication preview dir. Default true. */
  persist?: boolean;
  planner?: { maxIterations?: number; stepSize?: number };
}

export type NativeRoboticsState =
  | 'PLANNED'
  | 'GOVERNANCE_BLOCKED'
  | 'INVALID_SPECIFICATION'
  | 'IK_UNREACHABLE'
  | 'IK_NOT_CONVERGED'
  | 'PLAN_FAILED'
  | 'SIM_FAILED';

export interface NativeRoboticsResult {
  produced: boolean;
  state: NativeRoboticsState;
  reason?: string;
  backend: 'solomon-native-ts-robotics-v1';
  /** Invariant: this lane simulates/plans only — it never actuates a machine. */
  actuated: false;
  sentToMachine: false;
  networkUsed: false;
  governance: FabricationAdapterDispatchResult | null;
  chain: { name: string; dof: number; reachBound: number; chainSha256: string } | null;
  environmentSource: 'SUPPLIED' | 'DEFAULT_REACH_ENVELOPE' | null;
  ik: IkResult | null;
  plan: Omit<MotionPlanResult, 'path'> & { waypoints: number[][] } | null;
  trajectory: TrajectoryResult | null;
  sim: SimBeforeRealReceipt | null;
  urdf: UrdfEmitResult | null;
  licenseScope: LicenseScopeReport;
  outDir: string | null;
  artifacts: Record<string, { path: string; sha256: string }>;
  receiptSha256: string;
  disclosure: string;
}

/** SIM/PLAN-only manifest for the native robotics lane. Structurally simulation-only. */
const NATIVE_ROBOTICS_MANIFEST: FabricationExecutionAdapterManifest = {
  adapterId: 'solomon-robotics-native-sim',
  kind: 'ROBOTIC_SYSTEM',
  label: 'Solomon native TS robotics plan/simulate lane',
  capabilities: ['forward-kinematics', 'inverse-kinematics', 'rrt-connect', 'trapezoidal-trajectory', 'scurve-trajectory', 'rnea-dynamics', 'self-collision', 'sim-before-real', 'urdf'],
  simulationOnly: true,
  machineEndpoint: null,
  safetyProofId: null,
  trustLevel: 'LAB_SIMULATION',
};

const NATIVE_DISCLOSURE = 'Native TypeScript plan/simulate lane: DH kinematics, damped-least-squares IK, seeded RRT-Connect (self-collision aware), '
  + 'jerk-limited S-curve timing (the default when every joint declares jMax) or a synchronized trapezoid, and a sim-before-real check '
  + '(RNEA joint torques when the chain declares link inertials; jerk only where every sample carries it). '
  + 'It never actuates hardware; a real machine additionally '
  + 'needs an attested binding, signed safety case and operator confirmation, and is held (EXECUTION_HELD_NO_BINDING) regardless.';

function resolveNativeChain(input: NativeRoboticsSpec['chain']): KinematicChain {
  if (input === 'planar-2r') return planarTwoLinkChain();
  if (!input || input === 'six-dof-arm') return sixDofArmChain();
  // Custom chain: copy only known numeric fields (never trust extra keys from a request body).
  return {
    name: String(input.name ?? 'custom-chain').slice(0, 64),
    units: input.units === 'mm' ? 'mm' : 'm',
    ...(Array.isArray(input.base) ? { base: input.base.map(Number) } : {}),
    ...(Array.isArray(input.tool) ? { tool: input.tool.map(Number) } : {}),
    joints: (Array.isArray(input.joints) ? input.joints : []).map((joint: DhJoint, i): DhJoint => ({
      name: String(joint?.name ?? `joint_${i + 1}`).slice(0, 64),
      type: joint?.type === 'prismatic' ? 'prismatic' : 'revolute',
      a: Number(joint?.a), alpha: Number(joint?.alpha), d: Number(joint?.d), theta: Number(joint?.theta ?? 0),
      min: Number(joint?.min), max: Number(joint?.max),
      ...(joint?.vMax !== undefined ? { vMax: Number(joint.vMax) } : {}),
      ...(joint?.aMax !== undefined ? { aMax: Number(joint.aMax) } : {}),
      ...(joint?.linkRadius !== undefined ? { linkRadius: Number(joint.linkRadius) } : {}),
      ...(joint?.jMax !== undefined ? { jMax: Number(joint.jMax) } : {}),
      ...(joint?.tauMax !== undefined ? { tauMax: Number(joint.tauMax) } : {}),
      ...(joint?.mass !== undefined ? { mass: Number(joint.mass) } : {}),
      ...(Array.isArray(joint?.com) ? { com: joint.com.slice(0, 3).map(Number) as Vec3 } : {}),
      ...(Array.isArray(joint?.inertia) ? { inertia: joint.inertia.slice(0, 9).map(Number) } : {}),
    })),
    ...(input.payload && typeof input.payload === 'object'
      ? { payload: { mass: Number(input.payload.mass), ...(Array.isArray(input.payload.com) ? { com: input.payload.com.slice(0, 3).map(Number) as Vec3 } : {}) } }
      : {}),
    ...(Array.isArray(input.allowedCollisionPairs)
      ? { allowedCollisionPairs: input.allowedCollisionPairs.slice(0, 256).map((pair) => [Number(pair?.[0]), Number(pair?.[1])] as [number, number]) }
      : {}),
  };
}

function finiteVec(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every((entry) => Number.isFinite(entry));
}

export function runFabricationRoboticsNative(spec: NativeRoboticsSpec): NativeRoboticsResult {
  // The native lane pulls in NO third-party runtime packages; the gate records that truthfully.
  const licenseScope = evaluateLicenseScope([]);
  const base = {
    backend: 'solomon-native-ts-robotics-v1' as const,
    actuated: false as const,
    sentToMachine: false as const,
    networkUsed: false as const,
    licenseScope,
    disclosure: NATIVE_DISCLOSURE,
  };
  const partial: Omit<NativeRoboticsResult, 'produced' | 'state' | 'reason' | 'receiptSha256' | keyof typeof base> = {
    governance: null, chain: null, environmentSource: null, ik: null, plan: null, trajectory: null, sim: null, urdf: null, outDir: null, artifacts: {},
  };
  const finish = (state: NativeRoboticsState, reason?: string): NativeRoboticsResult => {
    const body = { ...base, ...partial, produced: state === 'PLANNED', state, ...(reason ? { reason } : {}) };
    return {
      ...body,
      receiptSha256: canonicalSha256({
        state: body.state,
        reason: body.reason ?? null,
        chainSha256: body.chain?.chainSha256 ?? null,
        pathSha256: body.plan?.pathSha256 ?? null,
        trajectorySha256: body.trajectory?.trajectorySha256 ?? null,
        simReceiptSha256: body.sim?.simReceiptSha256 ?? null,
        urdfSha256: body.urdf?.sha256 ?? null,
        commandPlanSha256: body.governance?.simulation?.commandPlanSha256 ?? null,
      }),
    };
  };

  // 1. Chain + spec validation (bounded).
  let chain: KinematicChain;
  try {
    chain = resolveNativeChain(spec?.chain);
  } catch (error) {
    return finish('INVALID_SPECIFICATION', `CHAIN_UNREADABLE: ${(error as Error).message}`);
  }
  const chainProblems = validateChain(chain);
  if (chainProblems.length > 0) return finish('INVALID_SPECIFICATION', chainProblems.join(','));
  const dof = chain.joints.length;
  const reachBound = maxReachBound(chain);
  partial.chain = { name: chain.name, dof, reachBound, chainSha256: canonicalSha256(chain) };

  const obstacles: SimObstacle[] = Array.isArray(spec.environment?.obstacles) ? spec.environment!.obstacles! : [];
  let environment: SimEnvironment;
  if (spec.environment?.envelope) {
    environment = { envelope: spec.environment.envelope, obstacles };
    partial.environmentSource = 'SUPPLIED';
  } else {
    // Honest default: a cube bounding the chain's provable reach. It is labelled as a default
    // so no one mistakes it for a measured cell envelope.
    const origin = chain.base ? translation(chain.base) : [0, 0, 0];
    const margin = reachBound + Math.max(0, ...chain.joints.map((joint) => joint.linkRadius ?? 0)) + 1e-6;
    environment = {
      envelope: { min: [origin[0] - margin, origin[1] - margin, origin[2] - margin], max: [origin[0] + margin, origin[1] + margin, origin[2] + margin] },
      obstacles,
    };
    partial.environmentSource = 'DEFAULT_REACH_ENVELOPE';
  }

  const midpoint = chain.joints.map((joint) => (joint.min + joint.max) / 2);
  const start = spec.start === undefined ? midpoint : spec.start;
  if (!finiteVec(start, dof)) return finish('INVALID_SPECIFICATION', 'START_DOF_OR_VALUE_INVALID');
  if (!withinJointLimits(chain, start)) return finish('INVALID_SPECIFICATION', 'START_OUTSIDE_JOINT_LIMITS');

  // 2. Goal: joint-space directly, or Cartesian via IK (honest status either way).
  let goal: number[];
  if (spec.goal?.q !== undefined) {
    if (!finiteVec(spec.goal.q, dof)) return finish('INVALID_SPECIFICATION', 'GOAL_Q_DOF_OR_VALUE_INVALID');
    if (!withinJointLimits(chain, spec.goal.q)) return finish('INVALID_SPECIFICATION', 'GOAL_OUTSIDE_JOINT_LIMITS');
    goal = [...spec.goal.q];
  } else if (finiteVec(spec.goal?.position, 3)) {
    if (spec.goal.rotation !== undefined && !finiteVec(spec.goal.rotation, 9)) return finish('INVALID_SPECIFICATION', 'GOAL_ROTATION_INVALID');
    const ik = solveInverseKinematics(chain, { position: spec.goal.position as Vec3, ...(spec.goal.rotation ? { rotation: spec.goal.rotation } : {}) }, {
      initial: start,
      seed: spec.seed ?? 1,
    });
    partial.ik = ik;
    if (!ik.converged) {
      return finish(ik.status === 'UNREACHABLE' ? 'IK_UNREACHABLE' : 'IK_NOT_CONVERGED',
        `IK_${ik.status}: positionResidual=${ik.positionResidual.toExponential(3)} orientationResidual=${ik.orientationResidual.toExponential(3)}`);
    }
    goal = clampToLimits(chain, ik.q);
  } else {
    return finish('INVALID_SPECIFICATION', 'GOAL_REQUIRES_Q_OR_POSITION');
  }

  // 3. Governance FIRST for the plan/simulate work (simulation is the only mode requested).
  //    (Evaluated after cheap validation so malformed specs do not spend an audit entry.)
  const preflight = dispatchFabricationAdapterAction(NATIVE_ROBOTICS_MANIFEST, { mode: 'SIMULATION', operatorConfirmed: false });
  if (preflight.status !== 'SIMULATION_READY') {
    partial.governance = preflight;
    return finish('GOVERNANCE_BLOCKED', `governance:${preflight.status}:${preflight.blockers.join(',')}`);
  }

  // 4. Plan a collision-free joint-space path (the planner's validity = the sim's own geometry check).
  const planned = planJointMotion({
    start,
    goal,
    lower: chain.joints.map((joint) => joint.min),
    upper: chain.joints.map((joint) => joint.max),
    isStateValid: (q) => isConfigurationClear(chain, q, environment),
    seed: spec.seed ?? 1,
    maxIterations: spec.planner?.maxIterations,
    stepSize: spec.planner?.stepSize,
  });
  const { path: waypoints, ...planRest } = planned;
  partial.plan = { ...planRest, waypoints };
  if (!planned.solved) return finish('PLAN_FAILED', `${planned.status}:${planned.reason ?? ''}`);

  // 5. Time-parameterize under the declared per-joint limits (S-curve only with DECLARED jerk limits;
  //    it is the default whenever every joint declares one, so a jerk-limited chain gets a jerk-bounded plan).
  const jerkDeclaredEverywhere = chain.joints.every((joint) => joint.jMax && joint.jMax > 0);
  const scurve = (spec.profile ?? (jerkDeclaredEverywhere ? 'scurve' : 'trapezoidal')) === 'scurve';
  if (scurve && !jerkDeclaredEverywhere) return finish('INVALID_SPECIFICATION', 'SCURVE_REQUIRES_DECLARED_JMAX_PER_JOINT');
  const trajectory = timeParameterizePath(waypoints, {
    vMax: chain.joints.map((joint) => joint.vMax ?? 1),
    aMax: chain.joints.map((joint) => joint.aMax ?? 1),
    ...(scurve ? { jMax: chain.joints.map((joint) => joint.jMax as number) } : {}),
  }, { dt: spec.dt ?? 0.01, profile: scurve ? 'scurve' : 'trapezoidal' });
  partial.trajectory = trajectory;
  if (trajectory.status !== 'OK') return finish('INVALID_SPECIFICATION', `TRAJECTORY_${trajectory.reason ?? trajectory.status}`);

  // 6. Sim-before-real on the SAMPLED trajectory (not the waypoints) — the receipt the interlock demands.
  const sim = runSimBeforeReal(chain, trajectory, environment);
  partial.sim = sim;
  if (!sim.passed) return finish('SIM_FAILED', `SIM_VIOLATIONS:${sim.violationCount}`);

  // 7. URDF + the governed dry-run command plan (hashed joint trajectory through the interlock).
  partial.urdf = emitUrdf(chain, { linkMeshes: spec.linkMeshes });
  const governance = dispatchFabricationAdapterAction(NATIVE_ROBOTICS_MANIFEST, {
    mode: 'SIMULATION',
    operatorConfirmed: false,
    job: { type: 'robot-trajectory', samples: trajectory.samples, jointNames: chain.joints.map((joint, i) => joint.name ?? `j${i + 1}`) },
  });
  partial.governance = governance;
  if (governance.status !== 'SIMULATION_READY') return finish('GOVERNANCE_BLOCKED', `governance:${governance.status}`);

  // Sanity: the final sample IS the goal, re-checked through FK (not assumed).
  const finalQ = trajectory.samples[trajectory.samples.length - 1].q;
  const goalPos = forwardKinematics(chain, goal).position;
  const endPos = forwardKinematics(chain, finalQ).position;
  if (Math.hypot(goalPos[0] - endPos[0], goalPos[1] - endPos[1], goalPos[2] - endPos[2]) > 1e-9 * Math.max(1, reachBound)) {
    return finish('SIM_FAILED', 'TRAJECTORY_DOES_NOT_END_AT_GOAL');
  }

  // 8. Persist hashed artifacts (optional, bounded).
  if (spec.persist !== false) {
    const tenant = safeTenantSegment(spec.tenantId, 'default', 80);
    const artifact = safeTenantSegment(spec.artifactId, 'robotics-native', 100);
    const outDir = path.join(getFabricationPreviewDir(), tenant, artifact, 'robotics-native', `run-${Date.now()}`);
    mkdirSync(outDir, { recursive: true });
    const write = (name: string, content: string) => {
      const filePath = path.join(outDir, name);
      writeFileSync(filePath, content, 'utf8');
      partial.artifacts[name] = { path: filePath, sha256: sha256Hex(content) };
    };
    write('robot.urdf', partial.urdf.xml);
    write('trajectory.json', JSON.stringify({ profile: trajectory.profile, duration: trajectory.duration, dt: trajectory.dt, samples: trajectory.samples }));
    write('sim-before-real.json', JSON.stringify(sim, null, 2));
    write('command-plan.txt', `${(governance.simulation?.commandPlan ?? []).join('\n')}\n`);
    partial.outDir = outDir;
  }
  return finish('PLANNED');
}
