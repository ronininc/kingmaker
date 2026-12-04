// lib/ui-store-migration.mjs — UI-STORE MIGRATION (Kingmaker 4.5.2, Step 1 item 4).
//
// The defect (4.5.1 fresh install, owner's Mac): the new build came up on NEW EMPTY UI
// stores — chats.json ended up holding only the first new chat — while the rest of the
// data folder was untouched (logs/bar.log history, tasks/, methods/, second-brain/,
// connectors.json all intact). The installer never touches chats.json
// (installer/engine.sh preserves $DATA; it only moves install.json / wake-word.txt /
// the knowledge sources). The store is owned by the Mac app's bar
// (app/Kingmaker.swift, KingmakerBar):
//
//   loadChats()  (try? JSONDecoder().decode([BarChat].self, from: Data(contentsOf: chatsURL))) ?? []
//   saveChats()  JSONEncoder().encode(chats) written .atomic over chats.json, 0600
//
// loadChats cannot tell "no file yet" (a true first install) from "a file is there but
// did not decode" (an upgrade whose history is in that file). BarChat's strict Codable
// shape (id/title/at/lines all required, lines exactly [[String]]) means ONE odd legacy
// entry — a missing title, a non-string line element, an envelope-shaped file, a torn
// write from an older build — fails the WHOLE array decode. The bar then starts from
// [], and the first remember() of the first new chat calls saveChats(), atomically
// overwriting the pre-upgrade chats.json with just that chat. History is destroyed at
// first write, silently, with no backup and no log line.
//
// This module runs at engine start (lib/cli.mjs, right after the state dir is made —
// the engine always starts before the bar can save) and makes that loss impossible:
//
//   1. Every candidate store is read and classified: healthy (strict shape), salvageable
//      (tolerant per-entry recovery), or absent.
//   2. Candidates are merged by chat id (newest `at` wins per id), newest first — so a
//      store found at a legacy/probe location is carried forward, never shadowed.
//   3. If the canonical chats.json is not already exactly the merged healthy result, the
//      ORIGINAL bytes are first preserved as chats.json.pre-migration-<stamp>.bak (0600)
//      and only then is the merged store written (temp + rename, 0600). An undecodable
//      file is evidence: it is never overwritten without a backup.
//   4. The workflow spaces (the bar's projects: UserDefaults km.projects on the Swift
//      side, each chat's `project` field in the store) are harvested from the merged
//      chats and reported, so the Swift half can restore the defaults list as the union
//      (see app/UIStoreMigration.swift — the same contract, implemented for the bar's
//      own load path, which also salvages and backs up before any save).
//   5. A receipt is written to <state>/ui-store-migration.json (0600) and returned.
//      A truly empty first install (no store anywhere) writes NOTHING: no empty
//      chats.json is fabricated; the bar creates the store on its first real chat,
//      exactly as before.
//
// The pure functions (strictCheck / salvageChats / mergeChats / harvestProjects) are
// the contract; UIStoreMigration.swift implements the same rules for the bar.
// Tests: test/ui-store-migration.test.mjs (fixtures shaped like the real pre-upgrade
// stores: a bare [BarChat] array with pinned/project chats, and a legacy-poisoned one).

import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

export const CHATS_FILE = 'chats.json';
export const MIGRATION_RECEIPT = 'ui-store-migration.json';

/** One chat, strictly as the bar's BarChat Codable writes it. Pure. */
export function isStrictChat(c) {
  return Boolean(c) && typeof c === 'object' && !Array.isArray(c)
    && typeof c.id === 'string' && c.id.length > 0
    && typeof c.title === 'string'
    && typeof c.at === 'number' && Number.isFinite(c.at)
    && Array.isArray(c.lines)
    && c.lines.every((l) => Array.isArray(l) && l.every((x) => typeof x === 'string'))
    && (c.pinned === undefined || c.pinned === null || typeof c.pinned === 'boolean')
    && (c.project === undefined || c.project === null || typeof c.project === 'string');
}

/** The parsed store, when it is exactly what the current bar would decode. Pure.
 *  → { ok: true, chats } | { ok: false, reason } */
export function strictCheck(value) {
  if (!Array.isArray(value)) return { ok: false, reason: 'NOT_AN_ARRAY' };
  for (const [i, c] of value.entries()) if (!isStrictChat(c)) return { ok: false, reason: `ENTRY_${i}_NOT_STRICT` };
  return { ok: true, chats: value };
}

const asText = (v) => (typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : null);

/** Tolerant per-entry recovery of one raw entry → a strict BarChat, or null when the
 *  entry carries nothing worth keeping (no usable id and no lines). Pure. */
export function salvageEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const lines = [];
  if (Array.isArray(raw.lines)) {
    for (const l of raw.lines) {
      if (Array.isArray(l)) { const pair = l.map(asText).filter((x) => x !== null); if (pair.length) lines.push(pair.slice(0, 2).length === 2 ? pair.slice(0, 2) : [pair[0], '']); }
      else if (typeof l === 'string' && l) lines.push(['Kingmaker', l]);
    }
  }
  const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
  if (!id && lines.length === 0) return null;
  let at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : null;
  if (at === null && typeof raw.at === 'string') { const p = Date.parse(raw.at); if (Number.isFinite(p)) at = p / 1000; }
  const title = typeof raw.title === 'string' && raw.title ? raw.title
    : (lines.find((l) => l[0] && l[0] !== 'Kingmaker')?.[1] ?? lines[0]?.[1] ?? 'Chat');
  return {
    id: id ?? `salvaged-${Math.round((at ?? 0) * 1000)}-${lines.length}`,
    title: String(title).slice(0, 200),
    at: at ?? 0,
    lines: lines.slice(-400),
    ...(raw.pinned === true ? { pinned: true } : {}),
    ...(typeof raw.project === 'string' && raw.project ? { project: raw.project } : {}),
  };
}

