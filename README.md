# ChaturaDarshan

<p align="center">
  <img src="frontend/public/logo.jpg" alt="ChaturaDarshan Logo" width="96" />
</p>

**ChaturaDarshan** is your self-hosted, family-friendly media server and custom web video player with a **real-time Scene Filtering Engine**.

Ever started a "completely safe" movie with your parents or kids only to dive across the coffee table for the remote three minutes later? ChaturaDarshan handles the awkwardness for you—automatically **Skipping**, **Blacking Out**, **Blurring**, or **Muting** scenes in real time based on your personal, medical, or religious rules. No drama, no panic-pausing, no bloat.

---

## Why You'll Actually Enjoy Using It

- **Millisecond-Accurate Live Filtering:** **Skip**, **Blackout**, **Blur**, **Mute**, or combo **Blackout/Blur + Mute** without touching the original video file.
- **Fast CPU-First AI (No $2,000 GPU Required):** Runs quantized **ONNX CLIP** right on your CPU (~1 min/movie) with `0.5s` boundary refinement so scenes don't awkwardly cut off two seconds *after* the kiss ends.
- **Optional Subtitle Text LLM (Brain, Not Bandwidth):** Want fewer false positives without sending screenshots to the cloud? Plug in any lightweight **Text LLM** (`qwen2.5:3b`, `llama3.2:3b`, or `gpt-4o-mini`). It reads **only subtitle lines** (never video frames!) to verify borderline scenes and catch profanity/blasphemy/slurs in context.
- **Fine-Tune Everything in Settings:** Enable or disable any of the **12 categories** or their sub-categories, tweak per-category **Sensitivity Thresholds**, or type **Custom AI Visual Cues** (like `"item song"` or `"bloody sword fight"`)—zero model training required.
- **Scan Accuracy Presets:** Pick **Fast** (`3s`), **Balanced** (`2s`), or **High Accuracy** (`1s`) depending on whether you're running on a Raspberry Pi or a beefy desktop.
- **Portable `.filter.json` + Instant Cache:** Every video gets a `1:1` `<video>.filter.json` sidecar, plus a TMDB-keyed SQLite cache (`filter_cache`). Re-downloaded a different cut? It even warns you if the runtime differs by >3s.
- **Admin Safety & Curation:** Built-in **Timestamp Editor**, **Admin PIN-gated Unfiltered Preview** (with a dismissible **Skip Scene** pill), and **Subtitle-Context AI Re-Check**. Non-admins can't even hit Play until a `.filter.json` is ready.
- **Live Jobs & Built-In Torrents:** Separate **Filter Analysis Jobs (`/jobs`)** with real live progress, frame counters, ETAs, and **Kill / Restart / Delete** controls—plus a sequential **Torrent & Magnet Downloader (`/downloads`)** that waits for 100% completion before analyzing.
- **Stream Anything Anywhere:** On-the-fly **FFmpeg** HLS transcoding & Direct Play (MKV, MP4, AVI, HEVC, AV1), working SRT/VTT/ASS subtitles, full-movie seekbar, live **"Ends at"** clock, and TV/D-pad friendly navigation.

---

## AI Engine Modes & Hardware

No confusing 5-way matrix anymore—just two clean modes:

| Engine Mode | How It Works | Min Hardware | Typical Speed (2h Movie) | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **ONNX CLIP + Subtitle Text AI (`onnx`)** *(Default)* | CPU-friendly quantized CLIP ViT-B/32 + `0.5s` edge refinement + FFmpeg flash scan + **optional Text LLM** for subtitle dialogue & `±15s` context verification | **2 GB RAM**, any 2+ core CPU *(Text LLM optional)* | **~30–90 sec** *(varies by Fast / Balanced / High Accuracy preset)* | **Everyone** — NAS, mini-PCs, laptops, and homelabs |
| **No AI (`none`)** | Subtitle wordlist scan + FFmpeg flashing-light detection only | **1 GB RAM**, 1–2 CPU cores | **< 10 sec** | Instant setup when you only need profanity & strobe protection |

---

## What Scenes Are Detected? (12 Main Categories)

Every user sets their own playback action (**Allow**, **Mute**, **Blur**, **Blackout**, **Blur + Mute**, **Blackout + Mute**, **Skip**) per category or sub-category:

