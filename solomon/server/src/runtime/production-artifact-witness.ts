import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export type ArtifactWitness =
  | { verified: true; path: string; realPath: string; bytes: number; sha256: string }
  | { verified: false; reason: string };

/** Bounded streaming verification, with no full artifact buffered in the backend. */
export async function witnessProductionArtifact(path: string | undefined): Promise<ArtifactWitness> {
  if (!path || !isAbsolute(path)) return { verified: false, reason: 'A local absolute artifact path is required for file reconciliation.' };
  let file: Awaited<ReturnType<typeof open>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const canonical = await realpath(path);
    file = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await file.stat();
    if (!before.isFile() || before.size <= 0 || before.size > 1024 ** 3) {
      return { verified: false, reason: 'Artifact must be a nonempty regular file within the 1 GiB verification limit.' };
    }
    const abort = new AbortController();
    timer = setTimeout(() => abort.abort(), 5000);
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false, signal: abort.signal })) {
      bytes += chunk.length;
      if (bytes > 1024 ** 3) throw new Error('Artifact grew beyond the verification limit.');
      digest.update(chunk);
    }
    const after = await file.stat();
    if (bytes !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.ctimeMs !== after.ctimeMs || await realpath(path) !== canonical) {
      throw new Error('Artifact changed while its digest was being checked.');
    }
    return { verified: true, path, realPath: canonical, bytes, sha256: digest.digest('hex') };
  } catch (error) {
    return { verified: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) clearTimeout(timer);
    await file?.close().catch(() => {});
  }
}
