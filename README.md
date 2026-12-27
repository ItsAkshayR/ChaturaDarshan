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
- **Honest, Hardware-Aware Scene Filtering:**
  - **First-Login Onboarding Wizard:** Users choose their preferred action (`Allow`, `Mute Audio`, `Blackout Video`, `Blackout + Mute`, or `Skip Scene`) for each available category.
  - **No False Promises:** If you install **No AI Mode**, visual categories are automatically disabled in Onboarding & Settings so only **Profanity / Blasphemy** (transcript/subtitle scan) is presented as automatic. Manual Timestamp Editor remains available for all 8 categories.
  - **Millisecond-Accurate Player Sync:** High-frequency `requestAnimationFrame` loop executes skips, blackouts, and mutes cleanly without stalling playback.
  - **1:1 `.filter.json` Folder Parity:** Every video file `<name>.<ext>` expects a matching `<name>.filter.json` inside the exact same folder. Missing manifests trigger an in-player alert with **Generate Now**, **Open Editor**, or **Play Anyway**.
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

## Installation Tiers, Trade-offs & Minimum Hardware

The interactive Docker installer lets you pick the right mode for your hardware—so you know exact capabilities and trade-offs up front:

| Mode | Model & Sampling | Minimum Hardware | Advantages | Trade-offs | Active Auto-Filter Categories |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. High-End AI** (`CD_AI_MODE=high`) | `qwen2.5vl:7b` (scene-cut + every 2s) | **16 GB+ RAM**, **8 GB+ GPU VRAM** *(or Apple Silicon M1/M2/M3/M4 16 GB+)*, **~10 GB disk** | Highest accuracy across all visual & audio categories. Best for subtle scenes. | Large download (~5–6 GB) and high RAM/GPU usage. | **All 8 categories** |
| **2. Low-End Accurate AI** (`CD_AI_MODE=low`) | `qwen2.5vl:3b` (scene-cut + every 4s) | **8 GB RAM**, 4–6 GB VRAM optional (CPU works), **~4 GB disk** | Detects all 8 categories automatically on modest servers and mini-PCs. | Slightly lower accuracy on brief/subtle scenes; slower on CPU-only hosts. | **All 8 categories** |
| **3. No AI — Transcript Only** (`CD_AI_MODE=none`) | None (`chaturadarshan` only) | **1 GB RAM**, 1–2 CPU cores, **< 300 MB disk** | Instant install, tiny footprint, runs on almost any device. | **Only** subtitle/transcript profanity filtering is automatic; visual categories are disabled in UI. | **`Profanity / Blasphemy` only** *(manual Timestamp Editor still works for all 8)* |

> **Apple Silicon MacBook Tip (M1/M2/M3/M4):** Docker Desktop on macOS cannot pass Apple's GPU into Linux containers, so running Ollama inside Docker on a Mac falls back to slow CPU. When you choose **High-End AI** in `scripts/install.sh` and confirm you are on an Apple Silicon Mac, the installer automatically configures `OLLAMA_URL=http://host.docker.internal:11434` so you can run **native Metal/MLX-accelerated Ollama** on macOS for much faster analysis!

---

## Fast Docker Installation (All Operating Systems)

```bash
git clone https://github.com/ItsAkshayR/ChaturaDarshan.git
cd ChaturaDarshan
```

**Linux / macOS:**
```bash
chmod +x scripts/install.sh
./scripts/install.sh
```

**Windows (PowerShell):**
```powershell
.\scripts\install.ps1
```

Both wizards automatically:
1. Verify **Docker** and **Docker Compose v2** are installed (with direct install links if missing).
2. Show the 3 modes above with advantages, trade-offs, and minimum specs.
3. Ask about **Apple Silicon MLX/Metal Ollama** (on macOS/Linux script) or **NVIDIA GPU passthrough** for High-End AI.
4. Write `.env` and start the exact Docker Compose stack needed.

Open **`http://localhost:8080`** (or `http://<your-server-lan-ip>:8080` from another device) to create your Admin account!

---

## Fire TV Stick & Android TV App

A thin full-screen WebView APK wrapper lives in [`tv-app/`](tv-app/README.md). Build it in Android Studio and sideload via `adb` to launch ChaturaDarshan directly from your TV home screen with Leanback focus support and PIN quick relogin.

---

## Repository Structure

```text
ChaturaDarshan/
├── ARCHITECTURE.md          # Complete v3.1 system architecture blueprint
├── Dockerfile               # Multi-stage static Go + React + FFmpeg image
├── docker-compose.yml       # Env-driven server + optional AI/Ollama profiles
├── docker-compose.gpu.yml   # NVIDIA CUDA passthrough override for Ollama
├── backend/                 # Go server, SQLite, auth, FFmpeg, TMDB, torrents
├── frontend/                # React 19 + TypeScript + Vite + Tailwind v4 SPA
├── ai-worker/               # Python/FastAPI Local AI scene analyzer
├── tv-app/                  # Thin Kotlin WebView wrapper for Fire TV / Android TV
└── scripts/                 # Interactive Docker installers (Linux/macOS & Windows)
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
