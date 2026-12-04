@echo off
rem ---------------------------------------------------------------
rem  Train from the command line (no UI needed).
rem
rem  Examples:
rem    start_train.bat --data configs\datasets\smoke.yaml --model weights\yolo11s.pt --imgsz 416 --batch 16 --epochs 5
rem    start_train.bat --data configs\datasets\mydata.yaml --model weights\yolo11s.pt --imgsz 416 --batch -1 --epochs 100
rem    start_train.bat --resume runs\detect\train\weights\last.pt
rem
rem  batch -1 = AutoBatch (ultralytics picks ~60%% of VRAM)
rem ---------------------------------------------------------------
setlocal
cd /d "%~dp0"

rem keep ultralytics from pip-installing deps behind our back
set YOLO_AUTOINSTALL=false

if not exist ".venv\Scripts\yolo.exe" (
  echo [X] .venv not ready. Run setup.bat first.
  pause
  exit /b 1
)

set DATA=configs\datasets\smoke.yaml
set MODEL=weights\yolo11s.pt
set IMGSZ=416
set BATCH=16
set EPOCHS=100

rem --- passthrough: any --key value pairs given are appended as-is ---
".venv\Scripts\yolo.exe" detect train model=%MODEL% data=%DATA% imgsz=%IMGSZ% batch=%BATCH% epochs=%EPOCHS% workers=2 project=runs name=train %*

echo.
echo [training exited]
pause
