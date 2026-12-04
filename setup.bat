@echo off
rem ================================================================
rem  One-shot setup for the YOLO workbench.
rem
rem  Order of operations
rem    1. locate uv (bundled in tools\ or on PATH)
rem    2. create .venv with Python 3.12
rem    3. install torch for THIS machine's GPU
rem         offline wheels first (wheels\), network fallback second
rem    4. install the remaining deps
rem    5. probe the GPU, write configs\machine.json
rem    6. run the acceptance check
rem
rem  Everything is confined to this folder. No system Python is touched.
rem ================================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
title YOLO workbench setup

echo.
echo ================================================================
echo  YOLO workbench setup
echo  root: %CD%
echo ================================================================
echo.

rem ---------------------------------------------------------- 1. find uv
set UV=
if exist "tools\uv.exe" set UV=tools\uv.exe
if not defined UV (
  where uv >nul 2>nul && set UV=uv
)
if not defined UV (
  if exist "%USERPROFILE%\.local\bin\uv.exe" set UV=%USERPROFILE%\.local\bin\uv.exe
)
if not defined UV (
  echo     uv not found, downloading from astral.sh ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
  if exist "%USERPROFILE%\.local\bin\uv.exe" set UV=%USERPROFILE%\.local\bin\uv.exe
)
if not defined UV (
  echo [X] uv not found and download failed.
  echo     Manual: download uv.exe from https://github.com/astral-sh/uv/releases
  echo             and put it in tools\uv.exe
  pause
  exit /b 1
)
echo [1/7] uv: %UV%

rem ------------------------------------------------------ 2. create venv
if exist ".venv\Scripts\python.exe" (
  echo [2/7] .venv already exists, reusing
) else (
  echo [2/7] creating .venv ^(Python 3.12^) ...
  if exist "tools\python-3.12\python.exe" (
    "%UV%" venv --python "tools\python-3.12\python.exe" --seed .venv
  ) else (
    "%UV%" venv --python 3.12 --seed .venv
  )
  if errorlevel 1 (
    echo [X] failed to create venv
    pause
    exit /b 1
  )
)
set PY=.venv\Scripts\python.exe

rem ------------------------------------------------- 3. torch (gpu aware)
echo.
echo [3/7] probing GPU to choose the torch wheel ...
"%PY%" scripts\detect_gpu.py >nul 2>"%TEMP%\gpu_probe.log"
type "%TEMP%\gpu_probe.log"

"%PY%" -c "import json;d=json.load(open('configs/machine.json',encoding='utf-8'));w=d['wheel'];print(w['torch']);print(w['index_url']);print(w['torchvision'])" >"%TEMP%\wheel.txt" 2>nul
set TORCH_VER=
set TORCH_IDX=
set TV_VER=
if exist "%TEMP%\wheel.txt" (
  set /a _i=0
  for /f "usebackq delims=" %%L in ("%TEMP%\wheel.txt") do (
    set /a _i+=1
    if !_i!==1 set TORCH_VER=%%L
    if !_i!==2 set TORCH_IDX=%%L
    if !_i!==3 set TV_VER=%%L
  )
)
if not defined TORCH_VER set TORCH_VER=2.5.1+cu121
if not defined TV_VER set TV_VER=0.20.1+cu121
if not defined TORCH_IDX set TORCH_IDX=https://download.pytorch.org/whl/cu121
echo     target: torch %TORCH_VER% / torchvision %TV_VER%
echo     index : %TORCH_IDX%

rem ---- offline first
if exist "wheels\torch*.whl" (
  echo     installing torch from local wheels ...
  "%PY%" -m pip install --no-index --find-links wheels --no-warn-script-location "torch==%TORCH_VER%" "torchvision==%TV_VER%" 2>nul
  if errorlevel 1 (
    echo     offline torch install failed, falling back to network
    "%PY%" -m pip install --no-cache-dir --no-warn-script-location "torch==%TORCH_VER%" "torchvision==%TV_VER%" --index-url %TORCH_IDX%
  )
) else (
  echo     downloading torch from %TORCH_IDX% ^(~2.4 GB, several minutes^) ...
  "%PY%" -m pip install --no-cache-dir --no-warn-script-location "torch==%TORCH_VER%" "torchvision==%TV_VER%" --index-url %TORCH_IDX%
)
if errorlevel 1 (
  echo [X] torch install failed
  pause
  exit /b 1
)

rem ------------------------------------------------------- 4. other deps
echo.
echo [4/7] installing runtime dependencies ...
if exist "wheels\ultralytics*.whl" (
  "%PY%" -m pip install --no-index --find-links wheels --no-warn-script-location -r requirements.txt
  if errorlevel 1 (
    echo     offline install failed, falling back to network
    "%PY%" -m pip install --no-cache-dir --no-warn-script-location -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
  )
) else (
  "%PY%" -m pip install --no-cache-dir --no-warn-script-location -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
)
if errorlevel 1 (
  echo [X] dependency install failed
  pause
  exit /b 1
)

rem -------------------------------------------------------- 5. gpu probe
echo.
echo [5/7] binding ultralytics paths to this folder ...
".venv\Scripts\yolo.exe" settings datasets_dir="%CD%\datasets" weights_dir="%CD%\weights" runs_dir="%CD%\runs" >nul 2>&1
if errorlevel 1 (
  echo     [!] could not write ultralytics settings - runs may land in %%APPDATA%%
)

echo.
echo [6/7] final hardware probe ...
"%PY%" scripts\detect_gpu.py >nul

rem -------------------------------------------------------- 6. acceptance
echo.
echo [7/7] acceptance check ...
"%PY%" scripts\check_env.py

echo.
echo ================================================================
echo  Done.
echo    annotate : start_server.bat
echo    train    : start_train.bat
echo ================================================================
pause
