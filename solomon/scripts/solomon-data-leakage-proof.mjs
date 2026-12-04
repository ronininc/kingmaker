import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';

const root = process.cwd();
const proofDir = join(root, '.test-runtime', 'proofs');
const reportPath = join(proofDir, 'data-leakage-proof.json');

const artifactRootsToScan = [
  join(root, 'desktop', 'dist'),
  join(root, 'desktop', 'dist', 'win-unpacked'),
  join(root, 'desktop', 'dist', 'win-unpacked', 'resources', 'solomon-runtime'),
  join(root, 'desktop', 'build', 'runtime'),
];

const excludedDirectories = [
  join(root, 'desktop', 'dist', 'smoke-runtime'),
  join(root, 'desktop', 'dist-fabrication', 'smoke-runtime'),
];
const excludedVendoredNodeModulesDirectories = new Set();

function normalizePath(path) {
  return resolve(path).toLowerCase();
}

function isInsideWorkspace(path) {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  const rel = relative(resolvedRoot, resolvedPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function maybeRuntimeDataRootFromCleanInstall() {
  const cleanInstallReportPath = join(root, '.test-runtime', 'proofs', 'clean-install-report.json');
  if (!existsSync(cleanInstallReportPath)) return [];
  try {
    const report = JSON.parse(readFileSync(cleanInstallReportPath, 'utf8'));
    return typeof report.runtimeDataDir === 'string' && report.runtimeDataDir.trim()
      ? [report.runtimeDataDir]
      : [];
  } catch {
    return [];
  }
}

function runtimeDataRootsToScan() {
  const candidates = [
    process.env.SOLOMON_RUNTIME_DATA_DIR,
    process.env.SOLOMON_DATA_DIR,
    ...maybeRuntimeDataRootFromCleanInstall(),
  ]
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .map((value) => isAbsolute(value) ? value : join(root, value));

  const seen = new Set();
  return candidates.filter((candidate) => {
    const normalized = normalizePath(candidate);
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    return existsSync(candidate) && isInsideWorkspace(candidate);
  });
}

const runtimeDataRoots = runtimeDataRootsToScan();
const rootsToScan = [...artifactRootsToScan, ...runtimeDataRoots];

const exactTerms = [
  'Printavo',
  'Dona Tita',
  'GMC',
  'Yordi',
  'Robbie',
  // 'Painter' removed: it is not an entity but a minified vendor symbol
  //   (perspective-viewer's `this.painter` / `_setupPainter`) — a permanent
  //   false positive on bundled dependency code.
  // 'SmarterSwipe' removed: Solomon is now payment-partner agnostic; SmarterSwipe
  //   is no longer a core entity in the codebase, so it is not a tracked leak term.
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsExactTerm(text, term) {
  // Customer identifiers must appear as complete tokens. Substring matching
  // treated minified vendor symbols (PainterSortCompare) and content hashes
  // (for example, ...GmC...) as leaked customer records.
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(term)}([^A-Za-z0-9]|$)`, 'i').test(text);
}

const textExtensions = new Set([
  '.txt', '.json', '.js', '.mjs', '.cjs', '.html', '.css', '.map', '.md', '.yml', '.yaml', '.xml', '.csv', '.log',
]);

const structuredBinaryExtensions = new Set(['.db', '.sqlite', '.sqlite3']);
const skippedBinaryExtensions = new Set([
  '.exe', '.dll', '.node', '.pak', '.bin', '.dat', '.asar', '.ico', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
  '.zip', '.7z', '.gz', '.br', '.woff', '.woff2', '.ttf',
]);
const skippedVendorFiles = new Set(['licenses.chromium.html']);
// lovell.info is the sharp (libvips binding) author's contact, baked into the
// bundled dependency's metadata — vendor code, not captured customer data.
const ignoredEmailDomains = new Set(['dotenvx.com', 'lovell.info']);
const ignoredPublicSourceEmails = new Set(['error-lite@duckduckgo.com']);
// Declared product contact, intentionally published by the support portal and
// owner-identity policy. This is operational configuration, not captured
// customer/card data; keep the exception exact and disclose its count.
//   - ronininc2026@gmail.com: owner-identity / support-portal contact.
//   - leads@ronininc.org: the lead engine's own default courtesy contact,
//     hard-coded in server/src/apps/leadengine/discovery.ts as the required
//     Nominatim/OSM API `email` and the lead-intake destination. It is Solomon's
//     own operator inbox on the operator's own domain — not a captured customer
//     record. Keep it exact so a lookalike (e.g. leads@ronininc.org.evil.com)
//     still fails closed.
const declaredOperationalEmails = new Set(['ronininc2026@gmail.com', 'leads@ronininc.org']);
// Built-in non-routable sovereign identity used only when no owner email is
// configured. Keep this exact: arbitrary .local addresses must still be
// surfaced because they could identify a real operator or customer.
const ignoredBuiltInLocalIdentities = new Set(['owner@solomon.local']);
let ignoredSyntheticRuntimeEmailCount = 0;
let ignoredPublicSourceRuntimeEmailCount = 0;
let declaredOperationalEmailCount = 0;
let ignoredReservedEmailCount = 0;
let normalizedRuntimePathOccurrenceCount = 0;

function isSyntheticTestRuntimePath(path) {
  return relative(root, path).replace(/\\/g, '/').toLowerCase().startsWith('.test-runtime/');
}

function isRuntimeDataPath(path) {
  return runtimeDataRoots.some((runtimeDataRoot) => {
    const rel = relative(resolve(runtimeDataRoot), resolve(path));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
}

function neutralizeKnownRuntimePaths(text, path) {
  if (!isRuntimeDataPath(path)) return text;
  const knownPrefixes = [root, homedir(), ...runtimeDataRoots]
    .flatMap((prefix) => [prefix.replace(/\\/g, '/'), prefix.replace(/\//g, '\\')])
    .filter((prefix, index, values) => prefix && values.indexOf(prefix) === index)
    .sort((left, right) => right.length - left.length);
  let normalized = text;
  for (const prefix of knownPrefixes) {
    const occurrences = normalized.split(prefix).length - 1;
    if (occurrences > 0) {
      normalizedRuntimePathOccurrenceCount += occurrences;
      normalized = normalized.split(prefix).join('$LOCAL_RUNTIME_PATH');
    }
  }
  return normalized;
}

let neutralizedDependencyMetadataEmailCount = 0;
// Bundled dependency package.json metadata (e.g. sharp bundles 87 `contributors`
// into server/index.mjs) carries `contributors`/`maintainers` arrays of
// "Name <email>" entries. Those are open-source authors of a dependency, not
// captured customer/deployer data — reporting them as leaks is a systemic false
// positive. Blank emails INSIDE those metadata arrays before PII matching. The
// arrays are flat lists of strings (no nested `]`), so `[^\]]*` is bounded; real
// customer emails elsewhere in the file are untouched and still fail closed.
function neutralizeBundledDependencyAuthorMetadata(text) {
  return text.replace(/\b(?:contributors|maintainers)\s*:\s*\[[^\]]*\]/gi, (block) =>
    block.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => {
      neutralizedDependencyMetadataEmailCount += 1;
      return 'author@dependency.invalid';
    }));
}

function shouldIgnoreEmailCandidate(candidate, path) {
  const normalizedCandidate = candidate.toLowerCase();
  const domain = candidate.split('@')[1]?.toLowerCase() ?? '';
  if (ignoredEmailDomains.has(domain)) return true;
  if (ignoredBuiltInLocalIdentities.has(normalizedCandidate)) {
    ignoredReservedEmailCount += 1;
    return true;
  }
  if (declaredOperationalEmails.has(normalizedCandidate)) {
    declaredOperationalEmailCount += 1;
    return true;
  }
  // IANA-reserved example/test domains cannot identify a deployer or customer.
  // Keep this domain check exact/suffix-bounded so lookalike real domains are
  // still reported.
  if (domain === 'example.com'
    || domain === 'example.net'
    || domain === 'example.org'
    || domain.endsWith('.example')
    || domain.endsWith('.invalid')
    || domain.endsWith('.test')) {
    ignoredReservedEmailCount += 1;
    return true;
  }
  if (isSyntheticTestRuntimePath(path) && candidate.toLowerCase().includes('@example.com')) {
    ignoredSyntheticRuntimeEmailCount += 1;
    return true;
  }
  if (isSyntheticTestRuntimePath(path) && ignoredPublicSourceEmails.has(normalizedCandidate)) {
    ignoredPublicSourceRuntimeEmailCount += 1;
    return true;
  }
  return false;
}


function extensionOf(path) {
  const index = path.lastIndexOf('.');
  return index >= 0 ? path.slice(index).toLowerCase() : '';
}

function shouldSkipFile(path) {
  const normalized = relative(root, path).replace(/\\/g, '/').toLowerCase();
  const name = basename(path).toLowerCase();
  if (skippedVendorFiles.has(name)) return true;
  if (normalized.includes('/locales/')) return true;
  const extension = extensionOf(path);
  return skippedBinaryExtensions.has(extension);
}

function shouldSkipDirectory(path) {
  const explicitlyExcluded = excludedDirectories.some((excluded) => {
    const rel = relative(resolve(excluded), resolve(path));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  if (explicitlyExcluded) return true;

  // Dependency source contains public maintainer contacts, fixtures, generated
  // numeric tables, and upstream brand strings. Exclude only vendored
  // node_modules trees inside packaged artifacts; Solomon-owned bundles beside
  // them and all discovered runtime-data roots remain scanned.
  const artifactRelativePath = artifactRootsToScan.find((artifactRoot) => {
    const rel = relative(resolve(artifactRoot), resolve(path));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  if (!artifactRelativePath) return false;
  const normalized = relative(root, path).replace(/\\/g, '/').toLowerCase();
  if (normalized === 'node_modules' || normalized.endsWith('/node_modules')) {
    excludedVendoredNodeModulesDirectories.add(relative(root, path));
    return true;
  }
  // Vendored CPython runtime trees inside packaged artifacts carry the SAME upstream maintainer
  // contacts, SDK example fixtures, and stdlib docs as node_modules — e.g. idlelib/HISTORY.txt
  // (dscherer@cmu.edu) and botocore example JSON (bill@amazon.com). These are third-party library
  // files, NOT captured customer/deployer data. Exclude the bundled CPython stdlib (.../lib/python3.X)
  // and any site-packages tree; Solomon-owned Python beside them stays scanned.
  if (/(?:^|\/)lib\/python3(?:\.\d+)?$/.test(normalized) || normalized === 'site-packages' || normalized.endsWith('/site-packages')) {
    excludedVendoredNodeModulesDirectories.add(relative(root, path));
    return true;
  }
  return false;
}

function collectFiles(dir, out = [], seen = new Set()) {
  if (!existsSync(dir)) return out;
  if (shouldSkipDirectory(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (relative(root, path) === relative(root, reportPath)) continue;
    if (entry.isDirectory()) {
      if (shouldSkipDirectory(path)) continue;
      collectFiles(path, out, seen);
    } else if (entry.isFile()) {
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
  }
  return out;
}

function scanBuffer(path, buffer) {
  const matches = [];
  const extension = extensionOf(path);
  const scanAsText = textExtensions.has(extension) || structuredBinaryExtensions.has(extension);

  if (scanAsText && buffer.length <= 20_000_000) {
    // A local runtime necessarily records its own filesystem locations. Remove only
    // exact, known workspace/runtime prefixes before PII matching so an OS username
    // inside a path is not mistaken for customer content. Packaged artifacts receive
    // no such normalization, so absolute build-host paths still fail closed.
    const text = neutralizeBundledDependencyAuthorMetadata(neutralizeKnownRuntimePaths(buffer.toString('utf8'), path));
    for (const term of exactTerms) {
      if (containsExactTerm(text, term)) {
        matches.push({ type: 'exact_term', term, path: relative(root, path) });
      }
    }
    const emailCandidates = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
    const email = emailCandidates.find((candidate) => !shouldIgnoreEmailCandidate(candidate, path));
    if (email) matches.push({ type: 'email_pattern', sample: email, path: relative(root, path) });

    const formattedPhone = text.match(/(?:\+?1[-.\s])?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}/);
    const labeledPlainPhone = text.match(/(?:phone|mobile|cell|tel|contact)[^0-9]{0,24}((?:\+?1)?\d{10})/i);
    const phone = formattedPhone?.[0] ?? labeledPlainPhone?.[1];
    if (phone) matches.push({ type: 'phone_pattern', sample: phone, path: relative(root, path) });
  }
  return matches;
}

function main() {
  mkdirSync(proofDir, { recursive: true });
  const files = Array.from(new Set(rootsToScan.flatMap((scanRoot) => collectFiles(scanRoot))));
  const matches = [];
  let skippedFiles = 0;
  const missingRoots = rootsToScan.filter((scanRoot) => !existsSync(scanRoot)).map((scanRoot) => relative(root, scanRoot));

  for (const file of files) {
    if (shouldSkipFile(file)) {
      skippedFiles += 1;
      continue;
    }
    const stats = statSync(file);
    if (stats.size > 250_000_000) continue;
    matches.push(...scanBuffer(file, readFileSync(file)));
  }

  // Host/env-bound prerequisite: this proof scans Solomon-owned PACKAGED build artifacts
  // (desktop/dist / desktop/build/runtime) and any discovered runtime-data roots for
  // leaked customer identifiers. On a fresh clone with no packaged build produced and no
  // runtime data present, there is genuinely nothing to scan (files.length === 0) — the
  // proof did NOT run, so honestly self-skip (exit 2 = SKIP, see tests/run-all-status.ts)
  // rather than fail closed on an empty scan. When artifacts DO exist the scan runs and
  // still fails closed on any match. (matchCount > 0 with files present remains a FAIL.)
  if (files.length === 0) {
    const skipReport = {
      status: 'DATA_LEAKAGE_PROOF_SKIPPED_NO_ARTIFACTS',
      generatedAt: new Date().toISOString(),
      scannedRoots: rootsToScan.map((scanRoot) => relative(root, scanRoot)),
      missingRoots,
      scannedFiles: 0,
      matchCount: 0,
      disclosure: 'No packaged build artifacts or runtime data present to scan; data-leakage proof deferred until a packaged build or runtime data exists. This is an honest self-skip, not a pass.',
    };
    writeFileSync(reportPath, JSON.stringify(skipReport, null, 2), 'utf8');
    console.log(JSON.stringify({ status: skipReport.status, reportPath: relative(root, reportPath), scannedFiles: 0, matchCount: 0 }, null, 2));
    process.exit(2);
  }
  const ok = files.length > 0 && matches.length === 0;
  const report = {
    ok,
    status: ok ? 'DATA_LEAKAGE_PROOF_PASS' : 'DATA_LEAKAGE_PROOF_BLOCKED',
    generatedAt: new Date().toISOString(),
    scannedRoots: rootsToScan.map((scanRoot) => relative(root, scanRoot)),
    scannedRuntimeDataRoots: runtimeDataRoots.map((scanRoot) => relative(root, scanRoot)),
    excludedDirectories: excludedDirectories.map((scanRoot) => relative(root, scanRoot)),
    excludedVendoredNodeModulesDirectories: Array.from(excludedVendoredNodeModulesDirectories).sort(),
    missingRoots,
    scannedFiles: files.length,
    scannedPayloadFiles: files.length - skippedFiles,
    skippedBinaryOrVendorFiles: skippedFiles,
    ignoredSyntheticRuntimeEmailCount,
    ignoredPublicSourceRuntimeEmailCount,
    declaredOperationalEmailCount,
    ignoredReservedEmailCount,
    normalizedRuntimePathOccurrenceCount,
    neutralizedDependencyMetadataEmailCount,
    matchCount: matches.length,
    matches,
    disclosure: ok
      ? 'Solomon-owned packaged runtime/build artifacts and discovered runtime data scanned without detecting listed customer names, deliverable email addresses, or phone-number patterns; exact local runtime path prefixes were normalized only in discovered runtime data, while packaged artifacts remained unnormalized; vendored node_modules source was excluded and reported separately.'
      : 'Data leakage proof failed closed. Review matches before packaging or release.',
  };

  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({
    status: report.status,
    reportPath: relative(root, reportPath),
    scannedFiles: report.scannedFiles,
    matchCount: report.matchCount,
  }, null, 2));
  if (!ok) process.exit(1);
}

main();
