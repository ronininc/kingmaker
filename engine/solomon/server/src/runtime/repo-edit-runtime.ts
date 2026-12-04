import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, dirname, join, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { normalizeTenantId } from './tenant-context.js';
import { generateId } from '../utils/ids.js';
import { getRepoWorkspacesDir } from '../utils/runtime-paths.js';
import { getAttachedRepository } from './repo-attach-runtime.js';

// REPO EDIT (brick 2) — Solomon edits an attached repo on a COPY and shows a DIFF.
//
// The operator chose copy/worktree + diff over in-place: his attached repo (e.g. a fresh clone of
// Solomon) must stay clean; Solomon works on an isolated working copy, proposes a diff, and only
// commits on confirmation. This is the substrate CodeGen writes THROUGH — stageRepoEdit is the
// seam that accepts file changes (from CodeGen or a deterministic edit); nothing here ever executes
// the repo's own code, and the original attached repo tree is only ever READ (git clone), never
// written. propose(diff) → confirm → execute(commit); tenant-scoped; audited; fail-closed.

export interface RepoEditSession {
  id: string;
  tenantId: string;
  repoId: string;
  copyPath: string;
  baseHead: string | null;
  status: 'OPEN' | 'COMMITTED' | 'DISCARDED';
  createdAt: string;
}

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS repo_edit_sessions (
    id         TEXT PRIMARY KEY,
    tenant_id  TEXT NOT NULL,
    repo_id    TEXT NOT NULL,
    copy_path  TEXT NOT NULL,
    base_head  TEXT,
    status     TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`).run();
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

function rowToSession(r: { id: string; tenant_id: string; repo_id: string; copy_path: string; base_head: string | null; status: string; created_at: string }): RepoEditSession {
  return { id: r.id, tenantId: r.tenant_id, repoId: r.repo_id, copyPath: r.copy_path, baseHead: r.base_head, status: r.status as RepoEditSession['status'], createdAt: r.created_at };
}

export type OpenResult =
  | { ok: true; session: RepoEditSession }
  | { ok: false; reason: 'invalid_input' | 'repo_not_found' | 'clone_failed'; message: string };

/** Open an edit session: local-clone the attached repo into an isolated working copy. Original is only read. */
export function openRepoEditSession(input: { tenantId: string; userId: string; repoId: string }): OpenResult {
  const tenantId = normalizeTenantId(input.tenantId);
  const userId = String(input.userId ?? '').trim();
  const repoId = String(input.repoId ?? '').trim();
  if (!tenantId || !userId || !repoId) return { ok: false, reason: 'invalid_input', message: 'A tenant, user, and repoId are required.' };
  const repo = getAttachedRepository(tenantId, repoId);
  if (!repo) return { ok: false, reason: 'repo_not_found', message: 'No attached repository with that id for this tenant.' };

  const sessionId = generateId('edit');
  const copyPath = join(getRepoWorkspacesDir(), sessionId);
  // --no-hardlinks makes the copy fully independent of the source object store; the source is only read.
  const cloned = spawnSync('git', ['clone', '--quiet', '--no-hardlinks', repo.path, copyPath], { encoding: 'utf8' });
  if (cloned.status !== 0) {
    try { rmSync(copyPath, { recursive: true, force: true }); } catch { /* */ }
    return { ok: false, reason: 'clone_failed', message: `Could not create a working copy: ${String(cloned.stderr ?? '').slice(0, 200)}` };
  }
  // Base the session on the tip that was ACTUALLY cloned, not the HEAD recorded at
  // attachment time: the source may have advanced since attach, and pinning to the
  // stale attach-time head would attribute every intervening upstream commit to the
  // Solomon edit when filesChanged is later computed against it.
  const clonedHead = runGit(copyPath, ['rev-parse', 'HEAD']).stdout.trim();
  const baseHead = clonedHead || repo.head;
  const session: RepoEditSession = { id: sessionId, tenantId, repoId, copyPath, baseHead, status: 'OPEN', createdAt: new Date().toISOString() };
  getGovernanceStorage().transaction('openRepoEditSession', (db) => {
    ensure(db);
    db.prepare(`INSERT INTO repo_edit_sessions (id, tenant_id, repo_id, copy_path, base_head, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(session.id, tenantId, repoId, copyPath, session.baseHead, session.status, session.createdAt);
    return null;
  });
  appendLedger({ tenantId, userId, requestPayload: { action: 'repo.edit.open', repoId }, responsePayload: { sessionId, baseHead: session.baseHead }, recordType: 'ACTION' });
  return { ok: true, session };
}

