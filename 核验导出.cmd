@echo off
setlocal
cd /d "%~dp0"
set "INPUT=%~1"
if not defined INPUT (
    echo Checking the bundled OFFLINE example. Drop a JSON file on this script to check your own export.
    set "INPUT=examples\cash-demo.json"
)
".venv\Scripts\python.exe" -m tools.verify_export "%INPUT%"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
