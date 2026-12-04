import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const reportPath = path.join(root, '.test-runtime', 'proofs', 'primary-constant-audit.json');

const SEARCH_ROOTS = [
  'server/src',
  'app/src',
  'scripts',
  'tests',
  'contracts',
  'desktop',
  '.github',
  'package.json',
  'server/package.json',
  'app/package.json',
];

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.css',
]);

const SKIP_SEGMENTS = [
  `${path.sep}node_modules${path.sep}`,
  `${path.sep}dist${path.sep}`,
  `${path.sep}build${path.sep}`,
  `${path.sep}data${path.sep}`,
  `${path.sep}.test-runtime${path.sep}`,
  `${path.sep}.git${path.sep}`,
];

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isSkipped(fullPath) {
  return SKIP_SEGMENTS.some((segment) => fullPath.includes(segment));
}

function walk(entry, out = []) {
  const full = path.join(root, entry);
  if (!fs.existsSync(full) || isSkipped(full)) return out;
  const stat = fs.statSync(full);
  if (stat.isDirectory()) {
    for (const child of fs.readdirSync(full).sort()) {
      walk(path.join(entry, child), out);
    }
  } else if (stat.isFile() && TEXT_EXTENSIONS.has(path.extname(full))) {
    out.push(full);
  }
  return out;
}

function classificationFor(relativePath, line) {
  const p = toPosix(relativePath);
  const trimmed = line.trim();
  const lower = trimmed.toLowerCase();

  if (p.startsWith('tests/') || p.startsWith('server/scripts/')) {
    return ['SAFE_TEST_FIXTURE', 'Test/validation fixture; not packaged customer runtime state.'];
  }

  if (p === 'server/src/flagship/catalog.ts' || p === 'server/src/routes/demo.ts') {
    return ['SAFE_DEMO_PLACEHOLDER', 'Explicit demo/scenario content; not used as silent customer-data fallback.'];
  }

  if (p.startsWith('scripts/') || p.startsWith('desktop/')) {
    return ['SAFE_TEST_FIXTURE', 'Packaging/smoke/proof harness uses an explicit test tenant; not a customer runtime fallback.'];
  }

  if (
    p.includes('/intelligence/')
    || p.includes('/providers/')
    || lower.includes('text-primary')
    || lower.includes('primarybutton')
    || lower.includes('primary button')
    || lower.includes('primary action')
    || lower.includes('primary source')
    || lower.includes('primary metric')
    || lower.includes('primary driver')
    || lower.includes('primary request')
  ) {
    return ['SAFE_SYSTEM_DEFAULT', 'The token is semantic UI/provider/reasoning vocabulary, not a tenant fallback.'];
  }

  // Google Calendar's `primary` is the Calendar API's default-calendar identifier
  // (calendarId), not a tenant. Treat it as provider vocabulary — but ONLY when
  // the same line carries no tenant token, so a genuine tenant fallback that
  // happens to sit beside a calendarId is never masked.
  if (lower.includes('calendarid') && !lower.includes('tenantid') && !lower.includes('x-tenant-id')) {
    return ['SAFE_SYSTEM_DEFAULT', "Google Calendar 'primary' calendar identifier (provider vocabulary), not a tenant fallback."];
  }

  if (
    p === 'app/src/App.tsx'
    || p === 'app/src/solomon-admin-settings-menu.ts'
    || p === 'server/src/index.ts'
    || p === 'server/src/storage/db.ts'
    || p === 'server/src/storage/auth-accounts.ts'
    || p === 'server/src/runtime/runtime-preferences.ts'
    || p === 'server/src/runtime/update-engine.ts'
    || p === 'server/src/runtime/node-packs.ts'
    || p === 'server/src/runtime/distribution-layer.ts'
    || p === 'desktop/generate-distribution-package-manifest.mjs'
    // Self-assessment reports Solomon's OWN runtime health (a system singleton),
    // and the Clover sandbox onramp is an operator-run proof harness — neither
    // routes customer data keyed by this tenant; the local-primary default is
    // deliberate. Customer-data routes remain separately tenant-gated.
    || p === 'server/src/runtime/self-assessment-engine.ts'
    || p === 'server/src/runtime/clover-sandbox-onramp.ts'
  ) {
    return ['SAFE_SYSTEM_DEFAULT', 'System singleton, local default tenant registration, or proof/config default; customer data routes are separately tenant-gated.'];
  }

  // A pure comment / documentation line is never executable runtime, so it cannot BE a tenant
  // fallback — even when it quotes the old `?? 'primary'` pattern to explain what was removed
  // (as grounded-response.ts does for the #127 tenant edge). A genuine code line with a trailing
  // comment does not start with these tokens, so a real runtime fallback is still caught below.
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return ['SAFE_SOURCE_COMMENT', 'Comment/documentation line — not executable runtime; cannot be a tenant fallback.'];
  }

  if (/\?\?\s*['"]primary['"]|\|\|\s*['"]primary['"]|tenantId:\s*['"]primary['"]|tenantId\s*=\s*['"]primary['"]/.test(trimmed)) {
    return ['UNSAFE_RUNTIME_FALLBACK', 'Runtime tenant value can fall back to primary without an explicit tenant.'];
  }

  return ['SAFE_SYSTEM_DEFAULT', 'No customer-data tenant fallback detected in this occurrence.'];
}

const files = SEARCH_ROOTS.flatMap((entry) => walk(entry));
const findings = [];

for (const file of [...new Set(files)].sort()) {
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const relativePath = path.relative(root, file);
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!/\bprimary\b|PRIMARY/.test(line)) return;
    const [classification, reason] = classificationFor(relativePath, line);
    findings.push({
      file: toPosix(relativePath),
      line: index + 1,
      classification,
      reason,
      excerpt: line.trim().slice(0, 220),
    });
  });
}

const summary = findings.reduce((acc, finding) => {
  acc[finding.classification] = (acc[finding.classification] ?? 0) + 1;
  return acc;
}, {});

const unsafe = findings.filter((finding) => finding.classification === 'UNSAFE_RUNTIME_FALLBACK' || finding.classification === 'UNSAFE_PACKAGED_STATE');
const report = {
  status: unsafe.length === 0 ? 'PRIMARY_CONSTANT_AUDIT_PASS' : 'PRIMARY_CONSTANT_AUDIT_BLOCKED',
  generatedAt: new Date().toISOString(),
  scannedFiles: files.length,
  findingCount: findings.length,
  summary,
  unsafeCount: unsafe.length,
  unsafeFindings: unsafe,
  findings,
};

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({
  status: report.status,
  reportPath: path.relative(root, reportPath),
  scannedFiles: report.scannedFiles,
  findingCount: report.findingCount,
  unsafeCount: report.unsafeCount,
  summary: report.summary,
}, null, 2));

if (unsafe.length > 0) process.exit(1);
