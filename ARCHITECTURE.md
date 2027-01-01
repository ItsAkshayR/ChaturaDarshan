# ChaturaDarshan — Architecture Blueprint (v4.0)

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a customizable **Scene Filtering Engine** and **Multi-Engine AI Analyzer**. It is designed for Docker hosting with desktop browsers (Windows/macOS/Linux) and Fire TV Stick / Android TV (via a thin WebView wrapper) as clients.

---

## 1. Tech Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go (1.24+)** | Single static binary, ~20–40 MB idle RAM, goroutines for concurrent job execution, FFmpeg pipes, torrent piece reads, and SSE streams. |
| **Frontend** | **React 19 + TypeScript + Vite + Tailwind CSS + Zustand** | Responsive SPA embedded into the Go binary via `go:embed`; D-pad focus friendly for Fire TV / Android TV WebViews; Dark & Light themes. |
| **Database** | **SQLite (WAL mode, 4-conn pool)** via `modernc.org/sqlite` | Pure Go (zero CGO), concurrent reads alongside writes, clean cross-compilation for `linux/amd64` and `linux/arm64`. |
| **Media Engine** | **FFmpeg + FFprobe** (subprocess) | Universal container/codec support (MKV, AVI, MP4, HEVC, AV1, SRT, ASS) with HW accel auto-detection (VAAPI, QSV, NVENC, VideoToolbox) and `libx264` fallback. |
| **Torrent Engine** | **`anacrolix/torrent`** (embedded Go) | Built-in BitTorrent client with sequential piece prioritization, SSE live stats, and dynamic seeding policies (`off`, `until_complete`, `always`). |
| **AI Worker** | **Python + FastAPI** (`ai-worker` sidecar) | Multi-engine analyzer: ONNX MobileCLIP (`onnx`), Hybrid (`hybrid`), Local VLM (`ollama`), External Vision API (`external`), plus FFmpeg flashing-light & subtitle scanning. |
| **Player Core** | **Native `<video>` + `hls.js` + Custom Controls** | Millisecond-accurate filter loop (`Skip`, `Blackout`, `Blur`, `Mute`, `Blur + Mute`, `Blackout + Mute`) with original runtime & live "Ends at" clock. |
| **Packaging** | **Docker Compose + One-Command Installers** | `scripts/install.sh` & `scripts/install.ps1` with hardware-tier defaults and persistent `/config`, `/media`, and `/downloads` volumes. |

---

## 2. Deployment Architecture

| Service | Tech | Responsibility |
| :--- | :--- | :--- |
| **`chaturadarshan`** | Go + React SPA + SQLite + FFmpeg + `anacrolix/torrent` | Web UI, API, auth, library scanner, TMDB metadata, streaming/transcoding, torrent engine, `filter_cache`, job runner. |
| **`ai-worker`** *(AI profile)* | Python + FastAPI + ONNX Runtime + FFmpeg | Asynchronous scene/flash/subtitle analyzer writing `<video_basename>.filter.json` and reporting live progress/stats. |
| **Ollama / External API** *(optional)* | Host/Remote Ollama (Metal/MLX/CUDA) or OpenAI-compatible VLM | Visual context classification & Step-2 sub-category refinement for `ollama`, `hybrid`, and `external` modes. |

---

## 3. Authentication, Security & Onboarding

- **Admin Account:** Full **Username + Password** authentication (hashed with **Argon2id**) with password confirmation on initial setup.
- **Standard Users & TV PIN:**
  - First login on a device uses **Username + Password**, issuing an `HttpOnly` session cookie and a **trusted device token**.
  - Subsequent relogins on that trusted device support a **4–6 digit PIN** (TV-remote friendly).
- **Security Hardening:**
  - Sliding-window rate limiting (`5` failed attempts per 60s → HTTP `429`) on `/api/auth/login`, `/api/auth/pin-login`, and `/api/auth/verify-pin`.
  - API keys (`tmdb_api_key`, `external_api_key`) are masked (`***`) in responses and withheld from non-admin users.
  - Torrent mutations (`/api/torrents/magnet`, `/api/torrents/upload`, pause/resume/delete) are admin-only.
- **First-Login Filter Onboarding:** Users configure their own rules across **12 main categories** and **75+ sub-categories** (`Allow`, `Mute`, `Blur`, `Blur + Mute`, `Blackout`, `Blackout + Mute`, `Skip`). In **No-AI** mode, visual categories are disabled so no false promises are made.

---

## 4. Video Streaming & Transcoding Pipeline

