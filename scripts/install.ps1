# ChaturaDarshan Interactive Docker Installer (Windows PowerShell)
# Supports both:
#   irm https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.ps1 | iex
#   .\scripts\install.ps1

$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:CD_REPO_URL) { $env:CD_REPO_URL } else { "https://github.com/ItsAkshayR/ChaturaDarshan.git" }
$Branch = if ($env:CD_BRANCH) { $env:CD_BRANCH } else { "dev" }
$InstallDir = if ($env:CD_INSTALL_DIR) { $env:CD_INSTALL_DIR } else { ".\ChaturaDarshan" }

if ($PSScriptRoot -and (Test-Path (Join-Path (Split-Path -Parent $PSScriptRoot) "docker-compose.yml"))) {
    Set-Location (Split-Path -Parent $PSScriptRoot)
} elseif (-not ((Test-Path ".\docker-compose.yml") -and (Test-Path ".\backend"))) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Host "[ERROR] git is required to download ChaturaDarshan. Please install git and re-run." -ForegroundColor Red
        exit 1
    }
    if (Test-Path (Join-Path $InstallDir ".git")) {
        Write-Host "[INFO] Existing repository found in $InstallDir — updating ($Branch)..." -ForegroundColor Cyan
        Set-Location $InstallDir
        try { git pull --ff-only origin $Branch } catch {}
    } else {
        Write-Host "[INFO] Cloning ChaturaDarshan ($Branch) into $InstallDir..." -ForegroundColor Cyan
        git clone -b $Branch $RepoUrl $InstallDir
        Set-Location $InstallDir
    }
}

Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "  ChaturaDarshan — Docker Installation Wizard" -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host ""

# Step 1: Verify Docker and Docker Compose are installed
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "[ERROR] Docker is not installed." -ForegroundColor Red
    Write-Host "Install Docker Desktop: https://docs.docker.com/desktop/setup/install/windows-install/"
    exit 1
}

try {
    $composeVer = docker compose version
} catch {
    Write-Host "[ERROR] Docker Compose (v2 plugin) is not available." -ForegroundColor Red
    Write-Host "Install Docker Desktop or Compose plugin: https://docs.docker.com/compose/install/"
    exit 1
}

Write-Host "[OK] Docker found:         $(docker --version)" -ForegroundColor Green
Write-Host "[OK] Docker Compose found: $composeVer" -ForegroundColor Green
Write-Host ""

function Check-RemoteModel($url, $model) {
    $clean = $url.TrimEnd('/')
    try {
        $resp = Invoke-RestMethod -Uri "$clean/api/tags" -TimeoutSec 5
        Write-Host "[OK] Connected to Ollama at $clean." -ForegroundColor Green
        $names = @($resp.models | ForEach-Object { $_.name })
        if ($names | Where-Object { $_ -eq $model -or $_.StartsWith("$model`:") }) {
            Write-Host "[OK] Model '$model' is already downloaded on $clean." -ForegroundColor Green
        } else {
            Write-Host "[WARNING] Model '$model' was NOT found on $clean." -ForegroundColor Yellow
            Write-Host "          Run this on your Ollama server: ollama pull $model"
        }
    } catch {
        Write-Host "[WARNING] Could not reach Ollama at $clean." -ForegroundColor Yellow
        Write-Host "          Make sure Ollama is running and listening on OLLAMA_HOST=0.0.0.0:11434."
    }
}

