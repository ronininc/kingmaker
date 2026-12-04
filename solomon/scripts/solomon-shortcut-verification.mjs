import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'windows-shortcut-verification-report.json');
const cleanInstallReportPath = path.join(proofDir, 'clean-install-report.json');

function writeReport(report) {
  fs.mkdirSync(proofDir, { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

function normalize(value) {
  return path.resolve(String(value || '')).toLowerCase();
}

function readCleanInstallReport() {
  if (!fs.existsSync(cleanInstallReportPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cleanInstallReportPath, 'utf8'));
  } catch {
    return null;
  }
}

function readWindowsShortcuts() {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = [Environment]::GetFolderPath('StartMenu')
$items = @()
if (Test-Path $desktop) {
  $items += Get-ChildItem -LiteralPath $desktop -Filter '*Solomon*.lnk' -File -ErrorAction SilentlyContinue
}
if (Test-Path $startMenu) {
  $items += Get-ChildItem -LiteralPath $startMenu -Filter '*Solomon*.lnk' -File -Recurse -ErrorAction SilentlyContinue
}
$items | ForEach-Object {
  $shortcut = $shell.CreateShortcut($_.FullName)
  [PSCustomObject]@{
    path = $_.FullName
    targetPath = $shortcut.TargetPath
    arguments = $shortcut.Arguments
    workingDirectory = $shortcut.WorkingDirectory
    iconLocation = $shortcut.IconLocation
    folder = if ($_.FullName.StartsWith($desktop, [StringComparison]::OrdinalIgnoreCase)) { 'Desktop' } else { 'StartMenu' }
  }
} | ConvertTo-Json -Depth 5
`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `PowerShell shortcut inspection failed with ${result.status}`).trim());
  }
  const raw = result.stdout.trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

const cleanInstall = readCleanInstallReport();
const expectedExe = cleanInstall?.installDir ? path.join(cleanInstall.installDir, 'Solomon.exe') : null;
const expectedExeExists = expectedExe ? fs.existsSync(expectedExe) : false;
const shortcuts = process.platform === 'win32' ? readWindowsShortcuts() : [];
const expectedNormalized = expectedExe ? normalize(expectedExe) : '';

const matching = shortcuts.filter((shortcut) => normalize(shortcut.targetPath) === expectedNormalized);
const desktopMatch = matching.find((shortcut) => shortcut.folder === 'Desktop');
const startMenuMatch = matching.find((shortcut) => shortcut.folder === 'StartMenu');
const staleDevShortcuts = shortcuts.filter((shortcut) => {
  const target = normalize(shortcut.targetPath);
  const args = String(shortcut.arguments || '').toLowerCase();
  return target.includes('\\desktop\\dist\\')
    || target.includes('\\desktop\\main.mjs')
    || target.endsWith('\\node.exe')
    || target.endsWith('\\npm.cmd')
    || args.includes('desktop/main.mjs')
    || args.includes('vite');
});

function iconOk(shortcut) {
  if (!shortcut) return false;
  const icon = String(shortcut.iconLocation || '').trim();
  if (!icon) return true;
  const iconPath = icon.split(',')[0].replace(/^"|"$/g, '');
  const normalizedIcon = normalize(iconPath);
  return normalizedIcon === expectedNormalized || normalizedIcon.endsWith('\\solomon.ico') || fs.existsSync(iconPath);
}

const checks = [
  {
    name: 'clean install proof present',
    passed: cleanInstall?.status === 'CLEAN_INSTALL_PASS' && expectedExeExists,
    detail: expectedExe ?? 'missing clean-install-report.json',
  },
  {
    name: 'Desktop shortcut target',
    passed: Boolean(desktopMatch),
    detail: desktopMatch?.path ?? 'No Desktop Solomon shortcut pointed at the clean installed Solomon.exe',
  },
  {
    name: 'Start Menu shortcut target',
    passed: Boolean(startMenuMatch),
    detail: startMenuMatch?.path ?? 'No Start Menu Solomon shortcut pointed at the clean installed Solomon.exe',
  },
  {
    name: 'shortcut icon',
    passed: iconOk(desktopMatch) && iconOk(startMenuMatch),
    detail: `desktop=${desktopMatch?.iconLocation || 'executable default'}, startMenu=${startMenuMatch?.iconLocation || 'executable default'}`,
  },
  {
    name: 'no stale dev shortcut',
    passed: staleDevShortcuts.length === 0,
    detail: staleDevShortcuts.map((shortcut) => `${shortcut.path} -> ${shortcut.targetPath} ${shortcut.arguments || ''}`).join('; ') || 'none',
  },
];

const blockers = checks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.detail}`);
const report = {
  status: blockers.length === 0 ? 'WINDOWS_SHORTCUT_VERIFICATION_PASS' : 'WINDOWS_SHORTCUT_VERIFICATION_BLOCKED',
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  reportPath,
  expectedExe,
  expectedExeExists,
  shortcuts,
  matchingShortcuts: matching,
  checks,
  blockers,
  repairDoctrine: 'This verifier reads Windows shell shortcuts and fails closed. Installer shortcut generation is repaired through electron-builder NSIS config; this script does not silently rewrite the operator Desktop or Start Menu.',
};

writeReport(report);

if (blockers.length > 0) {
  console.log(`WINDOWS_SHORTCUT_VERIFICATION_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`WINDOWS_SHORTCUT_VERIFICATION_PASS: ${reportPath}`);
