# ChaturaDarshan

<p align="center">
  <img src="frontend/public/logo.jpg" alt="ChaturaDarshan Logo" width="96" />
</p>

**ChaturaDarshan** is a lightweight, self-hosted media server and custom web video player with a **real-time Scene Filtering Engine**. Filter movies and TV shows automatically based on personal, medical, or religious preferences—without bloat.

---

## Key Features

- **Real-Time Scene Filtering:** Automatically **Skip**, **Blackout**, **Blur**, **Mute**, or combine **Blackout/Blur + Mute** at millisecond accuracy during playback.
- **Portable `.filter.json` & Pre-Playback Engine Picker:** Each video stores a `.filter.json` sidecar (`1:1`). Pick or switch AI engines right before playback (old `.filter.json` is replaced while playback stays locked until ready). Non-admin users cannot play media without a `.filter.json` present.
- **Admin Curation & Safety:** Built-in **Timestamp Editor**, **Admin PIN-gated Unfiltered Preview** (with dismissible **Skip Scene** button), and **AI False-Positive Re-Check**.
- **Flexible & Parallel AI Detection:** Run **CPU-only ONNX** (~1 min/movie), **Hybrid (ONNX + Grid-Batched VLM)**, **Local Ollama VLM**, **External Vision API** (OpenAI / Gemini / OpenRouter / vLLM), or **No AI**. Flashing lights, subtitles, FFmpeg frame extraction (`1–8` workers), and ONNX/VLM scoring (`1–8` workers) all run in parallel.
- **Live Job Progress & AI Brain Stats:** Real-time progress bars with fractional `%`, live frame counts (`extracted/~total`), **Kill / Restart / Delete** controls, and a collapsible **AI Brain & Scene Stats** box to compare engines across all 12 categories and sub-categories.
- **Universal Streaming & Library Controls:** On-the-fly **FFmpeg** HLS transcoding & Direct Play (MKV, MP4, AVI, HEVC, AV1), SRT/VTT subtitles, full-movie duration seekbar, live **"Ends at"** clock, and **Continue Watching** quick-remove.
- **Built-In Torrent & Magnet Downloader:** Sequential download dashboard with configurable seeding policies (`Off`, `Seed Until Complete`, `Keep Seeding`). AI filtering only runs after 100% completion.
- **Multi-User & Family Safe:** Admin & User accounts, Quick Relogin PINs, Dark/Light themes, and D-pad/TV-friendly navigation.

---

## AI Engine Modes & Hardware Requirements

You can switch AI engines, **Grid Batching** (`1×1` gridless up to `10×10`), **Parallel Workers**, and thresholds anytime in **Settings**:

| Engine Mode | How It Works | Min Hardware | Typical Speed (2h Movie) | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **Fast CPU (`onnx`)** | Quantized CLIP ViT-B/32 via `onnxruntime` on CPU (auto-cached on first run) + subtitle & flash scan | **2 GB RAM**, any 2+ core CPU *(No GPU / No Ollama)* | **~30–60 sec** | Low-power NAS, Raspberry Pi, CPU-only servers |
| **Hybrid (`hybrid`)** | Fast CPU ONNX pre-filter eliminates ~90% safe frames, then **Grid-Batched VLM** (`2×2` or `3×3`) verifies suspicious scenes | **8 GB RAM** + Ollama (e.g. `qwen2.5vl:3b`) or External API | **~2–5 min** | **Best balance** of speed and context accuracy |
| **Local VLM (`ollama`)** | Full **Grid-Batched** local Vision-Language Model scan (`qwen2.5vl:7b` / `3b`) | **16 GB+ RAM**, 8 GB+ VRAM or Apple Silicon M1–M4 | **~6–12 min** (`3×3` grid) | Maximum local accuracy without external APIs |
| **External Vision API (`external`)** | OpenAI-compatible `/v1/chat/completions` vision endpoint (OpenAI, Gemini, OpenRouter, vLLM) | **1 GB RAM** + API key | **~1–3 min** (`3×3` grid) | Cheap/tiny servers wanting cloud VLM accuracy |
| **No AI (`none`)** | Subtitle/wordlist scan + FFmpeg flashing-light detection only | **1 GB RAM**, 1–2 CPU cores | **< 10 sec** | Instant setup; visual categories disabled in UI |

---

## What Scenes Are Detected? (12 Main Categories & Sub-Categories)

Every user can configure actions (**Allow**, **Mute**, **Blur**, **Blackout**, **Blur + Mute**, **Blackout + Mute**, **Skip**) per main category or per sub-category:

