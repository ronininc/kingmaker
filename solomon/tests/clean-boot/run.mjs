// CLEAN BOOT — plan-only by default, --apply needs --confirm, MOVES never deletes, keeps a sound knowledge
// index, prints tccutil for the operator and never executes it. Everything runs against a TEMP HOME.
// Run: node tests/clean-boot/run.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildCleanBootPlan, applyCleanBootPlan, tccCommands } from '../../scripts/solomon-clean-boot.mjs';
import { captureKbManifest } from '../../desktop/kb-verify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'solomon-clean-boot.mjs');
let pass = 0;
const ok = (name, cond, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };
const base = mkdtempSync(join(tmpdir(), 'clean-boot-'));

function put(home, rel, content = rel) { const p = join(home, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); }
function shard(file) { mkdirSync(dirname(file), { recursive: true }); const db = new DatabaseSync(file); db.exec('CREATE VIRTUAL TABLE chunks USING fts5(text)'); db.prepare('INSERT INTO chunks VALUES (?)').run('hello world'); db.close(); }
function makeHome(name) {
  const home = join(base, name);
  put(home, 'Library/Application Support/solomon-desktop/settings.json', '{"crm":"session"}');
  put(home, 'Library/Application Support/solomon-desktop/installer-state.json', '{}');
  put(home, '.solomon/runtime/state.db', 'runtime');
  put(home, '.solomon/memory/palace.json', 'memory');
  put(home, '.solomon/knowledge/sources/x.txt', 'raw');
  shard(join(home, '.solomon/knowledge/index/software.db'));
  put(home, '.solomon-secure/vault.db', 'ENCRYPTED');
  put(home, 'Library/Caches/com.ronin.solomon/cache.bin', 'c');
  put(home, 'Library/Preferences/com.ronin.solomon.plist', 'plist');
  put(home, '.ollama/models/blob', 'model');
  put(home, '.cache/fluidaudio/Models/kokoro/x', 'k');
  return home;
}
function snapshot(dir) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${relative(dir, p)}:${statSync(p).size}`); } };
  walk(dir);
  return out.sort();
}
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

// a fake tccutil on PATH that leaves a marker if anything ever executes it
const fakeBin = join(base, 'bin');
mkdirSync(fakeBin);
const marker = join(base, 'TCCUTIL_WAS_RUN');
writeFileSync(join(fakeBin, 'tccutil'), `#!/bin/sh\necho "$@" > "${marker}"\n`);
chmodSync(join(fakeBin, 'tccutil'), 0o755);
const PATHX = { PATH: `${fakeBin}:${process.env.PATH}`, SOLOMON_CLEAN_BOOT_ASSUME_STOPPED: '1' };

console.log('1. plan only by default');
const h1 = makeHome('plan');
const before1 = snapshot(h1);
const p1 = run(['--home', h1, '--date', '2026-09-28'], PATHX);
ok('exits 0 and prints a plan', p1.status === 0 && /CLEAN BOOT PLAN \(nothing changed\)/.test(p1.stdout), p1.stderr);
ok('plan names each move target', ['solomon-desktop', '.solomon-secure', '.solomon/runtime', 'com.ronin.solomon.plist'].every((s) => p1.stdout.includes(s)));
ok('plan archives into ~/Solomon-Archive/<date>/', p1.stdout.includes(join(h1, 'Solomon-Archive', '2026-09-28')));
ok('nothing on disk changed', JSON.stringify(snapshot(h1)) === JSON.stringify(before1));
const plan2 = run(['--home', h1, '--plan'], PATHX);
ok('--plan is the same dry run', plan2.status === 0 && /nothing changed/.test(plan2.stdout) && JSON.stringify(snapshot(h1)) === JSON.stringify(before1));

