// File cleanup by voice — the To Delete folder on the Desktop (the reversible safety step) and its manifest.
//
// stage    Moves the confirmed items into ~/Desktop/Sol Ghost — To Delete/ with rename(2) (same disk only: never a
//          copy-then-remove). Every item is re-checked first (still the same file: device + inode + size + mtime;
//          still allowed; the folder it is in and, for a folder or app, the item itself writable). One failure → nothing
//          moves (anything already moved is put back). The manifest (.sol-ghost-manifest.json, inside the folder) is
//          written BEFORE the moves (status 'moving') and updated after ('staged'), so a crash mid-way can still be
//          put back exactly.
// restore  "Put them back": every staged item returns to its original path, only if it is still the same file and
//          nothing new took that name. Byte-identical, because it is a rename of the same inode.
// trash    "Delete them": ONLY the manifest's staged items (same device + inode) go to the macOS Trash
//          (NSFileManager trashItemAtURL — recoverable; never rm). Anything else in the folder is left alone. When
//          only the manifest is left, the folder itself goes to the Trash too. Emptying the Trash is not this code's
//          job: that stays RED with its two-word challenge.
// An app in /Applications that needs admin rights to move is reported as such and nothing moves: never escalated.
import { randomBytes } from 'node:crypto';
import { access, constants as FS, lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { hashFile, inOrIsGitTree, type Candidate } from './search.js';
import { MANIFEST_NAME, protectedReason, stagingFolder, type CleanupRoots } from './safety.js';
import { splitExtension } from './versions.js';
import { formatBytes } from './plan.js';
import { getDefaultMacExec, type MacExec } from '../mac/exec.js';

export type StagedStatus = 'moving' | 'staged' | 'restored' | 'trashed';
export interface ManifestItem {
  id: string;
  originalPath: string;
  stagedName: string;
  isDir: boolean;
  size: number;
  ino: number;
  dev: number;
  mtimeMs: number;
  /** sha256 of a regular file up to 64 MB (null for folders and larger files: device + inode identify them). */
  sha256: string | null;
  label: string;
  status: StagedStatus;
  stagedAt: string;
  resolvedAt: string | null;
}
export interface ManifestBatch { batchId: string; stagedAt: string; label: string; requestedBy: string; items: ManifestItem[] }
export interface Manifest { version: 1; folder: string; batches: ManifestBatch[] }

export interface Trasher {
  available(): boolean;
  /** Move each path to the Trash. Returns per-path success. Never deletes anything permanently. */
  trash(paths: string[]): Promise<Array<{ path: string; ok: boolean }>>;
}

const SHA_MAX = 64 * 1024 * 1024;

// ── the macOS Trash (NSFileManager trashItemAtURL through JXA; paths as argv, never interpolated) ────────────
const JXA_TRASH = `function run(argv) {
  ObjC.import('Foundation');
  var fm = $.NSFileManager.defaultManager;
  var out = [];
  for (var i = 0; i < argv.length; i++) {
    var ok = fm.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(argv[i]), null, null);
    out.push({ path: argv[i], ok: !!ok });
  }
  return JSON.stringify(out);
}`;

export function macTrasher(opts: { platform?: NodeJS.Platform; exec?: MacExec } = {}): Trasher {
  const platform = opts.platform ?? process.platform;
  return {
    available: () => platform === 'darwin',
    async trash(paths: string[]) {
      if (platform !== 'darwin' || !paths.length) return paths.map((path) => ({ path, ok: false }));
      const r = await (opts.exec ?? getDefaultMacExec()).run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', JXA_TRASH, ...paths], { timeoutMs: 60_000 });
      if (r.code !== 0) return paths.map((path) => ({ path, ok: false }));
      try {
        const rows = JSON.parse(r.stdout.trim()) as Array<{ path: string; ok: boolean }>;
        return paths.map((path) => ({ path, ok: rows.some((row) => row.path === path && row.ok === true) }));
      } catch { return paths.map((path) => ({ path, ok: false })); }
    },
  };
}

// ── manifest ───────────────────────────────────────────────────────────────────────────────────────────
export function manifestPath(roots: Pick<CleanupRoots, 'home'>): string { return join(stagingFolder(roots), MANIFEST_NAME); }

export async function readManifest(roots: Pick<CleanupRoots, 'home'>): Promise<Manifest | null> {
  try {
    const m = JSON.parse(await readFile(manifestPath(roots), 'utf8')) as Manifest;
    return m && m.version === 1 && Array.isArray(m.batches) ? m : null;
  } catch { return null; }
}

async function writeManifest(roots: Pick<CleanupRoots, 'home'>, m: Manifest): Promise<void> {
  const p = manifestPath(roots);
  const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, p);
}

