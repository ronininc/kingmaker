import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'installer-branding-report.json');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8'));
}

function fileProof(relativePath) {
  const fullPath = path.join(root, relativePath);
  const exists = fs.existsSync(fullPath);
  const sizeBytes = exists ? fs.statSync(fullPath).size : 0;
  return { relativePath, fullPath, exists, sizeBytes, pass: exists && sizeBytes > 0 };
}

function writeReport(report) {
  fs.mkdirSync(proofDir, { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

const packageJson = readJson('package.json');
const build = packageJson.build ?? {};
const nsis = build.nsis ?? {};
const win = build.win ?? {};

const assets = {
  installerIcon: fileProof(nsis.installerIcon ?? ''),
  uninstallerIcon: fileProof(nsis.uninstallerIcon ?? ''),
  installerHeaderIcon: fileProof(nsis.installerHeaderIcon ?? ''),
  winIcon: fileProof(win.icon ?? ''),
  siteBrand: fileProof('app/public/solomon-brand.jpg'),
  sitePreview: fileProof('app/public/solomon-preview.png'),
  siteIcon: fileProof('app/public/solomon.ico'),
};

const checks = [
  {
    name: 'product identity',
    passed: build.productName === 'Solomon' && build.appId === 'com.ronin.solomon',
    detail: `productName=${build.productName ?? 'missing'}, appId=${build.appId ?? 'missing'}`,
  },
  {
    name: 'Windows executable icon',
    passed: assets.winIcon.pass,
    detail: win.icon ?? 'missing',
  },
  {
    name: 'NSIS installer icon',
    passed: assets.installerIcon.pass,
    detail: nsis.installerIcon ?? 'missing',
  },
  {
    name: 'NSIS uninstaller icon',
    passed: assets.uninstallerIcon.pass,
    detail: nsis.uninstallerIcon ?? 'missing',
  },
  {
    name: 'NSIS header icon',
    passed: assets.installerHeaderIcon.pass,
    detail: nsis.installerHeaderIcon ?? 'missing',
  },
  {
    name: 'Desktop shortcut configured',
    passed: nsis.createDesktopShortcut === true,
    detail: `createDesktopShortcut=${String(nsis.createDesktopShortcut)}`,
  },
  {
    name: 'Start Menu shortcut configured',
    passed: nsis.createStartMenuShortcut === true && nsis.shortcutName === 'Solomon',
    detail: `createStartMenuShortcut=${String(nsis.createStartMenuShortcut)}, shortcutName=${nsis.shortcutName ?? 'missing'}`,
  },
  {
    name: 'Solomon/Ronin site assets present',
    passed: assets.siteBrand.pass && assets.sitePreview.pass && assets.siteIcon.pass,
    detail: 'app/public/solomon-brand.jpg, solomon-preview.png, and solomon.ico are present',
  },
];

const blockers = checks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.detail}`);
const report = {
  status: blockers.length === 0 ? 'INSTALLER_BRANDING_PASS' : 'INSTALLER_BRANDING_BLOCKED',
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  reportPath,
  doctrine: 'Installer branding proof checks existing Solomon/Ronin site assets and electron-builder NSIS icon/shortcut wiring. It does not claim notarization or external release readiness.',
  assets,
  checks,
  blockers,
};

writeReport(report);

if (blockers.length > 0) {
  console.log(`INSTALLER_BRANDING_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`INSTALLER_BRANDING_PASS: ${reportPath}`);
