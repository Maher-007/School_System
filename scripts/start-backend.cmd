@echo off
rem Double-click to start the School Management System backend.
rem Safe to run again: it restarts the servers.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-backend.ps1"
echo.
pause