| # | Main Category | Examples of What It Catches | `ONNX` + Subtitles | `No AI` (Subtitles/Flash) |
| :-: | :--- | :--- | :---: | :---: |
| 1 | **Romance & Intimacy** | Hugging, cheek/forehead kiss, kissing on the lips, making out, implied/explicit sex, sexual assault | ✅ | ❌ |
| 2 | **Nudity & Modesty** | Shirtless men, underwear/swimwear, revealing attire, partial/explicit nudity, suggestive dancing | ✅ | ❌ |
| 3 | **Violence & Fighting** | Slaps/scuffles, physical fighting & brawls, guns drawn, shootouts, blades, war/explosions, torture, domestic abuse | ✅ | ❌ |
| 4 | **Blood, Gore & Medical** | Minor blood, heavy wounds, graphic gore, surgery/needles, vomiting, dead bodies | ✅ | ❌ |
| 5 | **Horror & Suspense** | Jumpscares, monsters/demons/ghosts, body horror, stalking, drowning/claustrophobia | ✅ | ❌ |
| 6 | **Self-Harm & Emotional Trauma** | Self-harm, suicide attempts, child harm, miscarriage/infant loss, suicidal dialogue *(subtitles)* | ✅ | ⚠️ *(dialogue)* |
| 7 | **Animal Harm** | Animal distress, death, hunting/slaughter, animal fighting | ✅ | ❌ |
| 8 | **Language, Abuse & Religious Respect** | Mild/strong profanity, sexual jokes, slurs, blasphemy, religious mockery, verbal abuse, sacred-place disrespect | ✅ *(subtitles + Text LLM)* | ✅ *(wordlist)* |
| 9 | **Substances & Addictions** | Smoking/vaping/cannabis, alcohol & intoxication, hard drugs, needles/overdose, gambling | ✅ | ❌ |
| 10 | **Flashing Lights & Sensory Triggers** | Rapid strobe bursts, flashing sirens, shaky cam, loud noises *(FFmpeg signal scan)* | ✅ | ✅ |
| 11 | **Phobias** | Snakes, spiders/insects, heights, deep water/sharks, creepy clowns/dolls, hole clusters, fire | ✅ | ❌ |
| 12 | **Sensitive Social & Spiritual Themes** | Car crashes/disasters, kidnapping, occult rituals, sacred figure depictions | ✅ | ❌ |

> **Pro Tip:** If your movies have `.srt` or `.vtt` subtitles, connecting a tiny local Text LLM (like `qwen2.5:3b` in Ollama) lets ChaturaDarshan double-check borderline ONNX hits against the actual dialogue—so a hospital surgery scene won't get confused with graphic gore!

---

## Fast Docker Installation (All Operating Systems)

Zero manual cloning or config juggling—the installer sets up `./ChaturaDarshan`, checks Docker & Compose, writes `.env`, and boots the stack:

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.ps1 | iex
```

Open **`http://localhost:8080`** once it's up to create your Admin account and pick your filter rules!

### Updating Existing Docker Installations

Keeps your `.env`, SQLite database, media, and `.filter.json` files safe:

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

Prefer the couch? ChaturaDarshan has a D-pad friendly web UI and a lightweight Android WebView wrapper in `android-tv/` that points to your server URL (e.g. `http://192.168.1.50:8080`). Open `android-tv/` in Android Studio or run `./gradlew assembleDebug` to sideload onto Fire TV / Android TV.

---

## Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CD_PORT` | `8080` | Host port for the web UI and API |
| `CD_AI_MODE` | `none` | UI tier (`high` or `none`) |
| `AI_ENGINE` | `onnx` | `onnx` (ONNX CLIP + optional Subtitle Text LLM) or `none` |
| `AI_CONCURRENCY` | `2` | Parallel ONNX / AI workers (`1`–`8`) |
| `AI_EXTRACT_CONCURRENCY` | `2` | Parallel FFmpeg frame extraction & flash scan workers (`1`–`8`) |
| `SAMPLE_INTERVAL_SEC` | `2` | Max seconds between sampled frames (`1` = High Accuracy, `2` = Balanced, `3` = Fast) |
| `SCENE_THRESHOLD` | `0.22` | FFmpeg scene-change sensitivity (`0` = fixed interval) |
| `CONFIDENCE_THRESHOLD` | `0.65` | Default minimum confidence (`0.30`–`0.95`) to flag a scene |
| `OLLAMA_URL` | `""` | Optional local Ollama endpoint for Subtitle Text LLM (e.g. `http://host.docker.internal:11434`) |
| `OLLAMA_MODEL` | `qwen2.5:3b` | Optional Ollama text model tag |
| `EXTERNAL_API_URL` | `""` | Optional OpenAI-compatible `/v1` base URL for Subtitle Text LLM |
| `EXTERNAL_API_MODEL` | `gpt-4o-mini` | Optional text model ID on the external API |
| `CD_TMDB_API_KEY` | `""` | Optional TMDB v3 API key for posters & metadata |
| `CD_HW_ACCEL` | `auto` | FFmpeg hardware acceleration (`auto`, `none`, `vaapi`, `nvenc`, `qsv`) |
