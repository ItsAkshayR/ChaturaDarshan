# ChaturaDarshan — Architecture Blueprint (v5.0)

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a customizable **Scene Filtering Engine**, **CPU-First ONNX CLIP Visual Detection**, and **Subtitle-Context Text LLM Verification**. It is packaged for Docker hosting and supports desktop browsers as well as Fire TV Stick / Android TV (via a thin WebView wrapper).

---

## 1. Tech Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go (1.24+)** | Single static binary, ~20–40 MB idle RAM, goroutines for concurrent job execution, FFmpeg pipes, torrent piece reads, and SSE streams. |
| **Frontend** | **React 19 + TypeScript + Vite + Tailwind CSS + Zustand** | Responsive SPA embedded into the Go binary via `go:embed`; D-pad focus friendly for Fire TV / Android TV WebViews; Dark & Light themes. |
| **Database** | **SQLite (WAL mode, 4-conn pool)** via `modernc.org/sqlite` | Pure Go (zero CGO), concurrent reads alongside writes, clean cross-compilation for `linux/amd64` and `linux/arm64`. |
| **Media Engine** | **FFmpeg + FFprobe** (subprocess) | Universal container/codec support (MKV, AVI, MP4, HEVC, AV1, SRT, ASS) with HW accel auto-detection (VAAPI, QSV, NVENC, VideoToolbox) and `libx264` fallback. |
| **Torrent Engine** | **`anacrolix/torrent`** (embedded Go) | Built-in BitTorrent client with sequential piece prioritization, SSE live stats, and dynamic seeding policies (`off`, `until_complete`, `always`). |
| **AI Worker** | **Python + FastAPI** (`ai-worker` sidecar) | Quantized ONNX CLIP ViT-B/32 visual analyzer (`onnx`) with `0.5s` boundary refinement, FFmpeg flashing-light scanner, and optional **Text-only LLM** for subtitle dialogue & context verification. |
| **Player Core** | **Native `<video>` + `hls.js` + Custom Controls** | Millisecond-accurate filter loop (`Skip`, `Blackout`, `Blur`, `Mute`, `Blur + Mute`, `Blackout + Mute`) with original runtime, live "Ends at" clock, and WebVTT subtitle sync. |
| **Packaging** | **Docker Compose + One-Command Installers** | `scripts/install.sh` & `scripts/install.ps1` with persistent `/config`, `/media`, and `/downloads` volumes. |

---

## 2. Deployment Architecture

| Service | Tech | Responsibility |
| :--- | :--- | :--- |
| **`chaturadarshan`** | Go + React SPA + SQLite + FFmpeg + `anacrolix/torrent` | Web UI, API, auth, library scanner, TMDB metadata, streaming/transcoding, torrent engine, `filter_cache`, job runner. |
| **`ai-worker`** *(AI profile)* | Python + FastAPI + ONNX Runtime + FFmpeg | Asynchronous visual/flash/subtitle analyzer writing `<video_basename>.filter.json` and reporting live progress/frame counts. |
| **Text LLM** *(optional)* | Local Ollama (`qwen2.5:3b`) or OpenAI-compatible API | Text-only subtitle dialogue scanning and `±15s` context verification for borderline ONNX detections (no video frames ever leave the worker). |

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
- **First-Login Filter Onboarding:** Users configure their own playback rules across **12 main categories** and **60+ sub-categories** (`Allow`, `Mute`, `Blur`, `Blur + Mute`, `Blackout`, `Blackout + Mute`, `Skip`). In **No-AI** mode, visual categories are disabled.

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
4. **Subtitles & Seeking:** Extracts embedded SRT/WebVTT/ASS tracks to WebVTT on demand (`120s` timeout for large MKVs), forces HTML5 `TextTrack.mode = 'showing'` on selection, and supports dynamic HLS seeking from `-ss <target>`.

---

## 5. Scene Filtering Pipeline, Fine-Tuning & `filter_cache`

