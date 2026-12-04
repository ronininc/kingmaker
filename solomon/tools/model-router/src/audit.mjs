// The audit trail: an append-only, hash-chained JSONL file.
//
// Each record carries `prev` (the previous record's hash) and `hash` =
// chainedHash(prev, record-without-hash), the same construction as Solomon's
// governed ledger. Editing, deleting or reordering any line breaks every hash
// after it, and `smr audit verify` / doctor report exactly where.
//
// What goes in: routing decisions (all six stages), outcomes (model that
// served, tokens, cost, failover hops), approvals, key changes (fingerprints
// only), harness installs and rollbacks. What never goes in: prompts,
// responses, credentials. appendAudit refuses a record that redaction would
// alter, so a secret cannot be written here even by mistake.

import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";

import { GENESIS_HASH, canonicalJson, chainedHash } from "./canonical.mjs";
import { ensurePrivateDir, withFileLock } from "./fsx.mjs";
import { redact } from "./redact.mjs";
import path from "node:path";

function readHead(file) {
  if (!existsSync(file)) return { seq: 0, hash: GENESIS_HASH };
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    if (!size) return { seq: 0, hash: GENESIS_HASH };
    let window = 4096;
    for (;;) {
      const length = Math.min(window, size);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      const lines = buffer.toString("utf8").split("\n").filter(Boolean);
      // The first line in a partial window may be cut; the last full line is
      // safe once the window holds at least one newline before it.
      if (lines.length >= 2 || length === size) {
        const last = JSON.parse(lines[lines.length - 1]);
        return { seq: last.seq, hash: last.hash };
      }
      window *= 4;
    }
  } finally {
    closeSync(fd);
  }
}

export function appendAudit(paths, type, body = {}) {
  const payloadText = canonicalJson(body);
  if (redact(payloadText) !== payloadText) {
    throw new Error("FAIL_CLOSED: refusing to write an audit record that contains credential-shaped data");
  }
  ensurePrivateDir(path.dirname(paths.audit));
  return withFileLock(paths.auditLock, () => {
    const head = readHead(paths.audit);
    const record = { seq: head.seq + 1, ts: new Date().toISOString(), type, ...body, prev: head.hash };
    record.hash = chainedHash(head.hash, record);
    appendFileSync(paths.audit, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    return record;
  });
}

export function readAudit(paths) {
  if (!existsSync(paths.audit)) return [];
  return readFileSync(paths.audit, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function verifyAudit(paths) {
  if (!existsSync(paths.audit)) return { ok: true, count: 0, lastHash: GENESIS_HASH };
  const lines = readFileSync(paths.audit, "utf8").split("\n").filter(Boolean);
  let previous = GENESIS_HASH;
  let expectedSeq = 1;
  for (let index = 0; index < lines.length; index += 1) {
    let record;
    try {
      record = JSON.parse(lines[index]);
    } catch {
      return { ok: false, count: index, brokenAt: index + 1, error: "unparseable line" };
    }
    const { hash, ...rest } = record;
    if (record.prev !== previous) {
      return { ok: false, count: index, brokenAt: record.seq ?? index + 1, error: "prev link mismatch" };
    }
    if (record.seq !== expectedSeq) {
      return { ok: false, count: index, brokenAt: record.seq ?? index + 1, error: "sequence gap" };
    }
    if (chainedHash(previous, rest) !== hash) {
      return { ok: false, count: index, brokenAt: record.seq, error: "hash mismatch" };
    }
    previous = hash;
    expectedSeq += 1;
  }
  return { ok: true, count: lines.length, lastHash: previous };
}

export function findAuditRecord(paths, predicate) {
  const records = readAudit(paths);
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (predicate(records[index])) return records[index];
  }
  return undefined;
}
