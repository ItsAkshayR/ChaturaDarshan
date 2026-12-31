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

function Get-EnvVal([string]$Key) {
    if (-not (Test-Path ".env")) { return "" }
    $line = Get-Content ".env" | Where-Object { $_ -match "^\s*$Key=" } | Select-Object -Last 1
    if (-not $line) { return "" }
    $val = ($line -split "=", 2)[1] -replace "#.*$", ""
    return $val.Trim().Trim('"').Trim("'")
}

$aiMode = (Get-EnvVal "CD_AI_MODE").ToLower()
$envWorkerUrl = Get-EnvVal "CD_AI_WORKER_URL"
$envOllamaUrl = Get-EnvVal "OLLAMA_URL"
$envProfiles = (Get-EnvVal "COMPOSE_PROFILES").ToLower()

if (-not $aiMode -or $aiMode -eq "none") {
    $runningEnv = docker inspect chaturadarshan --format "{{range .Config.Env}}{{println .}}{{end}}" 2>$null
    $runningModeLine = $runningEnv | Where-Object { $_ -match "^CD_AI_MODE=" } | Select-Object -First 1
    $runningMode = if ($runningModeLine) { ($runningModeLine -split "=", 2)[1].Trim().ToLower() } else { "" }
    if ($runningMode -eq "high" -or $runningMode -eq "low") {
        $aiMode = $runningMode
        Write-Host "[INFO] Preserved active container setting: CD_AI_MODE=$aiMode" -ForegroundColor Cyan
    } elseif ((docker ps -a --format "{{.Names}}" 2>$null) -contains "chaturadarshan-ai") {
        $aiMode = "low"
        Write-Host "[INFO] Detected existing chaturadarshan-ai container — keeping AI mode enabled (low)" -ForegroundColor Cyan
    } elseif ($envWorkerUrl -or $envOllamaUrl -or ($envProfiles -match "ai")) {
        $aiMode = "low"
        Write-Host "[INFO] Detected AI worker / Ollama config in .env — keeping AI mode enabled (low)" -ForegroundColor Cyan
    }
}
if (-not $aiMode) { $aiMode = "none" }
Write-Host "[OK] Using config: CD_AI_MODE=$aiMode" -ForegroundColor Green

if ((Get-Command git -ErrorAction SilentlyContinue) -and (Test-Path ".git")) {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    Write-Host "==> Pulling latest changes from origin/$branch..." -ForegroundColor Cyan
    try { git pull --ff-only origin $branch } catch { Write-Host "[WARN] Could not fast-forward pull; using local files." -ForegroundColor Yellow }
}

Write-Host "==> Rebuilding and restarting containers..." -ForegroundColor Cyan
if ($aiMode -eq "high" -or $aiMode -eq "low") {
    $env:CD_AI_MODE = $aiMode
    $env:COMPOSE_PROFILES = "ai"
    if (-not $envWorkerUrl) { $env:CD_AI_WORKER_URL = "http://ai-worker:8000" }
    docker compose --profile ai up --build -d
} else {
    docker compose up --build -d
}

docker image prune -f | Out-Null

Write-Host ""
Write-Host "ChaturaDarshan updated successfully!" -ForegroundColor Green
Write-Host "  Web UI: http://localhost:8080"
Write-Host "  Mode:   $aiMode"
