@echo off
setlocal EnableDelayedExpansion
title Solomon - Starting...
cd /d "%~dp0"

set "ROOT=%~dp0"

echo.
echo  ================================================================
echo   SOLOMON  ^|  RONIN INC.  ^|  Starting...
echo  ================================================================
echo.

:: ==========================================================================
:: PREREQUISITE CHECKS
:: Any missing requirement runs Solomon-Setup.bat and then continues.
:: ==========================================================================

:: Node.js present
where node >nul 2>&1
if errorlevel 1 (
  echo  FAIL: Node.js not found.
  echo.
  echo  Solomon needs Node.js 22.13 or newer. Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download it from https://nodejs.org , then run START-SOLOMON.bat again.
  echo.
  pause
  exit /b 1
)

:: Node.js version: 22.13 or newer
for /f "tokens=*" %%v in ('node --version 2^>^&1') do set "NODE_VER=%%v"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >nul 2>&1
if errorlevel 1 (
  echo  FAIL: Solomon needs Node.js 22.13 or newer ^(this computer has !NODE_VER!^).
  echo.
  echo  Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download it from https://nodejs.org , then run START-SOLOMON.bat again.
  echo.
  pause
  exit /b 1
)
echo  Node: !NODE_VER!

:: First-run setup: dependencies, console bundle, server\.env
set "NEED_SETUP=0"
if not exist "!ROOT!server\node_modules\tsx\dist\cli.mjs" set "NEED_SETUP=1"
if not exist "!ROOT!app\node_modules" set "NEED_SETUP=1"
if not exist "!ROOT!server\.env" set "NEED_SETUP=1"
if "!NEED_SETUP!"=="1" (
  echo  First-run setup is required. Running Solomon-Setup.bat...
  echo.
  call "!ROOT!Solomon-Setup.bat" /from-start
  if errorlevel 1 (
    echo.
    echo  Setup did not finish, so Solomon was not started. See the messages above.
    echo.
    pause
    exit /b 1
  )
  echo  Setup finished. Continuing with the launch...
  echo.
)

:: launcher.mjs
if not exist "!ROOT!launcher.mjs" (
  echo.
  echo  FAIL: launcher.mjs not found in Solomon folder.
  echo.
  echo  The Solomon package may be incomplete. Re-extract and retry.
  echo.
  pause
  exit /b 1
)

:: ==========================================================================
:: STOP A PREVIOUS SOLOMON RUN
:: STOP-SOLOMON.bat asks a running launcher to stop, then stops only
:: LISTENING node.exe processes from THIS folder on 3001 / 4000 / 5173.
:: Other programs on those ports are reported, never killed.
:: ==========================================================================
echo  Checking ports 3001 / 4000 / 5173...
call "!ROOT!STOP-SOLOMON.bat" /quiet
if errorlevel 1 (
  echo.
  echo  FAIL: a port Solomon needs is used by another program ^(see above^).
  echo  Close that program, then run START-SOLOMON.bat again.
  echo.
  pause
  exit /b 1
)
echo  OK  Ports are free.

:: ==========================================================================
:: START LAUNCHER
:: launcher.mjs runs the backend ^(port 3001, which also serves the operator
:: console^) and the status dashboard on port 4000. It opens the dashboard
:: in your browser by itself.
:: ==========================================================================
echo.
echo  Starting Solomon Launcher...
start "Solomon" /min /d "!ROOT!." cmd /c "node "!ROOT!launcher.mjs" || pause"

:: ==========================================================================
:: WAIT FOR LAUNCHER TO BE READY
:: Real TCP readiness check - no fake sleep.
:: Polls 127.0.0.1:4000 every 700ms, up to 45 attempts (~31 seconds max).
:: ==========================================================================
echo  Waiting for launcher to respond on port 4000...
powershell -NoProfile -ExecutionPolicy Bypass -Command "& { $ok=$false; for($i=0;$i-lt45;$i++){ try { $t=[System.Net.Sockets.TcpClient]::new(); $t.Connect('127.0.0.1',4000); $t.Close(); $ok=$true; break } catch {}; Start-Sleep -Milliseconds 700 }; exit [int](-not $ok) }"

if errorlevel 1 (
  echo.
  echo  FAIL: the Solomon launcher did not start within 30 seconds.
  echo.
  echo  Port 4000 ^(launcher^) did not respond.
  echo.
  echo  What to do:
  echo    1. Open the minimized "Solomon" window in the taskbar and read the error
  echo    2. Run STOP-SOLOMON.bat, then START-SOLOMON.bat again
  echo    3. Or open manually: http://localhost:4000
  echo.
  pause
  exit /b 1
)

echo  OK  Launcher ready. Your browser opens the dashboard.

echo.
echo  ================================================================
echo   SOLOMON IS RUNNING
echo.
echo   Dashboard:        http://localhost:4000
echo   Operator console: http://localhost:3001  ^(after "Start Solomon"^)
echo.
echo   In the dashboard:
echo     1. Click "Start Solomon"
echo     2. Wait until Backend, Console and Health are green
echo     3. Click "Open App" to open the operator console
echo.
echo   To stop all services:  STOP-SOLOMON.bat
echo  ================================================================
echo.
echo  This window can be closed. Solomon runs in the background.
echo.
pause
endlocal
