#!/usr/bin/env tsx
// REPO-EDIT (brick 2) — Solomon edits an attached repo on a COPY and shows a DIFF; original untouched.
//
// The operator chose copy/worktree + diff: his attached repo must stay clean while Solomon works.
// This proves: an edit session clones the repo into an isolated working copy, stageRepoEdit (the
// seam CodeGen writes through) applies changes there, diff surfaces them, commit returns a patch —
// and the ORIGINAL attached repo is never modified. Fail-closed: path-escape and .git writes are
// refused, and the session is tenant-scoped.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { attachLocalRepository } from '../../server/src/runtime/repo-attach-runtime.js';
import {
  openRepoEditSession,
  stageRepoEdit,
  diffRepoEditSession,
  commitRepoEditSession,
  discardRepoEditSession,
  getRepoEditSession,
} from '../../server/src/runtime/repo-edit-runtime.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-editrepo-'));
  git(dir, ['init', '-q']);
  writeFileSync(join(dir, 'index.html'), '<h1>Original</h1>\n');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'app.ts'), 'export const v = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}
function porcelain(dir: string): string {
  return spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
}

async function main(): Promise<void> {
  console.log('\n=== REPO-EDIT ===');
  initDb();
  const t1 = `edit-a-${Date.now()}`;
  const t2 = `edit-b-${Date.now()}`;
  createTenant(t1, 'Edit A', 'standard');
  createTenant(t2, 'Edit B', 'standard');
  const repoDir = makeRepo();

  try {
    const attached = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: repoDir });
    assert.ok(attached.ok, 'precondition: repo attaches');
    const repoId = attached.ok ? attached.repo.id : '';

    // RE-01: opening an edit session makes an isolated working copy, distinct from the original.
    const opened = openRepoEditSession({ tenantId: t1, userId: 'root-op', repoId });
    check('RE-01 an edit session opens an isolated working copy', opened.ok === true && opened.ok && existsSync(opened.session.copyPath) && opened.session.copyPath !== repoDir,
      opened.ok ? opened.session.copyPath : (opened as { message: string }).message);
    const session = opened.ok ? opened.session : null;
    const sid = session?.id ?? '';

    // RE-02: the seam applies changes to the COPY (modify a file + add a new one).
    const staged = stageRepoEdit({ tenantId: t1, sessionId: sid, files: [
      { path: 'index.html', content: '<h1>Redone by Solomon</h1>\n' },
      { path: 'src/new-feature.ts', content: 'export const feature = () => "new";\n' },
    ] });
    check('RE-02 the edit seam writes the changes into the copy', staged.ok === true && staged.ok && staged.written.length === 2);
    check('RE-02b the change landed in the COPY, not a phantom', !!session && readFileSync(join(session.copyPath, 'index.html'), 'utf8').includes('Redone by Solomon'));

    // RE-03: the ORIGINAL repo is byte-for-byte untouched.
    check('RE-03 the original attached repo is untouched (clean tree)', porcelain(repoDir) === '');
    check('RE-03b the original file still reads the original content', readFileSync(join(repoDir, 'index.html'), 'utf8').includes('Original') && !readFileSync(join(repoDir, 'index.html'), 'utf8').includes('Redone'));

    // RE-04: diff is the reviewable proposal — shows both the modify and the add.
    const diff = diffRepoEditSession(t1, sid);
    check('RE-04 diff surfaces the changes as a reviewable proposal', diff.ok === true && diff.ok && diff.filesChanged.includes('index.html') && diff.filesChanged.includes('src/new-feature.ts'),
      diff.ok ? diff.filesChanged.join(',') : '');
    check('RE-04b the diff body contains the new content', diff.ok && /Redone by Solomon/.test(diff.diff) && /new-feature/.test(diff.diff));

    // RE-05: FAIL-CLOSED — a path escaping the copy, and a .git write, are refused.
    check('RE-05 a path escaping the working copy is refused', stageRepoEdit({ tenantId: t1, sessionId: sid, files: [{ path: '../escape.txt', content: 'x' }] }).ok === false);
    check('RE-05b a write into .git is refused', stageRepoEdit({ tenantId: t1, sessionId: sid, files: [{ path: '.git/hooks/pre-commit', content: 'x' }] }).ok === false);

    // RE-06: tenant isolation — another tenant cannot see or edit the session.
    check('RE-06 the edit session is tenant-isolated', getRepoEditSession(t2, sid) === null && stageRepoEdit({ tenantId: t2, sessionId: sid, files: [{ path: 'a', content: 'b' }] }).ok === false);

    // RE-07: CONFIRM → EXECUTE — commit returns a patch; original STILL untouched.
    const committed = commitRepoEditSession({ tenantId: t1, userId: 'root-op', sessionId: sid, message: 'Redo the homepage' });
    check('RE-07 commit returns a patch + the changed files', committed.ok === true && committed.ok && /Redone by Solomon/.test(committed.patch) && committed.filesChanged.includes('index.html'),
      committed.ok ? committed.filesChanged.join(',') : (committed as { message: string }).message);
    check('RE-07b the original repo is STILL clean after commit (patch is the deliverable)', porcelain(repoDir) === '' && readFileSync(join(repoDir, 'index.html'), 'utf8').includes('Original'));

    // RE-08: discard cleans up the working copy.
    check('RE-08 discard removes the working copy', discardRepoEditSession(t1, sid).removed === true && !!session && !existsSync(session.copyPath));
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }

  console.log(`\nrepo-edit ${passed}/13`);
  if (passed !== 13) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== REPO-EDIT: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
