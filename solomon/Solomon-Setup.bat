@echo off
setlocal EnableDelayedExpansion
title Solomon - Setup
cd /d "%~dp0"

:: Solomon-Setup.bat           interactive first-time setup (pauses at the end)
:: Solomon-Setup.bat /from-start   used by START-SOLOMON.bat / LAUNCH-SOLOMON-FIRST-RUN.bat:
::                                 no final pause, exit code 0 = ready, 1 = failed
set "FROM_START=0"
if /i "%~1"=="/from-start" set "FROM_START=1"

echo.
echo  ================================================================
echo   SOLOMON  ^|  RONIN INC.  ^|  First-Time Setup
echo  ================================================================
echo.
echo  This installs the required dependencies and configures Solomon
echo  for first use. It only needs to run once.
echo.

set "ROOT=%~dp0"

:: -- Node.js check ------------------------------------------------------------
where node >nul 2>&1
if errorlevel 1 (
  echo  ERROR: Node.js is not installed.
  echo.
  echo  Solomon needs Node.js 22.13 or newer. Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download it from https://nodejs.org
  echo.
  echo  Then open a NEW window and run Solomon-Setup.bat again.
  echo.
  goto :fail
)

for /f "tokens=*" %%v in ('node --version 2^>^&1') do set "NODE_VER=%%v"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >nul 2>&1
if errorlevel 1 (
  echo  ERROR: Solomon needs Node.js 22.13 or newer ^(this computer has !NODE_VER!^).
  echo.
  echo  Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download it from https://nodejs.org
  echo.
  echo  Then open a NEW window and run Solomon-Setup.bat again.
  echo.
  goto :fail
)
echo  Node.js: !NODE_VER!
echo.

:: -- Server dependencies ------------------------------------------------------
:: npm ci installs exactly what the lockfile pins and never rewrites it.
echo  [1/5] Installing server dependencies...
cd /d "!ROOT!server"
call npm ci
if errorlevel 1 (
  echo.
  echo  ERROR: Server dependency install ^(npm ci^) failed - see the output above.
  echo  Check your internet connection and try again.
  echo.
  goto :fail
)
echo  Server dependencies installed.
echo.

:: -- App dependencies ---------------------------------------------------------
echo  [2/5] Installing app dependencies...
cd /d "!ROOT!app"
call npm ci
if errorlevel 1 (
  echo.
  echo  ERROR: App dependency install ^(npm ci^) failed - see the output above.
  echo  Check your internet connection and try again.
  echo.
  goto :fail
)
echo  App dependencies installed.
echo.

:: -- Operator console bundle --------------------------------------------------
echo  [3/5] Building the operator console...
call npm run build
if errorlevel 1 (
  echo.
  echo  ERROR: Building the operator console failed - see the output above.
  echo.
  goto :fail
)
echo  Operator console built.
echo.

:: -- server\.env from the shipped template ------------------------------------
cd /d "!ROOT!"
if not exist "!ROOT!server\.env" (
  echo  [4/5] Creating server\.env from server\.env.example...
  copy /Y "!ROOT!server\.env.example" "!ROOT!server\.env" >nul
  if errorlevel 1 (
    echo  ERROR: Could not create server\.env.
    goto :fail
  )
  echo  Configuration file created.
) else (
  echo  [4/5] server\.env already exists. Keeping it.
)
echo.

:: -- Seed database ------------------------------------------------------------
echo  [5/5] Seeding the database...
cd /d "!ROOT!server"
node --experimental-sqlite "!ROOT!server\node_modules\tsx\dist\cli.mjs" scripts\seed.ts
if errorlevel 1 (
  echo.
  echo  ERROR: The database seed failed - see the output above.
  echo  Solomon cannot start until this works.
  echo.
  goto :fail
)
echo  Database ready.
cd /d "!ROOT!"
echo.

:: -- Done ---------------------------------------------------------------------
echo  ================================================================
echo   Setup complete. Solomon is ready to launch.
if "!FROM_START!"=="1" goto :done
echo.
echo   To start Solomon:
echo     Double-click START-SOLOMON.bat
echo.
echo   To create a Desktop shortcut:
echo     Right-click CREATE-DESKTOP-SHORTCUT.ps1
echo     Select "Run with PowerShell"
echo  ================================================================
echo.
pause

:done
endlocal
exit /b 0

:fail
cd /d "%~dp0"
if not "!FROM_START!"=="1" pause
endlocal
exit /b 1
