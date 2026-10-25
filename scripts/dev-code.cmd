@echo off
rem The sign-in code for the development superadmin and admin accounts.
rem Their authenticator secret is published in api\app\common\dev_accounts.py,
rem like their passwords: development only.
cd /d "%~dp0..\api"
"%~dp0..\.venv\Scripts\python.exe" -m app.dev_mfa code
if "%1"=="" pause
