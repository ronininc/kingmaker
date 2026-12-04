import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.cwd();
const artifactRoots = [
  'desktop/dist',
  'desktop/build',
  'app/dist',
  'server/dist',
  'data/codegen-projects',
  'data/fabrication-previews',
];

function hashFile(full) {
  return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
}

function walk(relativeRoot) {
  const fullRoot = path.join(root, relativeRoot);
  if (!fs.existsSync(fullRoot)) return [];
  const out = [];
  const stack = [fullRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      const stat = fs.statSync(full);
      // A symlink to a directory reports isDirectory()===false on the Dirent above,
      // but statSync follows it — hashing it would throw EISDIR. Only hash real files.
      if (!stat.isFile()) continue;
      out.push({
        path: path.relative(root, full).replace(/\\/g, '/'),
        sizeBytes: stat.size,
        sha256: hashFile(full),
      });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const artifacts = artifactRoots.flatMap(walk);
console.log(JSON.stringify({
  manifestType: 'SOLOMON_ARTIFACT_MANIFEST',
  generatedAt: new Date().toISOString(),
  root,
  artifactRoots,
  artifactCount: artifacts.length,
  artifacts,
  disclosure: 'Read-only artifact manifest. Presence of an artifact is not release promotion or production readiness.',
}, null, 2));
