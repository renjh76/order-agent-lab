@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    echo See README.md to prepare the local Python environment.
    pause
    exit /b 2
)
".venv\Scripts\python.exe" -X utf8 -m tools.memory_lesson --chat
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" pause
exit /b %RC%
