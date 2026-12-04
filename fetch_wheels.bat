@echo off
rem ================================================================
rem  Populate wheels\ so the package installs with zero network access.
rem
rem  Run this AFTER setup.bat has produced a working .venv.
rem  It freezes the exact installed versions and downloads every wheel
rem  for win_amd64 / cp312 into wheels\.
rem
rem  Result: ~3 GB in wheels\, after which `pack.ps1 -WithWheels`
rem  produces a self-contained zip.
rem ================================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo [X] run setup.bat first
  pause
  exit /b 1
)
set PY=.venv\Scripts\python.exe

echo [1/3] freezing installed versions ...
"%PY%" -m pip freeze > requirements.lock
if errorlevel 1 ( echo [X] freeze failed & pause & exit /b 1 )

echo [2/3] downloading wheels for torch (this one is big) ...
"%PY%" -m pip download -d wheels --only-binary=:all: --no-deps ^
  --index-url https://download.pytorch.org/whl/cu121 ^
  "torch==2.5.1+cu121" "torchvision==0.20.1+cu121"
if errorlevel 1 ( echo [!] torch wheel download failed - check network & pause & exit /b 1 )

echo [3/3] downloading the remaining wheels ...
"%PY%" -m pip download -d wheels --only-binary=:all: ^
  -r requirements.lock ^
  --index-url https://pypi.tuna.tsinghua.edu.cn/simple ^
  --extra-index-url https://download.pytorch.org/whl/cu121
if errorlevel 1 ( echo [!] some wheels failed - inspect output above & pause & exit /b 1 )

echo.
echo done. wheels\ now contains:
dir /b wheels\*.whl
echo.
echo next:  .\pack.ps1 -WithWheels
pause
