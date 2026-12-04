const SYSTEM_LOCAL_TENANT_ID = 'primary'; // SAFE_SYSTEM_DEFAULT: local singleton runtime metadata, not customer-data tenant fallback.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, rmSync, mkdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, type Request, type Response } from 'express';
import { getBuildIdentity, getBuildSyncStatus } from '../utils/build-identity.js';
import { getDataRoot, getRuntimeRoot } from '../utils/runtime-paths.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { withGovernedMutation } from '../storage/governance-storage.js';

export const runtimeBuildInfoRouter = Router();

const RESET_CONFIRMATION = 'RESET_LOCAL_RUNTIME_DATA';

const DATA_RESET_TABLES = [
  'runtime_preferences',
  'session_history',
  'decision_records',
  'decisions',
  'certificates',
  'governed_memory_relationships',
  'governed_memory_entities',
  'governed_memory',
  'local_vector_index',
  'internet_source_records',
  'ghost_network_events',
  'file_catalog',
  'fabrication_sessions',
  'crm_message_events',
  'crm_history_events',
  'crm_waitlist_entries',
  'crm_customers',
  'merchant_profile_state',
  'merchant_assets',
  'merchant_setup_events',
  'review_queue',
  'review_actions',
  'action_executions',
  'action_approvals',
  'action_plans',
  'outcomes',
  'personal_data_records',
  'global_learning_records',
  'spatial_objects',
  'governed_orchestration_plans',
  'meta_workflow_steps',
  'meta_workflow_instances',
  'meta_state_transitions',
  'meta_policy_decisions',
  'meta_permission_decisions',
  'meta_system_events',
  'meta_boundary_actions',
  'meta_scheduled_jobs',
  'meta_hardware_safety_events',
  'meta_economic_assessments',
  'meta_learning_boundary_records',
];

const DATA_RESET_DIRS = [
  'uploads',
  'exports',
  'codegen-projects',
  'fabrication-previews',
  'merchant-assets',
  'updates/staged-runtime',
];

// Integrity hashes of the runtime bundle, the frontend dist and the executable. A packaged
// bundle is ~1.5 GB (plus a ~200 MB Electron binary), so hashing it SYNCHRONOUSLY on every
// request blocked the event loop for 5-14 s per call: /api/health, voice and typed turns all
// stalled, and a second desktop launch's 1.5 s identity probe read the healthy first instance
// as dead (D39). The bundle is immutable for the life of this process, so each hash is computed
// ONCE, by streaming reads that yield to the event loop, and every later request is served from
// the cache. The per-launch nonce proof (index.ts) is unchanged and never cached.
async function sha256File(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolvePromise());
  });
  return hash.digest('hex').toUpperCase();
}

async function listFiles(root: string): Promise<string[]> {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }
  return files.sort((a, b) => relative(root, a).localeCompare(relative(root, b)));
}

async function sha256Directory(root: string): Promise<string | null> {
  const files = await listFiles(root);
  if (files.length === 0) return existsSync(root) ? createHash('sha256').update('EMPTY_DIRECTORY').digest('hex').toUpperCase() : null;
  const hash = createHash('sha256');
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, '/');
    hash.update(rel);
    hash.update('\n');
    hash.update((await sha256File(file)) ?? '');
    hash.update('\n');
  }
  return hash.digest('hex').toUpperCase();
}

interface RuntimeIntegrityHashes {
  installerBuildHash: string | null;
  runtimeBundleHash: string | null;
  serverRuntimeHash: string | null;
  frontendDistHash: string | null;
}

type IntegrityHashPaths = { executablePath: string; bundlePath: string; serverEntryPath: string; frontendPath: string };
const integrityHashCache = new Map<string, Promise<RuntimeIntegrityHashes>>();
const integrityHashResults = new Map<string, RuntimeIntegrityHashes>();
const integrityHashKey = (paths: IntegrityHashPaths): string => JSON.stringify([paths.executablePath, paths.bundlePath, paths.serverEntryPath, paths.frontendPath]);

/** Already-computed hashes, or null. Never starts a hashing pass. */
export function cachedRuntimeIntegrityHashes(paths: IntegrityHashPaths): RuntimeIntegrityHashes | null {
  return integrityHashResults.get(integrityHashKey(paths)) ?? null;
}

/** Computed once per (executable, bundle, server entry, frontend) tuple; a failed pass is retried on the next call. */
export function runtimeIntegrityHashes(paths: IntegrityHashPaths): Promise<RuntimeIntegrityHashes> {
  const key = integrityHashKey(paths);
  const cached = integrityHashCache.get(key);
  if (cached) return cached;
  const pending = (async (): Promise<RuntimeIntegrityHashes> => ({
    installerBuildHash: await sha256File(paths.executablePath),
    runtimeBundleHash: await sha256Directory(paths.bundlePath),
    serverRuntimeHash: await sha256File(paths.serverEntryPath),
    frontendDistHash: await sha256Directory(paths.frontendPath),
  }))();
  integrityHashCache.set(key, pending);
  pending.then((value) => { integrityHashResults.set(key, value); }, () => { integrityHashCache.delete(key); });
  return pending;
}

