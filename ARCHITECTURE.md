# ChaturaDarshan — Architecture Blueprint (v3.1)

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a custom **Scene Filtering Engine** and **Local AI analyzer**. It is designed for Docker hosting with desktop browsers (Windows/macOS) and Fire TV Stick / Android TV (via a thin WebView wrapper APK) as clients.

---

## 1. Tech Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go (1.24+)** | Single static binary, ~20–40 MB idle RAM, goroutines for concurrent FFmpeg pipes, torrent piece reads, and library watchers. |
| **Frontend** | **React 19 + TypeScript + Vite + Tailwind CSS + Zustand** | Responsive SPA embedded into the Go binary via `go:embed`; D-pad focus friendly for Fire TV / Android TV WebViews. |
| **Database** | **SQLite (WAL mode)** via `modernc.org/sqlite` | Pure Go (zero CGO), clean cross-compilation for `linux/amd64` and `linux/arm64`. |
| **Media Engine** | **FFmpeg + FFprobe** (subprocess) | Universal container/codec support (MKV, AVI, MP4, HEVC, AV1, SRT, ASS) with HW accel auto-detection (VAAPI, QSV, NVENC, VideoToolbox) and `libx264` fallback. |
| **Torrent Engine** | **`anacrolix/torrent`** (embedded Go) | Built-in BitTorrent client with HTTP range / sequential piece prioritization and dynamic seeding policies. |
| **Local AI Worker** | **Python + FastAPI** (`ai-worker` sidecar) | Async scene/audio analyzer (`faster-whisper` word timestamps + local vision classifiers + flashing-lights luminance check). |
| **Player Core** | **Native `<video>` + `hls.js`** | Deterministic frame-accurate control for skips, blackouts, and audio gain ramps. |
| **Packaging** | **Docker Compose** (multi-arch) | Persistent `/config`, `/media`, and `/downloads` volumes. |

---

## 2. Deployment Architecture

Three Docker services sharing `/media` and `/config`:

| Service | Tech | Responsibility |
| :--- | :--- | :--- |
| **`chaturadarshan`** | Go + React SPA + SQLite + FFmpeg + `anacrolix/torrent` | Web UI, API, auth, library scanner, streaming/transcoding, torrent engine, sidecar parity monitor. |
| **`ai-worker`** *(Phase 3)* | Python + FastAPI + `faster-whisper` + local vision models | Asynchronous scene & audio analyzer writing `<video_basename>.filter.json`. |
| **`ollama`** *(optional profile)* | Local VLM runner | High-accuracy visual context verification for ambiguous candidate scenes. |

---

## 3. Authentication & Device PIN Model

- **Admin Account:** Full **Username + Password** authentication (hashed with **Argon2id**). Created on first-run setup screen (or via Docker environment variables).
- **Standard Users:**
  - **Initial login on a device:** Full **Username + Password** login creates a server session and binds a **trusted device token**.
  - **Quick relogin on that device:** Once authenticated, users can switch back in using a **4-digit PIN** (TV-remote friendly). Full password login always remains available.
- **First-Login Filter Onboarding (Phase 2):** No pre-selected preset templates forced on users. When `onboarding_completed = false`, users select an action (`Allow`, `Mute`, `Blackout`, `Blackout + Mute`, or `Skip`) for each category:
  - *Romance/Intimacy*, *Nudity*, *Violence/Fights*, *Gore*, *Horror/Jumpscares*, *Flashing Lights*, *Profanity/Blasphemy*, *Substance Use*.

---

## 4. Video Streaming & Transcoding Pipeline

```mermaid
flowchart LR
    Src["Local File or Torrent Reader"] --> Probe["FFprobe Metadata Cache"]
    Probe --> Decide{"Client Capability Check"}
    Decide -->|"Compatible container + codec"| Direct["Direct Play (HTTP 206 Range)"]
    Decide -->|"Video OK, bad container/audio"| Remux["Direct Stream (FFmpeg -c:v copy, AAC, HLS)"]
    Decide -->|"Incompatible video codec"| Transcode["Transcode (FFmpeg H.264 HW/SW, HLS)"]
    Direct --> Player["Browser / Fire TV WebView"]
    Remux --> Player
    Transcode --> Player
```

