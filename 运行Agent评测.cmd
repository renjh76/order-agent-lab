@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    echo Local Python environment missing. See README.md for setup.
    pause
    exit /b 2
)
echo Running the offline Order Lab benchmark. No model API is used.
".venv\Scripts\python.exe" -m tools.agent_eval --mode offline --baseline bench\reference\v04.json
set "RC=%ERRORLEVEL%"
if %RC% GEQ 2 (
    echo Invalid setup or incompatible reference. See docs.
) else (
    if /I not "%~1"=="--no-open" start "" "artifacts\agent-eval\offline\latest.html"
)
if /I not "%~1"=="--no-open" pause
exit /b %RC%
