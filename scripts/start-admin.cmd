@echo off
rem Double-click to start the ADMIN DASHBOARD at http://localhost:5191.
rem The school's website (teachers, parents, pupils) is start-frontend.cmd.
rem Start the backend first (start-backend.cmd). Close this window to stop it.
cd /d "%~dp0..\frontend"
if not exist node_modules (
  echo Installing the frontend's packages, once...
  call npm install --no-audit --no-fund
)
echo.
echo   Admin dashboard: open http://localhost:5191 in your browser.
echo   Close this window to stop it.
echo.
call npm run dev:admin
pause
