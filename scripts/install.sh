#!/usr/bin/env bash
set -euo pipefail

# ChaturaDarshan fast installer for Linux and macOS.
# Usage:
#   ./scripts/install.sh          # Standard Docker install (fast & lightweight)
#   ./scripts/install.sh --ai     # Include Local AI analyzer sidecar

WITH_AI=0
if [[ "${1:-}" == "--ai" ]]; then
  WITH_AI=1
fi

echo "==> Preparing ChaturaDarshan data directories..."
mkdir -p data/config data/media/Movies data/media/TV data/downloads

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  if [[ "$WITH_AI" -eq 1 ]]; then
    echo "==> Starting ChaturaDarshan + Local AI worker via Docker Compose..."
    docker compose --profile ai up --build -d
  else
    echo "==> Starting ChaturaDarshan via Docker Compose..."
    docker compose up --build -d
  fi
  echo ""
  echo "Done! Open http://localhost:8080 in your browser."
  echo "Drop video files inside ./data/media/Movies or ./data/media/TV."
  exit 0
fi

echo "Docker Compose not found. Checking local Go + Node.js toolchain for native build..."
if command -v go >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  echo "==> Building React frontend..."
  (cd frontend && npm install && npm run build)
  echo "==> Building single static Go binary..."
  (cd backend && CGO_ENABLED=0 go build -ldflags="-s -w" -o ../chaturadarshan ./cmd/server)
  echo ""
  echo "Build complete! Run: ./chaturadarshan"
  echo "Then open http://localhost:8080"
  if ! command -v ffmpeg >/dev/null 2>&1; then
    echo "Tip: Install ffmpeg (apt install ffmpeg / brew install ffmpeg) for MKV/HEVC transcoding."
  fi
  exit 0
fi

echo "Please install Docker Desktop (recommended) or Go 1.24+ & Node.js 22+ to install ChaturaDarshan."
exit 1
