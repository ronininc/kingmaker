// router.log: operational notes (start, stop, failover swaps, errors). Never a
// prompt, a response body, or a credential: every line passes through
// redact() and callers pass metadata only. Rotates at 5 MiB, keeping one file.

import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";

import { ensurePrivateDir } from "./fsx.mjs";
import { redact } from "./redact.mjs";
import path from "node:path";

const MAX_BYTES = 5 * 1024 * 1024;

export function createLogger(logPath, { quiet = false } = {}) {
  ensurePrivateDir(path.dirname(logPath));
  function write(level, message, fields) {
    const line = redact(
      JSON.stringify({ ts: new Date().toISOString(), level, msg: message, ...(fields || {}) }),
    );
    try {
      if (existsSync(logPath) && statSync(logPath).size > MAX_BYTES) {
        renameSync(logPath, `${logPath}.1`);
      }
      appendFileSync(logPath, `${line}\n`, { mode: 0o600 });
    } catch {
      // Logging must never take a request down.
    }
    if (!quiet && level !== "debug") process.stderr.write(`${line}\n`);
  }
  return {
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
    debug: (message, fields) => write("debug", message, fields),
  };
}
