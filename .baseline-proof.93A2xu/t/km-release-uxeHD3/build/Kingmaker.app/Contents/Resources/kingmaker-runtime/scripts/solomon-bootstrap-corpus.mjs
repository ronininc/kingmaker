// stand-in for the engine's bootstrap-corpus script (same contract: TIER1, receipts, --dry-run)
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const TIER1 = [
  { id: 'spec-standards', field: 'software', license: 'MIT', sizeMB: 1, confirmed: true, sources: [] },
  { id: 'kaikki-multilingual', field: 'language', license: 'CC-BY-SA-4.0', sizeMB: 2, confirmed: true, sources: [] },
  { id: 'stackexchange', field: 'software', license: 'CC-BY-SA', sizeMB: 9, confirmed: false, sources: [] },
];
const direct = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (direct) {
  const dir = process.env.SOLOMON_CORPUS_DIR;
  for (const e of TIER1.filter((x) => x.confirmed)) {
    console.log('  ▸ ' + e.id + ' [' + e.field + ']');
    if (process.argv.includes('--dry-run')) continue;
    if (process.env.KM_FAKE_CORPUS_FAIL === e.id) { console.log('      ✗ failed'); continue; }
    mkdirSync(join(dir, e.field, e.id), { recursive: true });
    writeFileSync(join(dir, e.field, e.id, 'data.txt'), e.id);
    mkdirSync(join(dir, '.receipts'), { recursive: true });
    writeFileSync(join(dir, '.receipts', e.id + '.json'), JSON.stringify({ id: e.id }));
  }
  process.exit(process.env.KM_FAKE_CORPUS_FAIL ? 1 : 0);
}
