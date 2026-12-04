#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractMediaEvidence, mediaEvidenceExtractionCapacity, removeMediaEvidence } from '../../server/src/ingestion/media-evidence-extractor.js';
import { getDataRoot } from '../../server/src/utils/runtime-paths.js';

async function main(): Promise<void> {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-media-evidence-'));
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;

  const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
  const uploadDir = join(getDataRoot(), 'uploads');
  mkdirSync(uploadDir, { recursive: true });

  if (!ffmpeg) {
    const source = join(uploadDir, 'no-probe.mp4');
    writeFileSync(source, Buffer.from('not-media'));
    const result = await extractMediaEvidence({
    filePath: source,
    filename: 'no-probe.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 9,
    tenantId: 'media-test-tenant',
    fileId: 'media-no-tool',
    });
    assert.equal(result.metadata.probeState, 'UNAVAILABLE');
    assert.match(result.parseNotes, /not installed/i);
    console.log('media evidence ingestion: truthful no-tool fallback passed');
    return;
  }

  const source = join(uploadDir, 'proof.mp4');
  execFileSync(ffmpeg, [
  '-y', '-v', 'error',
  '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
  '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source,
  ], { timeout: 30_000 });

  const result = await extractMediaEvidence({
    filePath: source,
    filename: 'proof.mp4',
    mimeType: 'video/mp4',
    sizeBytes: statSync(source).size,
    tenantId: 'media-test-tenant',
    fileId: 'media-proof',
  });

  assert.equal(result.metadata.probeState, 'EXTRACTED');
  assert.equal((result.metadata.video as { width: number }).width, 320);
  assert.equal((result.metadata.video as { height: number }).height, 180);
  assert.ok(Number(result.metadata.durationSeconds) > 0);
  assert.ok(Array.isArray(result.metadata.frames));
  assert.ok((result.metadata.frames as unknown[]).length >= 1);
  assert.match(result.parseNotes, /No cloud media service was called/);
  for (const frame of result.metadata.frames as Array<{ artifactRef: string; sha256: string; bytes: number }>) {
    assert.equal('path' in frame, false);
    assert.equal(frame.artifactRef.startsWith('/'), false);
    assert.ok(existsSync(join(getDataRoot(), frame.artifactRef)));
    assert.match(frame.sha256, /^[a-f0-9]{64}$/);
    assert.ok(frame.bytes > 0);
  }

  const firstFrame = (result.metadata.frames as Array<{ artifactRef: string }>)[0];
  const evidenceDirectory = join(getDataRoot(), firstFrame.artifactRef, '..');
  assert.equal(existsSync(join(evidenceDirectory, 'transcription-input.wav')), false);
  assert.deepEqual(mediaEvidenceExtractionCapacity(), {
    active:0,
    queued:0,
    concurrencyLimit:2,
    queueLimit:16,
  });

  // An uploaded playlist cannot cause ffprobe/ffmpeg to fetch a network URL, and
  // diagnostics never disclose the governed absolute source path.
  const networkPlaylist = join(uploadDir, 'network-playlist.mp4');
  writeFileSync(networkPlaylist, '#EXTM3U\n#EXTINF:10,\nhttps://127.0.0.1/private.ts\n#EXT-X-ENDLIST\n');
  const networkResult = await extractMediaEvidence({
    filePath:networkPlaylist,
    filename:'network-playlist.mp4',
    mimeType:'video/mp4',
    sizeBytes:statSync(networkPlaylist).size,
    tenantId:'media-test-tenant',
    fileId:'network-playlist-proof',
  });
  assert.equal(networkResult.metadata.probeState, 'FAILED');
  assert.equal(networkResult.parseNotes?.includes(networkPlaylist), false);

  const pressure = await Promise.allSettled(Array.from({ length:19 }, (_, index) => extractMediaEvidence({
    filePath:networkPlaylist,
    filename:'network-playlist.mp4',
    mimeType:'video/mp4',
    sizeBytes:statSync(networkPlaylist).size,
    tenantId:'media-test-tenant',
    fileId:`queue-pressure-${index}`,
  })));
  const queueRejections = pressure.filter((entry) => entry.status === 'rejected');
  assert.equal(queueRejections.length, 1);
  assert.match(String((queueRejections[0] as PromiseRejectedResult).reason), /MEDIA_EXTRACTION_QUEUE_FULL/);
  assert.equal(mediaEvidenceExtractionCapacity().active, 0);
  assert.equal(mediaEvidenceExtractionCapacity().queued, 0);

  // Lexically in-root symlinks must not escape the governed data root.
  const outsideSource = join(runtimeRoot, 'outside-media.mp4');
  const symlinkSource = join(uploadDir, 'outside-link.mp4');
  writeFileSync(outsideSource, Buffer.from('outside'));
  symlinkSync(outsideSource, symlinkSource);
  await assert.rejects(() => extractMediaEvidence({
    filePath:symlinkSource,
    filename:'outside-link.mp4',
    mimeType:'video/mp4',
    sizeBytes:statSync(outsideSource).size,
    tenantId:'media-test-tenant',
    fileId:'outside-link-proof',
  }), /MEDIA_SOURCE_OUTSIDE_GOVERNED_DATA_ROOT/);

  assert.equal(removeMediaEvidence('wrong-tenant', 'media-proof'), false);
  assert.equal(removeMediaEvidence('media-test-tenant', 'media-proof'), true);
  for (const frame of result.metadata.frames as Array<{ artifactRef: string }>) {
    assert.equal(existsSync(join(getDataRoot(), frame.artifactRef)), false);
  }

  console.log('media evidence ingestion: probe, bounded frames, tenant-scoped cleanup passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