export function getRepoEditSession(tenantId: string, sessionId: string): RepoEditSession | null {
  const tenant = normalizeTenantId(tenantId);
  if (!tenant || !sessionId) return null;
  return getGovernanceStorage().read('getRepoEditSession', (db) => {
    ensure(db);
    const r = db.prepare(`SELECT * FROM repo_edit_sessions WHERE tenant_id = ? AND id = ?`).get(tenant, sessionId) as Parameters<typeof rowToSession>[0] | undefined;
    return r ? rowToSession(r) : null;
  });
}

// A single file change fed to the working copy — from CodeGen's output or a deterministic edit.
export interface RepoFileEdit { path: string; content: string }

export type StageResult =
  | { ok: true; written: string[] }
  | { ok: false; reason: 'session_not_found' | 'not_open' | 'path_escape' | 'protected_path' | 'invalid_input'; message: string };

/** Write operator/CodeGen-supplied file changes into the working copy. Confined to the copy; .git is protected. */
export function stageRepoEdit(input: { tenantId: string; sessionId: string; files: RepoFileEdit[] }): StageResult {
  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return { ok: false, reason: 'session_not_found', message: 'No edit session with that id for this tenant.' };
  if (session.status !== 'OPEN') return { ok: false, reason: 'not_open', message: `This session is ${session.status}; open a new one to edit again.` };
  if (!Array.isArray(input.files) || input.files.length === 0) return { ok: false, reason: 'invalid_input', message: 'No file changes were provided.' };
  const root = resolve(session.copyPath);
  const realRoot = realpathSync(root);
  // Validate the ENTIRE batch BEFORE writing anything: a later invalid/escaping path
  // must not leave earlier files already written in the working copy, where a rejected
  // batch would otherwise surface as a partial, silent change in a later diff/commit.
  const planned: { rel: string; target: string; content: string }[] = [];
  for (const file of input.files) {
    const rel = String(file?.path ?? '').trim();
    if (!rel) return { ok: false, reason: 'invalid_input', message: 'A file change is missing its path.' };
    const target = resolve(root, rel);
    // Confine every write to the working copy; a .git write could corrupt history or plant hooks.
    if (target !== root && !target.startsWith(root + sep)) return { ok: false, reason: 'path_escape', message: `Refused: ${rel} escapes the working copy.` };
    if (target.split(sep).includes('.git')) return { ok: false, reason: 'protected_path', message: `Refused: ${rel} writes into .git.` };
    // Symlink-safe: a tracked symlink (an ancestor directory OR the target itself) could point OUTSIDE the
    // copy, and mkdirSync/writeFileSync would follow it (a lexical startsWith check does not). Verify the
    // nearest EXISTING ancestor's REAL path is beneath the real workspace root BEFORE creating dirs, and
    // refuse a target that is itself a symlink.
    let ancestor = dirname(target);
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    const realAncestor = realpathSync(ancestor);
    if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + sep)) return { ok: false, reason: 'path_escape', message: `Refused: ${rel} resolves outside the working copy through a symlink.` };
    if (existsSync(target) && lstatSync(target).isSymbolicLink()) return { ok: false, reason: 'path_escape', message: `Refused: ${rel} is a symlink.` };
    planned.push({ rel, target, content: String(file.content ?? '') });
  }
  // Every path validated — only now commit the writes so the batch is all-or-nothing.
  const written: string[] = [];
  for (const item of planned) {
    mkdirSync(dirname(item.target), { recursive: true });
    writeFileSync(item.target, item.content, 'utf8');
    written.push(item.rel);
  }
  return { ok: true, written };
}

