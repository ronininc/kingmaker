// ARTCRAFT FILE HELPERS — bounded-memory reads for the 8 GB box.
//
// ArtCraft inputs and outputs can be GB-class (a phone video into FilmCraft, a rendered reel out of it). Nothing here
// loads a whole file into memory: hashes stream through one 1 MiB buffer, magic checks read the head, and an MP4's
// size comes from its moov box alone.

import { createHash, type Hash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const CHUNK = 1024 * 1024;

/** sha256 of a file, streamed through one 1 MiB buffer. */
export function sha256FileStreamed(path: string): string {
  return updateHashFromFile(createHash('sha256'), path).digest('hex');
}

/** Feed a file into an existing hash in 1 MiB chunks: the same digest as hash.update(readFileSync(path)). */
export function updateHashFromFile(hash: Hash, path: string): Hash {
  const buf = Buffer.allocUnsafe(CHUNK);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      hash.update(n === CHUNK ? buf : buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash;
}

/** The first `bytes` of a file (fewer when the file is shorter). */
export function readFileHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Largest moov box read whole (real ones are KBs to a few MB; this only bounds a hostile file). */
export const MP4_MOOV_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The bytes of an MP4's top-level `moov` box, found by walking the top-level box headers (32- and 64-bit sizes,
 * size 0 = to end of file) without reading the media data. Null when there is no well-formed moov box.
 */
export function readMp4Moov(path: string, maxBytes = MP4_MOOV_MAX_BYTES): Buffer | null {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const header = Buffer.alloc(16);
    let at = 0;
    while (at + 8 <= size) {
      const got = readSync(fd, header, 0, 16, at);
      if (got < 8) return null;
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      let headerLen = 8;
      if (boxSize === 1) {
        if (got < 16) return null;
        boxSize = Number(header.readBigUInt64BE(8));
        headerLen = 16;
      } else if (boxSize === 0) {
        boxSize = size - at;
      }
      if (boxSize < headerLen || at + boxSize > size) return null;
      if (type === 'moov') {
        const len = Math.min(boxSize, maxBytes);
        const buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, at);
        return buf;
      }
      at += boxSize;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}
