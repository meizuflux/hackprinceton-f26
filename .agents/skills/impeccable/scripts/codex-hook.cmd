@echo off
setlocal
rem Codex calls this wrapper after resolving the repository from Git root.
rem The routing and JSON reshaping live in PowerShell, which Windows ships.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0codex-hook.ps1"
exit /b %errorlevel%
