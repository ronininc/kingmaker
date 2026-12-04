import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRepoEditSession } from './repo-edit-runtime.js';

// REPO TEST RUNNER (Keystone A closer) — run an attached repo's OWN tests on the WORKING COPY and
// report pass/fail, so "the change passes the repo's tests" becomes a MEASURED signal for the
// self-extend readiness gate instead of a manual flag. This is the last automated link in Solomon's
// self-extension loop: attach → CodeGen change on the copy → run the repo's own tests → readiness.
//
// Safety: it runs on the isolated working copy (never the operator's original), only the repo's OWN
// configured test command (an explicit command, or its package.json "test" script) — not arbitrary
// injected code — and always under a timeout. The repo is the operator's own (e.g. a Solomon clone),
// so this is intended execution; for a genuinely untrusted repo a deeper sandbox (twin-execution-
// sandbox) is the correct boundary, which this runner does not replace.

export interface RepoTestResult {
  ran: boolean;
  passed: boolean;
  exitCode: number | null;
  command: string;
  reason: string;
  /**
   * The TAIL of what the tests actually printed, bounded (the end of a test run is
   * where the summary and the failing assertion usually are). This is what a repair
   * loop feeds back to the model — the real failure, not a regex paraphrase of it.
   * Empty when the tests did not run.
   */
  stdout: string;
  stderr: string;
  /** True when either stream was cut to fit the bound. */
  outputTruncated: boolean;
}

/** Per-stream bound on captured test output. Small on purpose: it goes into a 1.5B-3B model's prompt. */
export const REPO_TEST_OUTPUT_MAX_CHARS = 4000;

/** Keep the last `max` characters, marking the cut so nobody mistakes a tail for the whole log. */
export function truncateTestOutput(text: string, max = REPO_TEST_OUTPUT_MAX_CHARS): { text: string; truncated: boolean } {
  const value = String(text ?? '');
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `[…${value.length - max} earlier chars truncated…]\n${value.slice(value.length - max)}`, truncated: true };
}

/** What a test run is asked to do (the edit session's working copy, an optional command and timeout). */
export interface RepoTestRunInput { tenantId: string; sessionId: string; testCommand?: string; timeoutMs?: number }

/**
 * The runTests contract the repair loop / build-to-spec / build worker consume. A runner may answer
 * synchronously (runRepoEditSessionTests, test stubs) or with a Promise (the Universal Builder's
 * contained runner, which spawns asynchronously so a compile/test run never blocks the event loop);
 * every consumer awaits the answer either way.
 */
export type RepoTestRunner = (input: RepoTestRunInput) => RepoTestResult | Promise<RepoTestResult>;

const NOT_RUN = { stdout: '', stderr: '', outputTruncated: false } as const;

function resolveTestCommand(copyPath: string, explicit?: string): { cmd: string; args: string[] } | null {
  if (explicit && explicit.trim()) {
    const parts = explicit.trim().split(/\s+/);
    return { cmd: parts[0], args: parts.slice(1) };
  }
  const pkgPath = join(copyPath, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      if (pkg?.scripts?.test) return { cmd: 'npm', args: ['test', '--silent'] };
    } catch { /* fall through */ }
  }
  return null;
}

export function runRepoEditSessionTests(input: RepoTestRunInput): RepoTestResult {
  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return { ran: false, passed: false, exitCode: null, command: '', reason: 'No edit session with that id for this tenant.', ...NOT_RUN };
  if (!existsSync(session.copyPath)) return { ran: false, passed: false, exitCode: null, command: '', reason: 'The working copy no longer exists.', ...NOT_RUN };
  const resolved = resolveTestCommand(session.copyPath, input.testCommand);
  if (!resolved) {
    return { ran: false, passed: false, exitCode: null, command: '', reason: 'No test command: the repo has no package.json "test" script and none was provided.', ...NOT_RUN };
  }
  const command = `${resolved.cmd} ${resolved.args.join(' ')}`.trim();
  const result = spawnSync(resolved.cmd, resolved.args, {
    cwd: session.copyPath,
    encoding: 'utf8',
    timeout: input.timeoutMs ?? 10 * 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
  });
  const stdout = truncateTestOutput(String(result.stdout ?? ''));
  const stderr = truncateTestOutput(String(result.stderr ?? ''));
  const output = { stdout: stdout.text, stderr: stderr.text, outputTruncated: stdout.truncated || stderr.truncated };
  if (result.error) {
    const timedOut = (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
    return { ran: false, passed: false, exitCode: null, command, reason: timedOut ? 'The repo tests exceeded the timeout.' : `Could not run the repo tests: ${String(result.error.message)}`, ...output };
  }
  const passed = result.status === 0;
  return {
    ran: true,
    passed,
    exitCode: result.status ?? null,
    command,
    reason: passed ? "The working copy passed the repository's own tests." : `The repository's own tests failed (exit ${result.status}).`,
    ...output,
  };
}
