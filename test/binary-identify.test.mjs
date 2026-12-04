// test/binary-identify.test.mjs — the Detect It Easy absorption (docs/absorption-die/).
// Invariants: the engine answers format/compiler/linker/packer from in-file evidence only;
// a packer verdict replaces compiler claims; malformed bytes degrade to a record, never a
// throw; the tool is registered in COMPANION_TOOLS, answers through dispatch, and its
// brain-manifest entry adopts through the Phase 4 gate (Slice 2 machinery), flipping its
// Lane D inventory row from NOT WIRED to wired.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BINARY_IDENTIFY_BRAIN_ENTRY, BINARY_IDENTIFY_TOOL, binaryIdentifyToolResult, identifyBinary,
} from '../lib/binary-identify.mjs';
import { COMPANION_TOOLS, dispatchTool } from '../lib/tools.mjs';
import { adoptBrainManifest, brainToolInventory, buildBrainManifest, signBrainManifest } from '../lib/brain-manifest.mjs';
import { openOfficeStore } from '../lib/k-office.mjs';
import { writeInstallIdentity } from '../lib/install-identity.mjs';

const FIX = new URL('./fixtures/absorption-die/', import.meta.url).pathname;
const read = (n) => readFileSync(join(FIX, n));

test('ELF: format, arch, GCC compiler and GLIBC library from in-file evidence', () => {
  const r = identifyBinary(read('elf-gcc-hello'), { name: 'elf-gcc-hello' });
  assert.equal(r.status, 'ok');
  assert.equal(r.format.name, 'ELF64');
  assert.equal(r.format.arch, 'x86-64');
  const gcc = r.detections.find((d) => d.type === 'compiler' && d.name === 'GCC');
  assert.ok(gcc, JSON.stringify(r.detections));
  assert.equal(gcc.version, '13.3.0');
  assert.match(gcc.basis, /\.comment/);
  assert.ok(r.detections.some((d) => d.type === 'library' && d.name === 'GLIBC'));
  assert.equal(r.packed, false);
});

test('UPX-packed ELF: the packer verdict replaces compiler claims', () => {
  const r = identifyBinary(read('elf-upx-packed'), { name: 'elf-upx-packed' });
  assert.equal(r.format.name, 'ELF64');
  assert.equal(r.packed, true);
  const upx = r.detections.find((d) => d.type === 'packer');
  assert.equal(upx.name, 'UPX');
  assert.equal(upx.version, '5.30');
  assert.ok(!r.detections.some((d) => d.type === 'compiler'), 'no compiler claim under a packer verdict');
});

test('text, empty, and truncated inputs answer like the observed oracle', () => {
  const text = identifyBinary(read('plain.txt'));
  assert.ok(text.detections.some((d) => d.type === 'format' && d.name === 'Plain text'));
  const empty = identifyBinary(read('empty.bin'));
  assert.ok(empty.detections.some((d) => d.name === 'Empty file'));
  const trunc = identifyBinary(read('truncated-elf'));
  assert.equal(trunc.format.name, 'ELF64');
  assert.match(trunc.notes.join(' '), /truncated/);
});

test('Mach-O FAT: container, arch list, and the lipo tool claim — no invented compiler', () => {
  // A synthetic fat binary: one ARM64 slice holding a minimal thin Mach-O 64 header.
  const thin = Buffer.alloc(32);
  thin.writeUInt32LE(0xfeedfacf, 0);
  thin.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  thin.writeUInt32LE(2, 12); // MH_EXECUTE
  const fat = Buffer.alloc(8 + 20 + thin.length);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(1, 4); // one arch
  fat.writeUInt32BE(0x0100000c, 8);
  fat.writeUInt32BE(28, 16); // slice offset
  fat.writeUInt32BE(thin.length, 20); // slice size
  thin.copy(fat, 28);
  const r = identifyBinary(fat);
  assert.equal(r.format.name, 'Mach-O FAT');
  assert.match(r.format.arch, /ARM64/);
  assert.ok(r.detections.some((d) => d.type === 'converter' && d.name === 'lipo'));
  assert.ok(!r.detections.some((d) => d.type === 'compiler'));
});

test('hostile bytes never throw: random garbage and a lying PE header degrade to records', () => {
  const junk = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 2654435761 >>> 24) & 0xff));
  const r1 = identifyBinary(junk);
  assert.equal(r1.status, 'unknown');
  const fakePe = Buffer.alloc(256);
  fakePe[0] = 0x4d; fakePe[1] = 0x5a;
  fakePe.writeUInt32LE(0xfffffff0, 0x3c); // e_lfanew far outside the file
  const r2 = identifyBinary(fakePe);
  assert.equal(r2.status, 'unknown');
  assert.match(r2.notes.join(' '), /PE signature/);
});

test('determinism: identical bytes produce identical records', () => {
  const a = identifyBinary(read('elf-gcc-hello'));
  const b = identifyBinary(read('elf-gcc-hello'));
  assert.deepEqual(a, b);
});

test('tool layer: refusals are records (missing, directory, no path)', async () => {
  assert.equal((await binaryIdentifyToolResult({})).status, 'refused');
  assert.equal((await binaryIdentifyToolResult({ path: '/nonexistent/nope.bin' })).status, 'refused');
  assert.equal((await binaryIdentifyToolResult({ path: FIX })).status, 'refused');
  const ok = await binaryIdentifyToolResult({ path: join(FIX, 'elf-upx-packed') });
  assert.equal(ok.packed, true);
});

test('wiring: registered in COMPANION_TOOLS and answered by dispatch', async () => {
  assert.ok(COMPANION_TOOLS.some((t) => t.name === 'kingmaker_binary_identify'));
  const out = await dispatchTool('kingmaker_binary_identify', { path: join(FIX, 'elf-gcc-hello') });
  const parsed = JSON.parse(out.content[0].text);
  assert.equal(parsed.format.name, 'ELF64');
});

test('brain wiring: a signed manifest adopting binary:identify flips the inventory row to wired', () => {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const dir = mkdtempSync(join(tmpdir(), 'k-office-die-brain-'));
  const store = openOfficeStore(join(dir, 'office'));
  const install = { installId: 'install-die', deviceSha256: 'e'.repeat(64) };
  writeInstallIdentity(store.dir, install);

  const before = brainToolInventory(store.dir).find((r) => r.name === 'kingmaker_binary_identify');
  assert.match(before.brain, /^not wired/);

  const claims = buildBrainManifest({
    installId: install.installId, manifestId: 'bm-die', version: 1,
    tools: [BINARY_IDENTIFY_BRAIN_ENTRY],
  });
  const envelope = signBrainManifest(claims, keys.privateKey);
  const out = adoptBrainManifest(store, envelope, { certKeyPem: pubPem });
  assert.equal(out.ok, true, JSON.stringify(out));

  const after = brainToolInventory(store.dir).find((r) => r.name === 'kingmaker_binary_identify');
  assert.match(after.brain, /^wired — .*bm-die/);
  assert.equal(after.capability, 'binary:identify');
  assert.equal(BINARY_IDENTIFY_TOOL.name, BINARY_IDENTIFY_BRAIN_ENTRY.name);
});
