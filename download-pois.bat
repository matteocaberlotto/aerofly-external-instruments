@echo off
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (python download_pois.py) else (py -3 download_pois.py)
pause