export type DiffResult =
  | { ok: true; diff: string; filesChanged: string[] }
  | { ok: false; reason: 'session_not_found' | 'unreadable'; message: string };

/** The reviewable proposal: a unified diff of the working copy vs its base. Never touches the original. */
export function diffRepoEditSession(tenantId: string, sessionId: string): DiffResult {
  const session = getRepoEditSession(tenantId, sessionId);
  if (!session) return { ok: false, reason: 'session_not_found', message: 'No edit session with that id for this tenant.' };
  if (!existsSync(session.copyPath)) return { ok: false, reason: 'unreadable', message: 'The working copy no longer exists.' };
  runGit(session.copyPath, ['add', '-A']);
  const names = runGit(session.copyPath, ['diff', '--cached', '--name-only']);
  const diff = runGit(session.copyPath, ['diff', '--cached']);
  return { ok: true, diff: diff.stdout, filesChanged: names.stdout.split('\n').map((s) => s.trim()).filter(Boolean) };
}

export type CommitResult =
  | { ok: true; committed: true; commit: string; patch: string; filesChanged: string[] }
  | { ok: false; reason: 'session_not_found' | 'not_open' | 'nothing_to_commit' | 'commit_failed'; message: string };

/**
 * CONFIRM → EXECUTE: commit the staged changes in the WORKING COPY and return the patch. The
 * operator's original attached repo is still untouched; landing the patch there is their explicit
 * next action, not a side effect of this call.
 */
export function commitRepoEditSession(input: { tenantId: string; userId: string; sessionId: string; message: string }): CommitResult {
  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return { ok: false, reason: 'session_not_found', message: 'No edit session with that id for this tenant.' };
  if (session.status !== 'OPEN') return { ok: false, reason: 'not_open', message: `This session is ${session.status}.` };
  runGit(session.copyPath, ['add', '-A']);
  const staged = runGit(session.copyPath, ['diff', '--cached', '--name-only']).stdout.trim();
  if (!staged) return { ok: false, reason: 'nothing_to_commit', message: 'No changes to commit — stage an edit first.' };
  const msg = String(input.message ?? '').trim() || 'Solomon edit';
  const committed = runGit(session.copyPath, ['-c', 'user.email=solomon@local', '-c', 'user.name=Solomon', 'commit', '-q', '-m', msg]);
  if (!committed.ok) return { ok: false, reason: 'commit_failed', message: committed.stderr.slice(0, 200) };
  const head = runGit(session.copyPath, ['rev-parse', 'HEAD']).stdout.trim();
  const patch = runGit(session.copyPath, ['format-patch', '-1', '--stdout']).stdout;
  const filesChanged = runGit(session.copyPath, ['diff', '--name-only', `${session.baseHead ?? 'HEAD~1'}..HEAD`]).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  getGovernanceStorage().transaction('commitRepoEditSession', (db) => {
    ensure(db);
    db.prepare(`UPDATE repo_edit_sessions SET status = 'COMMITTED' WHERE tenant_id = ? AND id = ?`).run(session.tenantId, session.id);
    return null;
  });
  appendLedger({ tenantId: session.tenantId, userId: String(input.userId ?? '').trim(), requestPayload: { action: 'repo.edit.commit', sessionId: session.id, message: msg }, responsePayload: { commit: head, filesChanged }, recordType: 'ACTION' });
  return { ok: true, committed: true, commit: head, patch, filesChanged };
}

export function discardRepoEditSession(tenantId: string, sessionId: string): { removed: boolean } {
  const session = getRepoEditSession(tenantId, sessionId);
  if (!session) return { removed: false };
  try { rmSync(session.copyPath, { recursive: true, force: true }); } catch { /* */ }
  getGovernanceStorage().transaction('discardRepoEditSession', (db) => {
    ensure(db);
    db.prepare(`UPDATE repo_edit_sessions SET status = 'DISCARDED' WHERE tenant_id = ? AND id = ?`).run(session.tenantId, session.id);
    return null;
  });
  return { removed: true };
}