export function stagedItems(m: Manifest | null): ManifestItem[] {
  return (m?.batches ?? []).flatMap((b) => b.items).filter((i) => i.status === 'staged' || i.status === 'moving');
}

export async function stagedSummary(roots: Pick<CleanupRoots, 'home'>): Promise<{ count: number; bytes: number }> {
  const items = stagedItems(await readManifest(roots));
  return { count: items.length, bytes: items.reduce((n, i) => n + i.size, 0) };
}

async function ensureStagingFolder(roots: CleanupRoots): Promise<string> {
  const folder = stagingFolder(roots);
  await mkdir(dirname(folder), { recursive: true });
  try { await mkdir(folder); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  const st = await lstat(folder);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the To Delete folder is not a real folder');
  return folder;
}

async function uniqueName(folder: string, name: string, taken: Set<string>): Promise<string> {
  const { stem, ext } = splitExtension(name);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? name : `${stem} (staged ${n})${ext}`;
    if (taken.has(candidate)) continue;
    try { await lstat(join(folder, candidate)); } catch { taken.add(candidate); return candidate; }
  }
  throw new Error('no free name in the To Delete folder');
}

function errCode(e: unknown): string { return String((e as NodeJS.ErrnoException)?.code ?? ''); }

// ── stage ──────────────────────────────────────────────────────────────────────────────────────────────
export interface PlannedItem { path: string; isDir: boolean; size: number; ino: number; dev: number; mtimeMs: number; label: string }
export type StageResult =
  | { ok: true; batchId: string; items: ManifestItem[]; bytes: number; spoken: string }
  | { ok: false; reason: 'changed' | 'protected' | 'needs_admin' | 'other_disk' | 'failed'; spoken: string };

/** Is it still the same file the owner confirmed? (device + inode + size for files + mtime) */
async function sameAsPlanned(item: PlannedItem): Promise<boolean> {
  try {
    const st = await lstat(item.path);
    if (st.isSymbolicLink()) return false;
    if (Number(st.ino) !== item.ino || Number(st.dev) !== item.dev) return false;
    if (st.isDirectory() !== item.isDir) return false;
    if (!item.isDir && (st.size !== item.size || Math.abs(st.mtimeMs - item.mtimeMs) > 1)) return false;
    return true;
  } catch { return false; }
}

async function writable(path: string): Promise<boolean> { try { await access(path, FS.W_OK); return true; } catch { return false; } }

