#!/usr/bin/env node
// SOLOMON CLEAN BOOT — start Solomon from zero without destroying anything.
//
//   npm run solomon:clean-boot -- --plan                 (default) print exactly what would move; changes nothing
//   npm run solomon:clean-boot -- --apply --confirm      MOVE Solomon's data into ~/Solomon-Archive/<date>/
//   options: --home DIR (test/alt home) · --date YYYY-MM-DD · --keep-kb · --archive-kb · --kb-deep · --json
//
// MOVES, NEVER DELETES. Every item is renamed into ~/Solomon-Archive/<date>/<same relative path>, and the
// archive gets RESTORE.sh (the exact `mv` commands back) + MANIFEST.json. A move across volumes (EXDEV) is
// refused for that item rather than copy+delete.
//
// What moves:
//   ~/Library/Application Support/solomon-desktop   desktop profile (CRM session, voice enrolment, settings)
//   ~/.solomon                                       runtime data — EXCEPT knowledge/index when kb:verify says
//                                                    CLEAN or UNKNOWN (keep it, save the bandwidth); a DIRTY
//                                                    index is archived too so the installer fetches it fresh
//   ~/.solomon-secure                                encrypted vault — keys come back ONLY through the API-key
//                                                    handoff (paste → vault), never from a file
//   app caches / saved state / preferences for com.ronin.solomon
// What stays (reused by the first-run installer, which re-verifies them): Ollama + its models, the FluidAudio
// model cache (~/.cache/fluidaudio), Blender/Godot, the installer's managed tools dir
// (~/Library/Application Support/Solomon/tools), and the signing identity "Solomon Local" in the keychain
// (it already exists — nothing to create; it is what keeps macOS permission grants across rebuilds).
//
// Permissions: this tool PRINTS the tccutil commands for the operator; it never runs tccutil.
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyKnowledgeIndex } from '../desktop/kb-verify.mjs';

export const BUNDLE_ID = 'com.ronin.solomon';
export const TCC_SERVICES = ['Accessibility', 'ScreenCapture', 'Microphone', 'Camera'];

export function tccCommands(bundleId = BUNDLE_ID) {
  return TCC_SERVICES.map((svc) => `tccutil reset ${svc} ${bundleId}`);
}

function sizeOf(p) {
  // Cheap, bounded: top-level only for directories (du would walk tens of GB).
  try { const st = statSync(p); return st.isDirectory() ? null : st.size; } catch { return null; }
}

/** Build the plan. Pure w.r.t. the filesystem except reads (and the read-only KB scan). */
export async function buildCleanBootPlan({ home = homedir(), date = new Date().toISOString().slice(0, 10), keepKb = null, kbDeep = false, kbManifestPath } = {}) {
  const archiveBase = join(home, 'Solomon-Archive');
  let archiveRoot = join(archiveBase, date);
  for (let n = 2; existsSync(archiveRoot); n += 1) archiveRoot = join(archiveBase, `${date}-${n}`);
  const lib = join(home, 'Library');
  const moves = [];
  const kept = [];
  const add = (src, why) => { if (existsSync(src)) moves.push({ from: src, to: join(archiveRoot, relative(home, src)), why, bytes: sizeOf(src) }); };

  add(join(lib, 'Application Support', 'solomon-desktop'), 'desktop profile (CRM session, voice enrolment, settings, installer state)');

  // ~/.solomon, child by child, so knowledge/index can stay in place.
  const dot = join(home, '.solomon');
  const indexDir = join(dot, 'knowledge', 'index');
  let kb = null;
  if (existsSync(indexDir)) {
    kb = await verifyKnowledgeIndex({ indexDir, fast: !kbDeep, manifestPath: kbManifestPath });
  }
  const keepIndex = existsSync(indexDir) && (keepKb === true || (keepKb !== false && kb && kb.verdict !== 'DIRTY') || (keepKb !== false && kb?.action === 'TOP_UP'));
  if (existsSync(dot)) {
    for (const name of readdirSync(dot)) {
      const p = join(dot, name);
      if (name === 'knowledge' && keepIndex) {
        for (const k of readdirSync(p)) {
          if (k === 'index') continue;
          add(join(p, k), `knowledge ${k} (raw downloads / extracts — rebuildable)`);
        }
        kept.push({ path: indexDir, why: `knowledge index kept — kb:verify ${kb?.verdict}${kb?.action === 'TOP_UP' ? ' (only missing sections; existing shards sound)' : ''}` });
        continue;
      }
      add(p, name === 'knowledge' ? `knowledge library (kb:verify ${kb?.verdict ?? 'n/a'} → fresh download)` : 'Solomon runtime data');
    }
  }
  add(join(home, '.solomon-secure'), 'encrypted key vault — re-add keys via the API-key handoff');
  for (const c of ['solomon-desktop', BUNDLE_ID, `${BUNDLE_ID}.ShipIt`, 'Solomon']) add(join(lib, 'Caches', c), 'app cache');
  add(join(lib, 'Saved Application State', `${BUNDLE_ID}.savedState`), 'window saved state');
  add(join(lib, 'Preferences', `${BUNDLE_ID}.plist`), 'app preferences');
  add(join(lib, 'Logs', 'Solomon'), 'app logs');
  add(join(lib, 'Logs', 'solomon-desktop'), 'app logs');

  for (const [p, why] of [
    [join(home, '.ollama'), 'Ollama models — system software, reused (installer re-checks presence)'],
    [join(home, '.cache', 'fluidaudio'), 'FluidAudio model cache (Kokoro CoreML) — reused, saves the download'],
    [join(home, 'Library', 'Application Support', 'Solomon', 'tools'), 'open-source programs the installer downloaded (Ollama/Blender/Godot/FreeCAD/OpenSCAD) — publisher-verified, reused'],
  ]) if (existsSync(p)) kept.push({ path: p, why });
  kept.push({ path: 'keychain: "Solomon Local" code-signing identity', why: 'already exists — nothing to create; keeps permission grants stable across rebuilds' });

  return { home, archiveRoot, moves, kept, kb: kb ? { verdict: kb.verdict, action: kb.action, findings: kb.findings, missingSections: kb.missingSections } : null, tcc: tccCommands() };
}

