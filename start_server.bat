@echo off
rem ---------------------------------------------------------------
rem  Start the annotation workbench (mode A: local desktop use)
rem  Extra args are forwarded to app\server.py, e.g.
rem      start_server.bat --port 7861
rem      start_server.bat --host 0.0.0.0 --token mysecret
rem ---------------------------------------------------------------
setlocal
cd /d "%~dp0"

rem keep ultralytics from pip-installing deps behind our back
set YOLO_AUTOINSTALL=false

if not exist ".venv\Scripts\python.exe" (
  echo [X] .venv not found. Run setup.bat first.
  pause
  exit /b 1
)

echo Starting workbench ...
echo   local : http://127.0.0.1:7860
echo   stop  : Ctrl+C
echo.

".venv\Scripts\python.exe" "app\server.py" --host 127.0.0.1 --port 7860 %*

echo.
echo [workbench exited]
pause
