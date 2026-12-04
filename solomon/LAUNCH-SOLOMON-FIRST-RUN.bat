@echo off
setlocal EnableDelayedExpansion
title Solomon - First Run Install
cd /d "%~dp0"

echo.
echo  ================================================================
echo   SOLOMON ^| RONIN INC. ^| First Run Install
echo  ================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo  SETUP REQUIRED: Node.js is not installed.
  echo.
  echo  Solomon needs Node.js 22.13 or newer. Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download the LTS version from https://nodejs.org
  echo.
  echo  Then open a NEW window and run this file again.
  echo.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node --version 2^>^&1') do set "NODE_VER=%%v"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >nul 2>&1
if errorlevel 1 (
  echo  SETUP REQUIRED: Solomon needs Node.js 22.13 or newer ^(this computer has !NODE_VER!^).
  echo.
  echo  Install the Node.js 24 LTS:
  echo    winget install OpenJS.NodeJS.LTS
  echo  or download it from https://nodejs.org , then run this file again.
  echo.
  pause
  exit /b 1
)
echo  Node.js found: !NODE_VER!

:: One setup path for every entry point: Solomon-Setup.bat installs the
:: dependencies, builds the console, copies server\.env.example and seeds the
:: database. Its errors are shown and stop the launch.
set "NEED_SETUP=0"
if not exist "%~dp0server\node_modules\tsx\dist\cli.mjs" set "NEED_SETUP=1"
if not exist "%~dp0app\node_modules" set "NEED_SETUP=1"
if not exist "%~dp0server\.env" set "NEED_SETUP=1"

if "!NEED_SETUP!"=="1" (
  echo  Running first-time setup ^(Solomon-Setup.bat^)...
  echo.
  call "%~dp0Solomon-Setup.bat" /from-start
  if errorlevel 1 (
    echo.
    echo  Setup did not finish - see the messages above. Solomon was not started.
    echo  README-CUSTOMER.md has troubleshooting steps.
    echo.
    pause
    exit /b 1
  )
) else (
  echo  Dependencies and server\.env already present.
)

echo.
echo  ================================================================
echo   All checks passed. Launching Solomon...
echo  ================================================================
echo.

call "%~dp0START-SOLOMON.bat"
endlocal
