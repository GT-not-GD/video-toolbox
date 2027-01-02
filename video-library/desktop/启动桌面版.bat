@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ not found: https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing dependencies and Electron runtime...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo npm install failed. Check network and retry.
    pause
    exit /b 1
  )
)
if exist "node_modules\electron\dist\electron.exe" (
  start "" "node_modules\electron\dist\electron.exe" "%~dp0."
) else (
  call npm start
  if errorlevel 1 (
    echo Start failed. Check the error above.
    pause
  )
)
