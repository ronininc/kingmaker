import { createHash } from 'node:crypto';

export const envelopeLimit = 1024 * 1024;
export const responseLimit = 4 * 1024 * 1024;
export const chunkSize = 64 * 1024;
export const responseDigest = bytes => createHash('sha256').update(bytes).digest('hex');

export function describeResponse(body, requestSha256) {
  return { kind: 'resolver-response/1', requestSha256, bytes: body.length,
    sha256: responseDigest(body), chunks: Math.ceil(body.length / chunkSize) };
}

export function validateResponseManifest(manifest, requestSha256) {
  if (manifest?.kind !== 'resolver-response/1' || manifest.requestSha256 !== requestSha256 ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1 || manifest.bytes > responseLimit ||
      manifest.chunks !== Math.ceil(manifest.bytes / chunkSize) ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256 ?? '')) throw Error('RELAY_RESPONSE_MANIFEST_INVALID');
}

export function appendResponseChunk(chunk, sequence, index, expectedSize) {
  if (chunk.length !== expectedSize + 36 || !chunk.subarray(0, 32).equals(Buffer.from(sequence, 'hex')) ||
      chunk.readUInt32BE(32) !== index) throw Error('RELAY_RESPONSE_CHUNK_INVALID');
  return chunk.subarray(36);
}
