#!/usr/bin/env bash
set -euo pipefail

# ChaturaDarshan Interactive Docker Installer (macOS Bash 3.2+ & Linux)
# Supports both:
#   curl -fsSL https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.sh | bash
#   ./scripts/install.sh

CD_REPO_URL="${CD_REPO_URL:-https://github.com/ItsAkshayR/ChaturaDarshan.git}"
CD_BRANCH="${CD_BRANCH:-dev}"
CD_INSTALL_DIR="${CD_INSTALL_DIR:-./ChaturaDarshan}"

# --- Styling (OpenClaw-inspired clean TUI) ---
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_DIM=$'\033[2m'
  C_INDIGO=$'\033[38;5;105m'
  C_CYAN=$'\033[38;5;45m'
  C_GREEN=$'\033[38;5;78m'
  C_AMBER=$'\033[38;5;214m'
  C_RED=$'\033[38;5;203m'
  C_MUTED=$'\033[38;5;244m'
else
  C_RESET="" C_BOLD="" C_DIM="" C_INDIGO="" C_CYAN="" C_GREEN="" C_AMBER="" C_RED="" C_MUTED=""
fi

is_yes() {
  case "${1:-}" in
    y|Y|yes|YES|Yes) return 0 ;;
    *) return 1 ;;
  esac
}

# Read from /dev/tty when piped (e.g. curl ... | bash) so interactive prompts still work.
prompt_read() {
  local __var="$1"
  local __val=""
  if [[ -t 0 ]]; then
    IFS= read -r __val || true
  elif [[ -e /dev/tty ]]; then
    IFS= read -r __val < /dev/tty || true
  fi
  printf -v "$__var" '%s' "$__val"
}

# Locate or clone the repository automatically
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
  REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
  if [[ -f "${REPO_ROOT}/docker-compose.yml" ]]; then
    cd "$REPO_ROOT"
  fi
fi

if [[ ! -f "./docker-compose.yml" || ! -d "./backend" ]]; then
  if ! command -v git >/dev/null 2>&1; then
    echo "${C_RED}✗${C_RESET}  git is required to download ChaturaDarshan. Please install git and re-run."
    exit 1
  fi
  if [[ -d "${CD_INSTALL_DIR}/.git" ]]; then
    echo "${C_CYAN}•${C_RESET}  Existing repository found in ${CD_INSTALL_DIR} — updating (${CD_BRANCH})..."
    cd "$CD_INSTALL_DIR"
    git pull --ff-only origin "$CD_BRANCH" || true
  else
    echo "${C_CYAN}•${C_RESET}  Cloning ChaturaDarshan (${CD_BRANCH}) into ${CD_INSTALL_DIR}..."
    git clone -b "$CD_BRANCH" "$CD_REPO_URL" "$CD_INSTALL_DIR"
    cd "$CD_INSTALL_DIR"
  fi
fi

section() {
  echo ""
  echo "${C_INDIGO}◆${C_RESET}  ${C_BOLD}$1${C_RESET}"
  echo "${C_MUTED}│${C_RESET}"
}

ok()   { echo "${C_MUTED}│${C_RESET}  ${C_GREEN}✓${C_RESET}  $1"; }
info() { echo "${C_MUTED}│${C_RESET}  ${C_CYAN}•${C_RESET}  $1"; }
warn() { echo "${C_MUTED}│${C_RESET}  ${C_AMBER}!${C_RESET}  $1"; }
fail() { echo "${C_MUTED}│${C_RESET}  ${C_RED}✗${C_RESET}  $1"; }

clear_banner() {
  echo ""
  echo "${C_INDIGO}${C_BOLD}   ____ _           _                   ____                 _                 ${C_RESET}"
  echo "${C_INDIGO}${C_BOLD}  / ___| |__   __ _| |_ _   _ _ __ __ _|  _ \\  __ _ _ __ ___| |__   __ _ _ __  ${C_RESET}"
  echo "${C_CYAN}${C_BOLD} | |   | '_ \\ / _\` | __| | | | '__/ _\` | | | |/ _\` | '__/ __| '_ \\ / _\` | '_ \\ ${C_RESET}"
  echo "${C_CYAN}${C_BOLD} | |___| | | | (_| | |_| |_| | | | (_| | |_| | (_| | |  \\__ \\ | | | (_| | | | |${C_RESET}"
  echo "${C_INDIGO}${C_BOLD}  \\____|_| |_|\\__,_|\\__|\\__,_|_|  \\__,_|____/ \\__,_|_|  |___/_| |_|\\__,_|_| |_|${C_RESET}"
  echo ""
  echo "  ${C_DIM}Self-Hosted Filtered Media Server  •  Play what you want, block what you don't${C_RESET}"
  echo ""
}

