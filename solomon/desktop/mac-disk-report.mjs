// MAC DISK REPORT — what is using the disk on the 8 GB Mac, biggest first, and the exact commands the operator
// may choose to run. READ-ONLY by construction: it only lists directories and stats files (lstat — a symlink is
// never followed, another volume is never entered, no file is ever opened), it spawns no process, and it
// deletes, moves or quits nothing. Every cleanup is the operator's own command; this only shows it.
//
// Why it exists: on an 8 GB Mac swap lives on the same volume, and swap needs 20–30 GB of breathing room to work
// (server/src/runtime/disk-floor-guard.ts defers batch work under the 20 GB floor; desktop/knowledge-provision.mjs
// keeps a swap reserve on top of the library's working set). Docker's disk image and caches are the usual hogs.
//
// WhatsApp data is PROTECTED: the owner's recovery flow reads it. It is sized (directory listing + lstat, the
// minimum needed to add it up) and labelled, and the only thing offered for it is a Spotlight exclusion, which
// changes indexing, never the files.
//
// Sizes are ALLOCATED bytes (st_blocks × 512): Docker.raw is a sparse file whose apparent size can be several
// times what it really takes. The walk is bounded (entry cap + a deadline); a cut-short total reads "at least".
//
//   node desktop/mac-disk-report.mjs            the report as text
//   node desktop/mac-disk-report.mjs --json     the same report as JSON
//
// Cross-platform: the macOS locations simply do not exist elsewhere and are skipped; nothing here crashes on
// Linux or Windows.

import { lstatSync, readdirSync, statfsSync } from 'node:fs';
import { homedir, totalmem, platform as osPlatform } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diskPreflight, knowledgeRoots, knowledgeStatus } from './knowledge-provision.mjs';

const GIB = 1024 ** 3;
/** The swap breathing room an 8 GB Mac needs, low and high end (the runtime floor is the low end). */
export const BREATHING_ROOM_GB = Object.freeze({ min: 20, max: 30 });
export const PROTECTED_NOTE = 'PROTECTED — read by your recovery flow; not a cleanup candidate';
export const READ_ONLY_NOTE = 'Read-only: nothing was deleted, moved or quit. Every command below is yours to run or not.';
/** Default bounds: the whole report stops counting after this long; one location after this many entries. */
export const DEFAULT_TIME_BUDGET_MS = 60_000;
export const DEFAULT_MAX_ENTRIES = 600_000;

const DEFAULT_FS = { lstat: (p) => lstatSync(p), readdir: (p) => readdirSync(p) };

/**
 * Add up one location without reading any file: readdir + lstat only. Never follows a symlink, never leaves the
 * starting volume, counts a hard-linked file once. Bounded by `maxEntries` and `deadlineAt`; `complete` is
 * false when either cut it short. A location macOS will not let us list reports `error` (e.g. EPERM).
 */