1. **Direct Play (~0% CPU):** Serves compatible MP4 (H.264/AAC) directly via HTTP `206 Partial Content`.
2. **Direct Stream / Remux (~3–8% CPU):** Copies compatible video stream (`-c:v copy`), transcodes incompatible audio (e.g., DTS/AC3/TrueHD) to AAC, outputs 4s HLS segments.
3. **Full Transcode:** Transcodes incompatible video codecs (HEVC 10-bit, AV1, etc.) to H.264 HLS using auto-detected HW acceleration or `libx264 -preset veryfast`.
4. **Subtitles:** Extracts embedded SRT/WebVTT/ASS tracks on demand to WebVTT endpoints without forcing video burn-in.
5. **Dynamic HLS Seeking:** Restarting FFmpeg at `-ss <target>` with a fresh session playlist when seeking to ungenerated segments.

---

## 5. Scene Filtering Engine & `.filter.json` Folder Parity

### 1:1 Folder Parity Rule
Every video file resides inside a managed folder under `/media`, and **each folder maintains a matching `<video_basename>.filter.json` for every video file inside it**:
- `/media/Movies/MovieA/MovieA.mkv` -> `/media/Movies/MovieA/MovieA.filter.json`
- `/media/TV/ShowA/S01E01.mkv` -> `/media/TV/ShowA/S01E01.filter.json`

### `.filter.json` Sidecar Schema (`schema_version: "1.0"`)
```json
{
  "schema_version": "1.0",
  "media": {
    "title": "Example Title",
    "tmdb_id": 12345,
    "runtime_ms": 7200000,
    "file_hash": "sha256:...",
    "release_label": ""
  },
  "status": "generated_skeleton",
  "generated_at": "2026-12-27T00:00:00Z",
  "updated_at": "2026-12-27T00:00:00Z",
  "segments": [
    {
      "id": "seg_001",
      "start_ms": 123400,
      "end_ms": 128900,
      "category": "profanity_blasphemy",
      "severity": "medium",
      "confidence": 0.94,
      "source": "local_ai",
      "note": "Optional context note"
    }
  ]
}
```

### Real-Time Player Synchronization
- HTML5 `timeupdate` (~250 ms) is too coarse; playback uses a **`requestAnimationFrame` (~16 ms) / `requestVideoFrameCallback`** loop with an `O(1)` amortized interval cursor.
- Overlapping segments are merged once using precedence: `skip` > `blackout_mute` > `blackout` > `mute`.
- **Actions:**
  - `skip`: Immediate seek past `end_ms` (chains adjacent skips + toast notification).
  - `blackout` / `blackout_mute`: GPU-accelerated solid black overlay layer (`pointer-events: none`).
  - `mute`: Web Audio API `GainNode` ramp (15 ms) to avoid pops/clicks, respecting manual `userMuted`.
- **Missing Manifest Guard:** If `<video_basename>.filter.json` is missing from the video's folder at playback time, the player notifies the user with options to **Analyze & Generate Now**, **Play Anyway (Unfiltered)**, or **Open Timestamp Editor**.

---

## 6. Torrent Lifecycle, Seeding Settings & Live Dashboard

- **Seeding Policy (Settings, persisted in SQLite):**
  - `off`: Disable uploading/seeding completely (`NoUpload: true`).
  - `until_complete`: Allow seeding only while downloading; stop seeding automatically at **100%**.
  - `always`: Keep seeding after completion until manually paused/removed.
