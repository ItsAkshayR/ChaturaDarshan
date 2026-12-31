<p align="center">
  <img src="frontend/public/logo.jpg" alt="ChaturaDarshan Logo" width="120" />
</p>

# ChaturaDarshan

**ChaturaDarshan** is a lightweight, self-hosted media server and filtered web video player built around a surgical **12-Category Scene Filtering Engine** and **Local AI analyzer**.

> *Play what you want, and seamlessly blur, mute, blackout, or skip only what you don't—without breaking the story.*

---

## Supported Scene Filter Categories & Sub-Categories (What We Can Block)

During first-login onboarding (and anytime in **Settings**), users pick an action (**Allow**, **Mute Audio**, **Blur Video**, **Blur + Mute**, **Blackout Video**, **Blackout + Mute**, or **Skip Scene**) per main category, and can expand **sub-categories** to block only specific moments without cutting plot-critical scenes:

| Main Category | Plain-English Sub-Categories | Auto-Detected in AI Modes | Auto-Detected in No-AI Mode |
| :--- | :--- | :---: | :---: |
| **Romance & Intimacy** | Hugging & Holding Hands • Cheek or Forehead Kiss • Brief / Closed-Mouth Kiss • Passionate / Open-Mouth Kiss • Making Out (Clothed) • Implied Intimacy (Fade-to-Black) • Explicit Sexual Content • Sexual Assault or Harassment | Yes | Disabled *(manual editor)* |
| **Nudity & Modesty** | Shirtless Man (Bare Chest) • Man in Swimwear or Underwear • Explicit Male Nudity • Revealing Women's Attire • Partial Female Nudity • Explicit Female Nudity • Non-Sexual Nudity • Suggestive or Provocative Dancing | Yes | Disabled *(manual editor)* |
| **Violence & Fighting** | Slapping, Pushing & Shoving • Action & Martial Arts Fights • Brutal Beatings & Realistic Fights • Guns Drawn or Threatened • Gunfire & Shootouts • Knives, Swords & Stabbing • Explosions & War Combat • Torture & Cruelty • Domestic or Partner Abuse | Yes | Disabled *(manual editor)* |
| **Blood, Gore & Medical** | Minor Blood & Cuts • Heavy Bleeding & Wounds • Graphic Gore & Dismemberment • Surgery, Needles & Injections • Vomiting & Bodily Fluids • Dead Bodies & Autopsies | Yes | Disabled *(manual editor)* |
| **Horror & Suspense** | Creepy or Tense Atmosphere • Sudden Jumpscares • Ghosts, Monsters & Demons • Disturbing or Distorted Faces • Stalking & Home Invasions • Drowning, Suffocation & Trapped Spaces | Yes | Disabled *(manual editor)* |
| **Self-Harm & Emotional Trauma** | Self-Harm (Cutting or Burning) • Suicidal Talk or Thoughts • Suicide Attempts Shown • Children in Danger or Harmed • Pregnancy or Infant Loss | Yes | Suicidal Talk *(subtitles)* |
| **Animal Harm** | Animal Injured or in Distress • Animal Death • Hunting, Butchering & Slaughter • Animal Fighting | Yes | Disabled *(manual editor)* |
| **Language, Abuse & Religious Respect** | Mild Swear Words • Strong Profanity • Sexually Explicit Talk & Jokes • Hate Speech & Slurs • Blasphemy & Profane Oaths • Mocking Religion, Deities or Beliefs • Violence or Disrespect in Sacred Places • Intense Yelling & Verbal Abuse | Yes | **Yes** *(subtitle cue scan)* |
| **Substances & Addictions** | Smoking, Cigarettes & Vaping • Alcohol & Drinking • Drunkenness & Passing Out • Marijuana / Cannabis • Illegal Drugs & Pills • Drug Needles & Overdose • Gambling & Betting | Yes | Disabled *(manual editor)* |
| **Flashing Lights & Sensory Triggers** | Rapid Strobe & Flashing Lights • Flashing Sirens & Color Flickers • Shaky Camera & Spinning Motion • Sudden Loud Noises & Screams • High-Pitched Ringing (Tinnitus) | Yes | Disabled *(manual editor)* |
| **Phobias** | Snakes & Reptiles • Spiders, Insects & Swarms • Heights & Falling • Deep Water & Sharks • Creepy Clowns & Dolls • Clusters of Holes (Trypophobia) • Fire & Burning Scenes | Yes | Disabled *(manual editor)* |
| **Sensitive Social, Crime & Spiritual Themes** | Car Crashes & Disasters • Kidnapping & Captivity • Severe Bullying & Humiliation • Cheating & Infidelity • Witchcraft, Occult & Dark Rituals • Visual Depiction of Sacred Figures | Yes | Disabled *(manual editor)* |

