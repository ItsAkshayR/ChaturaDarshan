#!/usr/bin/env bash
set -euo pipefail

# ChaturaDarshan Interactive Docker Installer (Linux & macOS)

echo "================================================================"
echo "  ChaturaDarshan — Docker Installation Wizard"
echo "================================================================"
echo ""

# Step 1: Verify Docker and Docker Compose are installed
if ! command -v docker >/dev/null 2>&1; then
  echo "[ERROR] Docker is not installed."
  echo "Install Docker first:"
  echo "  • macOS:  https://docs.docker.com/desktop/setup/install/mac-install/"
  echo "  • Linux:  https://docs.docker.com/engine/install/"
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "[ERROR] Docker Compose (v2 plugin) is not available."
  echo "Install Docker Compose: https://docs.docker.com/compose/install/"
  exit 1
fi

echo "[OK] Docker found:         $(docker --version)"
echo "[OK] Docker Compose found: $(docker compose version)"
echo ""

# Shared helper: configure Ollama host for Option 1 (High-End) & Option 2 (Low-End)
configure_ollama_host() {
  local model="$1"
  local allow_nvidia_prompt="$2"

  echo ""
  read -rp "Are you running this on an Apple Silicon MacBook (M1/M2/M3/M4) for faster MLX/Metal Ollama? [y/N]: " IS_MAC
  if [[ "${IS_MAC,,}" == "y" || "${IS_MAC,,}" == "yes" ]]; then
    OLLAMA_URL="http://host.docker.internal:11434"
    echo ""
    echo "==> Apple Silicon MLX/Metal mode selected (${model})."
    echo "    Docker Desktop cannot pass Apple GPUs into Linux containers, so ChaturaDarshan"
    echo "    will connect to native host Ollama on macOS. Ollama also unloads the model"
    echo "    immediately after analysis so your Mac stays fast when AI is idle."
    echo ""
    read -rp "Run one-click setup now (install Ollama via Homebrew if missing, start it, and pull ${model})? [Y/n]: " AUTO_SETUP
    AUTO_SETUP="${AUTO_SETUP:-Y}"
    if [[ "${AUTO_SETUP,,}" == "y" || "${AUTO_SETUP,,}" == "yes" ]]; then
      if ! command -v ollama >/dev/null 2>&1; then
        if command -v brew >/dev/null 2>&1; then
          echo "==> Installing Ollama via Homebrew..."
          brew install ollama
        else
          echo "[WARNING] Homebrew not found. Please install Ollama manually from https://ollama.com/download"
          echo "          Then run: ollama pull ${model}"
          return
        fi
      else
        echo "[OK] Ollama is already installed."
      fi

      if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
        echo "==> Starting Ollama server in the background..."
        nohup ollama serve >/tmp/chaturadarshan-ollama.log 2>&1 &
        sleep 2
      else
        echo "[OK] Ollama server is already running."
      fi

      echo "==> Pulling ${model} (this may take a few minutes)..."
      ollama pull "${model}"
    else
      echo "    Skipped automatic setup. When ready, run:"
      echo "      brew install ollama && ollama serve & && ollama pull ${model}"
    fi
  else
    OLLAMA_URL="http://ollama:11434"
    PROFILES+=(--profile ollama)
    if [[ "$allow_nvidia_prompt" == "yes" ]]; then
      read -rp "Enable NVIDIA GPU passthrough for Ollama container? [y/N]: " USE_NV
      if [[ "${USE_NV,,}" == "y" || "${USE_NV,,}" == "yes" ]]; then
        EXTRA_FILES+=(-f docker-compose.yml -f docker-compose.gpu.yml)
      fi
    fi
  fi
}

