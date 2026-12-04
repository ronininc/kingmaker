import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { normalizeTenantId } from './tenant-context.js';
import { generateId } from '../utils/ids.js';

// REPO ATTACH — the missing foundation for "point Solomon at a repo and work on it".
//
// The operator's north star: say "redo this website with these changes", Solomon pulls the repo,
// renders what's inside, takes voice edits, and writes the code. His first test was attaching a
// fresh clone of Solomon's own repo and having it build the clone out. None of that could happen
// because there was NO attach primitive — self-build is locked to Solomon's own allowlisted tree,
// CodeGen only targets its managed project dirs, and the GitHub connector is a fixture.
//
// This is brick 1: a governed, READ-ONLY attach of a LOCAL git repo — register it, verify it is a
// real git work tree, and inspect its structure. It never mutates the repo and never executes its
// code; mutation/build and URL-clone (which needs egress screening) are later, gated bricks. Local
// path only, tenant-scoped, audited, fail-closed.

export interface AttachedRepo {
  id: string;
  tenantId: string;
  path: string;
  head: string | null;
  attachedAt: string;
}

export interface RepoManifest {
  head: string | null;
  trackedFileCount: number;
  topLevel: string[];            // top-level entries (bounded)
  hasPackageJson: boolean;
  languages: Record<string, number>; // extension -> file count (bounded)
}

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS attached_repos (
    id          TEXT PRIMARY KEY,
    tenant_id   TEXT NOT NULL,
    repo_path   TEXT NOT NULL,
    head_commit TEXT,
    attached_at TEXT NOT NULL
  )`).run();
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: result.status === 0, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

/** A path is attachable only if it exists, is a directory, and is a real git work tree. */
export function isGitWorkTree(path: string): boolean {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) return false;
    return runGit(path, ['rev-parse', '--is-inside-work-tree']).stdout.trim() === 'true';
  } catch {
    return false;
  }
}

function headCommit(path: string): string | null {
  const r = runGit(path, ['rev-parse', 'HEAD']);
  return r.ok ? r.stdout.trim() : null;
}

export type AttachResult =
  | { ok: true; repo: AttachedRepo }
  | { ok: false; reason: 'invalid_input' | 'path_not_found' | 'not_a_git_repo'; message: string };

/**
 * Attach a LOCAL git repository as a governed, read-only target. It is registered, not copied and
 * not modified. A URL source is intentionally NOT accepted here — cloning a remote is an egress
 * operation that must go through the SSRF/egress screen; that is a separate gated brick.
 */
export function attachLocalRepository(input: { tenantId: string; userId: string; localPath: string }): AttachResult {
  const tenantId = normalizeTenantId(input.tenantId);
  const userId = String(input.userId ?? '').trim();
  const raw = String(input.localPath ?? '').trim();
  if (!tenantId || !userId || !raw) {
    return { ok: false, reason: 'invalid_input', message: 'A tenant, an authenticated user, and a local path are all required.' };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return { ok: false, reason: 'invalid_input', message: 'A URL was given. Only a LOCAL path attaches here; remote clone is a separate egress-gated step.' };
  }
  const path = resolve(raw);
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    return { ok: false, reason: 'path_not_found', message: `No directory exists at ${path}.` };
  }
  if (!isGitWorkTree(path)) {
    return { ok: false, reason: 'not_a_git_repo', message: `${path} is not a git repository (no work tree). Clone or init it first.` };
  }
  // A path BENEATH the repository (e.g. /repo/packages/app) is still "inside a work
  // tree", but a later `git clone` from it fails — clone does not search parents for
  // the repository. Persist the work-tree ROOT so every attached repo can open an
  // edit session; fall back to the given path only if the toplevel cannot resolve.
  const toplevel = runGit(path, ['rev-parse', '--show-toplevel']).stdout.trim();
  const rootPath = toplevel ? resolve(toplevel) : path;
  const repo: AttachedRepo = {
    id: generateId('repo'),
    tenantId,
    path: rootPath,
    head: headCommit(rootPath),
    attachedAt: new Date().toISOString(),
  };
  getGovernanceStorage().transaction('attachLocalRepository', (db) => {
    ensure(db);
    db.prepare(`INSERT INTO attached_repos (id, tenant_id, repo_path, head_commit, attached_at) VALUES (?, ?, ?, ?, ?)`)
      .run(repo.id, repo.tenantId, repo.path, repo.head, repo.attachedAt);
    return null;
  });
  // Audit: attaching a repo is a governed action, chained to the tenant + the attaching user.
  appendLedger({
    tenantId,
    userId,
    requestPayload: { action: 'repo.attach', localPath: path },
    responsePayload: { repoId: repo.id, head: repo.head },
    recordType: 'ACTION',
  });
  return { ok: true, repo };
}

export function listAttachedRepositories(tenantId: string): AttachedRepo[] {
  const tenant = normalizeTenantId(tenantId);
  if (!tenant) return [];
  return getGovernanceStorage().read('listAttachedRepositories', (db) => {
    ensure(db);
    const rows = db.prepare(`SELECT id, tenant_id, repo_path, head_commit, attached_at FROM attached_repos WHERE tenant_id = ? ORDER BY attached_at DESC`).all(tenant) as Array<{ id: string; tenant_id: string; repo_path: string; head_commit: string | null; attached_at: string }>;
    return rows.map((r) => ({ id: r.id, tenantId: r.tenant_id, path: r.repo_path, head: r.head_commit, attachedAt: r.attached_at }));
  });
}

export function getAttachedRepository(tenantId: string, id: string): AttachedRepo | null {
  const tenant = normalizeTenantId(tenantId);
  if (!tenant || !id) return null;
  return getGovernanceStorage().read('getAttachedRepository', (db) => {
    ensure(db);
    const r = db.prepare(`SELECT id, tenant_id, repo_path, head_commit, attached_at FROM attached_repos WHERE tenant_id = ? AND id = ?`).get(tenant, id) as { id: string; tenant_id: string; repo_path: string; head_commit: string | null; attached_at: string } | undefined;
    return r ? { id: r.id, tenantId: r.tenant_id, path: r.repo_path, head: r.head_commit, attachedAt: r.attached_at } : null;
  });
}

const MANIFEST_LANG_CAP = 30;
const MANIFEST_TOPLEVEL_CAP = 50;

export type InspectResult =
  | { ok: true; manifest: RepoManifest }
  | { ok: false; reason: 'not_found' | 'unreadable'; message: string };

/** Read-only structural view of an attached repo, bounded via `git ls-files` (tracked files only). */
export function inspectAttachedRepository(tenantId: string, id: string): InspectResult {
  const repo = getAttachedRepository(tenantId, id);
  if (!repo) return { ok: false, reason: 'not_found', message: 'No attached repository with that id for this tenant.' };
  if (!isGitWorkTree(repo.path)) return { ok: false, reason: 'unreadable', message: `The attached repo at ${repo.path} is no longer a readable git work tree.` };
  const listed = runGit(repo.path, ['ls-files']);
  const files = listed.ok ? listed.stdout.split('\n').map((f) => f.trim()).filter(Boolean) : [];
  const topLevel = new Set<string>();
  const languages: Record<string, number> = {};
  let hasPackageJson = false;
  for (const file of files) {
    const top = file.split('/')[0];
    if (top) topLevel.add(top);
    if (file === 'package.json') hasPackageJson = true;
    const dot = file.lastIndexOf('.');
    const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : '(none)';
    if (Object.keys(languages).length < MANIFEST_LANG_CAP || languages[ext] !== undefined) {
      languages[ext] = (languages[ext] ?? 0) + 1;
    }
  }
  return {
    ok: true,
    manifest: {
      head: repo.head,
      trackedFileCount: files.length,
      topLevel: [...topLevel].sort().slice(0, MANIFEST_TOPLEVEL_CAP),
      hasPackageJson,
      languages,
    },
  };
}

export function detachRepository(tenantId: string, id: string): { removed: number } {
  const tenant = normalizeTenantId(tenantId);
  if (!tenant || !id) return { removed: 0 };
  return getGovernanceStorage().transaction('detachRepository', (db) => {
    ensure(db);
    const info = db.prepare(`DELETE FROM attached_repos WHERE tenant_id = ? AND id = ?`).run(tenant, id);
    return { removed: Number(info.changes ?? 0) };
  });
}
