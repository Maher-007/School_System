@echo off
rem Double-click to stop the School Management System backend.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-backend.ps1" -Stop
echo.
pause
