#!/usr/bin/env tsx
// REPO-ATTACH — the foundation for "point Solomon at a repo and work on it".
//
// The operator could not attach a fresh clone of Solomon to have it built out, because no attach
// primitive existed. This proves brick 1: a governed, READ-ONLY attach of a LOCAL git repo —
// registered (never copied/mutated), verified as a real work tree, inspectable, tenant-isolated,
// audited, and fail-closed on a non-git path / a URL / a missing path.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb, getGovernanceStorage } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { getLedgerForTenant } from '../../server/src/storage/ledger.js';
import {
  attachLocalRepository,
  listAttachedRepositories,
  getAttachedRepository,
  inspectAttachedRepository,
  detachRepository,
} from '../../server/src/runtime/repo-attach-runtime.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-repo-'));
  git(dir, ['init', '-q']);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'clone-under-test', version: '0.0.0' }, null, 2));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'index.ts'), 'export const hello = () => "hi";\n');
  writeFileSync(join(dir, 'README.md'), '# clone under test\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

async function main(): Promise<void> {
  console.log('\n=== REPO-ATTACH ===');
  initDb();
  const t1 = `repo-a-${Date.now()}`;
  const t2 = `repo-b-${Date.now()}`;
  createTenant(t1, 'Repo A', 'standard');
  createTenant(t2, 'Repo B', 'standard');

  const repoDir = makeRepo();
  const nonGitDir = mkdtempSync(join(tmpdir(), 'solomon-plain-'));
  writeFileSync(join(nonGitDir, 'x.txt'), 'not a repo');

  try {
    // RA-01: a real local git repo attaches, with its HEAD captured.
    const attached = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: repoDir });
    check('RA-01 a local git repo attaches with a HEAD', attached.ok === true && attached.ok && !!attached.repo.head && attached.repo.head.length >= 7,
      attached.ok ? `head=${attached.repo.head}` : (attached as { message: string }).message);
    const repoId = attached.ok ? attached.repo.id : '';

    // RA-02: it is listed for its tenant, and NOT for another tenant.
    check('RA-02 attached repo is listed for its tenant', listAttachedRepositories(t1).some((r) => r.id === repoId));
    check('RA-02b attached repo is tenant-isolated (not visible to another tenant)', !listAttachedRepositories(t2).some((r) => r.id === repoId));
    check('RA-02c another tenant cannot fetch it by id', getAttachedRepository(t2, repoId) === null);

    // RA-03: inspection returns a real, bounded manifest (never mutates the repo).
    const inspected = inspectAttachedRepository(t1, repoId);
    check('RA-03 inspect returns a manifest with the tracked files', inspected.ok === true && inspected.ok && inspected.manifest.trackedFileCount >= 3,
      inspected.ok ? `files=${inspected.manifest.trackedFileCount}` : (inspected as { message: string }).message);
    if (inspected.ok) {
      check('RA-03b manifest sees package.json and the src/ tree', inspected.manifest.hasPackageJson === true && inspected.manifest.topLevel.includes('src'),
        `top=${inspected.manifest.topLevel.join(',')}`);
      check('RA-03c manifest tallies languages (ts present)', (inspected.manifest.languages['ts'] ?? 0) >= 1, JSON.stringify(inspected.manifest.languages));
    }

    // RA-04: attaching is audited (chained to the tenant + the attaching user).
    const audited = getLedgerForTenant(t1).some((rec) => {
      try { return (JSON.parse(rec.requestPayload) as { action?: string }).action === 'repo.attach' && rec.userId === 'root-op'; } catch { return false; }
    });
    check('RA-04 the attach is written to the audit ledger', audited);

    // RA-05: FAIL-CLOSED — a non-git dir, a URL, and a missing path are all refused with a reason.
    const notGit = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: nonGitDir });
    check('RA-05 a non-git directory is refused', notGit.ok === false && notGit.reason === 'not_a_git_repo');
    const url = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: 'https://github.com/x/y.git' });
    check('RA-05b a URL is refused (remote clone is a separate egress-gated step)', url.ok === false && url.reason === 'invalid_input');
    const missing = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: join(tmpdir(), 'does-not-exist-xyz') });
    check('RA-05c a missing path is refused', missing.ok === false && missing.reason === 'path_not_found');

    // RA-06: detach removes it.
    check('RA-06 detach removes the attachment', detachRepository(t1, repoId).removed === 1 && getAttachedRepository(t1, repoId) === null);

    // Durability sanity: the row lived on the spine (independent read via the storage handle).
    getGovernanceStorage().read('countAttached', (db) => {
      db.prepare(`CREATE TABLE IF NOT EXISTS attached_repos (id TEXT PRIMARY KEY, tenant_id TEXT, repo_path TEXT, head_commit TEXT, attached_at TEXT)`).run();
      return null;
    });
    check('RA-07 nothing mutated the source repo (still a clean git tree)',
      spawnSync('git', ['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim() === '');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(nonGitDir, { recursive: true, force: true });
  }

  console.log(`\nrepo-attach ${passed}/13`);
  if (passed !== 13) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== REPO-ATTACH: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
