// ledger.mjs — append-only audit ledger for route decisions + result returns.
//
// One JSON object per line (JSONL). Every routing outcome is ledgered —
// dispatched, fallback, parked (reserved), and not-engaged alike — with the
// task class, the top candidates as scored, the pick, and the reason.
// Result-return envelopes are ledgered on the same stream under
// kind: "result_return", keyed by route_id, so a dispatch and its return
// reconcile by id.

import { appendFileSync } from 'node:fs';

export class Ledger {
  /** @param {string|null} filePath - null keeps an in-memory-only ledger. */
  constructor(filePath = null) {
    this.filePath = filePath;
    this.entries = [];
  }

  append(entry) {
    this.entries.push(entry);
    if (this.filePath) appendFileSync(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  }
}
