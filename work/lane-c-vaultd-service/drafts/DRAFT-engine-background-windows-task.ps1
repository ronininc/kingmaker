# DRAFT — NOT SHIPPED, NOT TESTED, NOT RUN ON WINDOWS.
# Lane C draft (Kingmaker 4.4 Phase 0.2, acceptance item d).
#
# What this is: the WINDOWS equivalent sketch for the engine's
# macOS-only background-enable (lib/background.mjs — SMAppService
# Login Item; `kingmaker background enable|disable|status`).
# background.mjs has no platform branch; on Windows it can only
# return "not-installed". No Windows equivalent exists today.
#
# macOS semantics being matched: register the Kingmaker entry to
# start AT LOGON, in the owner's session, explicit + reversible,
# no elevation, no privileged helper. The Windows-native
# expression is an AtLogOn scheduled task running as the owner
# with an Interactive principal — the same fallback shape the
# armor Windows installer already uses for its logon task
# (ScriptureArmorVaultdLogon), NOT its boot task: background
# mode is a session posture, not a boot daemon.
#
# Intended wiring (engine side, not in this draft): a win32 branch
# of runBackgroundCommand() in lib/background.mjs —
#   enable  -> Register-ScheduledTask (this file's registration)
#   disable -> Unregister-ScheduledTask -TaskName KingmakerBackground
#   status  -> Get-ScheduledTask state mapped onto the existing
#              status vocabulary (enabled / not-registered)
# Placeholders __KINGMAKER_ENTRY__ / __WORKING_DIR__ stand for the
# installed Windows unit's entry command, which the 4.3 Windows
# packaging defines; this draft does not invent it.
#
# Usage sketch (owner session, no elevation):
#   powershell -ExecutionPolicy Bypass -File .\DRAFT-engine-background-windows-task.ps1
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$taskName = 'KingmakerBackground'
$owner    = [Security.Principal.WindowsIdentity]::GetCurrent().Name

$action    = New-ScheduledTaskAction -Execute '__KINGMAKER_ENTRY__' -WorkingDirectory '__WORKING_DIR__'
$trigger   = New-ScheduledTaskTrigger -AtLogOn -User $owner
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "[done] scheduled task registered: $taskName (AtLogOn, runs as $owner)"
Write-Host 'remove with: Unregister-ScheduledTask -TaskName KingmakerBackground -Confirm:$false'
