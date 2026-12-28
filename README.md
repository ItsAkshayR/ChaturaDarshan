<p align="center">
  <img src="frontend/public/logo.jpg" alt="ChaturaDarshan Logo" width="120" />
</p>

# ChaturaDarshan

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a customizable **Scene Filtering Engine** and **Local AI analyzer**.

> *Play what you want, and seamlessly skip, mute, or blackout what you don't.*

---

## Supported Scene Filter Categories (What We Can Block)

Users choose their preferred action (**Allow**, **Mute Audio**, **Blackout Video**, **Blackout + Mute**, or **Skip Scene**) for each category during first-login onboarding and anytime in **Settings**:

| Category | What It Filters | Auto-Detected in AI Modes (`high`/`low`) | Auto-Detected in No-AI Mode (`none`) |
| :--- | :--- | :---: | :---: |
| **Romance / Intimacy** | Romantic or intimate scenes | Yes | Disabled *(manual editor only)* |
| **Nudity** | Partial or explicit nudity | Yes | Disabled *(manual editor only)* |
| **Violence / Fights** | Physical fights, weapons, combat | Yes | Disabled *(manual editor only)* |
| **Gore** | Graphic injuries or blood | Yes | Disabled *(manual editor only)* |
| **Horror / Jumpscares** | Sudden scares or disturbing horror | Yes | Disabled *(manual editor only)* |
| **Flashing Lights** | Rapid strobe / photosensitive sequences | Yes *(FFmpeg luminance check)* | Disabled *(manual editor only)* |
| **Profanity / Blasphemy** | Swear words or religious slurs / blasphemy | Yes *(subtitle cue scan)* | **Yes** *(subtitle cue scan)* |
| **Substance Use** | Alcohol, smoking, or drug scenes | Yes | Disabled *(manual editor only)* |

> **Manual Timestamp Editor:** Regardless of AI mode, you can always mark `Start` (`[`) and `End` (`]`) ranges while watching and save them directly to `<video>.filter.json` for **any** of the 8 categories above.

---

## Key Features

- **Lightweight Single-Binary + Docker Server:** Go 1.24 backend with embedded React 19 + TypeScript + Tailwind CSS UI and pure-Go SQLite (`WAL` mode).
- **Universal Playback Pipeline:** 3-tier FFmpeg engine (**Direct Play** HTTP 206, **Remux** `-c:v copy` HLS, **Transcode** H.264 HLS with optional HW acceleration) + on-demand WebVTT subtitles.
- **External / Host Ollama Architecture (Zero Docker Bloat):** Ollama is **not** bundled inside Docker Compose—keeping containers small, fast to update, and letting you use native GPU acceleration (Apple Silicon Metal/MLX, NVIDIA CUDA, AMD ROCm) or a separate LAN GPU server.
- **Switch AI Models Right from the UI:** In **Settings → Local AI Model, Ollama Endpoint & TMDB**, admins can type any Ollama vision model tag (e.g., `qwen2.5vl:7b`, `gemma3:4b`, `llama3.2-vision:11b`) or click any model already installed on their Ollama server—no Docker restart or repo changes required!
- **Zero AI Overhead When Idle:** The AI worker has no background inference loop and explicitly unloads the model (`keep_alive: 0`) right after analyzing a video so RAM/VRAM stay free for playback.
- **1:1 `.filter.json` Folder Parity:** Every video file `<name>.<ext>` expects a matching `<name>.filter.json` inside the exact same folder. Missing manifests trigger an in-player alert with **Generate Now**, **Open Editor**, or **Play Anyway**.
- **Embedded Torrent & Magnet Engine (`anacrolix/torrent`):** Live SSE **Downloads Dashboard**, configurable seeding policy (`Off`, `Seed Until Complete`, `Keep Seeding`), and a strict **download-before-filter gate** (`.filter.json` analysis only starts after reaching 100%).
- **Auth & TV-Friendly Design:** Username/Password login (Argon2id) + **device-bound 4–6 digit PIN quick relogin**, **Dark / Light Themes**, **Continue Watching**, TMDB artwork caching, and a thin **Fire TV / Android TV WebView APK wrapper** (`tv-app/`).

---

## Installation Tiers, Trade-offs & Minimum Hardware

| Mode | Default Model & Sampling | Minimum Hardware | Advantages | Trade-offs |
| :--- | :--- | :--- | :--- | :--- |
| **1. High-End AI** (`CD_AI_MODE=high`) | `qwen2.5vl:7b` (scene-cut + every 2s) | **16 GB+ RAM**, **8 GB+ GPU VRAM** *(or Apple Silicon M1/M2/M3/M4 16 GB+)*, **~10 GB disk** | Highest accuracy across all 8 categories, best for subtle scenes. | Large model download (~5–6 GB) and higher RAM/GPU usage during analysis. |
| **2. Low-End Accurate AI** (`CD_AI_MODE=low`) | `qwen2.5vl:3b` (scene-cut + every 4s) | **8 GB RAM**, 4–6 GB VRAM optional (CPU or Apple Silicon MLX), **~4 GB disk** | Detects all 8 categories automatically on modest hardware. | Slightly lower accuracy on brief/subtle scenes; slower on CPU-only hosts. |
| **3. No AI — Transcript Only** (`CD_AI_MODE=none`) | None (`chaturadarshan` only) | **1 GB RAM**, 1–2 CPU cores, **< 300 MB disk** | Instant install, tiny footprint, zero AI overhead. | **Only** subtitle profanity/blasphemy auto-detection is enabled; visual categories are disabled in UI. |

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
1. Verify **Docker** and **Docker Compose v2** are installed.
2. Present the 3 tiers above with advantages, trade-offs, and minimum specs.
3. Ask whether Ollama runs on **this same machine** *(checks if Ollama is installed, running, and whether the model is already downloaded—offering to install/start/pull it for you)* **or on a separate remote server** *(pings the URL and verifies whether the required model is pulled there)*.
4. Write `.env` and start the lightweight Docker Compose stack.

> **Tip for Linux / Remote Ollama Servers:** Native Ollama listens on `127.0.0.1:11434` by default. Set `OLLAMA_HOST=0.0.0.0` on your Ollama machine so Docker containers or other LAN devices can reach it.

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
├── docker-compose.yml       # Lightweight server + optional ai-worker profile
├── backend/                 # Go server, SQLite, auth, FFmpeg, TMDB, torrents
├── frontend/                # React 19 + TypeScript + Vite + Tailwind v4 SPA
├── ai-worker/               # Python/FastAPI scene analyzer (connects to host/remote Ollama)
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

---

## License

See [LICENSE.md](LICENSE.md).