export function formatPlan(plan, { applied = false } = {}) {
  const L = [];
  L.push(applied ? `CLEAN BOOT APPLIED — archive: ${plan.archiveRoot}` : `CLEAN BOOT PLAN (nothing changed) — archive would be: ${plan.archiveRoot}`);
  L.push('', 'MOVE (never delete):');
  if (!plan.moves.length) L.push('  (nothing to move — already clean)');
  for (const m of plan.moves) L.push(`  ${m.from}\n      → ${m.to}\n      ${m.why}`);
  L.push('', 'KEEP:');
  for (const k of plan.kept) L.push(`  ${k.path} — ${k.why}`);
  if (plan.kb) {
    L.push('', `Knowledge base verify: ${plan.kb.verdict} (action ${plan.kb.action})`);
    for (const f of plan.kb.findings ?? []) L.push(`  ✗ ${f.kind} ${f.file} — ${f.detail}`);
    if (plan.kb.verdict === 'UNKNOWN') L.push('  WARNING: no pinned checksums yet — kept by default; integrity unproven.');
  }
  L.push('', 'PERMISSIONS — for YOU to run in Terminal (this tool never runs tccutil):');
  for (const c of plan.tcc) L.push(`  ${c}`);
  L.push('  (If you already reset these today for the first signed install, you do not need to run them again.)');
  L.push('  The app is signed with the existing "Solomon Local" identity, so the fresh grants persist across rebuilds.');
  L.push('', 'AFTER: launch Solomon → the first-run installer offers each node (Install / Skip). Keys: re-add via the API-key handoff.');
  if (!applied) L.push('', 'To apply: npm run solomon:clean-boot -- --apply --confirm   (quit Solomon first)');
  return L.join('\n');
}

function solomonRunning() {
  const r = spawnSync('pgrep', ['-f', 'Solomon.app/Contents/MacOS/Solomon'], { encoding: 'utf8' });
  return r.status === 0 && Boolean(String(r.stdout).trim());
}

/** Execute the plan: rename each item into the archive. Refuses cross-volume moves (would need copy+delete). */
export function applyCleanBootPlan(plan) {
  const results = [];
  mkdirSync(plan.archiveRoot, { recursive: true });
  for (const m of plan.moves) {
    try {
      mkdirSync(dirname(m.to), { recursive: true });
      renameSync(m.from, m.to);
      results.push({ ...m, moved: true });
    } catch (e) {
      results.push({ ...m, moved: false, error: e?.code === 'EXDEV' ? 'EXDEV: different volume — refused (would need copy+delete); move it by hand' : String(e?.message ?? e) });
    }
  }
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const restore = ['#!/bin/sh', '# Restore what solomon:clean-boot moved (quit Solomon first).', 'set -e',
    ...results.filter((r) => r.moved).map((r) => `mkdir -p ${q(dirname(r.from))} && mv ${q(r.to)} ${q(r.from)}`), ''].join('\n');
  writeFileSync(join(plan.archiveRoot, 'RESTORE.sh'), restore, { mode: 0o755 });
  writeFileSync(join(plan.archiveRoot, 'MANIFEST.json'), `${JSON.stringify({ at: new Date().toISOString(), results, kept: plan.kept, kb: plan.kb, tcc: plan.tcc }, null, 2)}\n`);
  return results;
}

export async function main(argv = process.argv.slice(2)) {
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  const home = resolve(val('--home') ?? homedir());
  const apply = argv.includes('--apply');
  const plan = await buildCleanBootPlan({
    home, date: val('--date') ?? undefined, kbDeep: argv.includes('--kb-deep'),
    keepKb: argv.includes('--keep-kb') ? true : argv.includes('--archive-kb') ? false : null,
  });
  if (!apply) {
    console.log(argv.includes('--json') ? JSON.stringify(plan, null, 2) : formatPlan(plan));
    return 0;
  }
  if (!argv.includes('--confirm')) {
    console.error('REFUSED: --apply moves your Solomon data into the archive. Re-run with --apply --confirm (see --plan first).');
    return 1;
  }
  const realHome = resolve(homedir()) === home;
  if (solomonRunning() && (realHome || process.env.SOLOMON_CLEAN_BOOT_ASSUME_STOPPED !== '1')) {
    console.error('REFUSED: Solomon is running. Quit it first (its files are open).');
    return 1;
  }
  const results = applyCleanBootPlan(plan);
  console.log(formatPlan(plan, { applied: true }));
  const failed = results.filter((r) => !r.moved);
  for (const f of failed) console.error(`  NOT MOVED ${f.from}: ${f.error}`);
  console.log(`\nMoved ${results.length - failed.length}/${results.length}. Restore script: ${join(plan.archiveRoot, 'RESTORE.sh')}`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(e?.stack ?? e); process.exit(1); });
}
