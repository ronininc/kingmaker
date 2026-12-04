#!/usr/bin/env node
// WEEKLY DREAM-STATUS EVIDENCE GATHERER
// ------------------------------------------------------------------------------------------------
// Deterministic ground-truth for the "Distance to the Dream" chart's weekly refresh. It gathers
// FACTS only — it does NOT score engines (that judgment stays with the weekly Claude run, fed by
// this evidence). Prove-before-speak: the chart's "banked" bars must reflect what is actually on
// origin/main, verified here by git — never a PR's MERGED label (the #182 lesson: GitHub marked
// #182 merged while its files were absent from origin/main).
//
// Emits docs/dream-status/evidence/<YYYY-MM-DD>.json and prints a human summary + the delta vs the
// previous snapshot. Fast + reliable: pure git/gh, no flaky suites. Run from the repo root:
//   node scripts/solomon-dream-status.mjs
// ------------------------------------------------------------------------------------------------

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = join(REPO, 'docs', 'dream-status', 'evidence');

function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
  } catch (error) {
    return { __error: (error.stderr || error.message || String(error)).toString().slice(0, 300) };
  }
}
const ok = (v) => typeof v === 'string';

// ---- git ground truth -------------------------------------------------------------------------
sh('git', ['fetch', 'origin', 'main', '--no-tags', '--quiet']);
const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
const originMainTip = sh('git', ['rev-parse', '--short', 'origin/main']);
const originMainSubject = sh('git', ['log', '-1', '--format=%s', 'origin/main']);

// commits that landed on origin/main in the last 7 days (this is the week's real, banked progress)
const commitsThisWeek = sh('git', ['log', '--oneline', '--since=7.days.ago', 'origin/main']);
const commitList = ok(commitsThisWeek) && commitsThisWeek ? commitsThisWeek.split('\n') : [];

// group the week's commits by conventional-commit scope so the digest can say WHAT moved
const scopeCounts = {};
for (const line of commitList) {
  const m = line.match(/\b(feat|fix|refactor|chore|docs|test)\(([^)]+)\)/i);
  const key = m ? `${m[1].toLowerCase()}(${m[2].toLowerCase()})` : 'other';
  scopeCounts[key] = (scopeCounts[key] || 0) + 1;
}

// ---- gh PR truth + the "merged-but-not-on-main" hazard detector --------------------------------
let openPRs = [];
let mergedNotOnMain = [];
const prJson = sh('gh', ['pr', 'list', '--repo', 'ronininc/TSS', '--state', 'all', '--limit', '25',
  '--json', 'number,title,state,headRefName,mergeCommit,updatedAt']);
if (ok(prJson)) {
  let prs = [];
  try { prs = JSON.parse(prJson); } catch { prs = []; }
  openPRs = prs.filter((p) => p.state === 'OPEN')
    .map((p) => ({ number: p.number, title: p.title.slice(0, 70), head: p.headRefName }));
  // A merged PR whose merge commit is NOT an ancestor of origin/main landed somewhere other than
  // main (a stacked/retarget merge). Flag it so a "done" PR is never drawn as banked-on-main.
  for (const p of prs.filter((x) => x.state === 'MERGED' && x.mergeCommit && x.mergeCommit.oid)) {
    const isAncestor = sh('git', ['merge-base', '--is-ancestor', p.mergeCommit.oid, 'origin/main']);
    // execFileSync throws on non-zero exit → our sh() returns an {__error}; ancestor ⇒ '' (exit 0)
    if (!ok(isAncestor)) {
      mergedNotOnMain.push({ number: p.number, title: p.title.slice(0, 70), mergeCommit: p.mergeCommit.oid.slice(0, 8) });
    }
  }
} else {
  openPRs = { __note: 'gh unavailable or unauthenticated — skipped PR state', detail: prJson.__error };
}

// ---- delta vs the previous weekly snapshot -----------------------------------------------------
mkdirSync(EVIDENCE_DIR, { recursive: true });
const priorFiles = existsSync(EVIDENCE_DIR)
  ? readdirSync(EVIDENCE_DIR).filter((f) => f.endsWith('.json')).sort()
  : [];
let previous = null;
if (priorFiles.length) {
  try { previous = JSON.parse(readFileSync(join(EVIDENCE_DIR, priorFiles[priorFiles.length - 1]), 'utf8')); } catch { /* ignore */ }
}

const today = new Date().toISOString().slice(0, 10);
const evidence = {
  generatedAt: new Date().toISOString(),
  date: today,
  branch,
  originMainTip,
  originMainSubject,
  commitsThisWeek: commitList,
  scopeCounts,
  openPRs,
  mergedNotOnMain,
  previousSnapshot: previous ? { date: previous.date, originMainTip: previous.originMainTip } : null,
  mainAdvancedSincePrev: previous ? previous.originMainTip !== originMainTip : null,
};

const outFile = join(EVIDENCE_DIR, `${today}.json`);
writeFileSync(outFile, JSON.stringify(evidence, null, 2));

// ---- human summary (also what the weekly run reads back) ---------------------------------------
const L = [];
L.push(`DREAM STATUS EVIDENCE — ${today}`);
L.push(`  branch:        ${branch}`);
L.push(`  origin/main:   ${originMainTip}  "${originMainSubject}"`);
if (previous) L.push(`  since ${previous.date}: main ${evidence.mainAdvancedSincePrev ? `ADVANCED (was ${previous.originMainTip})` : 'unchanged'}`);
L.push(`  commits on main this week: ${commitList.length}`);
for (const [k, n] of Object.entries(scopeCounts).sort((a, b) => b[1] - a[1])) L.push(`     ${n.toString().padStart(2)} × ${k}`);
if (Array.isArray(openPRs)) L.push(`  open PRs: ${openPRs.length}${openPRs.length ? ' — ' + openPRs.map((p) => '#' + p.number).join(', ') : ''}`);
if (mergedNotOnMain.length) {
  L.push(`  ⚠ MERGED-but-NOT-on-main (draw as pending, not banked): ${mergedNotOnMain.map((p) => '#' + p.number).join(', ')}`);
}
L.push(`  wrote ${outFile}`);
console.log(L.join('\n'));
