import { existsSync, readFileSync } from 'fs';
import { inflateRawSync } from 'zlib';
import { createHash } from 'node:crypto';

function fail(message) {
  console.error(`[release-cloudflare-validate] ${message}`);
  process.exit(1);
}

function findEOCDR(buffer) {
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer[offset] === 0x50 && buffer[offset + 1] === 0x4b && buffer[offset + 2] === 0x05 && buffer[offset + 3] === 0x06) {
      return offset;
    }
  }
  return -1;
}

function parseZipEntries(buffer) {
  const eocdrOffset = findEOCDR(buffer);
  if (eocdrOffset < 0) {
    fail('Unable to locate End of Central Directory Record in zip file.');
  }

  const totalEntries = buffer.readUInt16LE(eocdrOffset + 10);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdrOffset + 16);
  const entries = [];
  let cursor = centralDirectoryOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    const signature = buffer.readUInt32LE(cursor);
    if (signature !== 0x02014b50) {
      fail(`Invalid central directory signature at offset ${cursor}.`);
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraFieldLength = buffer.readUInt16LE(cursor + 30);
    const fileCommentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const fileName = buffer.slice(cursor + 46, cursor + 46 + fileNameLength).toString('utf8');

    entries.push({
      fileName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor += 46 + fileNameLength + extraFieldLength + fileCommentLength;
  }

  return entries;
}

function normalizeEntryName(name) {
  return name.replace(/^\.\//, '').replace(/\\/g, '/');
}

function extractEntry(buffer, entry) {
  const localHeaderSignature = buffer.readUInt32LE(entry.localHeaderOffset);
  if (localHeaderSignature !== 0x04034b50) {
    fail(`Invalid local file header signature for entry ${entry.fileName}.`);
  }

  const fileNameLength = buffer.readUInt16LE(entry.localHeaderOffset + 26);
  const extraFieldLength = buffer.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + fileNameLength + extraFieldLength;
  const compressedData = buffer.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return compressedData.toString('utf8');
  }
  if (entry.compressionMethod === 8) {
    return inflateRawSync(compressedData).toString('utf8');
  }

  fail(`Unsupported compression method ${entry.compressionMethod} for entry ${entry.fileName}.`);
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function requireSnippet(html, snippet) {
  if (!html.includes(snippet)) {
    fail(`Required public site content missing: ${snippet}`);
  }
}

function requireEntry(entries, fileName) {
  if (!entries.some((entry) => entry.fileName === fileName)) {
    fail(`ZIP archive does not contain ${fileName} at the top level.`);
  }
}

function validatePublicStructure(html, metadata) {
  [
    'Home',
    'Mission',
    'Projects',
    'Roadmap',
    'Public Notices',
    'Documentation',
    'Downloads',
    'Return technological sovereignty to individuals by building governed software, engineering systems, and local-first infrastructure that maximize human capability rather than platform dependence.',
    'Solomon',
    'CodeGen',
    'Fabrication',
    'CRM',
    'Digital Twins',
    'Titan (future)',
    'Available today',
    'In development',
    'Future research',
    'Summary',
    'Evidence',
    'Potential Benefits',
    'Potential Risks',
    'Open Questions',
    'Publication Date',
    'This is not a blog.',
    'Ronin Inc. also conducts private sovereign computing research.',
    'Controlled Windows customer-test',
    'Solomon Windows installer',
    'Unsigned installer warning',
    '90-day trial activation token',
    'Device Activation',
    'Release Notes',
    'CodeGen proof artifacts',
    'REAL_APPROVED_INTERNET_FETCH_PROVEN',
    'ONLINE_VALIDATION_PROOF_PASS',
    'EXTERNAL_PROVIDER_REASONING_CONFIG_HOLD',
    metadata.buildId,
  ].forEach((snippet) => requireSnippet(html, snippet));

  if (/Kingmaker/i.test(html)) {
    fail('Public site must not expose Kingmaker by name.');
  }
  if (/REAL_APPROVED_INTERNET_FETCH_UNPROVEN/i.test(html)) {
    fail('Public site contains stale unproven internet-fetch hold text.');
  }
  if (/ONLINE_VALIDATION_PROOF_UNPROVEN/i.test(html)) {
    fail('Public site contains stale provider-key-as-online-validation hold text.');
  }
  if (/index-CH0HgECa\.js/i.test(html)) {
    fail('Public site contains stale cached Vite asset reference.');
  }

  if (!/Titan \(future\)[\s\S]{0,400}not implemented, not active runtime/i.test(html)) {
    fail('Titan must be disclosed only as future and inactive.');
  }
}

function validateHTML(html, expectedSha, expectedUrl, metadata) {
  if (html.includes('example.com')) {
    fail('Downloaded HTML contains forbidden example.com text.');
  }

  validatePublicStructure(html, metadata);

  const hashMatches = [...html.matchAll(/\b([a-f0-9]{64})\b/g)].map((match) => match[1]);
  if (hashMatches.length !== 1) {
    fail(`Expected exactly one SHA256 hash in HTML, found ${hashMatches.length}.`);
  }
  if (hashMatches[0] !== expectedSha) {
    fail(`Displayed SHA256 hash ${hashMatches[0]} does not match expected metadata ${expectedSha}.`);
  }

  const exeLinks = [...html.matchAll(/href=["']([^"']+\.exe)["']/gi)].map((match) => match[1]);
  if (exeLinks.length !== 1) {
    fail(`Expected exactly one executable href in HTML, found ${exeLinks.length}.`);
  }
  if (exeLinks[0] !== expectedUrl) {
    fail(`Executable download URL ${exeLinks[0]} does not match expected ${expectedUrl}.`);
  }

  const releaseLinkPattern = /https:\/\/github\.com\/ronininc\/solomon-releases\/releases\/download\/[^"']+\/Solomon-Setup-[^"']+\.exe(?=["'])/g;
  const releaseLinks = [...html.matchAll(releaseLinkPattern)].map((match) => match[0]);
  if (releaseLinks.length !== 1) {
    fail(`Expected exactly one release-specific GitHub URL in HTML, found ${releaseLinks.length}.`);
  }
  if (releaseLinks[0] !== expectedUrl) {
    fail(`Release URL ${releaseLinks[0]} does not match expected ${expectedUrl}.`);
  }

  const staleReleaseLinks = releaseLinks.filter((link) => link !== expectedUrl);
  if (staleReleaseLinks.length > 0) {
    fail(`Found stale release links in HTML: ${staleReleaseLinks.join(', ')}`);
  }
}

const [zipArg, metadataArg] = process.argv.slice(2);
const zipPath = zipArg || 'ronininc_solomon_FINAL_cloudflare_deploy.zip';
const metadataPath = metadataArg || 'solomon-release-metadata.json';

let metadata;
try {
  metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
} catch (error) {
  fail(`Unable to read metadata file ${metadataPath}: ${error.message}`);
}

const { version, sha256, buildId } = metadata;
if (typeof version !== 'string' || version.length === 0) {
  fail('Release metadata version is missing or invalid.');
}
if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
  fail('Release metadata sha256 is missing or invalid.');
}
if (typeof buildId !== 'string' || buildId.length === 0) {
  fail('Release metadata buildId is missing or invalid.');
}

