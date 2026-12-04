import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const installerPath = join(process.cwd(), 'desktop', 'dist', 'Solomon-Setup-1.0.0.exe');
const buildJsonPath = join(process.cwd(), 'solomon-build.json');
const metadataPath = join(process.cwd(), 'solomon-release-metadata.json');

console.log('[release-build] Computing SHA256 for installer...');
const fileBuffer = readFileSync(installerPath);
const hash = createHash('sha256');
hash.update(fileBuffer);
const sha256 = hash.digest('hex');

console.log(`[release-build] SHA256: ${sha256}`);

const buildData = JSON.parse(readFileSync(buildJsonPath, 'utf8'));
const metadata = {
  version: buildData.version || '1.0.0',
  sha256,
  buildId: buildData.buildId,
  builtAt: buildData.builtAt,
  ref: buildData.ref
};

writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
console.log(`[release-build] Release metadata written to ${metadataPath}`);