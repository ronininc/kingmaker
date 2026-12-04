@echo off
setlocal
title Solomon - Stop Services

:: ==========================================================================
:: STOP-SOLOMON.bat
:: 1. Asks a running Solomon launcher (port 4000) to stop its services and
::    exit, using the launcher's own per-launch token.
:: 2. Anything still LISTENING on 3001 / 4000 / 5173 is stopped ONLY when it
::    is node.exe / electron.exe running from THIS Solomon folder. Any other
::    program on those ports is reported and left alone.
:: Usage: STOP-SOLOMON.bat          (interactive)
::        STOP-SOLOMON.bat /quiet   (used by START-SOLOMON.bat)
:: Exit code 0 = ports free, 1 = a port is held by another program.
:: ==========================================================================

set "SOLOMON_ROOT=%~dp0"
set "SOLOMON_BAT=%~f0"
set "SOLOMON_STOP_QUIET=0"
if /i "%~1"=="/quiet" set "SOLOMON_STOP_QUIET=1"

if "%SOLOMON_STOP_QUIET%"=="0" (
  echo.
  echo  Stopping Solomon services...
  echo.
)

where powershell >nul 2>&1
if errorlevel 1 (
  echo  ERROR: Windows PowerShell was not found, so Solomon cannot check which
  echo  process owns its ports. Close the minimized "Solomon" window instead.
  if "%SOLOMON_STOP_QUIET%"=="0" pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$f=[IO.File]::ReadAllText($env:SOLOMON_BAT); $i=$f.IndexOf('#SOLOMON-PS'+'-BEGIN#'); if ($i -lt 0) { exit 3 }; Invoke-Expression $f.Substring($i)"
set "RC=%ERRORLEVEL%"

if "%SOLOMON_STOP_QUIET%"=="0" (
  echo.
  if "%RC%"=="0" (
    echo  [OK] Solomon services stopped.
  ) else (
    echo  Some ports are still in use by other programs - see the lines above.
  )
  echo.
  timeout /t 3 /nobreak >nul
)
exit /b %RC%

#SOLOMON-PS-BEGIN#
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$quiet = $env:SOLOMON_STOP_QUIET -eq '1'
$root = [IO.Path]::GetFullPath($env:SOLOMON_ROOT).TrimEnd('\')
# The same folder as it can appear on a command line: C:\x\TSS, C:/x/TSS, file:///C:/x%20y/TSS
$rootForms = @($root, ($root -replace '\\', '/'), ([Uri]::new($root + '\')).AbsoluteUri.TrimEnd('/'))
function Say($msg) { if (-not $quiet) { Write-Host " $msg" } }

# 1. A running Solomon launcher stops its own services (whole process tree) and exits.
$launcherPort = 4000
$isSolomonLauncher = $false
try {
  $page = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://localhost:$launcherPort/"
  if ($page.Content -match 'name="solomon-launcher-token" content="([0-9a-f]+)"') {
    $isSolomonLauncher = $true
    $token = $Matches[1]
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Method Post -Uri "http://localhost:$launcherPort/shutdown" -Headers @{ 'X-Solomon-Launcher-Token' = $token } | Out-Null
    Say 'Asked the Solomon launcher to stop its services and exit.'
    for ($n = 0; $n -lt 20; $n++) {
      if (-not (Get-NetTCPConnection -State Listen -LocalPort $launcherPort)) { break }
      Start-Sleep -Milliseconds 500
    }
  }
} catch {}

# 2. Whatever still LISTENS on a Solomon port: stop it only when it provably belongs to this folder.
if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
  Write-Host ' This Windows version has no Get-NetTCPConnection; nothing else was stopped.'
  exit 0
}
$blocked = 0
foreach ($port in @(3001, 4000, 5173)) {
  $owners = Get-NetTCPConnection -State Listen -LocalPort $port | Select-Object -ExpandProperty OwningProcess -Unique
  foreach ($procId in $owners) {
    if (-not $procId) { continue }
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$procId"
    $name = if ($p) { [string]$p.Name } else { "PID $procId" }
    $cmd = if ($p) { [string]$p.CommandLine } else { '' }
    $isNode = $name -ieq 'node.exe' -or $name -ieq 'electron.exe'
    $inRoot = $false
    foreach ($form in $rootForms) { if ($cmd.IndexOf($form, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $inRoot = $true } }
    $isOurLauncher = $port -eq $launcherPort -and $isSolomonLauncher -and $cmd -match 'launcher\.mjs'
    if ($isNode -and ($inRoot -or $isOurLauncher)) {
      Stop-Process -Id $procId -Force
      Say "Stopped Solomon process $procId ($name) on port $port."
    } else {
      Write-Host " Port $port is used by $name (PID $procId), which is not part of this Solomon folder."
      Write-Host "   It was NOT stopped. Close that program, then start Solomon again."
      $blocked++
    }
  }
}
if ($blocked -gt 0) { exit 1 }
exit 0