function Configure-OllamaHost($model) {
    Write-Host ""
    Write-Host "Where will Ollama run?"
    Write-Host "  1) On THIS machine (native GPU / Windows Ollama — recommended)"
    Write-Host "  2) On a SEPARATE server (enter remote Ollama endpoint URL)"
    $hc = Read-Host "Enter choice [1/2] (default: 1)"
    if ([string]::IsNullOrWhiteSpace($hc)) { $hc = "1" }

    if ($hc -eq "2") {
        $remote = Read-Host "Enter remote Ollama URL (e.g. http://192.168.1.50:11434)"
        if ([string]::IsNullOrWhiteSpace($remote)) {
            Write-Host "[ERROR] Remote Ollama URL cannot be empty." -ForegroundColor Red
            exit 1
        }
        $script:ollamaUrl = $remote.TrimEnd('/')
        Check-RemoteModel $script:ollamaUrl $model
        return
    }

    $script:ollamaUrl = "http://host.docker.internal:11434"
    if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
        Write-Host "[INFO] Ollama is NOT installed on this machine." -ForegroundColor Yellow
        $doInst = Read-Host "Install Ollama via winget now? [Y/n]"
        if ([string]::IsNullOrWhiteSpace($doInst) -or $doInst -match "^(y|yes)$") {
            if (Get-Command winget -ErrorAction SilentlyContinue) {
                winget install --id Ollama.Ollama -e
            } else {
                Write-Host "[WARNING] winget not found. Install manually from https://ollama.com/download" -ForegroundColor Yellow
                return
            }
        } else {
            Write-Host "    Skipped Ollama install. You can configure it later in Settings."
            return
        }
    } else {
        Write-Host "[OK] Ollama is already installed." -ForegroundColor Green
    }

    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3
        Write-Host "[OK] Ollama server is running." -ForegroundColor Green
        $names = @($resp.models | ForEach-Object { $_.name })
        if ($names | Where-Object { $_ -eq $model -or $_.StartsWith("$model`:") }) {
            Write-Host "[OK] Model '$model' is already downloaded." -ForegroundColor Green
            return
        }
    } catch {
        Write-Host "[WARNING] Ollama is not responding on 127.0.0.1:11434. Start Ollama from the Start Menu or run 'ollama serve'." -ForegroundColor Yellow
    }

    $doPull = Read-Host "Download '$model' now ('ollama pull $model')? [Y/n]"
    if ([string]::IsNullOrWhiteSpace($doPull) -or $doPull -match "^(y|yes)$") {
        ollama pull $model
    } else {
        Write-Host "    Skipped model pull. Run 'ollama pull $model' later or switch models inside Settings."
    }
}

# Step 2: Present the 3 hardware & filtering tiers with honest trade-offs
Write-Host @"
Choose your ChaturaDarshan setup mode:

  1) High-End AI Mode  [All 12 categories & 75+ sub-categories — Highest Accuracy]
     * Model:      qwen2.5vl:7b (2s low-res chunk sampling + 2-step sub-category check)
     * Min Specs:  16 GB+ RAM | 8 GB+ GPU VRAM (NVIDIA/AMD) | ~10 GB disk
     * Advantages: Best accuracy across all 12 categories & sub-categories. Works even without subtitles.
     * Trade-offs: Large model download (~5-6 GB) and higher RAM/GPU usage during analysis
                   (model is automatically unloaded when idle so playback stays fast).

  2) Low-End Accurate AI Mode  [All 12 categories & 75+ sub-categories — Balanced]
     * Model:      qwen2.5vl:3b (3s low-res chunk sampling + 2-step sub-category check)
     * Min Specs:  8 GB RAM | 4-6 GB VRAM optional (CPU works) | ~4 GB disk
     * Advantages: Detects all 12 categories automatically on modest hardware, even without subtitles.
     * Trade-offs: Slightly lower accuracy on subtle sub-categories; slower on CPU-only hosts.

  3) No AI Mode (Transcript / Subtitle Only)  [Subtitle/Text categories only]
     * Model:      None (server only — no ai-worker, no Ollama)
     * Min Specs:  1 GB RAM | 1-2 CPU cores | < 300 MB disk
     * Advantages: Instant install, tiny footprint, zero AI overhead.
     * Trade-offs: ONLY subtitle/text-based filtering is auto-enabled. Visual categories
                   are DISABLED in onboarding & settings so no false promises are made
                   (manual Timestamp Editor still works for all 12 categories).
"@

$choice = Read-Host "Enter choice [1/2/3] (default: 2)"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = "2" }