function runtimeServerEntryPath(): string {
  const explicitRoot = (process.env.SOLOMON_RUNTIME_BUNDLE_PATH ?? '').trim();
  if (explicitRoot) return join(explicitRoot, 'server', 'index.mjs');
  return fileURLToPath(import.meta.url);
}

function runtimeBundlePath(): string {
  const explicitRoot = (process.env.SOLOMON_RUNTIME_BUNDLE_PATH ?? '').trim();
  if (explicitRoot) return resolve(explicitRoot);
  const stampPath = (process.env.SOLOMON_BUILD_STAMP_PATH ?? '').trim();
  if (stampPath) return dirname(resolve(stampPath));
  return dirname(dirname(runtimeServerEntryPath()));
}

function frontendDistPath(): string {
  return (process.env.SOLOMON_FRONTEND_DIST ?? '').trim() || join(runtimeBundlePath(), 'app', 'dist');
}

// `identityOnly` (the desktop shell's adoption/identity probe, `?lite=1`) never waits for, and
// never starts, the integrity hashing: it answers from whatever is already cached (null until a
// full request has computed them) and reports integrityHashesStatus so no caller mistakes a
// missing hash for a verified one.
async function buildRuntimeInfo(options: { identityOnly?: boolean } = {}) {
  const serverEntryPath = runtimeServerEntryPath();
  const bundlePath = runtimeBundlePath();
  const frontendPath = frontendDistPath();
  const executablePath = process.execPath;
  const paths = { executablePath, bundlePath, serverEntryPath, frontendPath };
  const hashes = options.identityOnly ? cachedRuntimeIntegrityHashes(paths) : await runtimeIntegrityHashes(paths);
  return {
    ok: true,
    buildIdentity: getBuildIdentity(),
    buildSync: getBuildSyncStatus(),
    gitCommit: getBuildIdentity().sourceRef,
    buildId: getBuildIdentity().buildId,
    builtAt: getBuildIdentity().builtAt,
    version: getBuildIdentity().version,
    runtimeMode: getBuildIdentity().runtimeMode,
    runtimeBundlePath: bundlePath,
    appDataPath: getDataRoot(),
    runtimeRootPath: getRuntimeRoot(),
    serverRuntimePath: serverEntryPath,
    frontendDistPath: frontendPath,
    executablePath,
    installerBuildHash: hashes?.installerBuildHash ?? null,
    runtimeBundleHash: hashes?.runtimeBundleHash ?? null,
    serverRuntimeHash: hashes?.serverRuntimeHash ?? null,
    frontendDistHash: hashes?.frontendDistHash ?? null,
    integrityHashesStatus: hashes ? 'COMPUTED' : 'NOT_COMPUTED',
    buildStampPath: (process.env.SOLOMON_BUILD_STAMP_PATH ?? '').trim() || null,
  };
}

function resetFilesystemData() {
  const dataRoot = getDataRoot();
  const resetDirs: string[] = [];
  for (const relativeDir of DATA_RESET_DIRS) {
    const target = join(dataRoot, relativeDir);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    resetDirs.push(target);
  }
  return resetDirs;
}

function resetRuntimeData(actorId: string) {
  const tableCounts: Record<string, number> = {};
  const mutation = withGovernedMutation({
    tenantId: SYSTEM_LOCAL_TENANT_ID,
    userId: actorId,
    mutationType: 'RUNTIME_DATA_RESET',
    entityType: 'runtime_data',
    entityId: 'local-runtime',
    operation: 'resetLocalRuntimeData',
    payload: {
      tables: DATA_RESET_TABLES,
      directories: DATA_RESET_DIRS,
      resetScope: 'LOCAL_RUNTIME_OPERATIONAL_DATA',
    },
  }, (db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      for (const table of DATA_RESET_TABLES) {
        const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(table);
        if (!exists) {
          tableCounts[table] = 0;
          continue;
        }
        const before = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
        db.prepare(`DELETE FROM ${table}`).run();
        tableCounts[table] = Number(before?.count ?? 0);
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    return tableCounts;
  });

  return {
    tableCounts: mutation.result,
    resetDirs: resetFilesystemData(),
    auditProof: mutation.auditProof,
  };
}

runtimeBuildInfoRouter.get('/', async (req: Request, res: Response) => {
  try {
    const identityOnly = String(req.query?.lite ?? '') === '1';
    return res.json({ ok: true, data: await buildRuntimeInfo({ identityOnly }) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

runtimeBuildInfoRouter.post('/reset-local-runtime-data', async (req: Request, res: Response) => {
  try {
    if (String(req.body?.confirmation ?? '') !== RESET_CONFIRMATION) {
      return res.status(400).json({
        ok: false,
        error: 'RESET_CONFIRMATION_REQUIRED',
        message: `Type ${RESET_CONFIRMATION} to reset local runtime data.`,
      });
    }
    const actorId = String(req.body?.actorId ?? req.headers['x-user-id'] ?? 'operator');
    const reset = resetRuntimeData(actorId);
    return res.json({
      ok: true,
      data: {
        status: 'LOCAL_RUNTIME_DATA_RESET',
        ...reset,
        buildInfo: await buildRuntimeInfo(),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
