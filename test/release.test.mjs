// test/release.test.mjs — the standalone release builder (scripts/build-release.mjs): the
// artifact the @ronininc/k-office install shim resolves. The manifest must be honest — every
// hash computed from the bytes actually written — because the shim's verify-before-swap
// update doctrine is only as strong as this manifest.
// Fixture-size note: this builds the REAL program tree (it is small) into a temp dir.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RELEASE_FILES, buildRelease, scanTar } from '../scripts/build-release.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const outDir = () => mkdtempSync(join(tmpdir(), 'k-office-release-'));

function reassemble(dir, manifest) {
  return Buffer.concat(manifest.unit.parts.map((p) => {
    const buf = readFileSync(join(dir, p.name));
    assert.equal(buf.length, p.size, `part ${p.name} size`);
    assert.equal(sha256(buf), p.sha256, `part ${p.name} hash`);
    return buf;
  }));
}

test('a release-wide build: manifest is honest, parts reassemble to the unit, files slice out by offset', () => {
  const dir = outDir();
  const m = buildRelease({ outDir: dir });
  assert.equal(m.schema, 'k-office.release/1');
  assert.equal(m.sku, 'addon.k-office');
  assert.equal(m.deviceBinding, undefined, 'no device hash in → release-wide, stated by absence');
  assert.equal(m.files.length, RELEASE_FILES.length);

  const tar = reassemble(dir, m);
  assert.equal(tar.length, m.unit.size);
  assert.equal(sha256(tar), m.unit.sha256, 'the parts reassemble to exactly the unit the manifest names');

  // The shim's core operations: slice each file's entry out of the archive and hash it.
  for (const f of m.files) {
    const entry = tar.subarray(f.offset, f.offset + f.entryBytes);
    assert.equal(entry.length, f.entryBytes);
    const content = tar.subarray(f.offset + 512, f.offset + 512 + f.size);
    assert.equal(sha256(content), f.sha256, `${f.path} hashes to the manifest from its archive slice`);
  }
  // And the manifest's hashes are the repo's real files, not the builder's invention.
  const cliRow = m.files.find((f) => f.path === 'bin/k-office.mjs');
  assert.equal(cliRow.sha256, sha256(readFileSync(join(import.meta.dirname, '..', 'bin', 'k-office.mjs'))));
});

test('a device-cut build carries the binding; a malformed device hash fails the build', () => {
  const dir = outDir();
  const hash = 'a'.repeat(64);
  const m = buildRelease({ outDir: dir, deviceHash: hash });
  assert.equal(m.deviceBinding.deviceHash, hash);
  assert.throws(() => buildRelease({ outDir: outDir(), deviceHash: 'not-a-hash' }), /sha256 hex/);
});

test('scanTar reads back what the builder wrote: every release file present exactly once', () => {
  const dir = outDir();
  const m = buildRelease({ outDir: dir });
  const rows = scanTar(reassemble(dir, m)).map((r) => r.name.replace(/^k-office\//, ''));
  assert.deepEqual([...rows].sort(), [...RELEASE_FILES].sort());
});
