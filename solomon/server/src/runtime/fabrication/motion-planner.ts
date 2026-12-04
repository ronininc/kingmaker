// Seeded RRT-Connect joint-space motion planner with path shortcutting — pure TypeScript.
//
// Deterministic by construction: all sampling flows from a seeded mulberry32 PRNG, so the
// same (start, goal, limits, validity, seed) yields the same path and the same pathSha256.
// Memory is bounded (maxNodes per tree) and time is bounded (maxIterations) so a planning
// request can never run away on an 8GB box. The caller supplies the state-validity callback
// (joint limits, collision, envelope …); the planner checks every edge by interpolating at
// `resolution` in joint space. A planning failure is reported honestly as FAILED — never a
// straight-line path that was not validated.

import { canonicalSha256, createSeededRng } from './seeded-rng.js';

export type JointState = number[];

export interface MotionPlanRequest {
  start: JointState;
  goal: JointState;
  lower: number[];
  upper: number[];
  isStateValid: (q: JointState) => boolean;
  seed?: number;
  /** Max joint-space step when extending a tree (Euclidean, radians/length units). */
  stepSize?: number;
  /** Edge collision-check resolution (max joint-space gap between checked states). */
  resolution?: number;
  maxIterations?: number;
  maxNodes?: number;
  shortcutIterations?: number;
}

export type MotionPlanStatus = 'SOLVED' | 'FAILED' | 'INVALID_START' | 'INVALID_GOAL' | 'INVALID_REQUEST';

export interface MotionPlanResult {
  status: MotionPlanStatus;
  solved: boolean;
  path: JointState[];
  rawWaypoints: number;
  iterations: number;
  nodes: number;
  seed: number;
  pathLength: number;
  validityChecks: number;
  pathSha256: string | null;
  reason?: string;
}

interface TreeNode { q: JointState; parent: number }

function distance(a: JointState, b: JointState): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

function steer(from: JointState, to: JointState, step: number): JointState {
  const d = distance(from, to);
  if (d <= step) return [...to];
  return from.map((value, i) => value + ((to[i] - value) * step) / d);
}

export function pathLength(path: JointState[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i += 1) total += distance(path[i - 1], path[i]);
  return total;
}