check_remote_model() {
  local url="$1"
  local model="$2"
  local tags_json
  if ! tags_json="$(curl -sf --max-time 5 "${url%/}/api/tags" 2>/dev/null)"; then
    warn "Could not reach Ollama at ${C_BOLD}${url}${C_RESET}."
    info "Make sure Ollama is running with ${C_CYAN}OLLAMA_HOST=0.0.0.0:11434${C_RESET}."
    return
  fi
  ok "Connected to Ollama at ${C_BOLD}${url}${C_RESET}"
  if echo "$tags_json" | grep -q "\"${model}"; then
    ok "Model ${C_BOLD}${model}${C_RESET} is already downloaded on ${url}"
  else
    warn "Model ${C_BOLD}${model}${C_RESET} was not found on ${url}."
    info "Run on your Ollama server:  ${C_CYAN}ollama pull ${model}${C_RESET}"
  fi
}

configure_ollama_host() {
  local model="$1"

  section "Ollama Runtime Location"
  echo "${C_MUTED}│${C_RESET}  ${C_BOLD}1)${C_RESET} This machine        ${C_GREEN}[RECOMMENDED]${C_RESET} ${C_DIM}Native GPU / Apple Silicon MLX/Metal${C_RESET}"
  echo "${C_MUTED}│${C_RESET}  ${C_BOLD}2)${C_RESET} Separate server     ${C_DIM}Connect to another machine on your LAN via URL${C_RESET}"
  echo "${C_MUTED}│${C_RESET}"
  printf "${C_INDIGO}└─${C_RESET} Where will Ollama run? ${C_MUTED}[1/2, default: 1]${C_RESET}: "
  prompt_read HOST_CHOICE
  HOST_CHOICE="${HOST_CHOICE:-1}"

  if [[ "$HOST_CHOICE" == "2" ]]; then
    echo ""
    printf "${C_INDIGO}└─${C_RESET} Enter remote Ollama URL ${C_MUTED}(e.g. http://192.168.1.50:11434)${C_RESET}: "
    prompt_read REMOTE_URL
    REMOTE_URL="${REMOTE_URL%/}"
    if [[ -z "$REMOTE_URL" ]]; then
      fail "Remote Ollama URL cannot be empty."
      exit 1
    fi
    OLLAMA_URL="$REMOTE_URL"
    check_remote_model "$OLLAMA_URL" "$model"
    return
  fi

  OLLAMA_URL="http://host.docker.internal:11434"
  section "Checking Local Ollama & Model"

  if ! command -v ollama >/dev/null 2>&1; then
    warn "Ollama is not installed on this machine."
    printf "${C_INDIGO}└─${C_RESET} Install Ollama now? ${C_MUTED}[Y/n]${C_RESET}: "
    prompt_read DO_INSTALL
    DO_INSTALL="${DO_INSTALL:-Y}"
    if is_yes "$DO_INSTALL"; then
      if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
        info "Installing Ollama via Homebrew (Apple Silicon Metal/MLX)..."
        brew install ollama
      elif [[ "$(uname -s)" == "Linux" ]]; then
        info "Installing Ollama via official Linux installer..."
        curl -fsSL https://ollama.com/install.sh | sh
      else
        warn "Please install Ollama manually from https://ollama.com/download"
        return
      fi
    else
      info "Skipped Ollama install. You can configure it anytime in Settings."
      return
    fi
  else
    ok "Ollama installed: ${C_DIM}$(ollama --version 2>/dev/null || echo 'ready')${C_RESET}"
  fi

  if ! curl -sf --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    info "Starting Ollama server in the background (OLLAMA_HOST=0.0.0.0)..."
    OLLAMA_HOST=0.0.0.0 nohup ollama serve >/tmp/chaturadarshan-ollama.log 2>&1 &
    sleep 2
  else
    ok "Ollama server is running"
    if [[ "$(uname -s)" == "Linux" ]]; then
      info "Tip: Ensure Ollama listens on ${C_CYAN}OLLAMA_HOST=0.0.0.0${C_RESET} so Docker can reach it."
    fi
  fi

  if ollama list 2>/dev/null | awk '{print $1}' | grep -Eq "^${model}(:|$)"; then
    ok "Model ${C_BOLD}${model}${C_RESET} is already downloaded"
  else
    warn "Model ${C_BOLD}${model}${C_RESET} is not downloaded yet."
    printf "${C_INDIGO}└─${C_RESET} Download ${C_BOLD}${model}${C_RESET} now (${C_CYAN}ollama pull ${model}${C_RESET})? ${C_MUTED}[Y/n]${C_RESET}: "
    prompt_read DO_PULL
    DO_PULL="${DO_PULL:-Y}"
    if is_yes "$DO_PULL"; then
      echo ""
      ollama pull "${model}"
      ok "Model ${C_BOLD}${model}${C_RESET} ready"
    else
      info "Skipped pull. Run ${C_CYAN}ollama pull ${model}${C_RESET} later or switch models in Settings."
    fi
  fi
}

