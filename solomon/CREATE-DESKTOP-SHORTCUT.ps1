# ============================================================
# CREATE-DESKTOP-SHORTCUT.ps1
# Solomon Runtime -- Desktop Shortcut Creator
#
# Run once after extraction to place a Solomon shortcut
# on the Windows Desktop using the Solomon icon.
#
# Usage:
#   Right-click -> Run with PowerShell
#   OR from terminal:
#   powershell -ExecutionPolicy Bypass -File CREATE-DESKTOP-SHORTCUT.ps1
# ============================================================

$ErrorActionPreference = 'Stop'

# Resolve paths relative to this script's location (works from any extraction folder)
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$batFile   = Join-Path $scriptDir 'START-SOLOMON.bat'
$iconFile  = Join-Path $scriptDir 'assets\solomon.ico'
$desktop   = [Environment]::GetFolderPath('Desktop')
$shortcut  = Join-Path $desktop 'Solomon Runtime.lnk'

if (-not (Test-Path $batFile)) {
    Write-Host ''
    Write-Host '  ERROR: START-SOLOMON.bat not found in:' -ForegroundColor Red
    Write-Host "  $scriptDir" -ForegroundColor Red
    Write-Host ''
    Write-Host '  Run this script from the extracted Solomon folder.' -ForegroundColor Yellow
    Write-Host ''
    Read-Host 'Press Enter to exit'
    exit 1
}

$shell = New-Object -ComObject WScript.Shell
$lnk   = $shell.CreateShortcut($shortcut)

$lnk.TargetPath       = $batFile
$lnk.WorkingDirectory = $scriptDir
$lnk.Description      = 'Solomon Governance Runtime by Ronin Inc'
$lnk.WindowStyle      = 1

if (Test-Path $iconFile) {
    $lnk.IconLocation = "$iconFile,0"
} else {
    Write-Host '  Note: solomon.ico not found -- shortcut created without custom icon.' -ForegroundColor Yellow
}

$lnk.Save()

Write-Host ''
Write-Host '  ============================================================' -ForegroundColor DarkGray
Write-Host '   Solomon Runtime shortcut created on your Desktop.' -ForegroundColor Cyan
Write-Host ''
Write-Host "   Double-click 'Solomon Runtime' on your Desktop to launch." -ForegroundColor White
Write-Host '  ============================================================' -ForegroundColor DarkGray
Write-Host ''
Read-Host 'Press Enter to close'
