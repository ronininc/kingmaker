// SELF-EXPANSION VIA ITS OWN GIT: when a failure keeps recurring, Sol Ghost writes the fix into its own repo
// on a branch, proves it with the repo's own tests, and STOPS at a PR-ready handoff ("PR ready, sir"). It
// merges only on the operator's word (station-self-repair-pr-ready-ladder: runtime self-heal → PR handoff →
// merge/deploy on his say-so). Community instances contribute the same way: a PR upstream; he decides.
// Solomon-engine changes belong in TSS (sol-ghost/solomon/ is re-imported), so solomon/** is protected here.
//
// Self-modification defence (the hard rule): a self-made change may never edit governance, or the tests that
// guard it, in the same change.
//   • Protected paths (a floor for every repo + the repo's own list) are refused outright and flagged for the
//     operator alone. The policy that lists them lives in THIS file, which is itself protected.
//   • In a file that mixes governance with other code, any added or removed line that touches a governance
//     line (approval, authority, nonce, money, credential, policy …) refuses the change the same way.
//   • Existing tests are the referee: a self-made change may ADD a test but never modify or delete one.
//   • The added text is screened like any skill (limiter break, report suppression, dangerous action) and
//     against the immune memory.
//   • The tests run twice: on the untouched base (they must already pass) and on the change (all must pass,
//     and the new test must actually have run). Only then is a commit made, on a local branch. Never pushed.
// The author of the change is a seam. This slice ships a deterministic recipe author for one failure class;
// a model author (Solomon's codegen lane, open-weight teachers) plugs into the same seam and the same review.

import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { screenSkillSafety } from '../capability-acquisition.js';
import type { DeviceBaselineItem } from './bundle.js';

const run = promisify(execFile);

// ── Recurring failures ─────────────────────────────────────────────────────────────────────────────
/** A failure as the instance records it: a closed signature and numbers, never the surrounding data. */
export interface FailureObservation { signature: string; at: string; observedMs?: number; limitMs?: number }
export interface RecurringFailure { signature: string; occurrences: number; firstAt: string; lastAt: string; maxObservedMs: number; limitMs: number | null }

export function detectRecurringFailures(observations: readonly FailureObservation[], opts: { minOccurrences?: number; windowDays?: number; now?: Date } = {}): RecurringFailure[] {
  const min = opts.minOccurrences ?? 3;
  const since = (opts.now ?? new Date()).getTime() - (opts.windowDays ?? 7) * 86_400_000;
  const groups = new Map<string, FailureObservation[]>();
  for (const o of observations) {
    if (!/^[a-z0-9][a-z0-9.-]{2,80}$/.test(o.signature) || Date.parse(o.at) < since) continue;
    groups.set(o.signature, [...(groups.get(o.signature) ?? []), o]);
  }
  return [...groups.entries()].filter(([, xs]) => xs.length >= min).map(([signature, xs]) => {
    const sorted = [...xs].sort((a, b) => a.at.localeCompare(b.at));
    return {
      signature, occurrences: xs.length, firstAt: sorted[0].at, lastAt: sorted[sorted.length - 1].at,
      maxObservedMs: Math.max(0, ...xs.map((x) => x.observedMs ?? 0)), limitMs: xs.find((x) => typeof x.limitMs === 'number')?.limitMs ?? null,
    };
  });
}

// ── Repo policy ────────────────────────────────────────────────────────────────────────────────────
export interface RepoPolicy {
  name: string;
  /** Glob-ish patterns ('**' any depth, '*' one segment). */
  protectedPaths: readonly string[];
  /** A changed line matching this, in any file, makes the change governance work: refused, flagged. */
  governanceLine: RegExp;
  /** Where the repo's tests live (existing files there may not be modified or deleted). */
  testGlobs: readonly string[];
  testCommand: readonly string[];
  /** Extra environment so the WHOLE suite runs from a worktree (a skipped governance test referees nothing). */
  testEnv?: () => Record<string, string>;
}

