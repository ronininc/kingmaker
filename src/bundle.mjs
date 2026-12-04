// Update bundle — the exact bytes an update consists of, as a deterministic
// manifest + digest. The armor scan attests THIS digest; the owner approval
// names THIS digest; the push re-computes and refuses on any drift. What is
// scanned is what is approved is what is pushed — one digest, three acts.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { canonicalize } from './canonical.mjs';

export const BUNDLE_FORMAT = 'kingmaker.update-bundle/1';

// Directories that are never part of the pushed bytes: VCS internals and
// dependency payloads are not the installation's own source.
export const DEFAULT_EXCLUDE_DIRS = ['.git', 'node_modules'];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function walk(dir, root, excludeDirs, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (excludeDirs.includes(entry.name)) continue;
      walk(join(dir, entry.name), root, excludeDirs, out);
    } else if (entry.isFile()) {
      out.push(relative(root, join(dir, entry.name)).split('\\').join('/'));
    }
  }
}

// computeBundle(sourceDir, { excludeDirs }) -> { digest, manifest }
// manifest: { format, files: [{ path, sha256, size }] sorted by path,
//             fileCount, totalBytes }
// digest: sha256 of the canonical manifest — stable across runs and
// machines for identical bytes.
export function computeBundle(sourceDir, { excludeDirs = DEFAULT_EXCLUDE_DIRS } = {}) {
  const paths = [];
  walk(sourceDir, sourceDir, excludeDirs, paths);
  paths.sort();
  const files = paths.map((p) => {
    const buf = readFileSync(join(sourceDir, p));
    return { path: p, sha256: sha256(buf), size: statSync(join(sourceDir, p)).size };
  });
  const manifest = {
    format: BUNDLE_FORMAT,
    files,
    fileCount: files.length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
  };
  return { digest: sha256(Buffer.from(canonicalize(manifest), 'utf8')), manifest };
}