### Analysis Pipeline (`onnx` vs. `none`)
```mermaid
flowchart TD
    Job["JobRunner.processJob"] -->|"engine = none"| NoAI["Subtitle Wordlist + FFmpeg Flash Scan"]
    Job -->|"engine = onnx"| Parallel["Parallel Pass: Flash Scan + Wordlist + Subtitle Text LLM"]
    Parallel --> Extract["FFmpeg Keyframe Extraction (Fast 3s / Balanced 2s / High 1s)"]
    Extract --> ONNX["ONNX CLIP Scoring (2-Way Softmax + Custom Cues)"]
    ONNX --> Hysteresis["Temporal Hysteresis + Spike Suppression"]
    Hysteresis --> Edge["0.5s Edge Boundary Refinement + 400ms Safety Pad"]
    Edge --> Verify{"Text LLM + Subtitles Available?"}
    Verify -->|"Yes"| Ctx["+/-15s Subtitle Context Verification (conf < 0.86)"]
    Verify -->|"No / Silent"| Merge["Merge Adjacent Same-Category Segments -> .filter.json"]
    Ctx --> Merge
```

1. **`onnx` (ONNX CLIP + Optional Subtitle Text LLM):**
   - **Visual Scoring:** Quantized CLIP ViT-B/32 compares sampled frames against the 11 visual categories (58+ sub-category prompts) and an expanded cinema-neutral `BENIGN_PROMPTS` bank using non-diluting **2-way pairwise softmax** (`0.22` cosine floor + `+0.01` benign margin bias).
   - **Temporal Hysteresis & `0.5s` Edge Refinement:** Suppresses isolated 1-frame spikes, bridges 1-frame confidence dips, and probes lead-in/lead-out edges at `2 fps` (`0.5s`) with a `400ms` safety pad.
   - **Optional Subtitle Text LLM (`scan_subtitles_with_llm` & `_verify_onnx_with_subtitle_context`):** Uses a text-only LLM (Ollama or External API) to flag dialogue-based categories (`language_religion`, `suicide_ideation_dialogue`) and cross-check borderline ONNX hits against `±15s` of surrounding subtitle dialogue.
2. **`none` (No AI):** Scans sidecar/embedded subtitles against the wordlist + FFmpeg flashing-light detection.

### Admin Fine-Tuning & Category Controls
- **AI Scene Filtering Job (`ai_disabled_filters`):** Admins can enable/disable any main category or sub-category; disabled rules are excluded from ONNX scoring, subtitle LLM prompts, and FFmpeg passes (e.g. skipping `detect_flashing_lights` if strobe filters are off).
- **Per-Category & Sub-Category Tuning (`ai_filter_tuning`):** Admins can override the **Sensitivity Threshold** (`0.45`–`0.85`) and supply **Custom AI Visual Cues** (cached on-demand via ONNX `text_sess`) per category or sub-category.
- **Scan Accuracy Presets:** **Fast** (`3s` · `0.30`), **Balanced** (`2s` · `0.22`), and **High Accuracy** (`1s` · `0.15`).

### 1:1 Folder Parity + SQLite `filter_cache`
- Every video maintains a `<video_basename>.filter.json` (`schema_version: "2.0"`) alongside the media file, plus a cached copy in SQLite `filter_cache` keyed by TMDB movie/episode ID (or file hash fallback) with a `3s` runtime-diff safety prompt.
- Existing `.filter.json` files are preserved until replacement jobs complete, and explicit non-`none` AI job overrides fail fast on worker errors instead of silently falling back to No-AI.

---

## 6. UI Pages & Playback Features

- **Library (`/`)**: Jellyfin-style rows (Continue Watching with delete action, Recently Added, Movies, TV Shows) and search.
- **Media Detail (`/media/:id`)**: Poster/backdrop, runtime & "Ends at" clock, per-media engine picker (`Default`, `ONNX CLIP + Subtitle Text AI`, `No AI`) with `✓ Cached` indicators & Force Re-Analyze, collapsible **Detected Scene Breakdown** with clickable category pills, Admin PIN-protected **Preview Unfiltered**, and **Report False Positive** (subtitle-context AI re-check).
- **Filter Jobs (`/jobs`)**: Dedicated analysis queue with live progress bars (no artificial ticking), `done/total` frame counters across Flash and ONNX stages, ETA (`~Xm Ys left`), completion duration (`Took Xm Ys`), collapsible AI Brain & 12-category comparison stats, and Kill/Restart/Delete controls.
- **Downloads (`/downloads`)**: Dedicated torrent/magnet manager with SSE live speeds, completion %, and seeding policy controls.
- **Player (`/play/:id`)**: Custom player controls, original runtime + live "Ends at" clock, real-time filter engine (`Skip` with dismissible skip button, `Blackout`, `Blur`, `Mute`), WebVTT subtitle selector, and built-in timestamp editor.
