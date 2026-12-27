# ChaturaDarshan Interactive Docker Installer (Windows PowerShell)

$ErrorActionPreference = "Stop"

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

# Step 2: Present the 3 hardware & filtering tiers with honest trade-offs
Write-Host @"
Choose your ChaturaDarshan setup mode:

  1) High-End AI Mode  [All 8 categories — Highest Accuracy]
     * Model:      qwen2.5vl:7b (2s + scene-cut sampling)
     * Min Specs:  16 GB+ RAM | 8 GB+ GPU VRAM (NVIDIA) | ~10 GB disk
     * Advantages: Best accuracy for Romance/Intimacy, Nudity, Violence, Gore,
                   Horror/Jumpscares, Substance Use, Flashing Lights & Profanity.
     * Trade-offs: Large model download (~5-6 GB) and high RAM/GPU usage.

  2) Low-End Accurate AI Mode  [All 8 categories — Balanced]
     * Model:      qwen2.5vl:3b (4s + scene-cut sampling)
     * Min Specs:  8 GB RAM | 4-6 GB VRAM optional (CPU fallback works) | ~4 GB disk
     * Advantages: Still detects all 8 categories automatically on modest hardware.
     * Trade-offs: Slightly lower accuracy on subtle scenes; slower on CPU-only hosts.

  3) No AI Mode (Transcript / Subtitle Only)  [1 auto-filter category]
     * Model:      None (server only — no ai-worker, no Ollama)
     * Min Specs:  1 GB RAM | 1-2 CPU cores | < 300 MB disk
     * Advantages: Instant install, tiny footprint, runs on almost any device.
     * Trade-offs: ONLY Profanity/Blasphemy auto-detection (via subtitles) is enabled.
                   Visual categories (Romance/Intimacy, Nudity, Violence, Gore,
                   Horror, Substance Use, Flashing Lights) are DISABLED in onboarding
                   and settings so no false promises are made (manual Timestamp Editor
                   still works for all categories).
"@

$choice = Read-Host "Enter choice [1/2/3] (default: 2)"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = "2" }

New-Item -ItemType Directory -Force -Path "data\config", "data\media\Movies", "data\media\TV", "data\downloads" | Out-Null

$aiMode = "none"
$aiWorkerUrl = ""
$ollamaUrl = ""
$ollamaModel = "qwen2.5vl:3b"
$sampleInterval = "4"
$profiles = @()
$composeFiles = @()

switch ($choice) {
    "1" {
        $aiMode = "high"
        $aiWorkerUrl = "http://ai-worker:8000"
        $ollamaUrl = "http://ollama:11434"
        $ollamaModel = "qwen2.5vl:7b"
        $sampleInterval = "2"
        $profiles = @("--profile", "ai", "--profile", "ollama")
        $useNv = Read-Host "Enable NVIDIA GPU passthrough for Ollama container? [y/N]"
        if ($useNv -match "^(y|yes)$") {
            $composeFiles = @("-f", "docker-compose.yml", "-f", "docker-compose.gpu.yml")
        }
    }
    "2" {
        $aiMode = "low"
        $aiWorkerUrl = "http://ai-worker:8000"
        $ollamaUrl = "http://ollama:11434"
        $ollamaModel = "qwen2.5vl:3b"
        $sampleInterval = "4"
        $profiles = @("--profile", "ai", "--profile", "ollama")
    }
    "3" {
        $aiMode = "none"
        $aiWorkerUrl = ""
        $ollamaUrl = ""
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
OLLAMA_URL=$ollamaUrl
OLLAMA_MODEL=$ollamaModel
SAMPLE_INTERVAL_SEC=$sampleInterval
FLASH_DELTA_THRESHOLD=45
CONFIDENCE_THRESHOLD=0.65
"@ | Set-Content -Path ".env" -Encoding UTF8

Write-Host ""
Write-Host "==> Wrote .env (CD_AI_MODE=$aiMode)" -ForegroundColor Cyan
Write-Host "==> Starting ChaturaDarshan with Docker Compose..." -ForegroundColor Cyan

$argsList = @("compose") + $composeFiles + $profiles + @("up", "--build", "-d")
& docker @argsList

Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host "  ChaturaDarshan is running!" -ForegroundColor Green
Write-Host "  URL:   http://localhost:8080"
Write-Host "  Mode:  $aiMode"
Write-Host "  Media: .\data\media\Movies  and  .\data\media\TV"
Write-Host "================================================================" -ForegroundColor Green
