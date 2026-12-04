# install.ps1 — the K Office unit's own install step (Windows), run by the install shim
# (~/workspace/npm-packages/k-office) AFTER every file of the unit has been hash-verified
# against the release manifest. The shim extracts the unit to staging and runs this script
# with the staging root as cwd and K_OFFICE_INSTALL_ROOT naming the destination.
#
# It places the verified tree at the install root and drops a k-office.cmd launcher beside
# it. The office folder (seat tokens, ledger, entitlement, owner grant) is per-install
# state that lives elsewhere and is never written by an install or an update.
$ErrorActionPreference = 'Stop'
$Root = $env:K_OFFICE_INSTALL_ROOT
if (-not $Root) { throw 'K_OFFICE_INSTALL_ROOT is not set — the install shim provides it' }
$Src = Split-Path -Parent $MyInvocation.MyCommand.Path
New-Item -ItemType Directory -Force -Path $Root | Out-Null
Copy-Item -Path (Join-Path $Src '*') -Destination $Root -Recurse -Force
$cmdPath = Join-Path $Root 'k-office.cmd'
"@echo off`r`nnode `"%~dp0bin\k-office.mjs`" %*" | Out-File -FilePath $cmdPath -Encoding ascii
Write-Host "K Office program installed at $Root"
Write-Host "CLI launcher: $cmdPath — try: k-office.cmd status"