const expectedUrl = `https://github.com/ronininc/solomon-releases/releases/download/SOLOMON_v1_CONTROLLED_RELEASE/Solomon-Setup-${encodeURIComponent(version)}.exe`;
const localInstallerPath = `desktop/dist/Solomon-Setup-${version}.exe`;
if (existsSync(localInstallerPath)) {
  const installerSha = sha256File(localInstallerPath);
  if (installerSha !== sha256) {
    fail(`Release metadata SHA ${sha256} does not match current installer ${localInstallerPath} SHA ${installerSha}.`);
  }
}
if (existsSync('solomon-build.json')) {
  const buildInfo = JSON.parse(readFileSync('solomon-build.json', 'utf8'));
  if (buildInfo.buildId && buildInfo.buildId !== buildId) {
    fail(`Release metadata buildId ${buildId} does not match current packaged buildId ${buildInfo.buildId}.`);
  }
}

let zipBuffer;
try {
  zipBuffer = readFileSync(zipPath);
} catch (error) {
  fail(`Unable to read ZIP file ${zipPath}: ${error.message}`);
}

const normalizedEntries = parseZipEntries(zipBuffer).map((entry) => ({
  ...entry,
  fileName: normalizeEntryName(entry.fileName),
}));

['index.html', 'manifest.json', '_headers', '_redirects', 'release-notes.html']
  .forEach((entryName) => requireEntry(normalizedEntries, entryName));

const forbiddenEntries = normalizedEntries.filter((entry) => /\.(exe|msi|zip)$/i.test(entry.fileName));
if (forbiddenEntries.length > 0) {
  fail(`Forbidden artifact types found inside ZIP: ${forbiddenEntries.map((entry) => entry.fileName).join(', ')}`);
}

const indexEntry = normalizedEntries.find((entry) => entry.fileName === 'index.html');
const html = extractEntry(zipBuffer, indexEntry);
const manifestEntry = normalizedEntries.find((entry) => entry.fileName === 'manifest.json');
const manifest = JSON.parse(extractEntry(zipBuffer, manifestEntry));
if (manifest.buildId !== buildId || manifest.version !== version) {
  fail('manifest.json build metadata does not match release metadata.');
}
const headersEntry = normalizedEntries.find((entry) => entry.fileName === '_headers');
const headers = extractEntry(zipBuffer, headersEntry);
if (!/Cache-Control:\s*no-store/i.test(headers)) {
  fail('_headers does not enforce no-store cache behavior.');
}
const redirectsEntry = normalizedEntries.find((entry) => entry.fileName === '_redirects');
const redirects = extractEntry(zipBuffer, redirectsEntry);
['/downloads', '/public-notices', '/documentation'].forEach((route) => {
  if (!redirects.includes(route)) fail(`_redirects missing ${route}.`);
});
const releaseNotesEntry = normalizedEntries.find((entry) => entry.fileName === 'release-notes.html');
const releaseNotes = extractEntry(zipBuffer, releaseNotesEntry);
if (!releaseNotes.includes(sha256) || !releaseNotes.includes(buildId)) {
  fail('release-notes.html does not include release SHA and build ID.');
}

validateHTML(html, sha256, expectedUrl, metadata);

console.log(`[release-cloudflare-validate] Passed validation for version ${version}, build ${buildId}, and SHA256 ${sha256}.`);
