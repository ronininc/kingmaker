# solomon-doctor.ps1 - Windows health check for a built Solomon checkout.
# Run from the repository root:  npm run solomon:doctor
#
# Checks: server build, connectivity self-test, full server proof, build:all, and the runtime
# manifest. The Windows installer / win-unpacked checks only apply after `npm run package:win`;
# before that they are reported as NOT BUILDING YET (not failures).
$ErrorActionPreference = "Continue"
$fail = 0
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($name, [scriptblock]$cmd) {
  Write-Host "`n=== $name ==="
  & $cmd
  if ($LASTEXITCODE -ne 0) {
    Write-Host "FAIL: $name"
    $script:fail++
  } else {
    Write-Host "PASS: $name"
  }
}

$tsxCli = Join-Path $root "server\node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path $tsxCli)) {
  Write-Host "FAIL: server dependencies are missing ($tsxCli). Run: npm --prefix server ci"
  Write-Host "`nSOLOMON DOCTOR: FAIL (1 issue(s))"
  exit 1
}

Step "Server build" { npm --prefix server run build }
# Uses the server's own pinned tsx, not npx: the repo root has no tsx, so npx would prompt to download one.
Step "Connectivity selftest" { node --experimental-sqlite "$tsxCli" (Join-Path $root "tests\connectivity-governance.ts") }
Step "Full server proof" { npm --prefix server run test:all }
Step "Build all" { npm run build:all }

Write-Host "`n=== Artifact presence ==="
$version = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
$installerName = "Solomon-Setup-$version.exe"
$installer = Test-Path (Join-Path $root "desktop\dist\$installerName")
$unpacked = Test-Path (Join-Path $root "desktop\dist\win-unpacked")
$manifest = Test-Path (Join-Path $root "desktop\build\runtime\solomon-update-manifest.json")

Write-Host "Runtime manifest: $manifest"
if (!$manifest) { $fail++ }

if ($installer -and $unpacked) {
  Write-Host "Installer ($installerName): True"
  Write-Host "Win-unpacked: True"
} elseif ($installer -or $unpacked) {
  Write-Host "Installer ($installerName): $installer"
  Write-Host "Win-unpacked: $unpacked"
  Write-Host "FAIL: the Windows package is incomplete - run: npm run package:win"
  $fail++
} else {
  Write-Host "Installer ($installerName): NOT BUILT YET - run 'npm run package:win' to build and check it."
}

if ($fail -eq 0) {
  Write-Host "`nSOLOMON DOCTOR: PASS"
  exit 0
} else {
  Write-Host "`nSOLOMON DOCTOR: FAIL ($fail issue(s))"
  exit 1
}
