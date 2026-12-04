# DRAFT — NOT SHIPPED, NOT TESTED, NOT RUN ON WINDOWS.
# Lane C draft (Kingmaker 4.4 Phase 0.2) closing a verified gap:
# windows/install-armor.ps1 can REGISTER and START the vaultd tasks,
# and the README documents removal, but the armor tree ships NO
# Windows owner door for start / stop / status of the installed
# daemon. This script is that door, modeled on the native controls
# the other platforms use (systemctl / launchctl) plus vaultd's own
# status call as the health proof, mirroring the Linux installer's
# verify_started() discipline ("active alone is not the proof").
#
# It changes nothing about registration; use install-armor.ps1 to
# install or re-register, and Unregister-ScheduledTask (documented
# in the README) to remove.
#
# Usage (elevated PowerShell for the boot task; the logon fallback
# needs no elevation):
#   powershell -ExecutionPolicy Bypass -File .\DRAFT-windows-vaultd-service-control.ps1 -Action status
#   powershell -ExecutionPolicy Bypass -File .\DRAFT-windows-vaultd-service-control.ps1 -Action start|stop|restart [-LogonTask]
#
# OPEN ITEM it cannot close by itself: vaultd's Windows transport is
# unverified (see WINDOWS-TRANSPORT-DESIGN.md in this lane). The
# -Action status path therefore reports BOTH the task state and,
# when Node can reach the daemon, vaultd's own status answer — and
# says plainly when only the first was obtainable.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('start', 'stop', 'restart', 'status')]
  [string]$Action,
  [switch]$LogonTask
)
$ErrorActionPreference = 'Stop'

$taskBoot  = 'ScriptureArmorVaultd'
$taskLogon = 'ScriptureArmorVaultdLogon'
$taskName  = if ($LogonTask) { $taskLogon } else { $taskBoot }

$ownerHome   = $env:USERPROFILE
$identityDir = Join-Path $ownerHome '.scripture-armor'

function Get-VaultdStatus {
  # vaultd's own status answer, via the stock client. Returns $null
  # when the daemon does not answer (not running, or transport not
  # yet proven on this host) — the caller prints that distinction.
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { return $null }
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  $repo = Split-Path -Parent $scriptDir
  $vaultd = Join-Path $repo 'vaultd.mjs'
  if (-not (Test-Path $vaultd)) { return $null }
  try {
    $out = & $nodeCmd.Source $vaultd status --identity-dir $identityDir 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) { return ($out | Out-String).Trim() }
  } catch { }
  return $null
}

$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task) {
  Write-Host "no task named $taskName is registered — run windows\install-armor.ps1 first."
  exit 1
}

switch ($Action) {
  'start' {
    Start-ScheduledTask -TaskName $taskName
    Write-Host "[done] task started: $taskName"
  }
  'stop' {
    Stop-ScheduledTask -TaskName $taskName
    Write-Host "[done] task stopped: $taskName (the task stays registered; it will start again at its trigger)"
  }
  'restart' {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskName $taskName
    Write-Host "[done] task restarted: $taskName"
  }
  'status' {
    $info = Get-ScheduledTaskInfo -TaskName $taskName
    Write-Host "task:            $taskName"
    Write-Host "state:           $($task.State)"
    Write-Host "last run:        $($info.LastRunTime)"
    Write-Host "last result:     $($info.LastTaskResult)"
    $vs = Get-VaultdStatus
    if ($vs) {
      Write-Host "vaultd status:   $vs"
    } else {
      Write-Host 'vaultd status:   NOT ANSWERING (task state above is the only proof; if the task'
      Write-Host '                 shows Running while vaultd does not answer, the Windows transport'
      Write-Host '                 is the suspect — see the design note in the 4.4 Lane C report.)'
    }
  }
}
