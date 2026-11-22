@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0elevate.ps1" -Script "restore.ps1"
echo.
pause
