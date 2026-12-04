#!/usr/bin/env tsx
// PROOF (open-dev:jsonl-recovery) — a single truncated/corrupt trailing JSONL line must NOT wipe the whole
// Open Dev contributor / idea ledger. createFileOpenDev's reader parses record-by-record: every valid record
// survives, only the damaged tail is skipped, the file is repaired, and a subsequent add stays readable.
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileOpenDev, createContributor, createOpenDevIdea } from '../../server/src/runtime/open-dev-hall-of-fame.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  OPEN DEV — JSONL RECOVERY PROOF');
  console.log('============================================================\n');

  // ── CONTRIBUTORS ────────────────────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'opendev-jsonl-contrib-'));
    const cPath = join(dir, 'contributors.jsonl');
    // Two valid records followed by a TRUNCATED trailing line (append crashed mid-write, no newline).
    const good1 = JSON.stringify(createContributor({ contributorId: 'c1', displayName: 'Ada', contributorType: 'PERSON' }));
    const good2 = JSON.stringify(createContributor({ contributorId: 'c2', displayName: 'Grace', contributorType: 'PERSON' }));
    writeFileSync(cPath, good1 + '\n' + good2 + '\n' + '{"contributorId":"c3","displayNa', 'utf8');

    const ledger = createFileOpenDev(dir);
    // Pre-fix behaviour: JSON.parse over all lines throws on the truncated tail → catch returns [] → contributors empty.
    check('CONTRIB-01 valid records survive a truncated trailing line', ledger.contributors().length === 2, `recovered ${ledger.contributors().length}/2 contributors (not wiped to 0)`);
    check('CONTRIB-02 hall of fame still shows recovered contributors', ledger.hallOfFame().length === 2, `hallOfFame=${ledger.hallOfFame().length}/2`);

    // Repair + subsequent add must be readable end-to-end.
    ledger.addContributor(createContributor({ contributorId: 'c3', displayName: 'Linus', contributorType: 'PERSON' }));
    const reread = createFileOpenDev(dir).contributors();
    check('CONTRIB-03 subsequent add is readable after recovery', reread.length === 3, `after add, contributors=${reread.length}/3`);
    const lines = readFileSync(cPath, 'utf8').split('\n').filter(Boolean);
    check('CONTRIB-04 damaged tail truncated (no corrupt line left on disk)', lines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), `${lines.length} on-disk lines all parse`);
  }

  // ── IDEAS ───────────────────────────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'opendev-jsonl-ideas-'));
    const iPath = join(dir, 'ideas.jsonl');
    const idea = createOpenDevIdea({ ideaId: 'i1', contributorId: 'c1', displayName: 'Ada', title: 'Auto-heal ledgers', descriptionPlain: 'Recover truncated JSONL.' });
    writeFileSync(iPath, JSON.stringify(idea) + '\n' + '{"ideaId":"i2","contr', 'utf8');

    const ledger = createFileOpenDev(dir);
    check('IDEA-01 valid idea survives a corrupt trailing line', ledger.ideas().length === 1, `recovered ${ledger.ideas().length}/1 ideas (not wiped to 0)`);
    ledger.addIdea(createOpenDevIdea({ ideaId: 'i2', contributorId: 'c2', displayName: 'Grace', title: 'Weekly draw', descriptionPlain: 'Pot mechanics.' }));
    check('IDEA-02 subsequent add is readable after recovery', createFileOpenDev(dir).ideas().length === 2, `after add, ideas=${createFileOpenDev(dir).ideas().length}/2`);
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  JSONL RECOVERY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
