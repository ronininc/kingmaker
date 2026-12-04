#!/usr/bin/env tsx
// PROOF (vault:jsonl-recovery) — a single truncated/corrupt trailing JSONL line must NOT wipe the whole Vault
// store on restart (which would hide EVERY promoted capability). The reader parses record-by-record: every valid
// record survives, only the damaged tail is skipped, and the file is repaired so a subsequent promote is readable.
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileVault, promoteToVault, type VaultEntry } from '../../server/src/runtime/capability-vault.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function entry(id: string): VaultEntry {
  return promoteToVault({ capabilityId: id, displayName: id, graduated: true });
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  VAULT — JSONL RECOVERY PROOF');
  console.log('============================================================\n');

  const dir = mkdtempSync(join(tmpdir(), 'vault-jsonl-'));
  const path = join(dir, 'vault.jsonl');
  // Two valid promoted entries followed by a TRUNCATED trailing line (append crashed mid-write, no newline).
  const good1 = JSON.stringify(entry('alpha'));
  const good2 = JSON.stringify(entry('beta'));
  writeFileSync(path, good1 + '\n' + good2 + '\n' + '{"vaultId":"gamma","capabilityId":"gam', 'utf8');

  // Pre-fix behaviour: JSON.parse mapped over all lines throws on the truncated tail → catch returns [] →
  // list() is empty, hiding both alpha and beta after restart.
  const vault = createFileVault(dir);
  const rows = vault.list();
  check('VAULT-01 valid entries survive a truncated trailing line', rows.length === 2, `recovered ${rows.length}/2 promoted entries (not wiped to 0)`);
  check('VAULT-02 recovered entries are the right ones', rows.map((r) => r.capabilityId).sort().join(',') === 'alpha,beta', `ids=${rows.map((r) => r.capabilityId).join(',')}`);

  // Repair + subsequent promote must be readable end-to-end after restart.
  vault.add(entry('delta'));
  const reread = createFileVault(dir).list();
  check('VAULT-03 subsequent promote is readable after recovery', reread.length === 3, `after promote, list=${reread.length}/3`);
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  check('VAULT-04 damaged tail truncated (no corrupt line left on disk)', lines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), `${lines.length} on-disk lines all parse`);

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  VAULT JSONL RECOVERY: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
