<p align="center">
  <img src="frontend/public/logo.jpg" alt="ChaturaDarshan Logo" width="120" />
</p>

# ChaturaDarshan

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a customizable **Scene Filtering Engine** and **Local AI analyzer**.

> *Play what you want, and seamlessly skip, mute, or blackout what you don't.*

---

## Features

- **Lightweight Single-Binary + Docker Server:** Go 1.24 backend with embedded React 19 + TypeScript + Tailwind CSS UI and pure-Go SQLite (`WAL` mode).
- **Universal Playback Pipeline:** 3-tier FFmpeg engine (**Direct Play** HTTP 206, **Remux** `-c:v copy` HLS, **Transcode** H.264 HLS with optional HW acceleration) + on-demand WebVTT subtitles.
- **Customizable Scene Filtering Engine:**
  - **First-Login Onboarding Wizard:** Users choose their preferred action (`Allow`, `Mute Audio`, `Blackout Video`, `Blackout + Mute`, or `Skip Scene`) for each category: *Romance/Intimacy*, *Nudity*, *Violence/Fights*, *Gore*, *Horror/Jumpscares*, *Flashing Lights*, *Profanity/Blasphemy*, and *Substance Use*.
  - **Millisecond-Accurate Player Sync:** High-frequency `requestAnimationFrame` loop executes skips, blackouts, and mutes cleanly without stalling playback.
  - **1:1 `.filter.json` Folder Parity:** Every video file `<name>.<ext>` expects a matching `<name>.filter.json` inside the exact same folder. Missing manifests trigger a clear in-player alert with **Generate Now**, **Open Editor**, or **Play Anyway**.
  - **Built-in Timestamp Editor:** Mark ranges with `[` / `]` hotkeys, view color-coded timeline markers, save directly to `.filter.json`, and export JSON.
- **Local AI Analyzer Sidecar (`ai-worker/`):** Optional Python/FastAPI worker with FFmpeg flashing-lights detection, subtitle cue scanning, and pluggable local VLM classification (Ollama e.g. `moondream` / `qwen2.5vl`).
- **Embedded Torrent & Magnet Engine (`anacrolix/torrent`):**
  - Paste a `magnet:?` link or upload a `.torrent` file directly in the **Downloads Dashboard**.
  - Live SSE stats: download speed, upload/seeding speed, percentage, downloaded/total size, and seeded size.
  - **Seeding Policy Setting:** `Off`, `Seed Until Complete` (auto-stops at 100%), or `Keep Seeding`.
  - **Download-Before-Filter Gate:** `.filter.json` generation is held until a torrent reaches **100% completion**.
- **Auth & TV-Friendly Design:**
  - Admin & User **Username + Password** login (Argon2id hashed).
  - **Device-bound 4–6 digit PIN quick relogin** for Fire TV Stick / Android TV remotes.
  - **Dark / Light Themes**, **Continue Watching** row, TMDB poster/metadata caching, and a thin **Android TV / Fire TV WebView APK wrapper** (`tv-app/`).

---

## Fast Installation (All Operating Systems)

### Option 1: Docker Compose (Recommended — Fastest & Easiest)

Works identically on **Windows (Docker Desktop)**, **macOS**, and **Linux**.

```bash
git clone https://github.com/ItsAkshayR/ChaturaDarshan.git
cd ChaturaDarshan
```

**Linux / macOS:**
```bash
chmod +x scripts/install.sh
./scripts/install.sh          # Lightweight server (default)
./scripts/install.sh --ai     # Include Local AI analyzer worker
```

**Windows (PowerShell):**
```powershell
.\scripts\install.ps1         # Lightweight server (default)
.\scripts\install.ps1 -AI     # Include Local AI analyzer worker
```

**Or run Docker directly:**
```bash
docker compose up --build -d
# Optional: enable Local AI worker (+ optional Ollama VLM)
docker compose --profile ai up --build -d
docker compose --profile ai --profile ollama up --build -d
```

Open **`http://localhost:8080`** (or `http://<your-server-lan-ip>:8080` from another device) to create your Admin account!

---

### Option 2: Native Single Binary (No Docker)

Prerequisites: **Go 1.24+**, **Node.js 22+**, and **FFmpeg** (for MKV/HEVC remuxing/transcoding).

| OS | Install FFmpeg |
| :--- | :--- |
| **Linux (Ubuntu/Debian)** | `sudo apt-get install -y ffmpeg` |
| **macOS** | `brew install ffmpeg` |
| **Windows** | `winget install Gyan.FFmpeg` |

Then run the same installer script (`./scripts/install.sh` on Linux/macOS or `.\scripts\install.ps1` on Windows)—it automatically falls back to building the single static executable with the embedded React UI.

---

### Option 3: Fire TV Stick & Android TV App

A thin full-screen WebView APK wrapper lives in [`tv-app/`](tv-app/README.md). Build it in Android Studio and sideload via `adb` to launch ChaturaDarshan directly from your TV home screen with Leanback focus support and PIN quick relogin.

---

## Repository Structure

```text
ChaturaDarshan/
├── ARCHITECTURE.md          # Complete v3.1 system architecture blueprint
├── Dockerfile               # Multi-stage static Go + React + FFmpeg image
├── docker-compose.yml       # Server + optional Local AI & Ollama profiles
├── backend/                 # Go server, SQLite, auth, FFmpeg, TMDB, torrents
├── frontend/                # React 19 + TypeScript + Vite + Tailwind v4 SPA
├── ai-worker/               # Optional Python/FastAPI Local AI scene analyzer
├── tv-app/                  # Thin Kotlin WebView wrapper for Fire TV / Android TV
└── scripts/                 # One-command installers (Linux/macOS & Windows)
```

---

## Folder Structure & `.filter.json` Parity

Every video inside a managed media folder maps **1:1** to a sidecar manifest in the **exact same folder**:

```text
data/media/
├── Movies/
│   ├── SampleVideo.2026.mkv
│   └── SampleVideo.2026.filter.json
└── TV/
    ├── SampleSeries.S01E01.mkv
    └── SampleSeries.S01E01.filter.json
```

If a `.filter.json` file is missing when you play a video, the player notifies you immediately with quick actions to **Generate Now**, **Open Timestamp Editor**, or **Play Anyway**.

---

## License

See [LICENSE.md](LICENSE.md).
