#!/usr/bin/env bash
set -euo pipefail

# ChaturaDarshan Interactive Docker Installer (Linux & macOS)
# Ollama runs natively on the host (for CUDA/ROCm/Apple Silicon MLX speed)
# OR on a separate remote server — keeping Docker lightweight and fast to update.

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

check_remote_model() {
  local url="$1"
  local model="$2"
  local tags_json
  if ! tags_json="$(curl -sf --max-time 5 "${url%/}/api/tags" 2>/dev/null)"; then
    echo "[WARNING] Could not reach Ollama at ${url}."
    echo "          Make sure Ollama is running and listening on OLLAMA_HOST=0.0.0.0:11434."
    return
  fi
  echo "[OK] Connected to Ollama at ${url}."
  if echo "$tags_json" | grep -q "\"${model}"; then
    echo "[OK] Model '${model}' is already downloaded on ${url}."
  else
    echo "[WARNING] Model '${model}' was NOT found on ${url}."
    echo "          Run this on your Ollama server:  ollama pull ${model}"
  fi
}

configure_ollama_host() {
  local model="$1"

  echo ""
  echo "Where will Ollama run?"
  echo "  1) On THIS machine (native GPU / Apple Silicon MLX/Metal — recommended)"
  echo "  2) On a SEPARATE server (enter remote Ollama endpoint URL)"
  read -rp "Enter choice [1/2] (default: 1): " HOST_CHOICE
  HOST_CHOICE="${HOST_CHOICE:-1}"

  if [[ "$HOST_CHOICE" == "2" ]]; then
    read -rp "Enter remote Ollama URL (e.g. http://192.168.1.50:11434): " REMOTE_URL
    REMOTE_URL="${REMOTE_URL%/}"
    if [[ -z "$REMOTE_URL" ]]; then
      echo "[ERROR] Remote Ollama URL cannot be empty."
      exit 1
    fi
    OLLAMA_URL="$REMOTE_URL"
    check_remote_model "$OLLAMA_URL" "$model"
    return
  fi

  # Option 1: Local Host Machine (checks install, service status, and model presence)
  OLLAMA_URL="http://host.docker.internal:11434"
  echo ""
  if ! command -v ollama >/dev/null 2>&1; then
    echo "[INFO] Ollama is NOT installed on this machine."
    read -rp "Install Ollama now? [Y/n]: " DO_INSTALL
    DO_INSTALL="${DO_INSTALL:-Y}"
    if [[ "${DO_INSTALL,,}" == "y" || "${DO_INSTALL,,}" == "yes" ]]; then
      if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
        echo "==> Installing Ollama via Homebrew (native Apple Silicon Metal/MLX)..."
        brew install ollama
      elif [[ "$(uname -s)" == "Linux" ]]; then
        echo "==> Installing Ollama via official Linux installer..."
        curl -fsSL https://ollama.com/install.sh | sh
      else
        echo "[WARNING] Please install Ollama manually from https://ollama.com/download"
        return
      fi
    else
      echo "    Skipped Ollama install. You can install it later and set the URL in Settings."
      return
    fi
  else
    echo "[OK] Ollama is already installed: $(ollama --version 2>/dev/null || echo 'found')"
  fi

  if ! curl -sf --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "==> Starting Ollama server in the background (OLLAMA_HOST=0.0.0.0)..."
    OLLAMA_HOST=0.0.0.0 nohup ollama serve >/tmp/chaturadarshan-ollama.log 2>&1 &
    sleep 2
  else
    echo "[OK] Ollama server is already running."
    if [[ "$(uname -s)" == "Linux" ]]; then
      echo "    [TIP] Ensure Ollama listens on 0.0.0.0 (OLLAMA_HOST=0.0.0.0) so Docker can reach it."
    fi
  fi

  if ollama list 2>/dev/null | awk '{print $1}' | grep -Eq "^${model}(:|$)"; then
    echo "[OK] Model '${model}' is already downloaded."
  else
    echo "[INFO] Model '${model}' is not downloaded yet."
    read -rp "Download '${model}' now ('ollama pull ${model}')? [Y/n]: " DO_PULL
    DO_PULL="${DO_PULL:-Y}"
    if [[ "${DO_PULL,,}" == "y" || "${DO_PULL,,}" == "yes" ]]; then
      ollama pull "${model}"
    else
      echo "    Skipped model pull. Run 'ollama pull ${model}' later or switch models inside Settings."
    fi
  fi
}