| # | Main Category | Sub-Categories Included | `ONNX` Only | `Hybrid` / `VLM` / `External` | `No AI` (Subtitles) |
| :-: | :--- | :--- | :---: | :---: | :---: |
| 1 | **Romance & Intimacy** | Hand-holding/Hugging, Closed-Mouth Kiss, Passionate Kiss, Suggestive Flirting, Implied Sex | ✅ *(kiss / implied sex)* | ✅ *(all 5 + context)* | ❌ |
| 2 | **Nudity & Modesty** | Revealing/Swimwear, Partial Nudity, Full Nudity, Male Nudity, Female Nudity | ✅ *(nudity / swimwear)* | ✅ *(all 5 + gender)* | ❌ |
| 3 | **Violence & Fights** | Fistfights, Gunfire/Shootouts, Blades/Melee Weapons, Explosions, War/Combat | ✅ | ✅ | ❌ |
| 4 | **Gore & Graphic Injury** | Visible Blood, Graphic Wounds, Dismemberment, Torture, Dead Bodies | ✅ | ✅ | ❌ |
| 5 | **Horror & Jumpscares** | Sudden Jumpscare, Monsters/Demons, Creepy/Dark Suspense, Supernatural Rituals | ✅ | ✅ | ❌ |
| 6 | **Flashing Lights (Medical)** | Rapid Strobe/Flashing, Intense Strobe Sequences *(FFmpeg frame-delta)* | ✅ | ✅ | ✅ |
| 7 | **Language, Abuse & Religious Respect** | Mild Swearing, Strong Profanity, Slurs/Hate Speech, Blasphemy/Religious Mockery, Crude Sexual Jokes | ⚠️ *(subtitles)* | ✅ *(subtitles + context)* | ✅ *(subtitles & wordlist)* |
| 8 | **Substance Use** | Smoking/Vaping, Alcohol/Drinking, Cannabis, Hard Drugs/Needles, Overdose | ✅ | ✅ | ❌ |
| 9 | **Self-Harm & Suicide** | Self-Harm/Cutting, Suicide Attempt, Suicidal Dialogue *(subtitles)* | ✅ *(visual)* | ✅ *(visual + dialogue)* | ⚠️ *(dialogue only)* |
| 10 | **Medical & Phobias** | Needles/Injections, Surgery/Medical Gore, Spiders/Snakes/Insects, Vomiting | ✅ | ✅ | ❌ |
| 11 | **Gambling & Financial Vice** | Casino/Betting, High-Stakes Addiction | ✅ | ✅ | ❌ |
| 12 | **Disturbing & Abuse Themes** | Domestic Violence, Bullying/Harassment, Sexual Assault/Coercion (Non-Graphic), Animal Cruelty | ⚠️ *(physical)* | ✅ *(all 4 + context)* | ❌ |

> **Tip:** In **ONNX-only** mode, visual similarity catches overt scenes very quickly, while **Hybrid** mode uses ONNX to skip calm scenes and lets a VLM verify nuanced sub-categories (like *closed-mouth vs. passionate kiss* or *stage props vs. real violence*).

---

## Fast Docker Installation (All Operating Systems)

No manual `git clone` needed — the installer automatically downloads ChaturaDarshan into `./ChaturaDarshan`, verifies Docker & Compose, checks Ollama/models, writes `.env`, and starts the stack:

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.ps1 | iex
```

Open **`http://localhost:8080`** once complete to create your Admin account!

### Updating Existing Docker Installations

Preserves your `.env`, SQLite database, media, and `.filter.json` manifests (and automatically keeps your active AI profile enabled):

**Linux / macOS:**
```bash
./scripts/update.sh
```

**Windows (PowerShell):**
```powershell
.\scripts\update.ps1
```

---

## Fire TV Stick & Android TV App

ChaturaDarshan includes a responsive TV/D-pad friendly web UI and a minimal Android WebView wrapper under `android-tv/` that loads your server URL (e.g. `http://192.168.1.50:8080`). Open `android-tv/` in Android Studio or run `./gradlew assembleDebug` to sideload the APK onto Fire TV / Android TV.

---

## Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CD_PORT` | `8080` | Host port for the web UI and API |
| `CD_AI_MODE` | `none` | UI tier (`high`, `low`, `none`) |
| `AI_ENGINE` | *(auto)* | `onnx`, `hybrid`, `ollama`, `external`, or `none` |
| `AI_GRID_SIZE` | `3` | VLM grid batching (`1` = 1×1 gridless up to `10` = 10×10) |
| `AI_CONCURRENCY` | `2` | Parallel ONNX / Ollama / External API workers (`1`–`8`) |
| `AI_EXTRACT_CONCURRENCY` | `2` | Parallel FFmpeg key-frame extraction workers (`1`–`8`) |
| `SAMPLE_INTERVAL_SEC` | `2` | Max seconds between sampled frames |
| `SCENE_THRESHOLD` | `0.22` | FFmpeg scene-change sensitivity (`0` = fixed interval) |
| `CONFIDENCE_THRESHOLD` | `0.65` | Minimum confidence (`0.30`–`0.95`) to flag a scene |
| `OLLAMA_URL` | `""` | Ollama endpoint (e.g. `http://host.docker.internal:11434`) |
| `OLLAMA_MODEL` | `qwen2.5vl:3b` | Ollama vision model tag |
| `EXTERNAL_API_URL` | `""` | OpenAI-compatible `/v1` base URL |
| `EXTERNAL_API_MODEL` | `gpt-4o-mini` | Vision model ID on the external API |
| `CD_TMDB_API_KEY` | `""` | Optional TMDB v3 API key for posters & metadata |
| `CD_HW_ACCEL` | `auto` | FFmpeg hardware acceleration (`auto`, `none`, `vaapi`, `nvenc`, `qsv`) |