export async function stageItems(input: { roots: CleanupRoots; items: PlannedItem[]; label: string; requestedBy: string; now?: () => Date }): Promise<StageResult> {
  const { roots, items } = input;
  const now = input.now ?? (() => new Date());
  if (!items.length) return { ok: false, reason: 'failed', spoken: 'There was nothing to move.' };
  for (const it of items) {
    const why = protectedReason(it.path, roots) ?? (await inOrIsGitTree(it.path, roots) ? 'part of a code project (a git folder)' : null);
    if (why) return { ok: false, reason: 'protected', spoken: `I won't move ${it.label}: it's ${why}. Nothing was moved.` };
  }
  for (const it of items) {
    if (!(await sameAsPlanned(it))) return { ok: false, reason: 'changed', spoken: `${it.label} changed or moved since I listed it, so I didn't move anything. Ask me again and I'll take a fresh look.` };
  }
  for (const it of items) {
    // rename(2) needs write access to the folder it leaves, and (for a folder or app bundle) to the item itself.
    if (!(await writable(dirname(it.path))) || (it.isDir && !(await writable(it.path)))) {
      return { ok: false, reason: 'needs_admin', spoken: `${it.label} needs administrator rights to move, so I stopped. Nothing was moved. You can drag it to the Trash yourself in Finder.` };
    }
  }
  let folder: string;
  try { folder = await ensureStagingFolder(roots); } catch (e) {
    return { ok: false, reason: 'failed', spoken: `I couldn't make the To Delete folder on your Desktop (${(e as Error).message}), so nothing was moved.` };
  }
  const manifest: Manifest = (await readManifest(roots)) ?? { version: 1, folder, batches: [] };
  const taken = new Set<string>();
  const stagedAt = now().toISOString();
  const batch: ManifestBatch = { batchId: `b${randomBytes(6).toString('hex')}`, stagedAt, label: input.label.slice(0, 120), requestedBy: input.requestedBy, items: [] };
  for (const it of items) {
    const sha256 = !it.isDir && it.size <= SHA_MAX ? await hashFile(it.path) : null;
    batch.items.push({
      id: `i${randomBytes(6).toString('hex')}`, originalPath: it.path, stagedName: await uniqueName(folder, basename(it.path), taken), isDir: it.isDir,
      size: it.size, ino: it.ino, dev: it.dev, mtimeMs: it.mtimeMs, sha256, label: it.label.slice(0, 120), status: 'moving', stagedAt, resolvedAt: null,
    });
  }
  manifest.batches.push(batch);
  try { await writeManifest(roots, manifest); } catch (e) {
    return { ok: false, reason: 'failed', spoken: `I couldn't write the list of what I'm moving (${(e as Error).message}), so nothing was moved.` };
  }
  const moved: ManifestItem[] = [];
  let failure: { item: ManifestItem; code: string } | null = null;
  for (const mi of batch.items) {
    try { await rename(mi.originalPath, join(folder, mi.stagedName)); moved.push(mi); mi.status = 'staged'; } catch (e) { failure = { item: mi, code: errCode(e) }; break; }
  }
  if (failure) {
    // All or nothing: put back whatever already moved, then drop the batch.
    for (const mi of [...moved].reverse()) { try { await rename(join(folder, mi.stagedName), mi.originalPath); } catch { /* reported below */ } }
    const stillMoved: ManifestItem[] = [];
    for (const mi of moved) { try { await lstat(join(folder, mi.stagedName)); stillMoved.push(mi); } catch { /* back home */ } }
    if (stillMoved.length) {
      for (const mi of batch.items) mi.status = stillMoved.includes(mi) ? 'staged' : 'restored';
      await writeManifest(roots, manifest).catch(() => undefined);
    } else {
      manifest.batches = manifest.batches.filter((b) => b !== batch);
      await writeManifest(roots, manifest).catch(() => undefined);
      await finishFolderIfEmpty(roots, manifest).catch(() => undefined);
    }
    const why = failure.code === 'EACCES' || failure.code === 'EPERM' ? 'needs administrator rights to move' : failure.code === 'EXDEV' ? 'is on a different disk, and I only move things, never copy and remove them' : `couldn't be moved (${failure.code || 'error'})`;
    const tail = stillMoved.length ? ` ${stillMoved.length} item${stillMoved.length === 1 ? '' : 's'} could not be put back and ${stillMoved.length === 1 ? 'is' : 'are'} still in the To Delete folder.` : ' Nothing was moved.';
    return { ok: false, reason: failure.code === 'EACCES' || failure.code === 'EPERM' ? 'needs_admin' : failure.code === 'EXDEV' ? 'other_disk' : 'failed', spoken: `${failure.item.label} ${why}, so I stopped.${tail}` };
  }
  await writeManifest(roots, manifest);
  const bytes = batch.items.reduce((n, i) => n + i.size, 0);
  const n = batch.items.length;
  return {
    ok: true, batchId: batch.batchId, items: batch.items, bytes,
    spoken: `I moved ${n} item${n === 1 ? '' : 's'} (${formatBytes(bytes)}) to the To Delete folder on your Desktop. Say "delete them" to finish, or "put them back".`,
  };
}