export function planJointMotion(request: MotionPlanRequest): MotionPlanResult {
  const seed = Math.floor(request.seed ?? 1);
  const dof = request.start.length;
  let validityChecks = 0;
  const fail = (status: MotionPlanStatus, reason: string, iterations = 0, nodes = 0): MotionPlanResult => ({
    status, solved: false, path: [], rawWaypoints: 0, iterations, nodes, seed, pathLength: 0, validityChecks, pathSha256: null, reason,
  });
  if (dof === 0 || request.goal.length !== dof || request.lower.length !== dof || request.upper.length !== dof) {
    return fail('INVALID_REQUEST', 'DOF_MISMATCH');
  }
  if (![...request.start, ...request.goal, ...request.lower, ...request.upper].every(Number.isFinite)) {
    return fail('INVALID_REQUEST', 'NON_FINITE_INPUT');
  }
  const span = Math.sqrt(request.lower.reduce((sum, low, i) => sum + (request.upper[i] - low) ** 2, 0));
  const stepSize = Math.max(1e-6, request.stepSize ?? Math.max(0.05, span / 20));
  const resolution = Math.max(1e-6, Math.min(request.resolution ?? stepSize / 8, stepSize));
  const maxIterations = Math.min(Math.max(1, Math.floor(request.maxIterations ?? 5000)), 200_000);
  const maxNodes = Math.min(Math.max(2, Math.floor(request.maxNodes ?? 20_000)), 100_000);
  const shortcutIterations = Math.min(Math.max(0, Math.floor(request.shortcutIterations ?? 200)), 10_000);

  const inLimits = (q: JointState) => q.every((value, i) => value >= request.lower[i] - 1e-12 && value <= request.upper[i] + 1e-12);
  const valid = (q: JointState): boolean => {
    validityChecks += 1;
    return inLimits(q) && request.isStateValid(q);
  };
  const edgeValid = (a: JointState, b: JointState): boolean => {
    const steps = Math.max(1, Math.ceil(distance(a, b) / resolution));
    for (let k = 1; k <= steps; k += 1) {
      const t = k / steps;
      if (!valid(a.map((value, i) => value + (b[i] - value) * t))) return false;
    }
    return true;
  };

  if (!valid(request.start)) return fail('INVALID_START', 'START_STATE_INVALID');
  if (!valid(request.goal)) return fail('INVALID_GOAL', 'GOAL_STATE_INVALID');

  const rng = createSeededRng(seed);
  const sample = (): JointState => request.lower.map((low, i) => low + rng() * (request.upper[i] - low));
  const nearest = (tree: TreeNode[], q: JointState): number => {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < tree.length; i += 1) {
      const d = distance(tree[i].q, q);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };
  const extend = (tree: TreeNode[], target: JointState): { state: 'REACHED' | 'ADVANCED' | 'TRAPPED'; index: number } => {
    const near = nearest(tree, target);
    const next = steer(tree[near].q, target, stepSize);
    if (!edgeValid(tree[near].q, next)) return { state: 'TRAPPED', index: -1 };
    tree.push({ q: next, parent: near });
    return { state: distance(next, target) < 1e-12 ? 'REACHED' : 'ADVANCED', index: tree.length - 1 };
  };
  const connect = (tree: TreeNode[], target: JointState): { state: 'REACHED' | 'ADVANCED' | 'TRAPPED'; index: number } => {
    let result = extend(tree, target);
    while (result.state === 'ADVANCED' && tree.length < maxNodes) result = extend(tree, target);
    return result;
  };
  const trace = (tree: TreeNode[], index: number): JointState[] => {
    const out: JointState[] = [];
    for (let i = index; i >= 0; i = tree[i].parent) out.push(tree[i].q);
    return out;
  };

  // Direct connection first — if the straight joint-space line is valid, it is the plan.
  let raw: JointState[] | null = edgeValid(request.start, request.goal) ? [[...request.start], [...request.goal]] : null;
  let iterations = 0;
  const startTree: TreeNode[] = [{ q: [...request.start], parent: -1 }];
  const goalTree: TreeNode[] = [{ q: [...request.goal], parent: -1 }];
  let a = startTree;
  let b = goalTree;
  while (!raw && iterations < maxIterations && startTree.length + goalTree.length < maxNodes) {
    iterations += 1;
    const qRand = sample();
    const extended = extend(a, qRand);
    if (extended.state !== 'TRAPPED') {
      const joined = connect(b, a[extended.index].q);
      if (joined.state === 'REACHED') {
        const fromA = trace(a, extended.index).reverse();
        const fromB = trace(b, joined.index);
        const combined = [...fromA, ...fromB.slice(1)];
        raw = a === startTree ? combined : combined.reverse();
        break;
      }
    }
    [a, b] = [b, a];
  }
  const nodes = startTree.length + goalTree.length;
  if (!raw) {
    return fail('FAILED', iterations >= maxIterations ? 'MAX_ITERATIONS_EXHAUSTED' : 'MAX_NODES_EXHAUSTED', iterations, nodes);
  }

  // Shortcutting: pick two random waypoints; if the straight edge between them is valid, splice.
  let path = raw;
  for (let s = 0; s < shortcutIterations && path.length > 2; s += 1) {
    const i = Math.floor(rng() * path.length);
    const j = Math.floor(rng() * path.length);
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    if (hi - lo < 2) continue;
    if (edgeValid(path[lo], path[hi])) path = [...path.slice(0, lo + 1), ...path.slice(hi)];
  }

  // Final independent re-validation of every edge — the SOLVED status rests on this.
  for (let k = 1; k < path.length; k += 1) {
    if (!edgeValid(path[k - 1], path[k])) return fail('FAILED', 'FINAL_REVALIDATION_FAILED', iterations, nodes);
  }
  return {
    status: 'SOLVED',
    solved: true,
    path,
    rawWaypoints: raw.length,
    iterations,
    nodes,
    seed,
    pathLength: pathLength(path),
    validityChecks,
    pathSha256: canonicalSha256(path),
  };
}
