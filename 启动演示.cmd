@echo off
cd /d "%~dp0"
".venv\Scripts\python.exe" -m orderlab.server --mode auto --port 8765
pause
