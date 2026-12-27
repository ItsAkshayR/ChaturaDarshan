# ChaturaDarshan fast installer for Windows (PowerShell)
# Usage:
#   .\scripts\install.ps1         # Standard Docker install (fast & lightweight)
#   .\scripts\install.ps1 -AI     # Include Local AI analyzer sidecar

param(
    [switch]$AI
)

$ErrorActionPreference = "Stop"

Write-Host "==> Preparing ChaturaDarshan data directories..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path "data\config", "data\media\Movies", "data\media\TV", "data\downloads" | Out-Null

$hasDocker = (Get-Command docker -ErrorAction SilentlyContinue) -ne $null
if ($hasDocker) {
    if ($AI) {
        Write-Host "==> Starting ChaturaDarshan + Local AI worker via Docker Compose..." -ForegroundColor Cyan
        docker compose --profile ai up --build -d
    } else {
        Write-Host "==> Starting ChaturaDarshan via Docker Compose..." -ForegroundColor Cyan
        docker compose up --build -d
    }
    Write-Host ""
    Write-Host "Done! Open http://localhost:8080 in your browser." -ForegroundColor Green
    Write-Host "Drop video files inside .\data\media\Movies or .\data\media\TV."
    exit 0
}

$hasGo = (Get-Command go -ErrorAction SilentlyContinue) -ne $null
$hasNpm = (Get-Command npm -ErrorAction SilentlyContinue) -ne $null
if ($hasGo -and $hasNpm) {
    Write-Host "==> Building React frontend..." -ForegroundColor Cyan
    Push-Location frontend
    npm install
    npm run build
    Pop-Location

    Write-Host "==> Building single Go executable..." -ForegroundColor Cyan
    Push-Location backend
    $env:CGO_ENABLED = "0"
    go build -ldflags="-s -w" -o ..\chaturadarshan.exe .\cmd\server
    Pop-Location

    Write-Host ""
    Write-Host "Build complete! Run: .\chaturadarshan.exe" -ForegroundColor Green
    Write-Host "Then open http://localhost:8080"
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
        Write-Host "Tip: Install FFmpeg (winget install Gyan.FFmpeg) for MKV/HEVC transcoding." -ForegroundColor Yellow
    }
    exit 0
}

Write-Host "Please install Docker Desktop (recommended) or Go 1.24+ & Node.js 22+ first." -ForegroundColor Red
exit 1