# Step 2: Present the 3 hardware & filtering tiers with honest trade-offs
cat <<'EOF'
Choose your ChaturaDarshan setup mode:

  1) High-End AI Mode  [All 8 categories — Highest Accuracy]
     • Model:      qwen2.5vl:7b (2s + scene-cut sampling)
     • Min Specs:  16 GB+ RAM | 8 GB+ GPU VRAM (or Apple Silicon M1/M2/M3/M4 16 GB+) | ~10 GB disk
     • Advantages: Best accuracy for Romance/Intimacy, Nudity, Violence, Gore,
                   Horror/Jumpscares, Substance Use, Flashing Lights & Profanity.
     • Trade-offs: Large model download (~5-6 GB) and high RAM/GPU usage during analysis
                   (model is automatically unloaded when idle so playback stays fast).

  2) Low-End Accurate AI Mode  [All 8 categories — Balanced]
     • Model:      qwen2.5vl:3b (4s + scene-cut sampling)
     • Min Specs:  8 GB RAM | 4-6 GB VRAM optional (CPU or Apple Silicon MLX) | ~4 GB disk
     • Advantages: Still detects all 8 categories automatically on modest hardware.
                   Supports Apple Silicon MLX/Metal Ollama for faster Mac analysis.
     • Trade-offs: Slightly lower accuracy on subtle scenes; slower on CPU-only hosts.

  3) No AI Mode (Transcript / Subtitle Only)  [1 auto-filter category]
     • Model:      None (server only — no ai-worker, no Ollama)
     • Min Specs:  1 GB RAM | 1-2 CPU cores | < 300 MB disk
     • Advantages: Instant install, tiny footprint, zero AI overhead.
     • Trade-offs: ONLY Profanity/Blasphemy auto-detection (via subtitles) is enabled.
                   Visual categories (Romance/Intimacy, Nudity, Violence, Gore,
                   Horror, Substance Use, Flashing Lights) are DISABLED in onboarding
                   and settings so no false promises are made (manual Timestamp Editor
                   still works for all categories).

EOF

read -rp "Enter choice [1/2/3] (default: 2): " CHOICE
CHOICE="${CHOICE:-2}"

mkdir -p data/config data/media/Movies data/media/TV data/downloads

AI_MODE="none"
AI_WORKER_URL=""
OLLAMA_URL=""
OLLAMA_MODEL="qwen2.5vl:3b"
SAMPLE_INTERVAL="4"
PROFILES=()
EXTRA_FILES=()

case "$CHOICE" in
  1)
    AI_MODE="high"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:7b"
    SAMPLE_INTERVAL="2"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL" "yes"
    ;;
  2)
    AI_MODE="low"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:3b"
    SAMPLE_INTERVAL="4"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL" "no"
    ;;
  3)
    AI_MODE="none"
    AI_WORKER_URL=""
    OLLAMA_URL=""
    ;;
  *)
    echo "[ERROR] Invalid selection: $CHOICE"
    exit 1
    ;;
esac

cat > .env <<EOF
CD_PORT=8080
CD_HW_ACCEL=auto
CD_AI_MODE=${AI_MODE}
CD_AI_WORKER_URL=${AI_WORKER_URL}
OLLAMA_URL=${OLLAMA_URL}
OLLAMA_MODEL=${OLLAMA_MODEL}
SAMPLE_INTERVAL_SEC=${SAMPLE_INTERVAL}
FLASH_DELTA_THRESHOLD=45
CONFIDENCE_THRESHOLD=0.65
EOF

echo ""
echo "==> Wrote .env (CD_AI_MODE=${AI_MODE})"
echo "==> Starting ChaturaDarshan with Docker Compose..."

if [[ "${#EXTRA_FILES[@]}" -gt 0 ]]; then
  docker compose "${EXTRA_FILES[@]}" "${PROFILES[@]}" up --build -d
elif [[ "${#PROFILES[@]}" -gt 0 ]]; then
  docker compose "${PROFILES[@]}" up --build -d
else
  docker compose up --build -d
fi

echo ""
echo "================================================================"
echo "  ChaturaDarshan is running!"
echo "  URL:    http://localhost:8080"
echo "  Mode:   ${AI_MODE}"
echo "  Media:  ./data/media/Movies  and  ./data/media/TV"
echo "================================================================"