```mermaid
flowchart LR
    Src["Local File or Torrent Reader"] --> Probe["FFprobe Metadata Cache"]
    Probe --> Decide{"Client Capability Check"}
    Decide -->|"Compatible container + codec"| Direct["Direct Play (HTTP 206 Range)"]
    Decide -->|"Video OK, bad container/audio"| Remux["Direct Stream (FFmpeg -c:v copy, AAC, HLS)"]
    Decide -->|"Incompatible video codec"| Transcode["Transcode (FFmpeg H.264 HW/SW, HLS)"]
    Direct --> Player["Custom Web Player / Fire TV WebView"]
    Remux --> Player
    Transcode --> Player
```

1. **Direct Play (~0% CPU):** Serves compatible MP4 (H.264/AAC) directly via HTTP `206 Partial Content`.
2. **Direct Stream / Remux (~3–8% CPU):** Copies compatible video stream (`-c:v copy`), transcodes incompatible audio to AAC, outputs 4s HLS segments.
3. **Full Transcode:** Transcodes incompatible video codecs (HEVC, AV1, etc.) to H.264 HLS using auto-detected HW acceleration or `libx264`.
4. **Subtitles & Seeking:** Extracts embedded SRT/WebVTT/ASS tracks to WebVTT on demand and supports dynamic HLS seeking from `-ss <target>`.

---

## 5. Multi-Engine Scene Filtering, `filter_cache` & `.filter.json`

### 5 AI Engine Modes
1. **`onnx` (Fast CPU — MobileCLIP):** Lightweight CPU image-text scoring across sampled keyframes.
2. **`hybrid` (ONNX + VLM Grid):** Uses ONNX to pre-filter candidate frames, then sends only suspicious frames to a VLM grid (`1x1`–`10x10`) for high-accuracy verification & sub-category refinement. **If ONNX has already completed for the file, Hybrid skips the full-video scan and ONNX pass and extracts only the ONNX-flagged windows.**
3. **`ollama` (Local VLM):** Sends sampled grids directly to a local/LAN Ollama VLM (`qwen2.5vl:3b` / `7b` or user-selected model).
4. **`external` (External Vision API):** Sends sampled grids to any OpenAI-compatible Vision API endpoint.
5. **`none` (No AI):** Scans sidecar/embedded subtitles against the profanity/blasphemy wordlist + FFmpeg flashing-light detection.

### 1:1 Folder Parity + SQLite `filter_cache`
- Every video maintains a matching `<video_basename>.filter.json` (`schema_version: "2.0"`) alongside the media file.
- Completed manifests are also cached in SQLite `filter_cache` keyed by `(media_key, engine)`:
  - **Movies:** `tmdb:movie:<tmdb_id>`
  - **TV Episodes:** `tmdb:tv:<show_tmdb_id>:s<season>:e<episode>`
  - **Fallback:** `hash:<file_hash>`
- **Instant Engine Switching & Runtime-Diff Safety:** Switching back to a previously completed engine restores the cached `.filter.json` immediately without re-running AI. Existing `.filter.json` files are never deleted until a replacement job completes (so canceling a job preserves your previous filter). If a file is deleted and re-downloaded with a different runtime (`> 3s` difference), the UI prompts **Reuse Anyway** vs. **Re-Analyze**.

### Per-Engine Parallelism
- **ONNX Workers** (`ai_onnx_concurrency`, 1–8)
- **Local Ollama Workers** (`ai_ollama_concurrency`, 1–8)
- **External VLM API Workers** (`ai_api_concurrency`, 1–8)
- **FFmpeg Extraction & Flash Workers** (`ai_extract_concurrency`, 1–8)
- **Concurrent AI Video Jobs** (`ai_job_concurrency`, 1–4) vs. **Concurrent Subtitle / No-AI Jobs** (`subtitle_job_concurrency`, 1–8)
- **TMDB Metadata Lookups** remain strictly sequential to avoid API rate-limiting.

---

## 6. UI Pages & Playback Features

- **Library (`/`)**: Jellyfin-style rows (Continue Watching with delete action, Recently Added, Movies, TV Shows) and search.
- **Media Detail (`/media/:id`)**: Poster/backdrop, runtime & "Ends at" clock, per-media AI engine picker with `✓ Cached` indicators & Force Re-Analyze, total analysis time taken, collapsible **Detected Scene Breakdown** with clickable category filter pills, "Play from here", Admin PIN-protected **Preview Unfiltered**, and **Report False Positive** (AI re-check).
- **Filter Jobs (`/jobs`)**: Dedicated analysis queue with live progress bars, ETA (`~Xm Ys left`), completion duration (`Took Xm Ys`), collapsible AI Brain & 12-category/sub-category comparison stats, and Kill/Restart/Delete controls.
- **Downloads (`/downloads`)**: Dedicated torrent/magnet manager with SSE live speeds, completion %, and seeding policy controls.
- **Player (`/play/:id`)**: Custom player controls, original runtime + live "Ends at" clock, real-time filter engine (`Skip` with dismissible skip button, `Blackout`, `Blur`, `Mute`), and built-in timestamp editor.
