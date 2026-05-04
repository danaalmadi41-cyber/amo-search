@echo off
cd /d "%~dp0"
if "%PORT%"=="" set PORT=5000
start "" cmd /c "timeout /t 2 >nul && start http://127.0.0.1:%PORT%"
python app.py
