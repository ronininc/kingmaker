import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Every spelling of the candidate's root a process can print: the resolved and the real
 * path, each also as a file:// URL (ESM stack frames and import errors print the path
 * PERCENT-ENCODED — a root under "~/Library/Application Support" prints as
 * "Application%20Support"), as the URL's encoded pathname, as encodeURI's spelling, and
 * with forward slashes. Longest first, so a file URL is replaced whole before the bare
 * path inside it could be.
 */
function projectPathSpellings(rootPath: string): string[] {
  const roots = [resolve(rootPath)];
  try { roots.push(realpathSync(resolve(rootPath))); } catch { /* A deleted candidate still needs a useful failure. */ }
  const spellings = new Set<string>();
  for (const root of roots) {
    spellings.add(root);
    spellings.add(root.replace(/\\/g, '/'));
    try {
      const url = pathToFileURL(root);
      spellings.add(url.href);
      spellings.add(url.pathname);
    } catch { /* not representable as a file URL: the plain spellings still apply */ }
    try {
      const encoded = encodeURI(root.replace(/\\/g, '/'));
      spellings.add(encoded);
      spellings.add(`file://${encoded.startsWith('/') ? '' : '/'}${encoded}`);
    } catch { /* a lone surrogate cannot be URI-encoded, so it cannot be printed that way either */ }
  }
  return [...spellings].filter((spelling) => spelling.length > 1).sort((a, b) => b.length - a.length);
}

/** Replace every spelling of the candidate's root with a stable placeholder (never leak host paths to a model). */
export function redactProjectPaths(text: string, rootPath: string): string {
  return projectPathSpellings(rootPath).reduce((out, path) => out.split(path).join('<generated-project>'), String(text ?? ''));
}

/**
 * The TAIL of a process stream, redacted. Redaction runs on the WHOLE stream first and only
 * then is the tail taken: slicing first can cut a host path in half at the boundary, and the
 * surviving fragment (".smith/Library/Application Support/…") matches no spelling of the
 * root, so it would reach the model unredacted.
 */
export function redactedTail(value: string, rootPath: string, maxChars: number): string {
  const redacted = redactProjectPaths(value, rootPath);
  return redacted.length > maxChars ? redacted.slice(-maxChars) : redacted;
}

