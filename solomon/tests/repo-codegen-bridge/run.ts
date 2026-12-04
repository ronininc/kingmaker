#!/usr/bin/env tsx
// REPO-CODEGEN-BRIDGE (brick 2b) — CodeGen's build lands on the working copy as a diff; original safe.
//
// The chain: CodeGen builds → this bridge routes the output THROUGH the brick-2 seam into the
// working copy → the diff is what Titan/Fabrication render into the evidence dashboard. This proves
// the seam deterministically (CodeGen is injected so the test does not depend on the heavy/slow
// model pipeline; the default adapter runs the real governed CodeGen): generated files land on the
// copy, the diff surfaces them, provenance is carried honestly, the original attached repo is never
// touched, and a generated path that tries to escape the copy or write into .git is refused.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { attachLocalRepository } from '../../server/src/runtime/repo-attach-runtime.js';
import { openRepoEditSession, commitRepoEditSession } from '../../server/src/runtime/repo-edit-runtime.js';
import { generateIntoRepoEditSession, type GeneratedChange } from '../../server/src/runtime/repo-codegen-bridge.js';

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
  const dir = mkdtempSync(join(tmpdir(), 'solomon-2brepo-'));
  git(dir, ['init', '-q']);
  writeFileSync(join(dir, 'index.html'), '<h1>Original site</h1>\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}
function porcelain(dir: string): string {
  return spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
}

// A deterministic stand-in for CodeGen — proves the SEAM without the model pipeline.
const fakeCodeGen = (files: GeneratedChange['files'], provenance?: Partial<GeneratedChange['provenance']>) =>
  async () => ({ files, provenance: { modelGenerated: false, implementationHeld: true, note: 'template scaffold — no coding model available, behaviour not implemented', ...provenance } });

async function main(): Promise<void> {
  console.log('\n=== REPO-CODEGEN-BRIDGE ===');
  initDb();
  const t1 = `cg-a-${Date.now()}`;
  const t2 = `cg-b-${Date.now()}`;
  createTenant(t1, 'CG A', 'standard');
  createTenant(t2, 'CG B', 'standard');
  const repoDir = makeRepo();

  try {
    const attached = attachLocalRepository({ tenantId: t1, userId: 'root-op', localPath: repoDir });
    assert.ok(attached.ok, 'precondition: attach');
    const repoId = attached.ok ? attached.repo.id : '';
    const opened = openRepoEditSession({ tenantId: t1, userId: 'root-op', repoId });
    assert.ok(opened.ok, 'precondition: session');
    const sid = opened.ok ? opened.session.id : '';

    // CG-01: CodeGen's build lands on the working copy as a diff (via the seam).
    const gen = await generateIntoRepoEditSession(
      { tenantId: t1, userId: 'root-op', sessionId: sid, prompt: 'redo the homepage headline and add an about page' },
      { generate: fakeCodeGen([
        { path: 'index.html', content: '<h1>Redone site</h1>\n' },
        { path: 'about.html', content: '<h1>About</h1>\n' },
      ]) },
    );
    check('CG-01 CodeGen output lands on the working copy as a diff', gen.ok === true && gen.ok && gen.filesChanged.includes('index.html') && gen.filesChanged.includes('about.html'),
      gen.ok ? gen.filesChanged.join(',') : (gen as { message: string }).message);
    check('CG-01b the diff body carries the generated change', gen.ok && /Redone site/.test(gen.diff) && /about\.html/.test(gen.diff));

    // CG-02: provenance is carried honestly (a scaffold is not claimed as a model build).
    check('CG-02 provenance is carried and does not overclaim', gen.ok === true && gen.ok && gen.provenance.modelGenerated === false && /scaffold/i.test(gen.provenance.note));

    // CG-03: the ORIGINAL attached repo is untouched by the generation.
    check('CG-03 the original repo is untouched after generation', porcelain(repoDir) === '' && readFileSync(join(repoDir, 'index.html'), 'utf8').includes('Original site'));

    // CG-04: SAFETY — a generated path escaping the copy, or into .git, is refused (model can't break out).
    const escape = await generateIntoRepoEditSession({ tenantId: t1, userId: 'root-op', sessionId: sid, prompt: 'x' }, { generate: fakeCodeGen([{ path: '../pwned.txt', content: 'x' }]) });
    check('CG-04 a generated path escaping the working copy is refused', escape.ok === false && escape.reason === 'path_escape');
    const dotgit = await generateIntoRepoEditSession({ tenantId: t1, userId: 'root-op', sessionId: sid, prompt: 'x' }, { generate: fakeCodeGen([{ path: '.git/hooks/pre-commit', content: 'x' }]) });
    check('CG-04b a generated write into .git is refused', dotgit.ok === false && dotgit.reason === 'protected_path');

    // CG-05: an empty generation is reported, not silently "succeeded".
    const empty = await generateIntoRepoEditSession({ tenantId: t1, userId: 'root-op', sessionId: sid, prompt: 'x' }, { generate: fakeCodeGen([]) });
    check('CG-05 an empty generation is reported', empty.ok === false && empty.reason === 'nothing_generated');

    // CG-06: tenant isolation — another tenant cannot generate into this session.
    const cross = await generateIntoRepoEditSession({ tenantId: t2, userId: 'root-op', sessionId: sid, prompt: 'x' }, { generate: fakeCodeGen([{ path: 'a.txt', content: 'b' }]) });
    check('CG-06 the session is tenant-isolated against cross-tenant generation', cross.ok === false && cross.reason === 'session_not_found');

    // CG-07: confirm → commit produces a patch; original STILL untouched (the deliverable is the patch).
    const committed = commitRepoEditSession({ tenantId: t1, userId: 'root-op', sessionId: sid, message: 'CodeGen: redo homepage' });
    check('CG-07 the generated change commits to a patch, original still clean',
      committed.ok === true && committed.ok && /Redone site/.test(committed.patch) && porcelain(repoDir) === '');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }

  console.log(`\nrepo-codegen-bridge ${passed}/9`);
  if (passed !== 9) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== REPO-CODEGEN-BRIDGE: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