// ── restore ────────────────────────────────────────────────────────────────────────────────────────────
async function stagedIdentityOk(folder: string, mi: ManifestItem): Promise<boolean> {
  try {
    const st = await lstat(join(folder, mi.stagedName));
    return !st.isSymbolicLink() && Number(st.ino) === mi.ino && Number(st.dev) === mi.dev;
  } catch { return false; }
}

async function finishFolderIfEmpty(roots: CleanupRoots, manifest: Manifest | null): Promise<boolean> {
  const folder = stagingFolder(roots);
  let entries: string[];
  try { entries = await readdir(folder); } catch { return false; }
  if (stagedItems(manifest).length) return false;
  if (entries.some((e) => e !== MANIFEST_NAME)) return false;
  try { await unlink(join(folder, MANIFEST_NAME)); } catch { /* none */ }
  try { await rmdir(folder); return true; } catch { return false; }
}

export interface RestoreResult { restored: ManifestItem[]; skipped: Array<{ item: ManifestItem; why: string }>; spoken: string }

export async function restoreStaged(input: { roots: CleanupRoots; now?: () => Date }): Promise<RestoreResult> {
  const { roots } = input;
  const now = input.now ?? (() => new Date());
  const folder = stagingFolder(roots);
  const manifest = await readManifest(roots);
  const items = stagedItems(manifest);
  if (!manifest || !items.length) return { restored: [], skipped: [], spoken: "There's nothing in the To Delete folder to put back." };
  const restored: ManifestItem[] = [];
  const skipped: Array<{ item: ManifestItem; why: string }> = [];
  for (const mi of items) {
    if (!(await stagedIdentityOk(folder, mi))) {
      // A 'moving' entry whose move never happened is simply still at home.
      if (mi.status === 'moving') { try { const st = await lstat(mi.originalPath); if (Number(st.ino) === mi.ino) { mi.status = 'restored'; mi.resolvedAt = now().toISOString(); continue; } } catch { /* fall through */ } }
      skipped.push({ item: mi, why: 'it is no longer in the To Delete folder' }); continue;
    }
    if (protectedReason(mi.originalPath, roots)) { skipped.push({ item: mi, why: 'its old place is not one I may write to' }); continue; }
    try { await lstat(mi.originalPath); skipped.push({ item: mi, why: 'something new already has its old name' }); continue; } catch { /* free: good */ }
    try {
      await mkdir(dirname(mi.originalPath), { recursive: true });
      await rename(join(folder, mi.stagedName), mi.originalPath);
      mi.status = 'restored'; mi.resolvedAt = now().toISOString(); restored.push(mi);
    } catch (e) { skipped.push({ item: mi, why: `it couldn't be moved back (${errCode(e) || 'error'})` }); }
  }
  await writeManifest(roots, manifest).catch(() => undefined);
  await finishFolderIfEmpty(roots, manifest).catch(() => undefined);
  const n = restored.length;
  let spoken = n ? `I put ${n} item${n === 1 ? '' : 's'} back where ${n === 1 ? 'it was' : 'they were'}.` : "I couldn't put anything back.";
  if (skipped.length) spoken += ` I left ${skipped.length} in the To Delete folder: ${skipped.slice(0, 2).map((s) => `${s.item.label}, because ${s.why}`).join('; ')}.`;
  return { restored, skipped, spoken };
}