> **Per-Video Scene Breakdown Dashboard:** Every video in the player includes a **Scene Breakdown** dashboard listing all detected/marked scenes grouped by category & sub-category, your profile's active action, and one-click **Jump** buttons.

---

## Key Features

- **Subtitle-Independent Chunked 2-Step AI Analysis:** Divides videos into fast low-resolution (`384px`) 1–2s chunks, checks all 12 main categories upfront (so changing filters later needs zero rework), and refines any hit into its exact sub-category.
- **External / Host Ollama Architecture (Zero Docker Bloat):** Ollama runs natively on your host (Apple Silicon Metal/MLX, NVIDIA CUDA, AMD ROCm) or on a separate LAN GPU server—keeping Docker small and fast to update.
- **Switch AI Models Right from the UI:** In **Settings → Local AI Model, Ollama Endpoint & TMDB**, admins can type any Ollama model tag or pick one already installed on their Ollama server—no Docker restart required.
- **Zero AI Overhead When Idle:** The AI worker has no background polling loop and unloads the model (`keep_alive: 0`) immediately after finishing a video.
- **Universal Playback & Torrent Engine:** 3-tier FFmpeg pipeline (Direct Play / Remux / HLS Transcode), embedded `anacrolix/torrent` with live SSE **Downloads Dashboard**, configurable seeding policies, and strict **download-before-filter gating**.
- **Auth & TV-Friendly Design:** Username/Password login (Argon2id) + **device-bound 4–6 digit PIN quick relogin**, **Dark / Light Themes**, TMDB artwork caching, and a thin **Fire TV / Android TV WebView APK wrapper** (`tv-app/`).

---

## Installation Tiers, Trade-offs & Minimum Hardware

| Mode | Default Model & Sampling | Minimum Hardware | Advantages | Trade-offs |
| :--- | :--- | :--- | :--- | :--- |
| **1. High-End AI** (`CD_AI_MODE=high`) | `qwen2.5vl:7b` (2s low-res chunks + 2-step sub-category check) | **16 GB+ RAM**, **8 GB+ GPU VRAM** *(or Apple Silicon M1/M2/M3/M4 16 GB+)*, **~10 GB disk** | Highest accuracy across all 12 categories & 75+ sub-categories. Works without subtitles. | Large model download (~5–6 GB) and higher RAM/GPU usage during analysis. |
| **2. Low-End Accurate AI** (`CD_AI_MODE=low`) | `qwen2.5vl:3b` (3s low-res chunks + 2-step sub-category check) | **8 GB RAM**, 4–6 GB VRAM optional (CPU or Apple Silicon MLX), **~4 GB disk** | Detects all 12 categories automatically on modest hardware. | Slightly lower accuracy on subtle sub-categories; slower on CPU-only hosts. |
| **3. No AI — Transcript Only** (`CD_AI_MODE=none`) | None (`chaturadarshan` only) | **1 GB RAM**, 1–2 CPU cores, **< 300 MB disk** | Instant install, tiny footprint, zero AI overhead. | **Only** subtitle/text-based categories are auto-enabled; visual categories are disabled in UI. |

---

## Fast Docker Installation (All Operating Systems)

No manual `git clone` needed — the installer automatically downloads ChaturaDarshan into `./ChaturaDarshan`, verifies Docker & Compose, checks local/remote Ollama and model downloads, writes `.env`, and starts the stack:

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/ItsAkshayR/ChaturaDarshan/dev/scripts/install.ps1 | iex
```

Open **`http://localhost:8080`** once complete to create your Admin account!
*(If you prefer to clone manually first, `git clone -b dev https://github.com/ItsAkshayR/ChaturaDarshan.git` and run `./scripts/install.sh` or `.\scripts\install.ps1`.)*

### Updating Existing Docker Installations

To update an already-installed ChaturaDarshan Docker stack (preserving your `.env`, database, media, and `.filter.json` manifests):

**Linux / macOS:**
```bash
chmod +x scripts/update.sh
./scripts/update.sh
```

**Windows (PowerShell):**
```powershell
.\scripts\update.ps1
```

---

## Fire TV Stick & Android TV App

A thin full-screen WebView APK wrapper lives in [`tv-app/`](tv-app/README.md). Build it in Android Studio and sideload via `adb` to launch ChaturaDarshan directly from your TV home screen with Leanback focus support and PIN quick relogin.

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
