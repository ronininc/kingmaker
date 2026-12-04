/**
 * Solomon Twin Renderer — run persistence + restore.
 *
 * Filesystem-backed under the governed artifact root. Persists the verified run
 * record (run.json) alongside the artifacts Godot produced, and appends to a
 * run index. Restore reads prior verified artifacts from disk WITHOUT
 * re-invoking Godot — a restored run is RESTORED_ARTIFACT, never a NEW_RENDER.
 */

import { existsSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { godotArtifactRoot, type GodotRunResult } from './godot-adapter.js';

export type RunProvenanceKind = 'NEW_RENDER' | 'RESTORED_ARTIFACT' | 'REPLAYED_RENDER' | 'RERUN_SIMULATION';

export interface RunIndexEntry {
  runId: string;
  requestId: string;
  tenantId: string;
  projectTwinId: string;
  missionId: string;
  status: string;
  authority: string;
  completedAt: string;
  runDir: string;
  parentRunId?: string;
}

function indexPath(root: string): string { return join(root, 'runs-index.jsonl'); }

/** Persist a verified run record and index it. */
export function persistRun(result: GodotRunResult, opts: { artifactRoot?: string; parentRunId?: string } = {}): void {
  const root = opts.artifactRoot ?? godotArtifactRoot();
  const runDir = result.runDir ?? join(root, result.tenantId.replace(/[^A-Za-z0-9._-]/g, '_'), result.runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'run.json'), JSON.stringify({ ...result, parentRunId: opts.parentRunId ?? null }, null, 2));
  const entry: RunIndexEntry = {
    runId: result.runId,
    requestId: result.requestId,
    tenantId: result.tenantId,
    projectTwinId: result.projectTwinId,
    missionId: result.missionId,
    status: result.status,
    authority: result.authority,
    completedAt: result.completedAt,
    runDir,
    parentRunId: opts.parentRunId,
  };
  mkdirSync(root, { recursive: true });
  appendFileSync(indexPath(root), `${JSON.stringify(entry)}\n`);
}

function readIndex(root: string): RunIndexEntry[] {
  const p = indexPath(root);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) as RunIndexEntry; } catch { return null; } })
    .filter((e): e is RunIndexEntry => e !== null);
}

export function getRun(runId: string, opts: { artifactRoot?: string; tenantId?: string } = {}): GodotRunResult | null {
  const root = opts.artifactRoot ?? godotArtifactRoot();
  const entry = readIndex(root).reverse().find((e) => e.runId === runId && (!opts.tenantId || e.tenantId === opts.tenantId));
  if (!entry) return null;
  const runJson = join(entry.runDir, 'run.json');
  if (!existsSync(runJson)) return null;
  try { return JSON.parse(readFileSync(runJson, 'utf8')) as GodotRunResult; } catch { return null; }
}

export function listRunsForProjectTwin(tenantId: string, projectTwinId: string, opts: { artifactRoot?: string } = {}): RunIndexEntry[] {
  const root = opts.artifactRoot ?? godotArtifactRoot();
  return readIndex(root).filter((e) => e.tenantId === tenantId && e.projectTwinId === projectTwinId);
}

export interface RestoredRun {
  provenance: RunProvenanceKind;
  run: GodotRunResult | null;
  artifactsPresent: boolean;
  artifactsReVerified: boolean;
  rerunOccurred: false;
  note: string;
}

/**
 * Restore a prior run's artifacts from disk. Re-verifies artifact hashes but
 * NEVER re-invokes Godot or re-runs research/simulation. rerunOccurred is always
 * false — restoration is not a new render.
 */
export function restoreRun(runId: string, opts: { artifactRoot?: string; tenantId?: string } = {}): RestoredRun {
  const run = getRun(runId, opts);
  if (!run) {
    return { provenance: 'RESTORED_ARTIFACT', run: null, artifactsPresent: false, artifactsReVerified: false, rerunOccurred: false, note: 'Run not found in store.' };
  }
  const runDir = run.runDir ?? '';
  let allPresent = run.artifacts.length > 0;
  let allVerified = allPresent;
  for (const a of run.artifacts) {
    const p = join(runDir, a.filename);
    if (!existsSync(p)) { allPresent = false; allVerified = false; continue; }
    const actual = createHash('sha256').update(readFileSync(p)).digest('hex');
    if (actual !== a.sha256 || statSync(p).size !== a.byteSize) allVerified = false;
  }
  return {
    provenance: 'RESTORED_ARTIFACT',
    run,
    artifactsPresent: allPresent,
    artifactsReVerified: allVerified,
    rerunOccurred: false,
    note: 'Artifacts restored from the governed store. Godot was not re-invoked; no research or simulation was rerun.',
  };
}

/** Ensure the parent dir of the index exists (used by callers before writes). */
export function ensureArtifactRoot(root: string = godotArtifactRoot()): void {
  if (!existsSync(dirname(root))) mkdirSync(dirname(root), { recursive: true });
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
}
