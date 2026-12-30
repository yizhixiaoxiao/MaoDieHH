@echo off
setlocal
title MaoDieHH 1.0 Inject Launcher (Last Host)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-MaoDieHH.ps1" -UseLastHost %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Launcher exited with code %RC%.
  pause
)
endlocal & exit /b %RC%
