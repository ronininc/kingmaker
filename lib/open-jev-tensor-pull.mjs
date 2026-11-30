import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { connectArmor } from './armor-connection.mjs';
import { openReleaseAsset, readReleaseBytes } from './github-release-asset.mjs';

const owner = 'ronininc';
const repo = 'kingmaker-brain-library';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const assetName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const integer = n => Number.isSafeInteger(n) && n >= 0;

function requireQualifier(ok, reason) {
  if (!ok) throw new Error(reason);
}

export function validateReleaseTensorManifest(bytes, pin, release, expectedRepo = owner + '/' + repo) {
  requireQualifier(bytes.length <= 1024 * 1024 && hash.test(pin) && digest(bytes) === pin, 'Manifest pin mismatch');
  const manifest = JSON.parse(bytes);
  const { model, source, header, tensors } = manifest;
  requireQualifier(manifest.schema === 'kingmaker.gguf-tensor-manifest/1' &&
    model?.repo === expectedRepo && model.release === release && source?.format === 'GGUF' &&
    hash.test(source.sha256) && Array.isArray(source.parts) && Array.isArray(tensors), 'Invalid release identity or format');
  const parts = new Map();
  let offset = 0;
  for (const part of source.parts) {
    requireQualifier(assetName.test(part.name) && !parts.has(part.name) &&
      integer(part.size) && part.size > 0 && hash.test(part.sha256) && integer(offset + part.size),
    'Invalid manifest part');
    parts.set(part.name, { start: offset, size: part.size });
    offset += part.size;
  }
  requireQualifier(offset === source.bytes && integer(header?.length) && header.length <= offset,
    'Invalid checkpoint extent');
  const names = new Map();
  let end = header.length;
  for (const tensor of [...tensors].sort((a, b) => a.offset - b.offset)) {
    requireQualifier(typeof tensor.name === 'string' && tensor.name && !names.has(tensor.name) &&
      hash.test(tensor.sha256) && integer(tensor.offset) && tensor.offset >= end &&
      integer(tensor.length) && tensor.length > 0 && tensor.length <= offset - tensor.offset &&
      Array.isArray(tensor.ranges) && tensor.ranges.length, 'Invalid tensor extent');
    let cursor = tensor.offset;
    for (const range of tensor.ranges) {
      const part = parts.get(range.part);
      requireQualifier(part && integer(range.offset) && integer(range.length) && range.length > 0 &&
        range.length <= part.size - range.offset && part.start + range.offset === cursor, 'Invalid tensor part range');
      cursor += range.length;
    }
    end = tensor.offset + tensor.length;
    requireQualifier(cursor === end, 'Tensor range length mismatch');
    names.set(tensor.name, tensor);
  }
  return { manifest, parts, names };
}

/** Read a bounded batch of inert tensor data. Inference and template activation are separate. */
export async function pullOpenJevTensors({ release, manifestSha256, manifestBytes: pinnedBytes, names, maxBytes = 16 * 1024 * 1024 }) {
  requireQualifier(assetName.test(release) && hash.test(manifestSha256) &&
    Array.isArray(names) && names.length && new Set(names).size === names.length &&
    integer(maxBytes) && maxBytes > 0 && maxBytes <= 64 * 1024 * 1024, 'Invalid JEV pull terms');
  const armor = connectArmor();
  const scanner = armor.modules['scan.mjs'];
  requireQualifier(typeof scanner.classifyBuffer === 'function' && typeof scanner.dataRecord === 'function',
    'Pinned Armor lacks the tensor data intake interface');
  const clock = performance.now();
  const signal = AbortSignal.timeout(90_000);
  const options = { owner, repo, release, signal };
  let manifestBytes = pinnedBytes;
  if (!manifestBytes) {
    const manifestAsset = await openReleaseAsset({ ...options, name: 'tensor-manifest.json' });
    manifestBytes = await readReleaseBytes(manifestAsset.response, { maxBytes: 1024 * 1024 });
  }
  const inventory = validateReleaseTensorManifest(manifestBytes, manifestSha256, release);
  const selected = names.map(name => inventory.names.get(name));
  requireQualifier(selected.every(Boolean), 'Unknown tensor selection');
  const requestedBytes = selected.reduce((sum, tensor) => sum + tensor.length, 0);
  requireQualifier(requestedBytes <= maxBytes, 'JEV batch exceeds byte budget');

  const tensors = new Map();
  const verified = [];
  for (const tensor of selected) {
    const chunks = [];
    for (const range of tensor.ranges) {
      const start = range.offset;
      const end = start + range.length - 1;
      const { response } = await openReleaseAsset({
        ...options, name: range.part, range: { start, end },
      });
      const encoding = response.headers.get('content-encoding');
      const expectedRange = 'bytes ' + start + '-' + end + '/' + inventory.parts.get(range.part).size;
      if (response.status !== 206 || response.headers.get('content-range') !== expectedRange ||
          (encoding && encoding !== 'identity')) {
        await response.body?.cancel();
        throw new Error('Release server returned a different byte range');
      }
      const bytes = await readReleaseBytes(response, { maxBytes: range.length, range: { start, end } });
      requireQualifier(bytes.length === range.length, 'Truncated release range');
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks);
    const sha256 = digest(bytes);
    requireQualifier(sha256 === tensor.sha256, 'Tensor hash mismatch for ' + tensor.name);
    requireQualifier(scanner.classifyBuffer(bytes) === 'data', 'Armor refused non-data tensor ' + tensor.name);
    const scan = scanner.dataRecord(sha256);
    requireQualifier(scan.target_sha256 === sha256 && scan.target_class === 'data' &&
      scan.verdict === 'not-applicable', 'Armor data record mismatch');
    tensors.set(tensor.name, bytes);
    verified.push({ name: tensor.name, bytes: bytes.length, sha256, armor: scan });
  }
  const { model, source, geometry } = inventory.manifest;
  return { tensors, receipt: {
    schema: 'open-jev.tensor-pull/1', model, sourceForm: { format: source.format, quant: source.quant },
    geometry: geometry.kv, manifestSha256, manifestOrigin: pinnedBytes ? 'pinned-local' : 'published-release-asset', manifestBytes: manifestBytes.length,
    checkpointSha256: source.sha256, requested: names, tensorCount: inventory.names.size,
    weightBytes: requestedBytes, checkpointBytes: source.bytes, verifiedCount: verified.length,
    transfer: requestedBytes === source.bytes ? 'download' : 'selective-range-read',
    elapsedMs: Math.round(performance.now() - clock), armorVersion: armor.info.version,
    verified, inferenceExecuted: false,
  } };
}
