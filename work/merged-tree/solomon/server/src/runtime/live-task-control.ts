import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chainedHash, GENESIS_HASH, sha256 } from '../utils/hashing.js';
import { getNodesDir, safeTenantSegment } from '../utils/runtime-paths.js';

export type LiveTaskLane = 'mission' | 'codegen' | 'fabrication' | 'titan' | 'evidence';
export type LiveDirectionAction = 'PAUSE' | 'RESUME' | 'STOP' | 'REVISE';
export type LiveTaskState = 'RUNNING' | 'PAUSED' | 'REVISION_PENDING' | 'STOP_REQUESTED' | 'STOPPED' | 'COMPLETED' | 'FAILED';

export interface LiveDirectionRecord {
  revision: number;
  action: LiveDirectionAction;
  instruction: string;
  createdAt: string;
  previousDigest: string;
  digest: string;
  appliedBy: 'voice' | 'typed' | 'runtime';
}

export interface LiveTaskControl {
  schemaVersion: 'solomon-live-task-control-v1';
  taskId: string;
  tenantId: string;
  originalObjective: string;
  originalObjectiveDigest: string;
  lane: LiveTaskLane;
  stage: string;
  state: LiveTaskState;
  revision: number;
  appliedRevision: number;
  updateChainHead: string;
  updates: LiveDirectionRecord[];
  createdAt: string;
  updatedAt: string;
}

const activeControllers = new Map<string, AbortController>();
const wakeups = new Map<string, Set<() => void>>();

function required(value: unknown, label: string, max = 4_000): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > max) throw new Error(`LIVE_TASK_${label}_INVALID`);
  return normalized;
}

function key(tenantId: string, taskId: string): string { return `${tenantId}\u0000${taskId}`; }
function root(tenantId: string): string {
  const path = join(getNodesDir(), 'live-task-control', safeTenantSegment(tenantId, 'tenant', 80));
  mkdirSync(path, { recursive: true });
  return path;
}
function taskPath(tenantId: string, taskId: string): string { return join(root(tenantId), `${sha256(taskId)}.json`); }
function persist(task: LiveTaskControl): LiveTaskControl {
  const next = { ...task, updatedAt: new Date().toISOString() };
  const path = taskPath(next.tenantId, next.taskId);
  const temporary = `${path}.${process.pid}.next`;
  writeFileSync(temporary, JSON.stringify(next, null, 2), 'utf8');
  renameSync(temporary, path);
  return next;
}
function wake(taskKey: string): void {
  for (const resolve of wakeups.get(taskKey) ?? []) resolve();
  wakeups.delete(taskKey);
}

export function classifyLiveDirection(value: unknown): LiveDirectionAction {
  const text = required(value, 'DIRECTION').toLowerCase();
  if (/^(stop|cancel|abort|end)(\s|$)/.test(text)) return 'STOP';
  if (/^(pause|hold|wait)(\s|$)/.test(text)) return 'PAUSE';
  if (/^(resume|continue|carry on|go on)(\s|$)/.test(text)) return 'RESUME';
  return 'REVISE';
}

export function createLiveTaskControl(input: { tenantId: string; taskId: string; objective: string; lane?: LiveTaskLane }): LiveTaskControl {
  const tenantId = required(input.tenantId, 'TENANT', 200);
  const taskId = required(input.taskId, 'ID', 240);
  const objective = required(input.objective, 'OBJECTIVE');
  const existing = getLiveTaskControl(tenantId, taskId);
  if (existing) {
    if (existing.originalObjectiveDigest !== sha256(objective)) throw new Error('LIVE_TASK_ORIGINAL_OBJECTIVE_IMMUTABLE');
    return existing;
  }
  const timestamp = new Date().toISOString();
  return persist({
    schemaVersion: 'solomon-live-task-control-v1', taskId, tenantId,
    originalObjective: objective, originalObjectiveDigest: sha256(objective),
    lane: input.lane ?? 'mission', stage: 'accepted', state: 'RUNNING',
    revision: 0, appliedRevision: 0, updateChainHead: GENESIS_HASH, updates: [],
    createdAt: timestamp, updatedAt: timestamp,
  });
}

export function getLiveTaskControl(tenantValue: string, taskValue: string): LiveTaskControl | null {
  const tenantId = required(tenantValue, 'TENANT', 200);
  const taskId = required(taskValue, 'ID', 240);
  const path = taskPath(tenantId, taskId);
  if (!existsSync(path)) return null;
  const task = JSON.parse(readFileSync(path, 'utf8')) as LiveTaskControl;
  if (task.tenantId !== tenantId || task.taskId !== taskId) throw new Error('LIVE_TASK_IDENTITY_MISMATCH');
  return task;
}

