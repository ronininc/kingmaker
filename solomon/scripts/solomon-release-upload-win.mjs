import { execSync } from 'child_process';
import { join } from 'path';

const installerPath = join(process.cwd(), 'desktop', 'dist', 'Solomon-Setup-1.0.0.exe');
const releaseTag = 'SOLOMON_v1_CONTROLLED_RELEASE';
const repo = 'ronininc/solomon-releases';

console.log(`[release-upload-win] Uploading installer to ${repo} release ${releaseTag}...`);

try {
  execSync(`gh release upload ${releaseTag} "${installerPath}" --clobber --repo ${repo}`, { stdio: 'inherit' });
  console.log('[release-upload-win] Upload successful.');
} catch (error) {
  console.error('[release-upload-win] Upload failed. Check authentication and permissions.');
  process.exit(1);
}