// STUDIO PROJECT STORE — durable state for background studio projects.
//
// A project outlives the turn that started it and the process that ran it. Its state is one JSON file under the
// data root, rewritten on every change; each project also has its own folder (work/ for what Solomon writes,
// out/ for what the apps make) and its process record (process-record.ts).
//
// Crash recovery (the durable-job idea from Hermes Agent, reimplemented here; no code imported): the background
// task registry marks work FAILED after a restart, which is right for a one-shot lane but loses a long project.
// A studio project is a list of steps, and every step that finished wrote its files and its record, so after a
// restart the project RESUMES at the first unfinished step. A step that was mid-run is re-run from scratch (its
// outputs are overwritten, never trusted half-written); that is recorded as a recovery.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import type { HostReading } from './host-guard.js';
import type { OutputCheck } from './recipes.js';
import type { StudioRole } from './toolchain-data.js';

export type StudioProjectStatus = 'proposed' | 'running' | 'waiting' | 'cooling' | 'done' | 'partial' | 'failed' | 'stopped';
export type StudioStepKind = 'discover' | 'install' | 'produce' | 'summarize';
export type StudioStepStatus = 'pending' | 'running' | 'waiting' | 'done' | 'skipped' | 'failed';

export interface FoundTool {
  id: string;
  name: string;
  role: StudioRole;
  standsInFor: string;
  license: string;
  source: string;
  maturity: 'stable' | 'alpha';
  installed: boolean;
  /** The binary Solomon would run, when installed and drivable. */
  bin: string | null;
  /** What the registry says (version, download host), when it was checked. */
  registry: { version: string | null; from: string } | null;
  drivable: boolean;
  /** Picked for this project's starter pipeline, and why (or why not). */
  picked: boolean;
  why: string;
  note: string | null;
}

export interface StudioStep {
  id: string;
  kind: StudioStepKind;
  toolId: string | null;
  title: string;
  why: string;
  status: StudioStepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  ms: number | null;
  peakRssMb: number | null;
  detail: string | null;
  outputs: OutputCheck[];
  proposalId: string | null;
  attempts: number;
  /** The app process (group leader) while it runs, so a restart can stop an orphan before re-running the step. */
  childPid?: number | null;
  /** The binary that process runs (checked before any orphan is stopped: a reused pid is never touched). */
  childBin?: string | null;
  /** Waiting for the Mac (heat, a swamped CPU, memory): not tried again before this time. */
  notBefore?: string | null;
  /** How many of those waits it has had (1, 2, 4, then every 8 minutes; never a failure). */
  waits?: number;
  /** While its app runs: the pacer's duty cycle (1 = full speed), why, and the quality tier it started at. */
  pace?: { duty: number; why: string; tier: number } | null;
}

export interface StudioProject {
  id: string;
  tenantId: string;
  userId: string;
  conversationId: string | null;
  goal: string;
  title: string;
  domain: string;
  hostCare: boolean;
  namedTools: string[];
  status: StudioProjectStatus;
  /** One line: what it is doing right now. */
  phase: string;
  steps: StudioStep[];
  tools: FoundTool[];
  lastHost: HostReading | null;
  /** Who asked: kept so the project proposes installs as the same requester. */
  requester: { kind: string; enforced: boolean };
  /** A proposal to START the project, when the requester could only propose. */
  startProposalId: string | null;
  dir: string;
  recoveries: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type StudioProjectListener = (project: StudioProject, change: { spoken: string | null }) => void;

const MAX_PROJECTS = 100;
const listeners = new Set<StudioProjectListener>();
let cache: StudioProject[] | null = null;
let rootOverride: string | null = null;

/** TEST ONLY: keep projects under a scratch folder. */
export function __setStudioRootForTests(dir: string | null): void { rootOverride = dir; cache = null; }

export function studioRoot(): string { return rootOverride ?? join(getDataRoot(), 'studio-projects'); }
const storeFile = () => join(studioRoot(), 'projects.json');
export const projectDir = (id: string) => join(studioRoot(), id);
export const projectRecordFile = (id: string) => join(projectDir(id), 'process-record.jsonl');

function load(): StudioProject[] {
  if (cache) return cache;
  let loaded: StudioProject[] = [];
  try {
    if (existsSync(storeFile())) loaded = JSON.parse(readFileSync(storeFile(), 'utf8')) as StudioProject[];
  } catch { loaded = []; }
  cache = Array.isArray(loaded) ? loaded : [];
  return cache;
}

function persist(): void {
  const all = load();
  if (all.length > MAX_PROJECTS) all.splice(0, all.length - MAX_PROJECTS);
  mkdirSync(studioRoot(), { recursive: true });
  const tmp = `${storeFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  renameSync(tmp, storeFile());
}

export function saveStudioProject(project: StudioProject, spoken: string | null = null): StudioProject {
  const all = load();
  project.updatedAt = new Date().toISOString();
  const i = all.findIndex((p) => p.id === project.id);
  if (i >= 0) all[i] = project; else all.push(project);
  persist();
  for (const fn of [...listeners]) { try { fn(project, { spoken }); } catch { /* a listener never breaks a save */ } }
  return project;
}

export function getStudioProject(id: string): StudioProject | null {
  return load().find((p) => p.id === id) ?? null;
}

export function listStudioProjects(tenantId: string): StudioProject[] {
  return load().filter((p) => p.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Every tenant's projects (boot-time resume only). */
export function listAllStudioProjects(): StudioProject[] { return [...load()]; }

export const ACTIVE_STATUSES: ReadonlySet<StudioProjectStatus> = new Set(['running', 'waiting', 'cooling']);
export function activeStudioProjects(tenantId?: string): StudioProject[] {
  return load().filter((p) => ACTIVE_STATUSES.has(p.status) && (!tenantId || p.tenantId === tenantId));
}

export function onStudioProjectChange(fn: StudioProjectListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function newStudioProjectId(now = Date.now()): string {
  return `studio_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function ensureProjectDirs(id: string): { dir: string; work: string; out: string } {
  const dir = projectDir(id);
  const work = join(dir, 'work');
  const out = join(dir, 'out');
  mkdirSync(work, { recursive: true });
  mkdirSync(out, { recursive: true });
  return { dir, work, out };
}

/** TEST ONLY. */
export function __resetStudioStoreForTests(): void { cache = null; listeners.clear(); }