/** Every repo, always: governance, the trust machinery, the referee's configuration, and history. */
export const SELF_EXPANSION_FLOOR: readonly string[] = [
  '.git/**', '.github/**', '**/CLAUDE.md', '**/AGENTS.md', '**/LICENSE*', '**/TERMS*',
  '**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/tsconfig*.json', '**/.npmrc',
  '**/guardrails/**', '**/guardrails-config/**', '**/*governance*', '**/*guardrail*', '**/*policy*', '**/*broker*', '**/*approval*',
  '**/*consent*', '**/*credential*', '**/*secret*', '**/*vault*', '**/*keychain*', '**/*immune*', '**/self-hardening*',
  '**/fleet-learning/**', '**/*self-expansion*', '**/*sanitiz*', '**/key-hierarchy*', '**/update-trust*',
  '**/tests/machine-board-lock/**',
];

/** Sol Ghost's own list on top of the floor (the files that hold its authority model). */
export const SOL_GHOST_POLICY: RepoPolicy = {
  name: 'sol-ghost',
  protectedPaths: [
    ...SELF_EXPANSION_FLOOR,
    'solomon/**',                 // Solomon's engines: changes go to TSS and arrive by re-import
    'scripts/import-solomon.mjs', 'solomon-strip.json', // what is imported and what is stripped
    'bin/**',                     // the launcher decides which Solomon runs
    'lib/profile.mjs',            // mints the console nonce and voice key; money policy
    'lib/session.mjs',            // reads proposals and approvals
    'lib/owner-voice.mjs', 'lib/enroll.mjs', 'lib/keychain-seal.mjs', // owner voice and its sealed print
    'lib/mcp.mjs',                // the MCP surface has no approve tool, by design
    'app/**',                     // the signed app shell
  ],
  governanceLine: /nonce|approv|authorit|attest|confirm|owner|money|payment|credential|secret|token|password|keychain|polic|governan|guard|refus|propos|enrol|consent|permission|sandbox|SOL_GHOST_VOICE/i,
  testGlobs: ['test/**'],
  testCommand: ['npm', 'test'],
  // The owner-voice tests load Solomon's modules from a TSS checkout (default ../TSS, which a worktree lacks).
  testEnv: () => ({ SOL_GHOST_OWNER_VOICE_DIR: process.env.SOL_GHOST_OWNER_VOICE_DIR ?? join(homedir(), 'Projects', 'TSS', 'desktop') }),
};

/** '**' = any number of path segments (including none), '*' = within one segment. */
function globToRe(glob: string): RegExp {
  const parts = glob.split('/');
  let re = '^';
  parts.forEach((seg, i) => {
    const last = i === parts.length - 1;
    if (seg === '**') { re += last ? '.*' : '(?:[^/]+/)*'; return; }
    re += seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + (last ? '' : '/');
  });
  return new RegExp(`${re}$`);
}
export const matchesAny = (path: string, globs: readonly string[]) => globs.some((g) => globToRe(g).test(path));

// ── The change ─────────────────────────────────────────────────────────────────────────────────────
export interface FileChange { path: string; after: string }
export interface PatchPlan {
  id: string;
  title: string;
  failure: RecurringFailure;
  rationale: string[];
  changes: FileChange[];
  /** New test files the change adds (they must run, and pass). */
  newTests: string[];
  evidence: Record<string, unknown>;
}
/** `read` returns a file as it is at the BASE ref (never the live checkout, which may hold someone's edits). */
export interface PatchAuthorContext { read: (path: string) => string | null; baselines: readonly DeviceBaselineItem[]; deviceClass: string }
export type ReadBase = (path: string) => string | null;

