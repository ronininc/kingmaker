import { createWriteStream, mkdirSync } from 'fs';
import { join } from 'path';
import { getLogsDir } from './runtime-paths.js';

const LOG_DIR = getLogsDir();
try { mkdirSync(LOG_DIR, { recursive: true }); } catch {}

const logStream = createWriteStream(join(LOG_DIR, 'solomon.log'), { flags: 'a' });
// A write racing a teardown that removes LOG_DIR (e.g. an isolated test's temp root) must not
// crash the process via an unhandled stream 'error' — surface it on stderr instead.
logStream.on('error', (err) => {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'ERROR', context: 'logging', message: 'log stream write failed', meta: { error: String(err) } }));
});

type Level = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'AUDIT' | 'FAIL_CLOSED';

/**
 * DEBUG lines always reach solomon.log (nothing is lost for a diagnosis) but are echoed to the
 * console only with SOLOMON_LOG_LEVEL=debug — for benign, repetitive, non-actionable lines (a
 * subsystem reporting "ready" at boot) that otherwise bury the lines an operator must act on.
 */
export function debugLogsToConsole(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_LOG_LEVEL ?? '').trim().toLowerCase() === 'debug';
}

// Meta is often a live error object, and some are circular (a TLS error carries the peer
// certificate chain). Logging a failure must never become a new failure, so cycles and BigInts
// are rendered instead of throwing.
function stringifyEntry(entry: Record<string, unknown>): string {
  const ancestors: unknown[] = [];
  try {
    return JSON.stringify(entry, function (this: unknown, _key, value: unknown) {
      if (typeof value === 'bigint') return value.toString();
      if (typeof value !== 'object' || value === null) return value;
      while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
      if (ancestors.includes(value)) return '[Circular]';
      ancestors.push(value);
      return value;
    });
  } catch (error) {
    return JSON.stringify({ ...entry, meta: `[unserializable meta: ${String(error)}]` });
  }
}

function write(level: Level, context: string, message: string, meta?: unknown): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    context,
    message,
    ...(meta ? { meta } : {}),
  };
  const line = stringifyEntry(entry);
  logStream.write(line + '\n');
  if (level === 'DEBUG' && !debugLogsToConsole()) return;
  if (level === 'ERROR' || level === 'FAIL_CLOSED') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug:     (ctx: string, msg: string, meta?: unknown) => write('DEBUG', ctx, msg, meta),
  info:      (ctx: string, msg: string, meta?: unknown) => write('INFO', ctx, msg, meta),
  warn:      (ctx: string, msg: string, meta?: unknown) => write('WARN', ctx, msg, meta),
  error:     (ctx: string, msg: string, meta?: unknown) => write('ERROR', ctx, msg, meta),
  audit:     (ctx: string, msg: string, meta?: unknown) => write('AUDIT', ctx, msg, meta),
  failClosed:(ctx: string, msg: string, meta?: unknown) => write('FAIL_CLOSED', ctx, msg, meta),
};

