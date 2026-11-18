// The armor-palace role (lib/external-storage.mjs armorPalaceLocation): the Scripture Armor librarian's SOLOMON_DATA_DIR
// on an approved card, with NO internal fallback. ISOLATED fixtures only: temp directories stand in for mount points
// (the real FAT32 stand-in images are exercised by the librarian's own test in the Solomon worktree). No real drive is
// touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARMOR_PALACE_ROLE, ROLES, approveDrive, armorPalaceLocation, describeVolume, engineMemoryLocation, resolveStorage, writeTarget,
} from '../lib/external-storage.mjs';

const UUID = 'CDF24AEF-BA6E-364B-AA29-AB5F032396F8';
const OTHER = '0E1D2C3B-4A59-6877-8695-A4B3C2D1E0F9';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const treeHash = (dir) => { const out = {}; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { out[`${p.slice(dir.length)}/`] = 'dir'; walk(p); } else out[p.slice(dir.length)] = sha(readFileSync(p)); } }; walk(dir); return out; };

function world() {
  const base = mkdtempSync(join(tmpdir(), 'km-armor-palace-'));
  const state = join(base, 'state'); mkdirSync(state, { recursive: true });
  const mount = join(base, 'Volumes', 'ARMORCARD'); mkdirSync(mount, { recursive: true });
  mkdirSync(join(mount, 'DCIM')); writeFileSync(join(mount, 'DCIM', 'keep.jpg'), 'JPEGDATA'); // the owner's own data: never changed
  const vol = (over = {}) => describeVolume({ platform: 'darwin', name: 'ARMORCARD', mountPoint: mount, device: '/dev/disk9s1', fsType: 'msdos', fsName: 'MS-DOS (FAT32)', totalBytes: 64 << 20, availableBytes: 60 << 20, readOnly: false, removable: true, internal: false, encrypted: null, stableId: { kind: 'mac-volume-uuid', value: UUID }, bus: 'Disk Image', ...over });
  return { base, state, mount, vol, done: () => rmSync(base, { recursive: true, force: true }) };
}

test('armor-palace is a role whose folder is armor-palace and which joins no method layer', () => {
  assert.equal(ARMOR_PALACE_ROLE, 'armor-palace');
  assert.deepEqual(ROLES['armor-palace'].rel, ['armor-palace']);
  assert.equal(ROLES['armor-palace'].layer, null);
});

test('armor-palace: approving a card for armor-palace only creates owner.json + armor-palace, nothing else; existing data untouched', () => {
  const w = world();
  try {
    const before = sha(readFileSync(join(w.mount, 'DCIM', 'keep.jpg')));
    const e = approveDrive({ state: w.state, volume: w.vol(), roles: ['armor-palace'], confirm: true });
    assert.deepEqual(e.roles, ['armor-palace']);
    assert.deepEqual(readdirSync(e.root).filter((n) => !n.startsWith('.')).sort(), ['armor-palace', 'owner.json'], 'only the armor-palace folder (no method library, no memory, no files)');
    assert.deepEqual(readdirSync(w.mount).sort(), ['DCIM', 'Kingmaker']);
    assert.equal(sha(readFileSync(join(w.mount, 'DCIM', 'keep.jpg'))), before);
    const a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol()] }) });
    assert.equal(a.where, 'drive'); assert.equal(a.dir, join(e.root, 'armor-palace')); assert.equal(a.writable, true);
    assert.deepEqual(a.env, { SOLOMON_DATA_DIR: join(e.root, 'armor-palace') });
    assert.equal(a.mountPoint, w.mount); assert.equal(a.maxFileBytes, 4 * 2 ** 30 - 1, 'FAT32 limit carried');
  } finally { w.done(); }
});

test('armor-palace: role not assigned → "unassigned" refusal, even when memory is internal; no internal palace is offered', () => {
  const w = world();
  try {
    // nothing approved at all
    let a = armorPalaceLocation({ state: w.state });
    assert.equal(a.where, 'unassigned'); assert.equal(a.dir, null); assert.match(a.reason, /no internal fallback/);
    // a drive approved for other roles only: still unassigned (memory and files have internal fallbacks; this does not)
    approveDrive({ state: w.state, volume: w.vol(), roles: ['files'], confirm: true });
    const storage = resolveStorage({ state: w.state, volumes: [w.vol()] });
    a = armorPalaceLocation({ state: w.state, storage });
    assert.equal(a.where, 'unassigned'); assert.equal(a.dir, null);
    assert.equal(engineMemoryLocation({ state: w.state, internalDir: join(w.base, 'internal-data'), storage }).where, 'internal', 'contrast: memory falls back to internal');
    assert.equal(writeTarget(storage, 'armor-palace', join(w.base, 'internal')).where, 'internal', 'contrast: the generic writeTarget would fall back — which is why the librarian uses armorPalaceLocation');
    assert.equal(existsSync(join(w.base, 'internal')), false);
  } finally { w.done(); }
});