- **Strict Download-Before-Filter Gate:**
  - AI filter generation **never runs on an incomplete torrent**.
  - Lifecycle: `Fetching Metadata` -> `Downloading (0-99%)` [AI held] -> `Download Complete (100%)` [stop seeding if policy = `until_complete`] -> `Enqueue Local AI .filter.json Job` (1:1 per video file in torrent folder) -> `Ready`.
  - If a user plays a torrent while downloading, sequential streaming works and the player notifies: *"Download in progress (X%) — `.filter.json` will be generated automatically once download reaches 100%."*
- **Live Downloads Dashboard:** Real-time SSE/WebSocket feed showing status badge, `%`, download speed, seeding/upload speed, downloaded/total size, seeded size, and Pause/Resume/Remove/Play controls.

---

## 7. SQLite Database Schema

- **`app_settings`**: `key`, `value`, `updated_at` (seeding policy, TMDB API key, AI worker URL, etc.)
- **`users`**: `id`, `username`, `password_hash` (Argon2id), `pin_hash` (nullable), `role` (`admin` | `user`), `onboarding_completed`, `theme` (`dark` | `light`), `created_at`
- **`sessions`**: `id`, `user_id`, `token_hash`, `expires_at`, `created_at`
- **`trusted_devices`**: `id`, `user_id`, `device_token_hash`, `device_label`, `last_seen_at`, `expires_at`
- **`libraries`**: `id`, `name`, `path`, `type` (`movie` | `tv`), `last_scanned_at`, `created_at`
- **`media_items`**: `id`, `library_id`, `parent_id`, `type` (`movie` | `series` | `season` | `episode`), `title`, `year`, `season_num`, `episode_num`, `runtime_ms`, `created_at`
- **`media_files`**: `id`, `media_item_id`, `folder_path`, `file_path`, `size_bytes`, `file_hash`, `container`, `video_codec`, `audio_codecs_json`, `subtitle_tracks_json`, `bitrate`, `width`, `height`, `filter_json_path`, `filter_status`, `filter_updated_at`
- **`watch_progress`**: `user_id`, `media_item_id`, `position_ms`, `completed`, `updated_at`
- **`jobs`**: `id`, `type`, `media_file_id`, `status`, `progress_pct`, `error_msg`, `created_at`, `updated_at`
- **`torrents`** *(Phase 5)*: `id`, `info_hash`, `name`, `magnet_uri`, `save_path`, `status`, `progress`, `seeding_policy_override`, `media_item_id`

---

## 8. Phased Roadmap

1. **Phase 1 — Core Server, Auth & Local Playback (Docker)** *(Current)*
   - Go + SQLite + React/Vite/Tailwind + Docker Compose
   - Admin/User Username+Password auth (Argon2id) + device-bound 4-digit PIN quick relogin
   - Library folder scanner + FFprobe cache + `.filter.json` folder parity status tracking
   - 3-tier FFmpeg streaming (Direct Play / Remux / HLS Transcode) + subtitle `.vtt` extraction
2. **Phase 2 — First-Login Filter Onboarding, Sidecar Parity & Player Engine**
   - Mandatory first-login category action wizard
   - Missing-manifest player warning modal & skeleton `.filter.json` writer
   - rAF/rVFC sync engine (`skip` / `blackout` / `mute`) + Timestamp Editor
3. **Phase 3 — Local AI Analyzer Worker (`ai-worker`)**
   - FFmpeg keyframe/scene-cut sampling, flashing-lights luminance check, subtitle/`faster-whisper` context-aware profanity/blasphemy detection, pluggable local vision classifier, and Admin job progress UI
4. **Phase 4 — Jellyfin-Style UI, TMDB & Themes**
   - Discovery Home rows, global Search bar, TMDB metadata + local poster cache, Dark/Light themes, D-pad spatial focus
5. **Phase 5 — Torrent & Magnet Streaming**
   - Embedded `anacrolix/torrent`, seeding policy settings, live SSE Downloads Dashboard, download-before-filter gate, and sequential streaming
6. **Phase 6 — Fire TV / Android TV WebView APK & QA**
   - Minimal Android TV / Fire TV WebView wrapper APK, GPU/CPU Docker Compose profiles, end-to-end QA
