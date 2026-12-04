import { createHash } from 'crypto';
import { readFileSync, unlinkSync } from 'fs';
import { execSync } from 'child_process';
import { join } from 'path';

const releaseTag = 'SOLOMON_v1_CONTROLLED_RELEASE';
const repo = 'ronininc/solomon-releases';
const filename = 'Solomon-Setup-1.0.0.exe';
const downloadUrl = `https://github.com/${repo}/releases/download/${releaseTag}/${filename}`;
const tempPath = join(process.cwd(), 'temp-installer.exe');
const metadataPath = join(process.cwd(), 'solomon-release-metadata.json');

console.log(`[release-verify-win] Downloading public installer from ${downloadUrl}...`);

try {
  execSync(`curl -L -o "${tempPath}" "${downloadUrl}"`, { stdio: 'inherit' });
} catch (error) {
  console.error('[release-verify-win] Download failed.');
  process.exit(1);
}

console.log('[release-verify-win] Computing SHA256 of downloaded file...');
const fileBuffer = readFileSync(tempPath);
const hash = createHash('sha256');
hash.update(fileBuffer);
const downloadedSha256 = hash.digest('hex');

const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
const expectedSha256 = metadata.sha256;

console.log(`Downloaded SHA256: ${downloadedSha256}`);
console.log(`Expected SHA256: ${expectedSha256}`);

if (downloadedSha256 === expectedSha256) {
  console.log('[release-verify-win] SHA256 matches. Verification successful.');
} else {
  console.error('[release-verify-win] SHA256 mismatch. Verification failed.');
  unlinkSync(tempPath);
  process.exit(1);
}

unlinkSync(tempPath);