# Step 2: Present the 3 hardware & filtering tiers with honest trade-offs
cat <<'EOF'
Choose your ChaturaDarshan setup mode:

  1) High-End AI Mode  [All 12 categories & 75+ sub-categories — Highest Accuracy]
     • Model:      qwen2.5vl:7b (2s low-res chunk sampling + 2-step sub-category check)
     • Min Specs:  16 GB+ RAM | 8 GB+ GPU VRAM (or Apple Silicon M1/M2/M3/M4 16 GB+) | ~10 GB disk
     • Advantages: Best accuracy across all 12 categories & sub-categories (e.g. closed-mouth
                   vs. open-mouth kiss, gender-specific nudity, gunfire vs. fistfights,
                   phobias, self-harm, sensory triggers). Works even without subtitles.
     • Trade-offs: Large model download (~5-6 GB) and higher RAM/GPU usage during analysis
                   (model is automatically unloaded when idle so playback stays fast).

  2) Low-End Accurate AI Mode  [All 12 categories & 75+ sub-categories — Balanced]
     • Model:      qwen2.5vl:3b (3s low-res chunk sampling + 2-step sub-category check)
     • Min Specs:  8 GB RAM | 4-6 GB VRAM optional (CPU or Apple Silicon MLX) | ~4 GB disk
     • Advantages: Detects all 12 categories automatically on modest hardware, even without
                   subtitles. Supports native host GPU / Apple Silicon MLX or remote Ollama.
     • Trade-offs: Slightly lower accuracy on subtle sub-categories; slower on CPU-only hosts.

  3) No AI Mode (Transcript / Subtitle Only)  [Subtitle/Text categories only]
     • Model:      None (server only — no ai-worker, no Ollama)
     • Min Specs:  1 GB RAM | 1-2 CPU cores | < 300 MB disk
     • Advantages: Instant install, tiny footprint, zero AI overhead.
     • Trade-offs: ONLY subtitle/text-based filtering (Language, Abuse & Religious Respect,
                   and suicidal dialogue) is auto-enabled. Visual categories are DISABLED
                   in onboarding & settings so no false promises are made (manual
                   Timestamp Editor still works for all 12 categories & sub-categories).

EOF

read -rp "Enter choice [1/2/3] (default: 2): " CHOICE
CHOICE="${CHOICE:-2}"

mkdir -p data/config data/media/Movies data/media/TV data/downloads

AI_MODE="none"
AI_WORKER_URL=""
OLLAMA_URL=""
OLLAMA_MODEL="qwen2.5vl:3b"
SAMPLE_INTERVAL="3"
PROFILES=()

case "$CHOICE" in
  1)
    AI_MODE="high"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:7b"
    SAMPLE_INTERVAL="2"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL"
    ;;
  2)
    AI_MODE="low"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:3b"
    SAMPLE_INTERVAL="3"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL"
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
echo "==> Wrote .env (CD_AI_MODE=${AI_MODE}, OLLAMA_MODEL=${OLLAMA_MODEL})"
echo "==> Starting ChaturaDarshan with Docker Compose..."

if [[ "${#PROFILES[@]}" -gt 0 ]]; then
  docker compose "${PROFILES[@]}" up --build -d
else
  docker compose up --build -d
fi

echo ""
echo "================================================================"
echo "  ChaturaDarshan is running!"
echo "  URL:    http://localhost:8080"
echo "  Mode:   ${AI_MODE}"
echo "  Tip:    You can switch Ollama models anytime in Settings!"
echo "================================================================"