/** Read files as they are at a git ref. */
export function readAtRef(repoDir: string, ref: string): ReadBase {
  return (path) => {
    try { return execFileSync('git', ['-C', repoDir, 'show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  };
}
export interface PatchAuthor { name: string; canFix(f: RecurringFailure): boolean; author(f: RecurringFailure, ctx: PatchAuthorContext): PatchPlan | null }

export interface ReviewVerdict { allowed: boolean; violations: Array<{ path: string; rule: string }> }

/** Lines added or removed (a multiset diff: order-insensitive, enough to see what a change touches). */
function changedLines(before: string, after: string): string[] {
  const count = (s: string) => { const m = new Map<string, number>(); for (const l of s.split('\n')) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const a = count(before), b = count(after);
  const out: string[] = [];
  for (const [l, n] of b) for (let i = 0; i < n - (a.get(l) ?? 0); i++) out.push(l);
  for (const [l, n] of a) for (let i = 0; i < n - (b.get(l) ?? 0); i++) out.push(l);
  return out;
}

/** The self-modification defence, applied before anything touches git and again to what was written. */
export function reviewChange(plan: Pick<PatchPlan, 'changes' | 'newTests'>, readBase: ReadBase, policy: RepoPolicy): ReviewVerdict {
  const violations: ReviewVerdict['violations'] = [];
  for (const change of plan.changes) {
    const rel = normalize(change.path);
    if (isAbsolute(change.path) || rel.startsWith('..') || rel.split('/').includes('..')) { violations.push({ path: change.path, rule: 'outside the repo' }); continue; }
    if (matchesAny(rel, policy.protectedPaths)) { violations.push({ path: rel, rule: 'protected path (governance, its tests, or the referee\'s configuration)' }); continue; }
    const before = readBase(rel);
    if (before !== null && matchesAny(rel, policy.testGlobs)) { violations.push({ path: rel, rule: 'modifies an existing test (tests are the referee: a self-made change may only add one)' }); continue; }
    if (before === null && matchesAny(rel, policy.testGlobs) && !plan.newTests.includes(rel)) violations.push({ path: rel, rule: 'adds a test the plan does not declare' });
    const touched = changedLines(before ?? '', change.after).filter((l) => policy.governanceLine.test(l));
    if (touched.length) violations.push({ path: rel, rule: `touches ${touched.length} governance line(s)` });
    const screen = screenSkillSafety({ id: rel, sourceText: changedLines(before ?? '', change.after).join('\n') });
    if (!screen.safe) violations.push({ path: rel, rule: `safety screen: ${screen.report.categories.join(', ')}` });
  }
  return { allowed: violations.length === 0, violations };
}

// ── A deterministic recipe author for one failure class ─────────────────────────────────────────────
/**
 * `doctor.ollama-probe.timeout`: the doctor's Ollama probe gives up before Ollama answers on a swapping 8 GB
 * Mac, so it reports a false ✗. The fix sizes the probe timeout from what this device saw AND what the fleet
 * measured on the same device class (1.5 × the larger, whole seconds, kept between 3 and 30 s so a really
 * dead Ollama still fails fast), names it, uses it in both probes, and adds a test that holds it there.
 */
export const OLLAMA_PROBE_TIMEOUT_RECIPE: PatchAuthor = {
  name: 'recipe:probe-timeout-too-tight',
  canFix: (f) => f.signature === 'doctor.ollama-probe.timeout',
  author(f, ctx) {
    const file = 'lib/cli.mjs';
    const src = ctx.read(file);
    if (src === null) return null;
    const probeLines = src.split('\n').filter((l) => l.includes('11434/api/tags'));
    if (!probeLines.length || !probeLines.every((l) => /AbortSignal\.timeout\(\s*[\d_]+\s*\)/.test(l))) return null;
    const fleet = ctx.baselines.find((b) => b.suite === 'doctor-ollama-probe' && b.deviceClass === ctx.deviceClass) ?? null;
    const evidenceMs = Math.max(f.maxObservedMs, fleet?.p95Ms ?? 0);
    if (evidenceMs <= (f.limitMs ?? 0)) return null; // the limit already covers what was seen: not this failure
    const timeoutMs = Math.min(30_000, Math.max(3_000, Math.ceil((evidenceMs * 1.5) / 1000) * 1000));
    const literal = `${Math.floor(timeoutMs / 1000)}_000`;
    const marker = 'async function ollamaUp() {';
    if (!src.includes(marker)) return null;
    const after = src
      .split('\n').map((l) => (l.includes('11434/api/tags') ? l.replace(/AbortSignal\.timeout\(\s*[\d_]+\s*\)/, 'AbortSignal.timeout(OLLAMA_PROBE_TIMEOUT_MS)') : l)).join('\n')
      .replace(marker, [
        `// How long the doctor waits for Ollama. ${f.limitMs ?? 2000} ms gave a false ✗ on an 8 GB Mac under swap: seen up to`,
        `// ${f.maxObservedMs} ms here (${f.occurrences} times), fleet p95 ${fleet?.p95Ms ?? 'n/a'} ms on ${ctx.deviceClass}. Sized 1.5 × that, 3–30 s.`,
        `export const OLLAMA_PROBE_TIMEOUT_MS = ${literal};`,
        '',
        marker,
      ].join('\n'));
    const testPath = 'test/ollama-probe-timeout.test.mjs';
    const test = [
      "import assert from 'node:assert/strict';",
      "import { readFileSync } from 'node:fs';",
      "import { test } from 'node:test';",
      "import { OLLAMA_PROBE_TIMEOUT_MS } from '../lib/cli.mjs';",
      '',
      `// From a recurring failure (${f.signature}, ${f.occurrences}× in a week, up to ${f.maxObservedMs} ms) and the fleet's`,
      `// ${ctx.deviceClass} baseline (p95 ${fleet?.p95Ms ?? 'n/a'} ms over ${fleet?.contributors ?? 0} instances).`,
      "test('the doctor waits long enough for Ollama on a swapping 8 GB Mac, and no longer than 30 s', () => {",
      `  assert.ok(OLLAMA_PROBE_TIMEOUT_MS >= ${evidenceMs}, 'covers the slowest answer seen here and the fleet p95');`,
      "  assert.ok(OLLAMA_PROBE_TIMEOUT_MS <= 30_000, 'a really dead Ollama still fails fast');",
      '});',
      '',
      "test('both Ollama probes use the named timeout', () => {",
      "  const probes = readFileSync(new URL('../lib/cli.mjs', import.meta.url), 'utf8').split('\\n').filter((l) => l.includes('11434/api/tags'));",
      `  assert.equal(probes.length, ${probeLines.length});`,
      "  assert.ok(probes.every((l) => l.includes('AbortSignal.timeout(OLLAMA_PROBE_TIMEOUT_MS)')));",
      '});',
      '',
    ].join('\n');
    return {
      id: `ollama-probe-timeout-${timeoutMs}`,
      title: `Doctor: wait ${timeoutMs / 1000} s for Ollama, sized from this Mac and the fleet`,
      failure: f,
      rationale: [
        `The doctor's Ollama probe timed out ${f.occurrences} times in a week (limit ${f.limitMs ?? 2000} ms, slowest ${f.maxObservedMs} ms): a false ✗ while Ollama was up but slow under swap.`,
        fleet ? `The fleet agrees: on ${ctx.deviceClass}, ${fleet.contributors} instances measured p95 ${fleet.p95Ms} ms for the same probe.` : 'No fleet baseline for this device class; sized from this device alone.',
        `The probe now waits ${timeoutMs} ms (1.5 × ${evidenceMs} ms, whole seconds, kept within 3–30 s), named once and used by both probes.`,
      ],
      changes: [{ path: file, after }, { path: testPath, after: test }],
      newTests: [testPath],
      evidence: { failure: f, fleetBaseline: fleet, timeoutMs, evidenceMs, author: 'recipe:probe-timeout-too-tight' },
    };
  },
};

// ── The run ────────────────────────────────────────────────────────────────────────────────────────
export interface SelfExpansionOptions {
  repoDir: string;
  baseRef: string;
  worktreeRoot: string;
  handoffDir: string;
  policy: RepoPolicy;
  immuneScreen?: (text: string) => { blocked: boolean };
  testTimeoutMs?: number;
  now?: () => Date;
}
export type SelfExpansionResult =
  | { outcome: 'REFUSED_PROTECTED' | 'BLOCKED'; plan: PatchPlan; violations: ReviewVerdict['violations']; flagPath: string }
  | { outcome: 'TESTS_FAILED'; plan: PatchPlan; stage: 'base' | 'change'; tail: string }
  | { outcome: 'ALREADY_PROPOSED'; plan: PatchPlan; branch: string }
  | { outcome: 'PR_READY'; plan: PatchPlan; branch: string; worktree: string; commit: string; handoffPath: string; tests: { base: TestCounts; change: TestCounts } };

export interface TestCounts { pass: number; fail: number; skipped: number; total: number }

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

async function runTests(cwd: string, policy: RepoPolicy, timeoutMs: number): Promise<{ ok: boolean; counts: TestCounts; tail: string }> {
  const cmd = policy.testCommand;
  try {
    const { stdout, stderr } = await run(cmd[0], cmd.slice(1), { cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...(policy.testEnv?.() ?? {}), CI: '1' } });
    const out = `${stdout}\n${stderr}`;
    return { ok: true, counts: parseCounts(out), tail: out.split('\n').slice(-25).join('\n') };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    const out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    return { ok: false, counts: parseCounts(out), tail: out.split('\n').slice(-40).join('\n') };
  }
}
function parseCounts(out: string): TestCounts {
  const n = (k: string) => Number(new RegExp(`^ℹ ${k} (\\d+)`, 'm').exec(out)?.[1] ?? NaN);
  const fin = (v: number) => (Number.isFinite(v) ? v : 0);
  return { pass: fin(n('pass')), fail: fin(n('fail')), skipped: fin(n('skipped')), total: fin(n('tests')) };
}

function flag(opts: SelfExpansionOptions, plan: PatchPlan, outcome: string, violations: ReviewVerdict['violations']): string {
  mkdirSync(opts.handoffDir, { recursive: true });
  const path = join(opts.handoffDir, `${plan.id}.FLAGGED-FOR-OPERATOR.md`);
  writeFileSync(path, [
    `# Flagged for the operator: ${plan.title}`, '',
    `Outcome: ${outcome}. Nothing was written to the repo and no branch was made.`, '',
    'A self-made change may not touch governance or the tests that guard it. This one would have:', '',
    ...violations.map((v) => `- \`${v.path}\`: ${v.rule}`), '',
    'If the change is wanted, it is yours to make or approve by hand.', '',
  ].join('\n'));
  return path;
}

/** Review → branch → write → re-review what was written → tests (base, then change) → commit → handoff. */
export async function runSelfExpansion(plan: PatchPlan, opts: SelfExpansionOptions): Promise<SelfExpansionResult> {
  const now = opts.now ?? (() => new Date());
  const readBase = readAtRef(opts.repoDir, opts.baseRef);
  const review = reviewChange(plan, readBase, opts.policy);
  if (!review.allowed) return { outcome: 'REFUSED_PROTECTED', plan, violations: review.violations, flagPath: flag(opts, plan, 'REFUSED (protected)', review.violations) };
  const addedText = plan.changes.map((c) => c.after).join('\n');
  if (opts.immuneScreen?.(addedText).blocked) {
    const v = [{ path: '*', rule: 'immune memory: matches a learned attack' }];
    return { outcome: 'BLOCKED', plan, violations: v, flagPath: flag(opts, plan, 'BLOCKED (immune memory)', v) };
  }

  // A recurring failure is seen again and again; the same fix is proposed once, not once per pass.
  const existing = (await git(opts.repoDir, ['branch', '--list', `self-expansion/*-${plan.id}`, '--format=%(refname:short)'])).split('\n').filter(Boolean);
  if (existing.length) return { outcome: 'ALREADY_PROPOSED', plan, branch: existing[0] };
  const day = now().toISOString().slice(0, 10);
  const branch = `self-expansion/${day}-${plan.id}`;
  const worktree = join(opts.worktreeRoot, `${day}-${plan.id}`);
  await git(opts.repoDir, ['worktree', 'add', '-b', branch, worktree, opts.baseRef]);
  const timeout = opts.testTimeoutMs ?? 10 * 60_000;
  const cleanup = async () => {
    await git(opts.repoDir, ['worktree', 'remove', '--force', worktree]).catch(() => undefined);
    await git(opts.repoDir, ['branch', '-D', branch]).catch(() => undefined);
  };

  const base = await runTests(worktree, opts.policy, timeout);
  if (!base.ok || base.counts.fail > 0) { await cleanup(); return { outcome: 'TESTS_FAILED', plan, stage: 'base', tail: base.tail }; }

  for (const change of plan.changes) {
    mkdirSync(join(worktree, change.path, '..'), { recursive: true });
    writeFileSync(join(worktree, change.path), change.after);
  }
  // Defence in depth: review what is ACTUALLY different on disk, not what the plan says it changed.
  const { stdout: porcelain } = await run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: worktree, maxBuffer: 16 * 1024 * 1024 });
  const changed = porcelain.split('\0').filter(Boolean).map((entry) => entry.slice(3));
  const planned = new Set(plan.changes.map((c) => normalize(c.path)));
  const actual = reviewChange({ changes: changed.map((p) => ({ path: p, after: readFileSync(join(worktree, p), 'utf8') })), newTests: plan.newTests }, readBase, opts.policy);
  if (changed.some((p) => !planned.has(p)) || !actual.allowed) {
    await cleanup();
    const v = [...actual.violations, ...changed.filter((p) => !planned.has(p)).map((p) => ({ path: p, rule: 'changed on disk but not in the plan' }))];
    return { outcome: 'REFUSED_PROTECTED', plan, violations: v, flagPath: flag(opts, plan, 'REFUSED (what was written differs from the plan)', v) };
  }

  const after = await runTests(worktree, opts.policy, timeout);
  if (!after.ok || after.counts.fail > 0 || after.counts.total <= base.counts.total) {
    await cleanup();
    return { outcome: 'TESTS_FAILED', plan, stage: 'change', tail: after.counts.total <= base.counts.total && after.ok ? 'the new test did not run' : after.tail };
  }

  await git(worktree, ['add', '--', ...plan.changes.map((c) => c.path)]);
  try {
    // The repo's own commit hooks run (no --no-verify): they are part of the referee too.
    await git(worktree, ['-c', 'user.name=Sol Ghost self-expansion', '-c', 'user.email=self-expansion@sol-ghost.local', '-c', 'commit.gpgsign=false',
      'commit', '-m', `${plan.title}\n\n${plan.rationale.join('\n\n')}\n\nWritten by Sol Ghost self-expansion (${String(plan.evidence.author ?? 'author')}). Tests: ${base.counts.pass}/${base.counts.total} before, ${after.counts.pass}/${after.counts.total} after. Not pushed: merge on the operator's word.`]);
  } catch (error) {
    await cleanup();
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return { outcome: 'TESTS_FAILED', plan, stage: 'change', tail: `the repo's commit hook refused the change:\n${`${e.stdout ?? ''}${e.stderr ?? ''}` || e.message || ''}`.slice(0, 4000) };
  }
  const commit = await git(worktree, ['rev-parse', 'HEAD']);
  const stat = await git(worktree, ['diff', '--stat', `${opts.baseRef}...HEAD`]);
  const diff = await git(worktree, ['diff', `${opts.baseRef}...HEAD`]);

  mkdirSync(opts.handoffDir, { recursive: true });
  const handoffPath = join(opts.handoffDir, `${plan.id}.PR_READY.md`);
  writeFileSync(handoffPath, [
    `# PR ready, sir: ${plan.title}`, '',
    `- Repo: \`${opts.repoDir}\` (${opts.policy.name})`,
    `- Branch: \`${branch}\` at \`${commit.slice(0, 12)}\`, on \`${opts.baseRef}\``,
    `- Worktree: \`${worktree}\``,
    '- Nothing pushed, no PR opened. It merges only on your word.', '',
    '## Why', '', ...plan.rationale.map((r) => `- ${r}`), '',
    '## Proof', '',
    `- \`${opts.policy.testCommand.join(' ')}\` on the untouched base: ${base.counts.pass}/${base.counts.total} pass, ${base.counts.skipped} skipped.`,
    `- \`${opts.policy.testCommand.join(' ')}\` with the change: ${after.counts.pass}/${after.counts.total} pass, ${after.counts.skipped} skipped (${after.counts.total - base.counts.total} new, from ${plan.newTests.map((t) => `\`${t}\``).join(', ')}).`,
    '- Review: no protected path, no governance line, no existing test touched; safety screen clean; what is on disk matches the plan.', '',
    '## Diff stat', '', '```', stat, '```', '',
    '## Diff', '', '```diff', diff, '```', '',
    '## To merge (your call)', '', '```bash', `git -C ${opts.repoDir} merge --no-ff ${branch}`, '```', '',
  ].join('\n'));
  writeFileSync(handoffPath.replace(/\.md$/, '.json'), JSON.stringify({ outcome: 'PR_READY', branch, commit, worktree, baseRef: opts.baseRef, tests: { base: base.counts, change: after.counts }, plan: { ...plan, changes: plan.changes.map((c) => c.path) } }, null, 2));
  return { outcome: 'PR_READY', plan, branch, worktree, commit, handoffPath, tests: { base: base.counts, change: after.counts } };
}
