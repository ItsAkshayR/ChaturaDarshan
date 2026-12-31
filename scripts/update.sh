#!/usr/bin/env bash
set -euo pipefail

# ChaturaDarshan Docker Updater (macOS Bash 3.2+ & Linux)
# Pulls latest code, preserves .env and ./data/, rebuilds containers, and cleans dangling images.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$REPO_ROOT"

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

section() { echo ""; echo "${C_INDIGO}◆${C_RESET}  ${C_BOLD}$1${C_RESET}"; echo "${C_MUTED}│${C_RESET}"; }
ok()      { echo "${C_MUTED}│${C_RESET}  ${C_GREEN}✓${C_RESET}  $1"; }
info()    { echo "${C_MUTED}│${C_RESET}  ${C_CYAN}•${C_RESET}  $1"; }
warn()    { echo "${C_MUTED}│${C_RESET}  ${C_AMBER}!${C_RESET}  $1"; }
fail()    { echo "${C_MUTED}│${C_RESET}  ${C_RED}✗${C_RESET}  $1"; }

echo ""
echo "${C_INDIGO}${C_BOLD}  ChaturaDarshan — Docker Updater${C_RESET}"
echo "  ${C_DIM}Preserves your .env, SQLite database, media, and .filter.json files${C_RESET}"

section "Pre-flight Checks"
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  fail "Docker and Docker Compose v2 are required."
  exit 1
fi
ok "Docker Compose available"

get_env_val() {
  local key="$1"
  [[ -f .env ]] || return 0
  grep -E "^[[:space:]]*${key}=" .env | tail -n 1 | cut -d'=' -f2- | sed 's/#.*//' | tr -d "\"'\r[:space:]" || true
}

AI_MODE="$(get_env_val CD_AI_MODE | tr '[:upper:]' '[:lower:]')"
ENV_WORKER_URL="$(get_env_val CD_AI_WORKER_URL)"
ENV_OLLAMA_URL="$(get_env_val OLLAMA_URL)"
ENV_PROFILES="$(get_env_val COMPOSE_PROFILES | tr '[:upper:]' '[:lower:]')"

# Fallback 1: check running/existing containers so an active AI setup is never downgraded to No-AI
if [[ -z "$AI_MODE" || "$AI_MODE" == "none" ]]; then
  RUNNING_MODE="$(docker inspect chaturadarshan --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E '^CD_AI_MODE=' | head -n 1 | cut -d'=' -f2- | tr -d "\"'\r[:space:]" | tr '[:upper:]' '[:lower:]' || true)"
  if [[ "$RUNNING_MODE" == "high" || "$RUNNING_MODE" == "low" ]]; then
    AI_MODE="$RUNNING_MODE"
    info "Preserved active container setting: CD_AI_MODE=${AI_MODE}"
  elif docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx 'chaturadarshan-ai'; then
    AI_MODE="low"
    info "Detected existing chaturadarshan-ai container — keeping AI mode enabled (low)"
  elif [[ -n "$ENV_WORKER_URL" || -n "$ENV_OLLAMA_URL" || "$ENV_PROFILES" == *ai* ]]; then
    AI_MODE="low"
    info "Detected AI worker / Ollama config in .env — keeping AI mode enabled (low)"
  fi
fi

if [[ -z "$AI_MODE" ]]; then
  AI_MODE="none"
fi

if [[ -f .env ]]; then
  ok "Detected config: ${C_BOLD}CD_AI_MODE=${AI_MODE}${C_RESET}"
else
  warn ".env not found — using detected/default mode: ${C_BOLD}CD_AI_MODE=${AI_MODE}${C_RESET}"
fi

section "Pulling Latest Changes"
if command -v git >/dev/null 2>&1 && [[ -d .git ]]; then
  BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'dev')"
  info "Pulling origin/${BRANCH}..."
  git pull --ff-only origin "$BRANCH" || warn "Could not fast-forward pull (continuing with local files)"
  ok "Source updated"
else
  warn "Not a git repository — skipping git pull"
fi

section "Rebuilding & Restarting Containers"
if [[ "$AI_MODE" == "high" || "$AI_MODE" == "low" ]]; then
  export CD_AI_MODE="$AI_MODE"
  export COMPOSE_PROFILES="ai"
  if [[ -z "$ENV_WORKER_URL" ]]; then
    export CD_AI_WORKER_URL="http://ai-worker:8000"
  fi
  info "Starting chaturadarshan + ai-worker (--profile ai, CD_AI_MODE=${CD_AI_MODE})..."
  docker compose --profile ai up --build -d
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'chaturadarshan-ai'; then
    ok "chaturadarshan-ai container is running"
  else
    warn "chaturadarshan-ai container did not stay running — check 'docker logs chaturadarshan-ai'"
  fi
else
  info "Starting chaturadarshan (No-AI mode)..."
  docker compose up --build -d
fi

info "Cleaning up old dangling Docker images..."
docker image prune -f >/dev/null 2>&1 || true

echo ""
echo "${C_GREEN}╭──────────────────────────────────────────────────────────────────╮${C_RESET}"
echo "${C_GREEN}│${C_RESET}  ${C_BOLD}ChaturaDarshan updated successfully!${C_RESET}                            ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Web UI:  ${C_CYAN}http://localhost:8080${C_RESET}                                ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Mode:    ${C_BOLD}${AI_MODE}${C_RESET}                                                 ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}╰──────────────────────────────────────────────────────────────────╯${C_RESET}"
echo ""