/** Preserve the test failure, including TAP stdout, so the repair model sees its cause. */
export function conciseValidationError(error: unknown, rootPath: string): string {
  const detail = error && typeof error === 'object' ? error as { stdout?: unknown; stderr?: unknown } : {};
  const output = (value: unknown) => typeof value === 'string' || Buffer.isBuffer(value) ? redactedTail(String(value), rootPath, 16000) : '';
  const raw = [output(detail.stderr), output(detail.stdout), error instanceof Error ? error.message : String(error)].filter(Boolean).join('\n');
  const redacted = redactProjectPaths(raw, rootPath);
  const lines = redacted.split(/\r?\n/).map(line=>line.trim().replace(/^#\s*/, '')).filter(Boolean);
  const meaningful = lines.find(line=>/^(?:SyntaxError|ReferenceError|TypeError|RangeError|AssertionError|Error)(?:\s*\[.*?\])?:/i.test(line))
    ?? lines.find(line=>/^error:\s*\S/i.test(line))
    ?? lines.find(line=>/ERR_[A-Z_]+|denied|missing|expected/i.test(line))
    ?? lines.find(line=>/failed/i.test(line)) ?? lines[0] ?? 'Generated program validation failed.';
  return meaningful.slice(0,700);
}

// ── Real execution feedback ─────────────────────────────────────────────────────
//
// The repair signal a small coder gets must be what actually ran and how it failed —
// the process's own words — not a regex paraphrase of a few known failure classes.
// These helpers keep the child process's real stdout/stderr (bounded, path-redacted)
// and render the part a small model can use. They are shared by CodeGen's own attempt
// loop and the repo repair loop so both feed back the same kind of evidence.

/** One validator process that ran, as observed. */
export interface ExecutionTranscript {
  /** The validation check the process belonged to (e.g. node_tests, javascript_syntax). */
  check: string;
  /** A printable, path-redacted form of what was run. */
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** One line on why the run counts as a failure (exit code, signal, timeout). */
  reason: string;
}

const TRANSCRIPT_STREAM_MAX = 16_000;

function streamText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

/**
 * Capture a failed execFileSync/spawnSync run as a transcript. Everything is redacted
 * to `<generated-project>` and each stream keeps its TAIL (where the failure is) —
 * redacted BEFORE it is cut, so the cut can never leave half a host path behind.
 */
export function transcriptFromError(error: unknown, rootPath: string, check: string, command: string): ExecutionTranscript {
  const detail = error && typeof error === 'object'
    ? error as { stdout?: unknown; stderr?: unknown; status?: unknown; signal?: unknown; code?: unknown; message?: unknown }
    : {};
  const tail = (value: string) => redactedTail(value, rootPath, TRANSCRIPT_STREAM_MAX);
  const status = typeof detail.status === 'number' ? detail.status : null;
  const signal = typeof detail.signal === 'string' ? detail.signal : null;
  const timedOut = detail.code === 'ETIMEDOUT' || signal === 'SIGTERM';
  const message = error instanceof Error ? error.message : String(error ?? '');
  const stdout = tail(streamText(detail.stdout));
  let stderr = tail(streamText(detail.stderr));
  // A thrown Error with no captured streams (a harness-side throw) still carries its message.
  if (!stdout.trim() && !stderr.trim() && message) stderr = tail(message);
  return {
    check,
    command: redactProjectPaths(command, rootPath),
    exitCode: status,
    stdout,
    stderr,
    reason: timedOut
      ? 'the process was stopped by the validation time box'
      : signal
        ? `the process was killed by ${signal}`
        : status !== null
          ? `the process exited with status ${status}`
          : 'the process could not complete',
  };
}

export const EXECUTION_FEEDBACK_MAX_CHARS = 1800;
const FAILURE_LINE = /not ok|AssertionError|assert|Error\b|expected|actual|FAIL|✖|failed|Traceback|panic:|--- FAIL|Exception/i;

/**
 * The part of a process log a small model needs: the failing-assertion lines with a
 * little context, bounded. Falls back to the tail when nothing matches. Pure.
 */
export function summarizeExecutionFailure(
  run: { stdout?: string; stderr?: string; exitCode: number | null; reason: string; command: string },
  maxChars = EXECUTION_FEEDBACK_MAX_CHARS,
): string {
  // Node-internal stack frames carry no signal for the model and cost its scarce context.
  const lines = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.split(/\r?\n/).filter((line) => !/^\s*#?\s*at\s.*(?:\(node:|\snode:)/.test(line));
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (!FAILURE_LINE.test(line) || /^#\s*(?:pass|fail|tests|suites|cancelled|skipped|todo|duration_ms)\b/i.test(line)) return;
    for (let k = Math.max(0, index - 1); k <= Math.min(lines.length - 1, index + 3); k += 1) keep.add(k);
  });
  let body = Array.from(keep).sort((a, b) => a - b).map((index) => lines[index]).filter((line) => line.trim()).join('\n');
  if (!body.trim()) body = lines.filter((line) => line.trim()).slice(-25).join('\n');
  if (body.length > maxChars) body = `${body.slice(0, maxChars)}\n[…truncated]`;
  return `Command: ${run.command || '(none)'} → exit ${run.exitCode ?? 'n/a'}. ${run.reason}\nActual test output:\n${body || '(the tests printed nothing)'}`;
}

/**
 * The repair feedback for one failed candidate: every failing check (its validator's
 * own detail) plus the real, truncated output of the processes that failed. Bounded
 * as a whole so a noisy failure cannot crowd the task out of a small model's context.
 */
export function buildExecutionRepairFeedback(input: {
  failedChecks: Array<{ name: string; detail: string }>;
  transcripts: ExecutionTranscript[];
  rootPath: string;
  maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? EXECUTION_FEEDBACK_MAX_CHARS * 2;
  const checks = input.failedChecks.slice(0, 6)
    .map((check) => `- ${check.name}: ${redactProjectPaths(check.detail, input.rootPath).replace(/\s+/g, ' ').trim().slice(0, 400)}`);
  const failingNames = new Set(input.failedChecks.map((check) => check.name));
  // Prefer the transcripts of checks that failed; a transcript of a passing run is noise.
  const relevant = input.transcripts.filter((transcript) => failingNames.has(transcript.check) || !failingNames.size);
  // Redacted BEFORE summarizing: truncation must never cut a host path in half (a half path no longer matches).
  const outputs = (relevant.length ? relevant : input.transcripts).slice(0, 2)
    .map((transcript) => ({
      ...transcript,
      command: redactProjectPaths(transcript.command, input.rootPath),
      stdout: redactProjectPaths(transcript.stdout, input.rootPath),
      stderr: redactProjectPaths(transcript.stderr, input.rootPath),
    }))
    .map((transcript) => summarizeExecutionFailure(transcript, Math.floor(EXECUTION_FEEDBACK_MAX_CHARS / Math.max(1, Math.min(2, relevant.length || 1)))));
  // Redacted once more as a whole: a transcript built outside transcriptFromError must not leak host paths either.
  const text = redactProjectPaths([
    checks.length ? `Failing checks:\n${checks.join('\n')}` : '',
    outputs.length ? outputs.join('\n') : 'No process output was captured for these checks; the check details above are what the validators observed.',
  ].filter(Boolean).join('\n'), input.rootPath);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[…truncated]` : text;
}
