#!/usr/bin/env tsx
// PROOF (capability-loop:jsonl-recovery) — a single truncated/corrupt trailing JSONL line must NOT wipe the whole
// ledger / core-list / outbox. The reader parses record-by-record: every valid record survives, only the damaged
// tail is skipped, and the file is repaired so a subsequent append is readable.
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileLedger, createFileOutbox, type LedgerEntry, type OutboxItem } from '../../server/src/runtime/capability-acquisition-loop.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function entry(id: string, measurementId: string): LedgerEntry {
  return { capabilityId: id, measurementId, name: id, category: 'test', score: { score: 100, clean: true, defects: [] } as LedgerEntry['score'], at: new Date().toISOString() };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  CAPABILITY LOOP — JSONL RECOVERY PROOF');
  console.log('============================================================\n');

  // ── LEDGER ──────────────────────────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'cap-jsonl-ledger-'));
    const ledgerPath = join(dir, 'ledger.jsonl');
    // Two valid records followed by a TRUNCATED trailing line (append crashed mid-write, no newline).
    const good1 = JSON.stringify(entry('alpha', 'a1'));
    const good2 = JSON.stringify(entry('alpha', 'a2'));
    writeFileSync(ledgerPath, good1 + '\n' + good2 + '\n' + '{"capabilityId":"alpha","name":"al', 'utf8');

    const ledger = createFileLedger(dir);
    const history = ledger.history('alpha');
    // Pre-fix behaviour: JSON.parse over all lines throws on the truncated tail → catch returns [] → history is empty.
    check('LEDGER-01 valid records survive a truncated trailing line', history.length === 2, `recovered ${history.length}/2 records (not wiped to 0)`);

    // Repair + subsequent append must be readable end-to-end.
    ledger.append(entry('alpha', 'a3'));
    const reread = createFileLedger(dir).history('alpha');
    check('LEDGER-02 subsequent append is readable after recovery', reread.length === 3, `after append, history=${reread.length}/3`);
    const lines = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean);
    check('LEDGER-03 damaged tail truncated (no corrupt line left on disk)', lines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), `${lines.length} on-disk lines all parse`);
  }

  // ── CORE LIST ───────────────────────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'cap-jsonl-core-'));
    const corePath = join(dir, 'core.jsonl');
    // Seed the ledger so markCore has a row to reference, plus a corrupt core line.
    writeFileSync(join(dir, 'ledger.jsonl'), JSON.stringify(entry('beta', 'b1')) + '\n', 'utf8');
    writeFileSync(corePath, JSON.stringify({ id: 'beta', name: 'beta', category: 'test' }) + '\n' + '{"id":"beta","na', 'utf8');
    const ledger = createFileLedger(dir);
    check('CORE-01 valid core record survives a corrupt trailing line', ledger.isCore('beta'), `beta still core=${ledger.isCore('beta')}`);
  }

  // ── OUTBOX ──────────────────────────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'cap-jsonl-outbox-'));
    const outboxPath = join(dir, 'kingmaker-outbox.jsonl');
    const item: OutboxItem = { kind: 'skill', verdict: 'BLOCKED' } as unknown as OutboxItem;
    writeFileSync(outboxPath, JSON.stringify(item) + '\n' + '{"kind":"ski', 'utf8');
    const outbox = createFileOutbox(dir);
    check('OUTBOX-01 valid outbox record survives a corrupt trailing line', outbox.depth() === 1, `recovered ${outbox.depth()}/1 queued reports`);
    outbox.enqueue(item);
    check('OUTBOX-02 subsequent enqueue is readable after recovery', createFileOutbox(dir).depth() === 2, `after enqueue, depth=${createFileOutbox(dir).depth()}/2`);
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  JSONL RECOVERY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