export function sizeTree(root, { fs = DEFAULT_FS, platform = osPlatform(), deadlineAt = Number.POSITIVE_INFINITY, maxEntries = DEFAULT_MAX_ENTRIES, now = Date.now } = {}) {
  const allocated = (st) => (platform !== 'win32' && typeof st.blocks === 'number' && st.blocks >= 0 ? st.blocks * 512 : Number(st.size) || 0);
  let rootStat;
  try { rootStat = fs.lstat(root); } catch (e) {
    const missing = e?.code === 'ENOENT' || e?.code === 'ENOTDIR';
    return { path: root, exists: !missing, bytes: 0, apparentBytes: 0, files: 0, complete: missing, error: missing ? null : String(e?.code || 'UNREADABLE'), skipped: 0 };
  }
  const result = { path: root, exists: true, bytes: allocated(rootStat), apparentBytes: Number(rootStat.size) || 0, files: 0, complete: true, error: null, skipped: 0 };
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    result.files = rootStat.isSymbolicLink() ? 0 : 1;
    return result;
  }
  result.apparentBytes = 0;
  const seen = new Set();
  const stack = [root];
  let entries = 0;
  while (stack.length) {
    if (entries >= maxEntries || now() > deadlineAt) { result.complete = false; break; }
    const dir = stack.pop();
    let names;
    try { names = fs.readdir(dir); } catch (e) {
      if (dir === root) { result.error = String(e?.code || 'UNREADABLE'); result.complete = false; return result; }
      result.skipped += 1;
      continue;
    }
    for (const name of names) {
      entries += 1;
      const p = join(dir, name);
      let st;
      try { st = fs.lstat(p); } catch { result.skipped += 1; continue; }
      if (st.isSymbolicLink()) { result.bytes += allocated(st); continue; } // the link itself, never its target
      if (st.dev !== rootStat.dev) continue; // another volume mounted inside: not this location's space
      if (st.isDirectory()) { result.bytes += allocated(st); stack.push(p); continue; }
      if (st.nlink > 1) {
        const key = `${st.dev}:${st.ino}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      result.bytes += allocated(st);
      result.apparentBytes += Number(st.size) || 0;
      result.files += 1;
    }
  }
  return result;
}

/** Docker Desktop's disk image(s): ~/Library/Containers/com.docker.docker/Data/vms/<n>/data/Docker.raw. */
export function dockerRawPaths(home, fs = DEFAULT_FS) {
  const vms = join(home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms');
  let names = [];
  try { names = fs.readdir(vms); } catch { return [join(vms, '0', 'data', 'Docker.raw')]; }
  const found = names.map((n) => join(vms, String(n), 'data', 'Docker.raw'));
  return found.length ? found : [join(vms, '0', 'data', 'Docker.raw')];
}

const cmd = (command, effect, extra = {}) => ({ command, effect, destructive: false, ...extra });
const destructive = (command, effect) => cmd(command, effect, { destructive: true });

/**
 * Every location the report measures, in no particular order (the report sorts by size). Each carries the
 * exact commands the operator may choose to run — none is ever run here. `protected` items carry none.
 */
export function diskReportTargets({ home, env = process.env, fs = DEFAULT_FS } = {}) {
  const lib = join(home, 'Library');
  const caches = join(lib, 'Caches');
  const kEnv = { ...env, HOME: home };
  const k = knowledgeRoots(kEnv);
  const dockerData = join(lib, 'Containers', 'com.docker.docker');
  return [
    {
      id: 'docker', label: 'Docker Desktop disk image', kind: 'docker',
      paths: dockerRawPaths(home, fs), spotlightPath: dockerData,
      note: 'Docker.raw is a sparse file: this is the space it really takes (allocated), not the bigger size Finder may show.',
      commands: [
        cmd('docker system df', 'read-only: shows how much the images, containers, volumes and build cache use'),
        destructive('docker system prune', 'removes stopped containers, unused networks, dangling images and build cache (it asks first); the freed space goes back to macOS as Docker releases it, which can take a few minutes'),
        cmd('Docker Desktop ▸ Settings ▸ Resources ▸ Advanced ▸ Virtual disk limit', 'caps how big the image can grow — lowering it recreates the image, so every image, container and volume in it is lost: export what you need first', { destructive: true, manual: true }),
        cmd(`osascript -e 'quit app "Docker"'`, 'quits Docker Desktop while you are not using it (same as its menu ▸ Quit): frees the VM\'s memory; the disk image stays'),
      ],
    },
    {
      id: 'whatsapp', label: 'WhatsApp data', kind: 'protected', protected: true,
      paths: [
        join(lib, 'Group Containers', 'group.net.whatsapp.WhatsApp.shared'),
        join(lib, 'Containers', 'net.whatsapp.WhatsApp'),
        join(lib, 'Application Support', 'WhatsApp'),
      ],
      spotlightPath: join(lib, 'Group Containers', 'group.net.whatsapp.WhatsApp.shared'),
      note: PROTECTED_NOTE,
      commands: [], // size only: never a cleanup candidate. The Spotlight exclusion (below) is the one option.
    },
    {
      id: 'library-caches', label: 'App caches (~/Library/Caches)', kind: 'cache', paths: [caches], spotlightPath: caches, topChildren: 5,
      note: 'Apps rebuild their caches. Clear one app\'s folder only while that app is quit.',
      commands: [
        cmd('du -sh ~/Library/Caches/* | sort -h | tail -15', 'read-only: the biggest cache folders'),
        cmd('open ~/Library/Caches', 'opens the folder in Finder so you can choose'),
      ],
    },
    {
      id: 'xcode-derived-data', label: 'Xcode DerivedData', kind: 'cache', paths: [join(lib, 'Developer', 'Xcode', 'DerivedData')],
      spotlightPath: join(lib, 'Developer', 'Xcode', 'DerivedData'),
      note: 'Build products Xcode recreates on the next build.',
      commands: [destructive('rm -rf ~/Library/Developer/Xcode/DerivedData/*', 'deletes the build products (quit Xcode first); Xcode rebuilds them')],
    },
    {
      id: 'npm-cache', label: 'npm cache', kind: 'cache', paths: [join(home, '.npm', '_cacache')],
      note: 'Downloaded packages npm can fetch again.',
      commands: [destructive('npm cache clean --force', 'empties the npm cache; npm re-downloads packages when needed')],
    },
    {
      id: 'pnpm-store', label: 'pnpm store', kind: 'cache',
      paths: [join(lib, 'pnpm', 'store'), join(home, '.local', 'share', 'pnpm', 'store'), join(home, '.pnpm-store')],
      note: 'Packages shared by your pnpm projects.',
      commands: [destructive('pnpm store prune', 'removes packages no project references any more')],
    },
    {
      id: 'yarn-cache', label: 'Yarn cache', kind: 'cache',
      paths: [join(caches, 'Yarn'), join(home, '.yarn', 'berry', 'cache'), join(home, '.cache', 'yarn')],
      note: 'Downloaded packages Yarn can fetch again.',
      commands: [destructive('yarn cache clean', 'empties the Yarn cache')],
    },
    {
      id: 'homebrew-cache', label: 'Homebrew cache', kind: 'cache', paths: [env.HOMEBREW_CACHE || join(caches, 'Homebrew')],
      note: 'Old downloads and bottles Homebrew keeps after installing.',
      commands: [destructive('brew cleanup --prune=all', 'removes cached downloads and old versions Homebrew no longer needs')],
    },
    {
      id: 'pip-cache', label: 'pip cache', kind: 'cache', paths: [join(caches, 'pip'), join(home, '.cache', 'pip')],
      note: 'Downloaded Python wheels pip can fetch again.',
      commands: [destructive('python3 -m pip cache purge', 'empties the pip cache')],
    },
    {
      id: 'ollama-models', label: 'Ollama models', kind: 'needed', needed: true,
      paths: [env.OLLAMA_MODELS || join(home, '.ollama', 'models')], spotlightPath: env.OLLAMA_MODELS || join(home, '.ollama'),
      note: 'Solomon\'s local models live here — they are needed. Keep them.',
      commands: [cmd('ollama list', 'read-only: each model and its size')],
    },
    {
      id: 'solomon-knowledge-sources', label: 'Solomon knowledge downloads (sources)', kind: 'needed-until-index', needed: true,
      paths: [k.sources], spotlightPath: k.sources,
      note: 'Raw library downloads: needed only until the knowledge index is built. Nothing is offered to remove them — a later top-up reuses them.',
      commands: [],
    },
    {
      id: 'solomon-knowledge-extracted', label: 'Solomon knowledge extracted text', kind: 'needed-until-index', needed: true,
      paths: [k.extracted], spotlightPath: k.extracted,
      note: 'Plain text pulled from the downloads: needed only until the knowledge index is built. Nothing is offered to remove it.',
      commands: [],
    },
  ];
}

export const SPOTLIGHT_HOW_TO = Object.freeze([
  'macOS 15 and later: System Settings ▸ Spotlight ▸ Search Privacy… → + → choose the folder.',
  'macOS 13–14: System Settings ▸ Siri & Spotlight ▸ Spotlight Privacy… → + → choose the folder.',
  'In the folder picker press ⇧⌘G and paste the path; ⇧⌘. shows hidden folders such as ~/Library.',
]);
export const SPOTLIGHT_NOTES = Object.freeze([
  'The Privacy list is how a folder is excluded on current macOS. mdutil works per VOLUME, not per folder: `mdutil -s /` (read-only) shows whether indexing is on; `sudo mdutil -i off <volume>` would turn it off for a whole volume.',
  'Excluding a folder only stops Spotlight indexing it; the files stay exactly where they are and every app still reads them.',
  'For WhatsApp: skip the exclusion if anything you rely on finds those files through Spotlight search.',
]);

/** Free space on the volume home lives on (APFS volumes in one container share it). */
export function readVolume({ home, statfs = statfsSync } = {}) {
  for (const p of ['/System/Volumes/Data', home, '/']) {
    if (!p) continue;
    try {
      const s = statfs(p);
      const bsize = Number(s.bsize);
      return { path: p, freeBytes: Number(s.bavail) * bsize, totalBytes: s.blocks != null ? Number(s.blocks) * bsize : null };
    } catch { /* next */ }
  }
  return { path: null, freeBytes: null, totalBytes: null };
}

/** Where free space stands against the 20–30 GB swap breathing room. */
export function breathingRoom(freeBytes) {
  if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes)) return { status: 'unknown', minGB: BREATHING_ROOM_GB.min, maxGB: BREATHING_ROOM_GB.max, shortToMinGB: null, shortToMaxGB: null };
  const free = freeBytes / GIB;
  const status = free < BREATHING_ROOM_GB.min ? 'below' : free < BREATHING_ROOM_GB.max ? 'tight' : 'ok';
  return {
    status, minGB: BREATHING_ROOM_GB.min, maxGB: BREATHING_ROOM_GB.max,
    shortToMinGB: Math.max(0, Math.ceil(BREATHING_ROOM_GB.min - free)),
    shortToMaxGB: Math.max(0, Math.ceil(BREATHING_ROOM_GB.max - free)),
  };
}

const isInside = (child, parent) => child !== parent && child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * Build the report. Everything is injectable (home, env, fs, statfs, clock, RAM) so it is provable on a fixture
 * tree; by default it reads this machine. Never throws for a missing or unreadable location.
 */
export function diskReport(opts = {}) {
  const home = opts.home ?? process.env.HOME ?? homedir();
  const env = opts.env ?? process.env;
  const fs = opts.fs ?? DEFAULT_FS;
  const platform = opts.platform ?? osPlatform();
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + (opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const totalMemBytes = opts.totalMemBytes ?? totalmem();
  const size = (p) => sizeTree(p, { fs, platform, deadlineAt, maxEntries, now });

  const items = [];
  for (const target of diskReportTargets({ home, env, fs })) {
    const measured = target.paths.map(size).filter((m) => m.exists);
    if (!measured.length) continue;
    const bytes = measured.reduce((n, m) => n + m.bytes, 0);
    const item = {
      id: target.id, label: target.label, kind: target.kind,
      protected: target.protected === true, needed: target.needed === true,
      bytes, gb: Math.round((bytes / GIB) * 10) / 10,
      apparentBytes: measured.reduce((n, m) => n + m.apparentBytes, 0),
      complete: measured.every((m) => m.complete),
      paths: measured.map((m) => ({ path: m.path, bytes: m.bytes, complete: m.complete, error: m.error })),
      note: target.note,
      commands: target.protected ? [] : target.commands,
      spotlightPath: target.spotlightPath ?? null,
      insideOf: null,
      children: [],
    };
    if (target.topChildren && measured[0]?.error == null) {
      let names = [];
      try { names = fs.readdir(measured[0].path); } catch { /* listed above */ }
      item.children = names.map((n) => size(join(measured[0].path, String(n))))
        .sort((a, b) => b.bytes - a.bytes).slice(0, target.topChildren)
        .map((m) => ({ path: m.path, bytes: m.bytes, complete: m.complete }));
    }
    items.push(item);
  }
  // A location inside another one (Yarn/Homebrew/pip caches inside ~/Library/Caches) is listed on its own but
  // counted once in the totals.
  for (const item of items) {
    const parent = items.find((other) => other !== item && item.paths.every((p) => other.paths.some((op) => isInside(p.path, op.path))));
    if (parent) item.insideOf = parent.id;
  }
  items.sort((a, b) => b.bytes - a.bytes);

  const volume = readVolume({ home, statfs: opts.statfs });
  let knowledge = null;
  try {
    const kEnv = { ...env, HOME: home };
    const preflight = diskPreflight(kEnv, { totalMemBytes, ...(volume.freeBytes != null ? { freeBytes: volume.freeBytes } : {}) });
    knowledge = { state: knowledgeStatus(kEnv).state, ...preflight };
  } catch (e) { knowledge = { error: String(e?.message ?? e).slice(0, 160) }; }

  const topLevel = items.filter((i) => !i.insideOf);
  const spotlightFolders = items.filter((i) => i.spotlightPath).map((i) => ({ id: i.id, label: i.label, path: i.spotlightPath, protected: i.protected }));
  return {
    generatedAt: new Date(startedAt).toISOString(),
    platform, home,
    readOnly: true, note: READ_ONLY_NOTE,
    volume: { ...volume, freeGB: volume.freeBytes == null ? null : Math.floor(volume.freeBytes / GIB), totalGB: volume.totalBytes == null ? null : Math.round(volume.totalBytes / GIB) },
    breathingRoom: breathingRoom(volume.freeBytes),
    ramGB: Math.round(totalMemBytes / GIB),
    knowledge,
    items,
    totals: {
      measuredBytes: topLevel.reduce((n, i) => n + i.bytes, 0),
      protectedBytes: topLevel.filter((i) => i.protected).reduce((n, i) => n + i.bytes, 0),
      neededBytes: topLevel.filter((i) => i.needed).reduce((n, i) => n + i.bytes, 0),
      // What the operator could choose to clear: not protected, not needed. Their call, never Solomon's.
      yourCallBytes: topLevel.filter((i) => !i.protected && !i.needed).reduce((n, i) => n + i.bytes, 0),
    },
    spotlight: { folders: spotlightFolders, howTo: [...SPOTLIGHT_HOW_TO], notes: [...SPOTLIGHT_NOTES] },
    complete: items.every((i) => i.complete),
    elapsedMs: now() - startedAt,
  };
}

// ── text ─────────────────────────────────────────────────────────────────────────────────────────────
const fmtGB = (bytes) => (bytes >= GIB / 10 ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

export function formatDiskReport(r) {
  const tilde = (p) => (p && r.home && (p === r.home || p.startsWith(r.home + sep)) ? `~${p.slice(r.home.length)}` : p);
  const out = [];
  out.push('Solomon disk report');
  out.push(r.note);
  out.push('');
  if (r.volume.freeBytes == null) out.push('Free space: unknown (the system volume could not be read).');
  else {
    const br = r.breathingRoom;
    const room = br.status === 'below' ? `${br.shortToMinGB} GB short of the ${br.minGB} GB floor swap needs`
      : br.status === 'tight' ? `inside the ${br.minGB}–${br.maxGB} GB breathing room; ${br.shortToMaxGB} GB more gives swap its full room`
        : `above the ${br.minGB}–${br.maxGB} GB breathing room swap needs`;
    out.push(`Free: ${r.volume.freeGB} GB${r.volume.totalGB ? ` of ${r.volume.totalGB} GB` : ''} (${r.ramGB} GB RAM) — ${room}.`);
  }
  if (r.knowledge?.verdict) {
    // The verdict's own pointer is this report; here it points at the list below instead.
    const verdict = r.knowledge.toClear ? r.knowledge.verdict.replace(r.knowledge.toClear, `Free about ${r.knowledge.shortfallGB} GB first — the list below shows where.`) : r.knowledge.verdict;
    out.push(`Knowledge library: ${verdict}`);
  }
  out.push('');
  out.push('Biggest first:');
  for (const item of r.items) {
    const atLeast = item.complete ? '' : 'at least ';
    const inside = item.insideOf ? ` (inside ${r.items.find((i) => i.id === item.insideOf)?.label ?? item.insideOf})` : '';
    const sparse = item.id === 'docker' && item.apparentBytes > item.bytes * 1.2 ? ` — Finder shows ${fmtGB(item.apparentBytes)}` : '';
    out.push(`  ${(atLeast + fmtGB(item.bytes)).padStart(16)}  ${item.label}${item.protected ? ` — ${PROTECTED_NOTE}` : ''}${inside}${sparse}`);
    for (const p of item.paths) out.push(`${' '.repeat(20)}${tilde(p.path)}  ${p.error ? `(macOS did not allow listing it: ${p.error} — size unknown)` : fmtGB(p.bytes)}`);
    for (const c of item.children ?? []) out.push(`${' '.repeat(22)}· ${tilde(c.path)}  ${fmtGB(c.bytes)}`);
    if (!item.protected && item.note) out.push(`${' '.repeat(20)}${item.note}`);
    if (item.protected) out.push(`${' '.repeat(20)}Nothing to run here. Optional: exclude it from Spotlight indexing (below) — the files are not touched.`);
    if (item.commands.length) {
      out.push(`${' '.repeat(20)}Your options (you run them; Solomon never does):`);
      for (const c of item.commands) out.push(`${' '.repeat(22)}${c.command}\n${' '.repeat(26)}${c.destructive ? 'removes data — ' : ''}${c.effect}`);
    }
  }
  const t = r.totals;
  out.push('');
  out.push(`Measured ${fmtGB(t.measuredBytes)}: protected ${fmtGB(t.protectedBytes)}, needed by Solomon ${fmtGB(t.neededBytes)}, your call ${fmtGB(t.yourCallBytes)}.`);
  if (r.spotlight.folders.length) {
    out.push('');
    out.push('Spotlight — folders worth excluding from search indexing:');
    for (const f of r.spotlight.folders) out.push(`  ${tilde(f.path)}${f.protected ? '  (WhatsApp — exclusion only; files untouched)' : ''}`);
    for (const line of r.spotlight.howTo) out.push(`  ${line}`);
    for (const line of r.spotlight.notes) out.push(`  ${line}`);
  }
  if (!r.complete) out.push('\nSome totals were cut short by the time/entry bound and read "at least".');
  return out.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const report = diskReport();
  console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatDiskReport(report));
}