export function applyLiveDirection(input: {
  tenantId: string; taskId: string; instruction: string; action?: LiveDirectionAction;
  expectedRevision?: number; appliedBy?: LiveDirectionRecord['appliedBy'];
}): LiveTaskControl {
  const task = getLiveTaskControl(input.tenantId, input.taskId);
  if (!task) throw new Error('LIVE_TASK_NOT_FOUND');
  if (input.expectedRevision !== undefined && input.expectedRevision !== task.revision) throw new Error('LIVE_TASK_STALE_REVISION');
  if (['COMPLETED', 'FAILED', 'STOPPED'].includes(task.state)) throw new Error('LIVE_TASK_ALREADY_TERMINAL');
  const instruction = required(input.instruction, 'DIRECTION');
  if (input.action && !['PAUSE', 'RESUME', 'STOP', 'REVISE'].includes(input.action)) throw new Error('LIVE_TASK_ACTION_INVALID');
  const action = input.action ?? classifyLiveDirection(instruction);
  const revision = task.revision + 1;
  const createdAt = new Date().toISOString();
  const payload = { taskId: task.taskId, originalObjectiveDigest: task.originalObjectiveDigest, revision, action, instruction, createdAt };
  const record: LiveDirectionRecord = {
    revision, action, instruction, createdAt, previousDigest: task.updateChainHead,
    digest: chainedHash(task.updateChainHead, payload), appliedBy: input.appliedBy ?? 'voice',
  };
  const state: LiveTaskState = action === 'STOP' ? 'STOP_REQUESTED'
    : action === 'PAUSE' ? 'PAUSED'
      : action === 'RESUME' ? 'RUNNING' : 'REVISION_PENDING';
  const next = persist({ ...task, state, revision, updateChainHead: record.digest, updates: [...task.updates, record] });
  const taskKey = key(task.tenantId, task.taskId);
  // Revisions are cooperative: the current atomic unit keeps its captured
  // revision, then the new instruction is applied at the next checkpoint. A
  // pause or stop must interrupt immediately, so those abort the active child.
  if (action === 'PAUSE' || action === 'STOP') activeControllers.get(taskKey)?.abort(new Error(`LIVE_TASK_${action}`));
  wake(taskKey);
  return next;
}

export function effectiveLiveTaskObjective(task: LiveTaskControl): string {
  const revisions = task.updates.filter((entry) => entry.action === 'REVISE').map((entry) => `Revision ${entry.revision}: ${entry.instruction}`);
  return [task.originalObjective, revisions.length ? 'Operator revisions (in order):' : '', ...revisions].filter(Boolean).join('\n');
}

export function markLiveTaskCheckpoint(input: { tenantId: string; taskId: string; lane?: LiveTaskLane; stage: string; appliedRevision?: number; state?: LiveTaskState }): LiveTaskControl {
  const task = getLiveTaskControl(input.tenantId, input.taskId);
  if (!task) throw new Error('LIVE_TASK_NOT_FOUND');
  const appliedRevision = input.appliedRevision ?? task.appliedRevision;
  if (appliedRevision < task.appliedRevision || appliedRevision > task.revision) throw new Error('LIVE_TASK_APPLIED_REVISION_INVALID');
  return persist({ ...task, lane: input.lane ?? task.lane, stage: required(input.stage, 'STAGE', 500), appliedRevision, state: input.state ?? task.state });
}

export function armLiveTaskAbortSignal(tenantId: string, taskId: string): AbortSignal {
  const task = getLiveTaskControl(tenantId, taskId);
  if (!task) throw new Error('LIVE_TASK_NOT_FOUND');
  const controller = new AbortController();
  activeControllers.set(key(tenantId, taskId), controller);
  if (task.state === 'STOP_REQUESTED' || task.state === 'STOPPED' || task.state === 'PAUSED') controller.abort(new Error(`LIVE_TASK_${task.state}`));
  return controller.signal;
}

export function releaseLiveTaskAbortSignal(tenantId: string, taskId: string, signal: AbortSignal): void {
  const taskKey = key(tenantId, taskId);
  if (activeControllers.get(taskKey)?.signal === signal) activeControllers.delete(taskKey);
}

export async function waitForLiveTaskWake(tenantId: string, taskId: string, timeoutMs = 30_000): Promise<void> {
  const taskKey = key(tenantId, taskId);
  await new Promise<void>((resolve) => {
    const listeners = wakeups.get(taskKey) ?? new Set<() => void>();
    let done = false;
    const finish = (): void => { if (done) return; done = true; clearTimeout(timer); listeners.delete(finish); resolve(); };
    const timer = setTimeout(finish, Math.max(10, Math.min(timeoutMs, 60_000)));
    timer.unref();
    listeners.add(finish);
    wakeups.set(taskKey, listeners);
  });
}