console.log('2. tccutil is printed, never run');
for (const c of tccCommands()) ok(`prints: ${c}`, p1.stdout.includes(c));
ok('all four services for com.ronin.solomon', ['Accessibility', 'ScreenCapture', 'Microphone', 'Camera'].every((s) => p1.stdout.includes(`tccutil reset ${s} com.ronin.solomon`)));
ok('says the signing identity already exists (operator creates nothing)', /already exists/.test(p1.stdout) && /Solomon Local/.test(p1.stdout));
const src = readFileSync(SCRIPT, 'utf8').replace(/\/\/[^\n]*/g, '');
ok('source never spawns tccutil', !/spawn(Sync)?\(\s*['"]tccutil/.test(src) && !/exec(File)?(Sync)?\(\s*['"`]tccutil/.test(src));

console.log('3. --apply requires --confirm');
const a1 = run(['--home', h1, '--apply'], PATHX);
ok('--apply alone is refused (exit 1)', a1.status === 1 && /REFUSED/.test(a1.stderr));
ok('…and nothing moved', JSON.stringify(snapshot(h1)) === JSON.stringify(before1));

console.log('4. --apply --confirm MOVES, never deletes');
const h2 = makeHome('apply');
const files2 = snapshot(h2).length;
const a2 = run(['--home', h2, '--apply', '--confirm', '--date', '2026-09-28'], PATHX);
ok('apply exits 0', a2.status === 0, a2.stderr + a2.stdout);
const arch = join(h2, 'Solomon-Archive', '2026-09-28');
ok('desktop profile moved into the archive', !existsSync(join(h2, 'Library/Application Support/solomon-desktop')) && readFileSync(join(arch, 'Library/Application Support/solomon-desktop/settings.json'), 'utf8') === '{"crm":"session"}');
ok('vault moved (not deleted)', !existsSync(join(h2, '.solomon-secure')) && readFileSync(join(arch, '.solomon-secure/vault.db'), 'utf8') === 'ENCRYPTED');
ok('runtime data moved', existsSync(join(arch, '.solomon/runtime/state.db')) && existsSync(join(arch, '.solomon/memory/palace.json')));
ok('caches + prefs moved', existsSync(join(arch, 'Library/Caches/com.ronin.solomon/cache.bin')) && existsSync(join(arch, 'Library/Preferences/com.ronin.solomon.plist')));
ok('knowledge index KEPT in place (sound shards, only sections missing → top-up)', existsSync(join(h2, '.solomon/knowledge/index/software.db')));
ok('raw knowledge downloads archived', existsSync(join(arch, '.solomon/knowledge/sources/x.txt')));
ok('Ollama models + FluidAudio cache untouched', existsSync(join(h2, '.ollama/models/blob')) && existsSync(join(h2, '.cache/fluidaudio/Models/kokoro/x')));
const extraArchive = ['RESTORE.sh', 'MANIFEST.json'];
ok('every file still exists somewhere (zero deleted)', snapshot(h2).filter((f) => !extraArchive.some((x) => f.startsWith(join('Solomon-Archive', '2026-09-28', x)))).length === files2);
ok('RESTORE.sh + MANIFEST.json written', existsSync(join(arch, 'RESTORE.sh')) && JSON.parse(readFileSync(join(arch, 'MANIFEST.json'), 'utf8')).results.every((r) => r.moved));
ok('tccutil was never executed', !existsSync(marker));
const restore = spawnSync('sh', [join(arch, 'RESTORE.sh')], { encoding: 'utf8' });
ok('RESTORE.sh puts everything back', restore.status === 0 && readFileSync(join(h2, '.solomon-secure/vault.db'), 'utf8') === 'ENCRYPTED' && existsSync(join(h2, 'Library/Application Support/solomon-desktop/settings.json')));
const a3 = run(['--home', h2, '--apply', '--confirm', '--date', '2026-09-28'], PATHX);
ok('a second run the same day archives into <date>-2 (never overwrites an archive)', a3.status === 0 && existsSync(join(h2, 'Solomon-Archive', '2026-09-28-2', '.solomon-secure/vault.db')));

console.log('5. knowledge verdicts decide the index');
const h3 = makeHome('kbclean');
const manifestFile = join(base, 'kb-manifest.json');
await captureKbManifest({ indexDir: join(h3, '.solomon/knowledge/index'), out: manifestFile });
const pc = await buildCleanBootPlan({ home: h3, kbManifestPath: manifestFile, kbDeep: true });
ok('CLEAN index → kept', pc.kb.verdict === 'CLEAN' && pc.kept.some((k) => k.path.endsWith('knowledge/index')) && !pc.moves.some((m) => m.from.endsWith('knowledge')));
const h4 = makeHome('kbdirty');
writeFileSync(join(h4, '.solomon/knowledge/index/stray.db-journal'), 'torn');
const pd = await buildCleanBootPlan({ home: h4, kbManifestPath: manifestFile });
ok('DIRTY (fresh) index → archived with the rest', pd.kb.verdict === 'DIRTY' && pd.kb.action === 'FRESH' && pd.moves.some((m) => m.from === join(h4, '.solomon', 'knowledge')));
const res = applyCleanBootPlan(pd);
ok('applying the DIRTY plan moves the whole library (still recoverable)', res.every((r) => r.moved) && existsSync(join(pd.archiveRoot, '.solomon/knowledge/index/software.db')));
const pk = await buildCleanBootPlan({ home: makeHome('kbkeep'), kbManifestPath: manifestFile, keepKb: true });
ok('--keep-kb forces keeping the index', pk.kept.some((k) => k.path.endsWith('knowledge/index')));

console.log(`\nclean-boot: ${pass} passed`);
