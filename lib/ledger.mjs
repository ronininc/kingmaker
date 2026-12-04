// lib/ledger.mjs — the churn home's one append-only ledger, in office-ledger style
// (mirrors ~/workspace/k-office/lib/k-office.mjs: one JSON object per line,
// `{ at, type, ...event }`, appendFileSync, never rewritten, never a gate — evidence).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEDGER_FILE = 'office-ledger.jsonl';

export function createLedger(home, now = () => new Date().toISOString()) {
  const file = join(home, LEDGER_FILE);
  mkdirSync(home, { recursive: true });
  return Object.freeze({
    file,
    log(event) {
      appendFileSync(file, `${JSON.stringify({ at: now(), ...event })}\n`);
    },
  });
}

export function readLedger(home) {
  const file = join(home, LEDGER_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
