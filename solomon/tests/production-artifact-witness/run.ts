import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves witnessProductionArtifact (server/src/runtime/production-artifact-witness.ts) — a
// streaming SHA-256 verifier that reconciles a produced artifact against its file on disk. It was
// shipped + consumed with ZERO test coverage. Confirms a real file verifies with the correct byte
// count + digest (matched against an independent hash), and that every reject path fails closed:
// relative/undefined path, missing file, empty file, and a directory. Hermetic: real temp files,
// local fs only, no network.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'server/src/runtime/production-artifact-witness.ts'));
  const { witnessProductionArtifact } = mod;

  const dir = await mkdtemp(join(tmpdir(), 'artifact-witness-'));
  try {
    // ── 1) a real nonempty file verifies, with the exact bytes + an independently-computed sha256 ──
    const content = Buffer.from('hello production artifact\n'.repeat(1000));
    const f = join(dir, 'artifact.bin');
    await writeFile(f, content);
    const expected = createHash('sha256').update(content).digest('hex');
    const ok = await witnessProductionArtifact(f);
    assert.equal(ok.verified, true, 'a real nonempty file verifies');
    assert.equal(ok.bytes, content.length, 'the byte count matches the file size');
    assert.equal(ok.sha256, expected, 'the digest matches an independent sha256 of the same content');
    assert.equal(ok.path, f, 'the original path is echoed');
    assert.ok(typeof ok.realPath === 'string' && ok.realPath.length > 0, 'the canonical real path is resolved');

    // ── 2) a non-absolute path is refused (no relative-path reconciliation) ──
    const rel = await witnessProductionArtifact('relative/artifact.bin');
    assert.equal(rel.verified, false); assert.match(rel.reason, /absolute/i);

    // ── 3) an undefined path is refused ──
    assert.equal((await witnessProductionArtifact(undefined)).verified, false, 'undefined path fails closed');

    // ── 4) a missing file fails closed (does not throw) ──
    const missing = await witnessProductionArtifact(join(dir, 'does-not-exist.bin'));
    assert.equal(missing.verified, false, 'a missing file does not verify');

    // ── 5) an empty file is refused (a nonempty regular file is required) ──
    const empty = join(dir, 'empty.bin');
    await writeFile(empty, '');
    const e = await witnessProductionArtifact(empty);
    assert.equal(e.verified, false, 'an empty file does not verify');
    assert.match(e.reason, /nonempty|regular file/i);

    // ── 6) a directory is not a regular file ──
    const sub = join(dir, 'a-directory');
    await mkdir(sub);
    const d = await witnessProductionArtifact(sub);
    assert.equal(d.verified, false, 'a directory does not verify');

    console.log('PASS production-artifact-witness — streaming sha256 verify: a real file verifies (bytes + digest match an independent hash), and relative / undefined / missing / empty / directory all fail closed');
    console.log('\nALL PASS — the production-artifact integrity witness is proven');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
