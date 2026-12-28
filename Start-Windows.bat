@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-win11.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Startup exited with an error. Review the message above before closing.
  pause
)
endlocal