// ── trash ──────────────────────────────────────────────────────────────────────────────────────────────
export interface TrashResult { trashed: ManifestItem[]; skipped: Array<{ item: ManifestItem; why: string }>; leftovers: string[]; spoken: string; ok: boolean }

export async function trashStaged(input: { roots: CleanupRoots; trasher: Trasher; now?: () => Date }): Promise<TrashResult> {
  const { roots, trasher } = input;
  const now = input.now ?? (() => new Date());
  const folder = stagingFolder(roots);
  const manifest = await readManifest(roots);
  const items = stagedItems(manifest);
  if (!manifest || !items.length) return { trashed: [], skipped: [], leftovers: [], ok: false, spoken: "There's nothing in the To Delete folder, so there's nothing to delete." };
  if (!trasher.available()) return { trashed: [], skipped: [], leftovers: [], ok: false, spoken: "I can't reach the Trash on this computer, so everything is still in the To Delete folder." };
  const ready: ManifestItem[] = [];
  const skipped: Array<{ item: ManifestItem; why: string }> = [];
  for (const mi of items) {
    if (await stagedIdentityOk(folder, mi)) ready.push(mi);
    else skipped.push({ item: mi, why: 'it is no longer the item I put in the To Delete folder' });
  }
  const results = ready.length ? await trasher.trash(ready.map((mi) => join(folder, mi.stagedName))) : [];
  const trashed: ManifestItem[] = [];
  for (const mi of ready) {
    const p = join(folder, mi.stagedName);
    const said = results.find((r) => r.path === p)?.ok === true;
    let gone = false;
    try { await lstat(p); } catch { gone = true; }
    if (said && gone) { mi.status = 'trashed'; mi.resolvedAt = now().toISOString(); trashed.push(mi); }
    else skipped.push({ item: mi, why: gone ? 'the Trash did not confirm it' : 'the Trash refused it' });
  }
  await writeManifest(roots, manifest).catch(() => undefined);
  let leftovers: string[] = [];
  try {
    const names = new Set((manifest.batches ?? []).flatMap((b) => b.items).filter((i) => i.status === 'staged' || i.status === 'moving').map((i) => i.stagedName));
    leftovers = (await readdir(folder)).filter((e) => e !== MANIFEST_NAME && !names.has(e) && !e.startsWith('.'));
  } catch { leftovers = []; }
  // Only the manifest left: the folder itself goes to the Trash too (with the list of what was in it).
  let folderGone = false;
  if (!stagedItems(manifest).length && !leftovers.length) {
    try {
      const rest = (await readdir(folder)).filter((e) => e !== MANIFEST_NAME);
      if (!rest.length) folderGone = (await trasher.trash([folder]))[0]?.ok === true;
    } catch { folderGone = false; }
  }
  const n = trashed.length;
  const bytes = trashed.reduce((s, i) => s + i.size, 0);
  let spoken = n ? `I moved ${n} item${n === 1 ? '' : 's'} (${formatBytes(bytes)}) to the Trash. ${n === 1 ? 'It stays' : 'They stay'} there until you empty it.` : "I couldn't move anything to the Trash.";
  if (folderGone) spoken += ' The To Delete folder is gone from your Desktop.';
  if (skipped.length) spoken += ` I left ${skipped.length} in the To Delete folder: ${skipped.slice(0, 2).map((s) => `${s.item.label}, because ${s.why}`).join('; ')}.`;
  if (leftovers.length) spoken += ` I didn't touch ${leftovers.length === 1 ? 'one thing' : `${leftovers.length} things`} in the folder that I didn't put there.`;
  return { trashed, skipped, leftovers, ok: n > 0, spoken };
}

/** For tests and the provider: candidates → planned items. */
export function plannedFrom(c: Candidate, label: string): PlannedItem {
  return { path: c.path, isDir: c.isDir, size: c.size, ino: c.ino, dev: c.dev, mtimeMs: c.mtimeMs, label };
}
