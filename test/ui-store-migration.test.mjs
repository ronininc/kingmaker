// test/ui-store-migration.test.mjs — proves lib/ui-store-migration.mjs against fixture
// stores shaped like the real pre-upgrade data (test/fixtures/, see the fixture notes).
// Run: node test/ui-store-migration.test.mjs   (exit 0 = all pass; prints one line per check)
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateUIStores, strictCheck, harvestProjects } from '../engine/lib/ui-store-migration.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
let pass = 0, fail = 0;
const check = (name, cond, detail = '') => { if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${detail}`); } };
const sandbox = (fixture) => { const d = mkdtempSync(join(tmpdir(), 'km-uistore-')); if (fixture) cpSync(join(fixtures, fixture), d, { recursive: true }); return d; };
const readChats = (dir) => JSON.parse(readFileSync(join(dir, 'chats.json'), 'utf8'));

// 1 — Healthy upgrade: the real pre-upgrade store carries forward untouched, and the
//     workflow-space list is restored as defaults ∪ chat projects.
{
  const dir = sandbox('pre-upgrade');
  const before = readFileSync(join(dir, 'chats.json'), 'utf8');
  const existing = JSON.parse(readFileSync(join(dir, 'projects.json'), 'utf8'));
  const r = migrateUIStores({ stateDir: dir, existingProjects: existing });
  const after = readChats(dir);
  check('healthy: outcome', r.outcome === 'healthy', r.outcome);
  check('healthy: file byte-identical (no rewrite)', readFileSync(join(dir, 'chats.json'), 'utf8') === before);
  check('healthy: all 4 chats kept', after.length === 4 && ['c-boat-3', 'c-site-2', 'c-site-1', 'c-loose-0'].every((id) => after.some((c) => c.id === id)));
  check('healthy: pinned + lines intact', after.find((c) => c.id === 'c-site-2')?.pinned === true && after.find((c) => c.id === 'c-site-2')?.lines.length === 4);
  check('healthy: post store strict-decodes', strictCheck(after).ok);
  check('healthy: spaces = defaults ∪ chat projects', JSON.stringify(r.projects) === JSON.stringify(['Ronin Site', 'Field Work', 'Boat Test']), JSON.stringify(r.projects));
  check('healthy: no backup made', !readdirSync(dir).some((f) => f.includes('.bak')));
}

// 2 — Legacy-poisoned store: the file that strict Codable would have dropped to []
//     (and the first save would then have overwritten) is salvaged, backed up first.
{
  const dir = sandbox('legacy-poisoned');
  const before = readFileSync(join(dir, 'chats.json'), 'utf8');
  const r = migrateUIStores({ stateDir: dir, existingProjects: [] });
  const after = readChats(dir);
  check('poisoned: outcome salvaged', r.outcome === 'salvaged', r.outcome);
  check('poisoned: backup holds the original bytes', Boolean(r.backup) && readFileSync(r.backup, 'utf8') === before);
  check('poisoned: post store strict-decodes', strictCheck(after).ok, JSON.stringify(strictCheck(after)));
  check('poisoned: both real chats recovered', after.length === 2 && after.some((c) => c.id === 'p-new-2') && after.some((c) => c.id === 'p-old-1'), JSON.stringify(after.map((c) => c.id)));
  const p2 = after.find((c) => c.id === 'p-new-2');
  check('poisoned: ISO at coerced + title derived + 3-elem line trimmed', typeof p2.at === 'number' && p2.at > 1762000000 && typeof p2.title === 'string' && p2.title.length > 0 && p2.lines.every((l) => l.length === 2), JSON.stringify(p2));
  check('poisoned: junk entry dropped + counted', r.candidates[0].dropped === 1, JSON.stringify(r.candidates));
  check('poisoned: project harvested', r.projects.includes('Ronin Site'), JSON.stringify(r.projects));
  // Idempotence: a second run over the repaired store is a no-op.
  const r2 = migrateUIStores({ stateDir: dir, existingProjects: r.projects });
  check('poisoned: second run healthy + no new backup', r2.outcome === 'healthy' && r2.backup === null && readChats(dir).length === 2);
}

// 3 — Envelope-shaped store is unwrapped into the bare array the bar reads.
{
  const dir = sandbox('legacy-envelope');
  const r = migrateUIStores({ stateDir: dir });
  const after = readChats(dir);
  check('envelope: salvaged to bare array', r.outcome === 'salvaged' && Array.isArray(after) && after.length === 1 && after[0].id === 'e-1' && strictCheck(after).ok);
}

// 4 — Store only at a probe (legacy) location is carried forward to the canonical file.
{
  const state = sandbox(null);
  const probe = sandbox('probe-only');
  const r = migrateUIStores({ stateDir: state, probeDirs: [probe] });
  const after = existsSync(join(state, 'chats.json')) ? readChats(state) : [];
  check('probe: outcome carried-forward', r.outcome === 'carried-forward', r.outcome);
  check('probe: chat now in canonical store', after.length === 1 && after[0].id === 'x-1');
}

// 5 — Truly-empty first install initializes cleanly: nothing is fabricated.
{
  const dir = sandbox('empty');
  const r = migrateUIStores({ stateDir: dir, existingProjects: ['Field Work'] });
  check('fresh: outcome fresh-install', r.outcome === 'fresh-install', r.outcome);
  check('fresh: no chats.json created', !existsSync(join(dir, 'chats.json')));
  check('fresh: existing spaces kept', JSON.stringify(r.projects) === JSON.stringify(['Field Work']));
  check('fresh: receipt still written', existsSync(join(dir, 'ui-store-migration.json')));
}

// 6 — harvestProjects is a pure union, existing order first.
check('harvest: union order', JSON.stringify(harvestProjects([{ project: 'B' }, { project: 'A' }, {}], ['A'])) === JSON.stringify(['A', 'B']));

console.log(`\nui-store-migration: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
