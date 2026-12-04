#!/usr/bin/env node
// kernel-event — append one hash-chained load-event record for the kernel lane.
//
// The lane answers to the same governance spine as everything else: payloads
// are pinned (MANIFEST.sha256, verified before load by prove.sh), and every
// activation leaves an audit-chained record — each line carries the sha256
// of the previous line, so the log's history cannot be quietly rewritten.
//
//   node kernel-event.mjs <log-file> <verdict-json-file>
// The verdict file is km-load's stdout ({"ok":..., "execveBefore":...}).
// This helper adds: timestamp, host kernel, the object + loader hashes from
// MANIFEST.sha256, and the chain pointer. It writes nothing else anywhere.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [logFile, verdictFile] = process.argv.slice(2);
if (!logFile || !verdictFile) { console.error('usage: kernel-event.mjs <log-file> <verdict-json-file>'); process.exit(2); }

const here = dirname(fileURLToPath(import.meta.url));
const manifest = {};
try {
  for (const line of readFileSync(join(here, 'MANIFEST.sha256'), 'utf8').split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m) manifest[m[2]] = m[1];
  }
} catch { /* hashes recorded as null below — the absence is itself on record */ }

let verdict = {};
try { verdict = JSON.parse(readFileSync(verdictFile, 'utf8').trim().split('\n').at(-1)); } catch { verdict = { ok: false, stage: 'verdict-unparseable' }; }

let prev = 'GENESIS';
if (existsSync(logFile)) {
  const lines = readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  if (lines.length) prev = createHash('sha256').update(lines[lines.length - 1]).digest('hex');
}

const record = {
  at: new Date().toISOString(),
  event: 'kernel-observe-load',
  actor: 'owner-invoked prove.sh',
  kernel: (() => { try { return readFileSync('/proc/sys/kernel/osrelease', 'utf8').trim(); } catch { return null; } })(),
  objectSha256: manifest['km_observe.bpf.o'] ?? null,
  loaderSha256: manifest['km-load'] ?? null,
  verdict,
  prev,
};
appendFileSync(logFile, JSON.stringify(record) + '\n');
console.log(JSON.stringify({ recorded: true, log: logFile, prev, ok: verdict.ok === true }));