/** Recover every recoverable chat from raw file TEXT (never throws). Handles the bare
 *  array the bar writes and an envelope { chats: [...] } / { version, chats } shape.
 *  → { chats, recovered: n, dropped: n, parseError: bool } Pure. */
export function salvageChats(text) {
  let value;
  try { value = JSON.parse(String(text ?? '')); } catch { return { chats: [], recovered: 0, dropped: 0, parseError: true }; }
  const arr = Array.isArray(value) ? value : (value && Array.isArray(value.chats) ? value.chats : null);
  if (!arr) return { chats: [], recovered: 0, dropped: 0, parseError: false };
  const chats = []; let dropped = 0;
  for (const raw of arr) { const c = salvageEntry(raw); if (c) chats.push(c); else dropped++; }
  return { chats, recovered: chats.length, dropped, parseError: false };
}

/** Merge stores by id: the entry with the newest `at` wins; result newest first.
 *  Pure; inputs are strict-shaped chats. */
export function mergeChats(...stores) {
  const byId = new Map();
  for (const store of stores) for (const c of store ?? []) {
    const cur = byId.get(c.id);
    if (!cur || (c.at ?? 0) >= (cur.at ?? 0)) byId.set(c.id, c);
  }
  return [...byId.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** The workflow spaces: the existing list first (its order is the owner's), then every
 *  project named by a chat, in first-seen order. Pure. */
export function harvestProjects(chats, existing = []) {
  const out = [];
  const seen = new Set();
  for (const p of [...(existing ?? []), ...(chats ?? []).map((c) => c.project)]) {
    if (typeof p === 'string' && p && !seen.has(p)) { seen.add(p); out.push(p); }
  }
  return out;
}

const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
function writeAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* best effort */ }
  renameSync(tmp, path);
}

/**
 * Run the migration over a state dir. `probeDirs` are other folders a store may live in
 * (an older state location, the profile-redirected state dir): a store found ONLY there
 * is carried forward into the canonical file. `existingProjects` is the caller's current
 * workflow-space list (the engine passes [] — the list itself lives in the bar's
 * defaults; the harvested union is reported for the Swift half to restore).
 * Returns the receipt object; also writes it to <stateDir>/ui-store-migration.json
 * unless `writeReceipt: false`. Never throws on bad store bytes.
 */
export function migrateUIStores({ stateDir, probeDirs = [], existingProjects = [], now = () => new Date(), writeReceipt = true } = {}) {
  if (!stateDir) throw new Error('STATE_DIR_REQUIRED');
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const canonical = join(stateDir, CHATS_FILE);
  const candidates = [];
  const consider = (path, where) => {
    const text = readText(path);
    if (text === null) return;
    let strict = null;
    try { strict = strictCheck(JSON.parse(text)); } catch { strict = { ok: false, reason: 'PARSE_ERROR' }; }
    const salv = salvageChats(text);
    candidates.push({ path, where, strict: Boolean(strict.ok), reason: strict.ok ? null : strict.reason, chats: strict.ok ? strict.chats : salv.chats, dropped: salv.dropped });
  };
  consider(canonical, 'canonical');
  for (const d of probeDirs) if (d && d !== stateDir) consider(join(d, CHATS_FILE), `probe:${d}`);

  const report = {
    at: now().toISOString(), canonical,
    outcome: null, candidates: candidates.map(({ path, where, strict, reason, chats, dropped }) => ({ path, where, strict, reason, chats: chats.length, dropped })),
    projects: [], backup: null, written: false,
  };

  if (candidates.length === 0) {
    report.outcome = 'fresh-install';           // nothing anywhere: initialize cleanly = write nothing
    report.projects = harvestProjects([], existingProjects);
  } else {
    const merged = mergeChats(...candidates.map((c) => c.chats));
    report.projects = harvestProjects(merged, existingProjects);
    const canonicalNow = candidates.find((c) => c.where === 'canonical');
    const alreadyGood = canonicalNow?.strict && JSON.stringify(canonicalNow.chats) === JSON.stringify(merged);
    if (alreadyGood) {
      report.outcome = 'healthy';               // upgrade with an intact store: carry forward = leave it byte-identical
    } else {
      if (existsSync(canonical)) {               // preserve the original bytes BEFORE any overwrite
        report.backup = join(stateDir, `${CHATS_FILE}.pre-migration-${stamp}.bak`);
        copyFileSync(canonical, report.backup);
        try { chmodSync(report.backup, 0o600); } catch { /* best effort */ }
      }
      writeAtomic(canonical, `${JSON.stringify(merged, null, 2)}\n`);
      report.written = true;
      report.outcome = !canonicalNow ? 'carried-forward' : (canonicalNow.strict ? 'merged' : 'salvaged');
    }
    report.chats = merged.length;
  }
  if (writeReceipt) { try { writeAtomic(join(stateDir, MIGRATION_RECEIPT), `${JSON.stringify(report, null, 2)}\n`); } catch { /* the receipt must never block a start */ } }
  return report;
}
