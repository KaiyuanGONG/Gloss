@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\open-invites.ps1" %*
set "glossExit=%errorlevel%"
if not "%glossExit%"=="0" pause
exit /b %glossExit%
