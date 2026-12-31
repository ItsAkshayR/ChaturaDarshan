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

if [[ ! -f .env ]]; then
  warn ".env not found — defaulting to CD_AI_MODE=none. Run ./scripts/install.sh for full setup."
  AI_MODE="none"
else
  AI_MODE="$(grep -E '^CD_AI_MODE=' .env | head -n 1 | cut -d'=' -f2 | tr -d '[:space:]' || echo "none")"
  ok "Detected existing config: ${C_BOLD}CD_AI_MODE=${AI_MODE:-none}${C_RESET}"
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
  info "Starting chaturadarshan + ai-worker (--profile ai)..."
  docker compose --profile ai up --build -d
else
  info "Starting chaturadarshan..."
  docker compose up --build -d
fi

info "Cleaning up old dangling Docker images..."
docker image prune -f >/dev/null 2>&1 || true

echo ""
echo "${C_GREEN}╭──────────────────────────────────────────────────────────────────╮${C_RESET}"
echo "${C_GREEN}│${C_RESET}  ${C_BOLD}ChaturaDarshan updated successfully!${C_RESET}                            ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Web UI:  ${C_CYAN}http://localhost:8080${C_RESET}                                ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}│${C_RESET}  • Mode:    ${C_BOLD}${AI_MODE:-none}${C_RESET}                                                 ${C_GREEN}│${C_RESET}"
echo "${C_GREEN}╰──────────────────────────────────────────────────────────────────╯${C_RESET}"
echo ""