New-Item -ItemType Directory -Force -Path "data\config", "data\media\Movies", "data\media\TV", "data\downloads" | Out-Null

$aiMode = "none"
$aiWorkerUrl = ""
$script:ollamaUrl = ""
$ollamaModel = "qwen2.5vl:3b"
$sampleInterval = "3"
$aiConcurrency = "1"
$aiOnnxConcurrency = "2"
$aiOllamaConcurrency = "1"
$aiApiConcurrency = "4"
$aiExtractConcurrency = "2"
$jobConcurrency = "1"
$subtitleJobConcurrency = "2"
$profiles = @()

switch ($choice) {
    "1" {
        $aiMode = "high"
        $aiWorkerUrl = "http://ai-worker:8000"
        $ollamaModel = "qwen2.5vl:7b"
        $sampleInterval = "2"
        $aiConcurrency = "2"
        $aiOnnxConcurrency = "4"
        $aiOllamaConcurrency = "2"
        $aiApiConcurrency = "4"
        $aiExtractConcurrency = "4"
        $jobConcurrency = "1"
        $subtitleJobConcurrency = "4"
        $profiles = @("--profile", "ai")
        Configure-OllamaHost $ollamaModel
    }
    "2" {
        $aiMode = "low"
        $aiWorkerUrl = "http://ai-worker:8000"
        $ollamaModel = "qwen2.5vl:3b"
        $sampleInterval = "3"
        $aiConcurrency = "1"
        $aiOnnxConcurrency = "2"
        $aiOllamaConcurrency = "1"
        $aiApiConcurrency = "4"
        $aiExtractConcurrency = "2"
        $jobConcurrency = "1"
        $subtitleJobConcurrency = "2"
        $profiles = @("--profile", "ai")
        Configure-OllamaHost $ollamaModel
    }
    "3" {
        $aiMode = "none"
        $aiWorkerUrl = ""
        $script:ollamaUrl = ""
        $aiConcurrency = "1"
        $aiOnnxConcurrency = "2"
        $aiOllamaConcurrency = "1"
        $aiApiConcurrency = "4"
        $aiExtractConcurrency = "2"
        $jobConcurrency = "1"
        $subtitleJobConcurrency = "2"
    }
    default {
        Write-Host "[ERROR] Invalid selection: $choice" -ForegroundColor Red
        exit 1
    }
}

@"
CD_PORT=8080
CD_HW_ACCEL=auto
CD_AI_MODE=$aiMode
CD_AI_WORKER_URL=$aiWorkerUrl
CD_JOB_CONCURRENCY=$jobConcurrency
CD_SUBTITLE_JOB_CONCURRENCY=$subtitleJobConcurrency
OLLAMA_URL=$($script:ollamaUrl)
OLLAMA_MODEL=$ollamaModel
SAMPLE_INTERVAL_SEC=$sampleInterval
AI_CONCURRENCY=$aiConcurrency
AI_ONNX_CONCURRENCY=$aiOnnxConcurrency
AI_OLLAMA_CONCURRENCY=$aiOllamaConcurrency
AI_API_CONCURRENCY=$aiApiConcurrency
AI_EXTRACT_CONCURRENCY=$aiExtractConcurrency
FLASH_DELTA_THRESHOLD=45
CONFIDENCE_THRESHOLD=0.65
"@ | Set-Content -Path ".env" -Encoding UTF8

Write-Host ""
Write-Host "==> Wrote .env (CD_AI_MODE=$aiMode, OLLAMA_MODEL=$ollamaModel)" -ForegroundColor Cyan
Write-Host "==> Starting ChaturaDarshan with Docker Compose..." -ForegroundColor Cyan

$argsList = @("compose") + $profiles + @("up", "--build", "-d")
& docker @argsList

Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host "  ChaturaDarshan is running!" -ForegroundColor Green
Write-Host "  URL:  http://localhost:8080"
Write-Host "  Mode: $aiMode"
Write-Host "  Tip:  You can switch Ollama models anytime in Settings!"
Write-Host "================================================================" -ForegroundColor Green