test('armor-palace: missing card → refused, nothing created on this Mac or at the old mount path', () => {
  const w = world();
  try {
    approveDrive({ state: w.state, volume: w.vol(), roles: ['armor-palace'], confirm: true });
    const stateBefore = treeHash(w.state);
    rmSync(w.mount, { recursive: true, force: true }); // the card is gone
    const a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [] }) });
    assert.equal(a.where, 'refused'); assert.equal(a.status, 'missing'); assert.equal(a.dir, null); assert.deepEqual(a.env, {});
    assert.match(a.reason, /not connected/); assert.match(a.reason, /no internal fallback/);
    assert.equal(existsSync(w.mount), false, 'the mount path was not recreated');
    const after = treeHash(w.state);
    for (const k of Object.keys(after)) if (!k.startsWith('/storage/')) assert.equal(after[k], stateBefore[k], `state changed: ${k}`);
    assert.equal(Object.keys(after).some((k) => /armor-palace/.test(k)), false, 'no armor-palace folder anywhere in state');
  } finally { w.done(); }
});

test('armor-palace: read-only card → "read-only" with the dir (reads only); writable false; no env', () => {
  const w = world();
  try {
    const e = approveDrive({ state: w.state, volume: w.vol(), roles: ['armor-palace'], confirm: true });
    const a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol({ readOnly: true })] }) });
    assert.equal(a.where, 'read-only'); assert.equal(a.writable, false); assert.equal(a.dir, join(e.root, 'armor-palace')); assert.deepEqual(a.env, {});
    assert.match(a.reason, /read-only/);
  } finally { w.done(); }
});

test('armor-palace: a same-named foreign card (different id) is not used and is reported as foreign-same-name', () => {
  const w = world();
  try {
    approveDrive({ state: w.state, volume: w.vol(), roles: ['armor-palace'], confirm: true });
    const foreign = w.vol({ stableId: { kind: 'mac-volume-uuid', value: OTHER }, device: '/dev/disk10s1' });
    const a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [foreign] }) });
    assert.equal(a.where, 'refused'); assert.equal(a.status, 'foreign-same-name'); assert.equal(a.dir, null);
    assert.match(a.reason, /same name/);
    const noId = w.vol({ stableId: null });
    assert.equal(armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [noId] }) }).status, 'foreign-same-name');
  } finally { w.done(); }
});

test('armor-palace: owner.json of another install or another drive → refused (not-owned); missing role folder → refused, not recreated', () => {
  const w = world();
  try {
    const e = approveDrive({ state: w.state, volume: w.vol(), roles: ['armor-palace'], confirm: true });
    const ownerPath = join(e.root, 'owner.json');
    const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
    writeFileSync(ownerPath, JSON.stringify({ ...owner, installId: 'fi_' + 'f'.repeat(32) }));
    let a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol()] }) });
    assert.equal(a.where, 'refused'); assert.equal(a.status, 'not-owned');
    writeFileSync(ownerPath, JSON.stringify({ ...owner, driveKey: `mac-volume-uuid:${OTHER}` }));
    a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol()] }) });
    assert.equal(a.status, 'not-owned');
    writeFileSync(ownerPath, JSON.stringify(owner));
    rmSync(join(e.root, 'armor-palace'), { recursive: true });
    a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol()] }) });
    assert.equal(a.where, 'refused'); assert.equal(a.status, 'role-folder-missing');
    assert.equal(existsSync(join(e.root, 'armor-palace')), false, 'not recreated');
    rmSync(ownerPath);
    a = armorPalaceLocation({ state: w.state, storage: resolveStorage({ state: w.state, volumes: [w.vol()] }) });
    assert.equal(a.status, 'root-missing');
  } finally { w.done(); }
});

test('kingmaker storage CLI: usage lists armor-palace; "storage armor-palace" reports the refusal without a drive', () => {
  const w = world();
  try {
    // cmdStorage itself (lib/storage-cli.mjs) in a child with an isolated state; the bash launcher is not run.
    const cli = new URL('../lib/storage-cli.mjs', import.meta.url).href;
    const env = { PATH: process.env.PATH, SOL_GHOST_HOME: w.state, HOME: w.base };
    const run = (args) => spawnSync(process.execPath, ['--input-type=module', '-e', `const { cmdStorage } = await import(${JSON.stringify(cli)}); process.exitCode = await cmdStorage(${JSON.stringify(args)});`], { encoding: 'utf8', env });
    const usage = run(['approve']);
    assert.equal(usage.status, 2, usage.stderr);
    assert.match(usage.stderr, /armor-palace/);
    const r = run(['armor-palace', '--json']);
    assert.equal(r.status, 1, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.where, 'unassigned');
    assert.equal(existsSync(join(w.state, 'storage', 'drives.json')), false, 'asking does not approve anything');
  } finally { w.done(); }
});
