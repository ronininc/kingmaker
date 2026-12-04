const { readdirSync, readFileSync, statSync, utimesSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

function listEntries(basePath) {
  const entries = readdirSync(basePath, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  const results = [];
  for (const entry of entries) {
    const fullPath = join(basePath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listEntries(fullPath));
      results.push(fullPath);
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

module.exports = async function afterPack(context) {
  const stampPath = join(context.packager.projectDir, 'solomon-build.json');
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
  const builtAt = new Date(stamp.builtAt);

  if (Number.isNaN(builtAt.getTime())) {
    throw new Error(`Invalid builtAt in ${stampPath}`);
  }

  const appOutDir = context.appOutDir;
  if (!appOutDir || !statSync(appOutDir).isDirectory()) {
    throw new Error(`afterPack could not access appOutDir: ${appOutDir}`);
  }

  for (const entry of listEntries(appOutDir)) {
    utimesSync(entry, builtAt, builtAt);
  }
  utimesSync(appOutDir, builtAt, builtAt);

  const releaseSigningMode = String(process.env.SOLOMON_RELEASE_SIGNING || 'local-unsigned').trim().toLowerCase();
  if (process.platform === 'darwin' && releaseSigningMode === 'local-unsigned') {
    const productFilename = context.packager.appInfo.productFilename;
    const appPath = join(appOutDir, `${productFilename}.app`);
    const entitlementsPath = join(context.packager.projectDir, 'desktop', 'entitlements.mac.plist');
    const signed = spawnSync('codesign', [
      '--force',
      '--deep',
      '--sign', '-',
      '--timestamp=none',
      '--options', 'runtime',
      '--entitlements', entitlementsPath,
      appPath,
    ], { stdio: 'inherit' });
    if (signed.error) throw signed.error;
    if ((signed.status ?? 1) !== 0) {
      throw new Error(`Free private macOS ad-hoc signing failed for ${appPath}`);
    }

    const verified = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' });
    if (verified.error) throw verified.error;
    if ((verified.status ?? 1) !== 0) {
      throw new Error(`Private macOS package signature verification failed for ${appPath}`);
    }
  }
};
