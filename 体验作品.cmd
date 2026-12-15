@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Setting up a local demo environment with Python 3.12...
  py -3.12 -m venv .venv
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -c "import langchain_core, langchain_deepseek" 2>nul
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r requirements.lock.txt
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -X utf8 -m orderlab.showcase --open
if errorlevel 1 goto failed
exit /b 0
:failed
echo Setup failed. Check Python 3.12 and pip, or open examples\portfolio.html directly.
pause
exit /b 1
