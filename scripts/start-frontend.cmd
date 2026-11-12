@echo off
rem Double-click to start the SCHOOL'S WEBSITE at http://localhost:5190, for
rem teachers, parents and pupils. Administrators use start-admin.cmd (5191).
rem Start the backend first (start-backend.cmd). Close this window to stop it.
cd /d "%~dp0..\frontend"
if not exist node_modules (
  echo Installing the frontend's packages, once...
  call npm install --no-audit --no-fund
)
echo.
echo   Open http://localhost:5190 in your browser.
echo   Close this window to stop the frontend.
echo.
call npm run dev
pause