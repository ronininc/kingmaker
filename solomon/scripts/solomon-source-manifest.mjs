import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.cwd();
const includeExt = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.ps1', '.yml', '.yaml', '.css', '.html']);
const excludedParts = new Set([
  'node_modules',
  'dist',
  'build',
  'data',
  '.git',
  '.test-runtime',
  'smoke-runtime',
  'Cache',
  'Code Cache',
  'GPUCache',
]);

function shouldSkip(relativePath) {
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => excludedParts.has(part))) return true;
  if (parts.some((part) => part.startsWith('.aider'))) return true;
  if (/\.bak\d*$|\.backup|\.old|\.db$|\.sqlite$|\.exe$|\.blockmap$|\.log$/i.test(relativePath)) return true;
  return false;
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(root, full);
    if (shouldSkip(relative)) continue;
    if (entry.isDirectory()) {
      out.push(...walk(full));
      continue;
    }
    if (!includeExt.has(path.extname(entry.name))) continue;
    const bytes = fs.readFileSync(full);
    out.push({
      path: relative.replace(/\\/g, '/'),
      sizeBytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const files = walk(root);
console.log(JSON.stringify({
  manifestType: 'SOLOMON_SOURCE_MANIFEST',
  generatedAt: new Date().toISOString(),
  root,
  fileCount: files.length,
  files,
  disclosure: 'Read-only source manifest. Generated/runtime artifacts are excluded from this report.',
}, null, 2));
