import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const mib = 1024 * 1024;

const scanTargets = [
  '.test-runtime',
  'desktop/dist',
  'desktop/build',
  'app/dist',
  'server/dist',
  'coverage',
  'macos-artifact',
];

const generatedPatterns = [
  /\.log$/i,
  /\.dmg$/i,
  /\.zip$/i,
  /\.exe$/i,
  /\.msi$/i,
  /\.sqlite3?$/i,
  /\.db$/i,
  /\.blockmap$/i,
  /\.AppImage$/i,
];

function exists(target) {
  return fs.existsSync(path.join(root, target));
}

function walk(dir) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  const stack = [abs];
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          out.push({ path: path.relative(root, full).replaceAll('\\', '/'), bytes: stat.size });
        } catch {
          // ignore transient files
        }
      }
    }
  }
  return out;
}

function classify(filePath) {
  if (filePath.startsWith('.test-runtime/')) return 'EPHEMERAL_PROOF';
  if (filePath.startsWith('desktop/dist/') || filePath.startsWith('macos-artifact/')) return 'BUILD_ARTIFACT';
  if (filePath.startsWith('coverage/')) return 'COVERAGE_OUTPUT';
  if (generatedPatterns.some((pattern) => pattern.test(filePath))) return 'GENERATED_FILE';
  return 'UNKNOWN';
}

function riskFor(item) {
  if (item.bytes >= 250 * mib) return 'CRITICAL';
  if (item.bytes >= 75 * mib) return 'HIGH';
  if (item.bytes >= 10 * mib) return 'MEDIUM';
  return 'LOW';
}

const files = scanTargets.flatMap((target) => walk(target));
const enriched = files.map((file) => ({
  ...file,
  sizeMiB: Number((file.bytes / mib).toFixed(2)),
  class: classify(file.path),
  risk: riskFor(file),
})).sort((a, b) => b.bytes - a.bytes);

const totalBytes = enriched.reduce((sum, item) => sum + item.bytes, 0);
const byClass = new Map();
for (const item of enriched) {
  const current = byClass.get(item.class) ?? { bytes: 0, count: 0 };
  current.bytes += item.bytes;
  current.count += 1;
  byClass.set(item.class, current);
}

const report = {
  ok: true,
  generatedAt: new Date().toISOString(),
  root,
  targets: scanTargets.map((target) => ({ target, exists: exists(target) })),
  totalMiB: Number((totalBytes / mib).toFixed(2)),
  fileCount: enriched.length,
  largestFiles: enriched.slice(0, 25),
  byClass: Array.from(byClass.entries()).map(([name, value]) => ({
    class: name,
    count: value.count,
    sizeMiB: Number((value.bytes / mib).toFixed(2)),
  })).sort((a, b) => b.sizeMiB - a.sizeMiB),
  recommendations: [
    'Keep generated build outputs out of git.',
    'Upload diagnostics only on manual debug runs.',
    'Use one-day retention for temporary CI artifacts.',
    'Promote only official release packages to long-term release storage.',
    'Delete old GitHub Actions artifacts after release validation.',
  ],
};

fs.mkdirSync(path.join(root, '.test-runtime', 'proofs'), { recursive: true });
fs.writeFileSync(path.join(root, '.test-runtime', 'proofs', 'storage-diagnostic-report.json'), `${JSON.stringify(report, null, 2)}\n`);

console.log(`SOLOMON_STORAGE_DIAGNOSTIC_TOTAL_MIB=${report.totalMiB}`);
console.log(`SOLOMON_STORAGE_DIAGNOSTIC_FILE_COUNT=${report.fileCount}`);
console.log(JSON.stringify(report.byClass, null, 2));

if (report.totalMiB > 500) {
  console.warn('SOLOMON_STORAGE_DIAGNOSTIC_WARNING: Generated local artifacts exceed 500 MiB. Review largestFiles in .test-runtime/proofs/storage-diagnostic-report.json.');
}
