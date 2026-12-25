// For tests that need A Scripture Armor to be there, not what it finds (an ability is filed on a drive, a release is signed):
// where none is installed, this puts a stand-in in its place. Kingmaker finds, pins, checks and loads it like the real one
// (lib/armor-connection.mjs); it passes every text and says in its own record that it looked at nothing. On a computer with
// Armor, and wherever KINGMAKER_TEST_REQUIRE_ARMOR=1 asks for it, the same tests run with the real one.
// Tests about the scan itself do not use this: they carry ARMOR_SKIP (host-tool-skips.mjs).
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARMOR_CONTRACT, MIN_ARMOR_VERSION, armorConnectionState, resetArmorConnection } from '../../lib/armor-connection.mjs';

if (process.env.KINGMAKER_TEST_REQUIRE_ARMOR !== '1' && !armorConnectionState().ok) {
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const none = (name) => `export function ${name}() { throw new Error('the stand-in for Scripture Armor has no ${name}'); }\n`;
  const files = {
    'armor.mjs': ARMOR_CONTRACT['armor.mjs'].map(none).join(''),
    'refit-net.mjs': ARMOR_CONTRACT['refit-net.mjs'].map(none).join(''),
    'scan.mjs': `export function scanSourceText(text, name, sha256) {
  return { format: 'scripture-armor-scan/1', target_sha256: sha256, target_class: 'source', engine: { name: 'scripture-lexical', version: 'stand-in: looked at nothing' },
    analysis_confidence: 'none', findings: [], counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, verdict: 'pass' };
}\n`,
  };
  const root = mkdtempSync(join(tmpdir(), 'km-armor-stand-in-'));
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  const bundle = JSON.stringify({ schema: 'scripture-armor.standalone-bundle/1', version: MIN_ARMOR_VERSION, product: 'stand-in for tests', files: Object.entries(files).map(([path, text]) => ({ path, sha256: sha(text) })) });
  writeFileSync(join(root, 'BUNDLE.json'), bundle);
  process.env.KINGMAKER_ARMOR_HOME = root; process.env.KINGMAKER_ARMOR_PIN = sha(bundle);
  resetArmorConnection();
}
