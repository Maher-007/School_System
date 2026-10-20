@echo off
rem Double-click to start the backend against the LOCAL database in Docker,
rem for when the hosted (Supabase) database is paused. Safe to run again.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-backend.ps1" -Local
echo.
pause
