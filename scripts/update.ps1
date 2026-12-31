# ChaturaDarshan Docker Updater (Windows PowerShell)
# Pulls latest code, preserves .env and .\data\, rebuilds containers, and cleans dangling images.

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host ""
Write-Host "  ChaturaDarshan — Docker Updater" -ForegroundColor Cyan
Write-Host "  Preserves your .env, SQLite database, media, and .filter.json files" -ForegroundColor DarkGray
Write-Host ""

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "[ERROR] Docker is not installed." -ForegroundColor Red
    exit 1
}

$aiMode = "none"
if (Test-Path ".env") {
    $line = Get-Content ".env" | Where-Object { $_ -match "^CD_AI_MODE=" } | Select-Object -First 1
    if ($line) { $aiMode = ($line -split "=", 2)[1].Trim() }
    Write-Host "[OK] Detected existing config: CD_AI_MODE=$aiMode" -ForegroundColor Green
} else {
    Write-Host "[WARN] .env not found — defaulting to CD_AI_MODE=none." -ForegroundColor Yellow
}

if ((Get-Command git -ErrorAction SilentlyContinue) -and (Test-Path ".git")) {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    Write-Host "==> Pulling latest changes from origin/$branch..." -ForegroundColor Cyan
    try { git pull --ff-only origin $branch } catch { Write-Host "[WARN] Could not fast-forward pull; using local files." -ForegroundColor Yellow }
}

Write-Host "==> Rebuilding and restarting containers..." -ForegroundColor Cyan
if ($aiMode -eq "high" -or $aiMode -eq "low") {
    docker compose --profile ai up --build -d
} else {
    docker compose up --build -d
}

docker image prune -f | Out-Null

Write-Host ""
Write-Host "ChaturaDarshan updated successfully!" -ForegroundColor Green
Write-Host "  Web UI: http://localhost:8080"
Write-Host "  Mode:   $aiMode"
