<#
.SYNOPSIS
    Package the workbench into a portable zip that runs on another Windows box.

.DESCRIPTION
    Copies everything except machine-specific / regenerable state:
      .venv, runs, __pycache__, dist

    Then compresses to dist\yolo_ws_portable_<date>.zip and prints the SHA256.

.PARAMETER NoData
    Skip the datasets\ folder (use when the dataset is large and you will
    copy it separately).

.PARAMETER WithWheels
    Include wheels\ so the target machine can install fully offline.
    Requires that wheels\ has been populated (see scripts\fetch_wheels.bat).

.EXAMPLE
    .\pack.ps1 -WithWheels
    .\pack.ps1 -NoData -WithWheels
#>
param(
    [string]$Out = "dist",
    [switch]$NoData,
    [switch]$WithWheels
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
Set-Location $root

$stamp = Get-Date -Format "yyyyMMdd_HHmm"
$stage = Join-Path $root "_pack_stage"
$zipPath = Join-Path $root (Join-Path $Out "yolo_ws_portable_$stamp.zip")

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path (Join-Path $root $Out) -Force | Out-Null

$skipDirs = @(".venv", "runs", "__pycache__", "dist", "_pack_stage", ".git", ".trash")
if ($NoData) { $skipDirs += "datasets" }
if (-not $WithWheels) { $skipDirs += "wheels" }

$skipFiles = @("*.pyc", "*.tmp", "*.log")

Write-Host "==> staging" -ForegroundColor Cyan
Get-ChildItem -LiteralPath $root -Force | ForEach-Object {
    $name = $_.Name
    if ($_.PSIsContainer -and $skipDirs -contains $name) {
        Write-Host "    skip dir  $name"
        return
    }
    if (-not $_.PSIsContainer -and $name -like "*.pyc") { return }

    if ($_.PSIsContainer) {
        Copy-Item $_.FullName -Destination $stage -Recurse -Force
    } else {
        Copy-Item $_.FullName -Destination $stage -Force
    }
    Write-Host "    copy      $name"
}

# clean any nested caches that slipped through
Get-ChildItem -LiteralPath $stage -Recurse -Force -Directory -Filter "__pycache__" |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

# machine.json describes THIS box's GPU; setup.bat regenerates it on the target
Remove-Item (Join-Path $stage "configs\machine.json") -Force -ErrorAction SilentlyContinue

Write-Host "==> compressing" -ForegroundColor Cyan
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipPath -CompressionLevel Optimal
Remove-Item $stage -Recurse -Force

$size = (Get-Item $zipPath).Length / 1MB
$hash = (Get-FileHash $zipPath -Algorithm SHA256).Hash

Write-Host ""
Write-Host "done" -ForegroundColor Green
Write-Host "  zip    : $zipPath"
Write-Host ("  size   : {0:N1} MB" -f $size)
Write-Host "  sha256 : $hash"
Write-Host ""
Write-Host "on the target machine:"
Write-Host "  1. unzip anywhere with an ASCII path (e.g. D:\yolo_ws)"
Write-Host "  2. run setup.bat"
Write-Host "  3. run start_server.bat"