# --- Main Wizard ---
clear_banner

section "System Check"
if ! command -v docker >/dev/null 2>&1; then
  fail "Docker is not installed."
  info "macOS: https://docs.docker.com/desktop/setup/install/mac-install/"
  info "Linux: https://docs.docker.com/engine/install/"
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  fail "Docker Compose (v2 plugin) is not available."
  info "Install: https://docs.docker.com/compose/install/"
  exit 1
fi

ok "Docker:         ${C_DIM}$(docker --version)${C_RESET}"
ok "Docker Compose: ${C_DIM}$(docker compose version)${C_RESET}"

section "Choose Filtering Tier"
echo "${C_MUTED}│${C_RESET}  ${C_BOLD}1) High-End AI Mode${C_RESET}  ${C_INDIGO}[HIGHEST ACCURACY]${C_RESET}"
echo "${C_MUTED}│${C_RESET}     Model:      ${C_CYAN}qwen2.5vl:7b${C_RESET} (2s low-res chunks + duplicate-frame skip)"
echo "${C_MUTED}│${C_RESET}     Min Specs:  16 GB+ RAM  |  8 GB+ VRAM or Apple Silicon M1–M4 16 GB+  |  ~10 GB disk"
echo "${C_MUTED}│${C_RESET}     Pros/Cons:  Best accuracy across all 12 categories & 79 sub-categories (works"
echo "${C_MUTED}│${C_RESET}                 without subtitles); larger ~5–6 GB download, unloads when idle."
echo "${C_MUTED}│${C_RESET}"
echo "${C_MUTED}│${C_RESET}  ${C_BOLD}2) Low-End Accurate AI Mode${C_RESET}  ${C_GREEN}[BALANCED • RECOMMENDED]${C_RESET}"
echo "${C_MUTED}│${C_RESET}     Model:      ${C_CYAN}qwen2.5vl:3b${C_RESET} (3s low-res chunks + duplicate-frame skip)"
echo "${C_MUTED}│${C_RESET}     Min Specs:  8 GB RAM  |  4–6 GB VRAM optional (CPU or Apple MLX)  |  ~4 GB disk"
echo "${C_MUTED}│${C_RESET}     Pros/Cons:  Detects all 12 categories & 79 sub-categories on modest hardware;"
echo "${C_MUTED}│${C_RESET}                 slightly less accurate on subtle scenes, slower on CPU-only hosts."
echo "${C_MUTED}│${C_RESET}"
echo "${C_MUTED}│${C_RESET}  ${C_BOLD}3) No AI Mode (Transcript / Subtitle Only)${C_RESET}  ${C_AMBER}[ULTRA-LIGHT]${C_RESET}"
echo "${C_MUTED}│${C_RESET}     Model:      None (server only — no ai-worker, no Ollama)"
echo "${C_MUTED}│${C_RESET}     Min Specs:  1 GB RAM  |  1–2 CPU cores  |  < 300 MB disk"
echo "${C_MUTED}│${C_RESET}     Pros/Cons:  Instant install & zero AI overhead. ONLY subtitle/text filtering"
echo "${C_MUTED}│${C_RESET}                 is auto-enabled; visual filters are disabled (manual editor works)."
echo "${C_MUTED}│${C_RESET}"
printf "${C_INDIGO}└─${C_RESET} Select mode ${C_MUTED}[1/2/3, default: 2]${C_RESET}: "
prompt_read CHOICE
CHOICE="${CHOICE:-2}"

mkdir -p data/config data/media/Movies data/media/TV data/downloads

AI_MODE="none"
AI_WORKER_URL=""
OLLAMA_URL=""
OLLAMA_MODEL="qwen2.5vl:3b"
SAMPLE_INTERVAL="3"
AI_CONCURRENCY="1"
AI_ONNX_CONCURRENCY="2"
AI_OLLAMA_CONCURRENCY="1"
AI_API_CONCURRENCY="4"
AI_EXTRACT_CONCURRENCY="2"
JOB_CONCURRENCY="1"
SUBTITLE_JOB_CONCURRENCY="2"
PROFILES=()

