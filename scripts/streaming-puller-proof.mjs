// Real-repo proof for lib/brain-puller.mjs against ronininc/kingmaker-brain-library
// (read/pull only, one sequential lane; a 429 throws RATE_LIMITED and stops the run).
// Target: the smallest hosted part in the catalog (huihui-ai-qwen3.5-abliterated-2b's
// 45,311,744-byte tail part) so the whole-part baseline costs tens of MB, not GB.
// Proves, on the real repo: (1) whole-part baseline through the resumable downloader,
// hash == catalog; (2) a mid-asset range slice byte-identical to the same slice of the
// hash-verified whole part; (3) kill mid-part → persisted state → resume moves only the
// remainder and the catalog hash matches; (4) the portion seam (by slug) moves exactly
// the portion's bytes. Run via a launcher that sets KINGMAKER_LIBRARY_TOKEN.
// Usage: node scripts/streaming-puller-proof.mjs [workdir]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { libraryFetchFile, libraryReleaseAssets } from '../lib/brain-library.mjs';
import { downloadPartResumable, fetchRange, pullPortion, sha256OfBytes } from '../lib/brain-puller.mjs';

const workdir = process.argv[2] ?? '/tmp/streaming-puller-proof';
mkdirSync(workdir, { recursive: true });
const out = (o) => console.log(JSON.stringify(o));
const SLUG = 'huihui-ai-qwen3.5-abliterated-2b';

const lib = await (await libraryFetchFile('library.json', {})).json();
const model = lib.models.find((m) => m.slug === SLUG);
if (!model?.weights) throw new Error(`${SLUG} has no weights in the live catalog`);
const part = model.weights.parts.reduce((a, b) => (a.size <= b.size ? a : b));
const partIndex = model.weights.parts.indexOf(part);
out({ step: 'target', slug: SLUG, release: model.weights.release, part: part.name, partIndex, partSize: part.size, catalogSha256: part.sha256 });

const assets = await libraryReleaseAssets(model.weights.release, {});
const asset = assets[part.name];
if (!asset) throw new Error(`release has no asset ${part.name}`);

// (1) Whole-part baseline through the resumable downloader (fresh state).
const destWhole = join(workdir, `whole-${part.name}`);
rmSync(destWhole, { force: true }); rmSync(`${destWhole}.partial`, { force: true }); rmSync(`${destWhole}.pull.json`, { force: true });
let t0 = Date.now();
const whole = await downloadPartResumable(asset, destWhole, { expectedSize: part.size, expectedSha256: part.sha256, segmentBytes: 8 * 1024 * 1024 });
out({ step: '1-whole-part-baseline', bytesMoved: whole.bytesMoved, resumedFrom: whole.resumedFrom, sha256Match: whole.sha256 === part.sha256, wallS: Math.round((Date.now() - t0) / 100) / 10 });

// (2) Mid-asset range slice vs the same slice of the hash-verified whole part.
const SLICE_START = 10_000_000, SLICE_LEN = 1_048_576;
const slice = await fetchRange(asset, SLICE_START, SLICE_START + SLICE_LEN - 1, {});
const local = readFileSync(destWhole).subarray(SLICE_START, SLICE_START + SLICE_LEN);
out({ step: '2-range-slice', start: SLICE_START, bytesMoved: slice.bytes.length, byteIdenticalToWholePartSlice: slice.bytes.equals(local), sliceSha256: slice.sha256, localSliceSha256: sha256OfBytes(local) });

// (3) Kill mid-part, then resume.
const destKill = join(workdir, `kill-${part.name}`);
rmSync(destKill, { force: true }); rmSync(`${destKill}.partial`, { force: true }); rmSync(`${destKill}.pull.json`, { force: true });
const ctl = new AbortController();
let segments = 0, killedAt = null;
try {
  await downloadPartResumable(asset, destKill, {
    expectedSize: part.size, expectedSha256: part.sha256, segmentBytes: 4 * 1024 * 1024, signal: ctl.signal,
    onProgress: ({ bytesDone }) => { segments += 1; if (segments === 3) { killedAt = bytesDone; ctl.abort(); } },
  });
  throw new Error('kill step unexpectedly completed without aborting');
} catch (e) {
  if (e.code !== 'ABORTED' && e.name !== 'AbortError') throw e;
}
const state = JSON.parse(readFileSync(`${destKill}.pull.json`, 'utf8'));
out({ step: '3a-killed', killedAtBytesDone: killedAt, persistedBytesDone: state.bytesDone, partialBytesOnDisk: statSync(`${destKill}.partial`).size });
t0 = Date.now();
const resumed = await downloadPartResumable(asset, destKill, { expectedSize: part.size, expectedSha256: part.sha256, segmentBytes: 4 * 1024 * 1024 });
out({ step: '3b-resumed', resumedFrom: resumed.resumedFrom, bytesMovedOnResume: resumed.bytesMoved, bytesReMoved: resumed.resumedFrom, sha256Match: resumed.sha256 === part.sha256, wallS: Math.round((Date.now() - t0) / 100) / 10, wholeFileIdentical: readFileSync(destKill).equals(readFileSync(destWhole)) });

// (4) Portion seam by slug (exercises resolveBrain + catalog + release lookup).
const P_START = 20_000_000, P_LEN = 1_048_576;
const portion = await pullPortion(SLUG, { part: partIndex, start: P_START, length: P_LEN }, {});
const localPortion = readFileSync(destWhole).subarray(P_START, P_START + P_LEN);
out({ step: '4-portion-seam', slug: portion.slug, part: portion.part, start: portion.start, bytesMoved: portion.bytesMoved, byteIdentical: portion.bytes.equals(localPortion), portionSha256: portion.sha256, localSha256: sha256OfBytes(localPortion), vsWholePartRatio: Math.round((portion.bytesMoved / part.size) * 10000) / 100 });

out({ step: 'done', note: 'downloaded parts are measurement scratch; delete unless KEEP=1' });
if (process.env.KEEP !== '1') { rmSync(destWhole, { force: true }); rmSync(destKill, { force: true }); }
void existsSync; void createHash;