case "$CHOICE" in
  1)
    AI_MODE="high"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:7b"
    SAMPLE_INTERVAL="2"
    AI_CONCURRENCY="2"
    AI_ONNX_CONCURRENCY="4"
    AI_OLLAMA_CONCURRENCY="2"
    AI_API_CONCURRENCY="4"
    AI_EXTRACT_CONCURRENCY="4"
    JOB_CONCURRENCY="1"
    SUBTITLE_JOB_CONCURRENCY="4"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL"
    ;;
  2)
    AI_MODE="low"
    AI_WORKER_URL="http://ai-worker:8000"
    OLLAMA_MODEL="qwen2.5vl:3b"
    SAMPLE_INTERVAL="3"
    AI_CONCURRENCY="1"
    AI_ONNX_CONCURRENCY="2"
    AI_OLLAMA_CONCURRENCY="1"
    AI_API_CONCURRENCY="4"
    AI_EXTRACT_CONCURRENCY="2"
    JOB_CONCURRENCY="1"
    SUBTITLE_JOB_CONCURRENCY="2"
    PROFILES=(--profile ai)
    configure_ollama_host "$OLLAMA_MODEL"
    ;;
  3)
    AI_MODE="none"
    AI_WORKER_URL=""
    OLLAMA_URL=""
    AI_CONCURRENCY="1"
    AI_ONNX_CONCURRENCY="2"
    AI_OLLAMA_CONCURRENCY="1"
    AI_API_CONCURRENCY="4"
    AI_EXTRACT_CONCURRENCY="2"
    JOB_CONCURRENCY="1"
    SUBTITLE_JOB_CONCURRENCY="2"
    ;;
  *)
    fail "Invalid selection: $CHOICE"
    exit 1
    ;;
esac

COMPOSE_PROFILES_VAL=""
if [[ "$AI_MODE" == "high" || "$AI_MODE" == "low" ]]; then
  COMPOSE_PROFILES_VAL="ai"
fi

cat > .env <<EOF
COMPOSE_PROFILES=${COMPOSE_PROFILES_VAL}
CD_PORT=8080
CD_HW_ACCEL=auto
CD_AI_MODE=${AI_MODE}
CD_AI_WORKER_URL=${AI_WORKER_URL}
CD_JOB_CONCURRENCY=${JOB_CONCURRENCY}
CD_SUBTITLE_JOB_CONCURRENCY=${SUBTITLE_JOB_CONCURRENCY}
OLLAMA_URL=${OLLAMA_URL}
OLLAMA_MODEL=${OLLAMA_MODEL}
SAMPLE_INTERVAL_SEC=${SAMPLE_INTERVAL}
AI_CONCURRENCY=${AI_CONCURRENCY}
AI_ONNX_CONCURRENCY=${AI_ONNX_CONCURRENCY}
AI_OLLAMA_CONCURRENCY=${AI_OLLAMA_CONCURRENCY}
AI_API_CONCURRENCY=${AI_API_CONCURRENCY}
AI_EXTRACT_CONCURRENCY=${AI_EXTRACT_CONCURRENCY}
FLASH_DELTA_THRESHOLD=45
CONFIDENCE_THRESHOLD=0.65
EOF

section "Launching ChaturaDarshan"
ok "Saved .env (${C_BOLD}CD_AI_MODE=${AI_MODE}${C_RESET}, ${C_BOLD}OLLAMA_MODEL=${OLLAMA_MODEL}${C_RESET})"
info "Building & starting Docker Compose stack..."
echo ""

if [[ "${#PROFILES[@]}" -gt 0 ]]; then
  docker compose "${PROFILES[@]}" up --build -d
else
  docker compose up --build -d
fi

echo ""
echo "${C_GREEN}╭──────────────────────────────────────────────────────────────────╮${C_RESET}"
echo "${C_GREEN}│${C_RESET}  ${C_BOLD}ChaturaDarshan is live!${C_RESET}                                         ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}                                                                  ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Web UI:   ${C_CYAN}http://localhost:8080${C_RESET}                               ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Mode:     ${C_BOLD}${AI_MODE}${C_RESET}                                                ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Media:    ./data/media/Movies  &  ./data/media/TV             ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Tip:      Switch Ollama models & sample rate anytime in UI!   ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}╰──────────────────────────────────────────────────────────────────╯${C_RESET}"
echo ""
