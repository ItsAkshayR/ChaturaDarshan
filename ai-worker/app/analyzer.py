import base64
import json
import os
import re
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

CATEGORIES = [
    "romance_intimacy",
    "nudity",
    "violence",
    "gore",
    "horror_jumpscare",
    "flashing_lights",
    "profanity_blasphemy",
    "substance_use",
]

CUE_TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
)


def _to_ms(h: str, m: str, s: str, ms: str) -> int:
    return (int(h) * 3600 + int(m) * 60 + int(s)) * 1000 + int(ms)


import threading

_pull_lock = threading.Lock()
_pulling_models: set[str] = set()


def get_model_status(ollama_url: str, model: str) -> str:
    """Returns ready | pulling | missing | unavailable | not_configured."""
    if not ollama_url or not model:
        return "not_configured"
    with _pull_lock:
        if model in _pulling_models:
            return "pulling"
    base = ollama_url.rstrip("/")
    try:
        with httpx.Client(timeout=5.0) as client:
            tags = client.get(f"{base}/api/tags")
            if tags.status_code != 200:
                return "unavailable"
            names = [m.get("name", "") for m in tags.json().get("models", [])]
            if any(n == model or n.startswith(model + ":") for n in names):
                return "ready"
            return "missing"
    except Exception:
        return "unavailable"


def list_ollama_models(ollama_url: str) -> list[str]:
    """Returns model names currently available on the target Ollama server."""
    if not ollama_url:
        return []
    base = ollama_url.rstrip("/")
    try:
        with httpx.Client(timeout=5.0) as client:
            tags = client.get(f"{base}/api/tags")
            if tags.status_code != 200:
                return []
            return [m.get("name", "") for m in tags.json().get("models", []) if m.get("name")]
    except Exception:
        return []


def unload_ollama_model(ollama_url: str, model: str) -> None:
    """Explicitly unloads the Ollama model from RAM/VRAM once analysis finishes so idle hardware stays fast."""
    if not ollama_url or not model:
        return
    base = ollama_url.rstrip("/")
    try:
        with httpx.Client(timeout=10.0) as client:
            client.post(f"{base}/api/generate", json={"model": model, "keep_alive": 0, "stream": False})
    except Exception:
        pass


def ensure_ollama_model(ollama_url: str, model: str) -> None:
    """Checks if the configured Ollama model is available locally; pulls it automatically if missing."""
    if not ollama_url or not model:
        return
    if get_model_status(ollama_url, model) == "ready":
        return
    base = ollama_url.rstrip("/")
    with _pull_lock:
        _pulling_models.add(model)
    try:
        with httpx.Client(timeout=900.0) as client:
            client.post(f"{base}/api/pull", json={"name": model, "stream": False})
    except Exception:
        # Best-effort; caller will handle unavailable Ollama gracefully.
        pass
    finally:
        with _pull_lock:
            _pulling_models.discard(model)


def detect_flashing_lights(video_path: str, threshold: float = 45.0) -> list[dict[str, Any]]:
    """
    Uses FFmpeg signalstats metadata to detect rapid YAVG luminance swings
    (strobe / flashing-light sequences) for photosensitive viewers.
    """
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-i", video_path,
        "-vf", "scale=160:-1,fps=4,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
        "-f", "null", "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False)
    except Exception:
        return []

    samples: list[tuple[float, float]] = []
    cur_t = 0.0
    for line in proc.stdout.splitlines():
        if "pts_time:" in line:
            try:
                cur_t = float(line.split("pts_time:")[1].strip().split()[0])
            except Exception:
                pass
        elif "lavfi.signalstats.YAVG=" in line:
            try:
                yavg = float(line.split("=")[1].strip())
                samples.append((cur_t, yavg))
            except Exception:
                pass

    flash_hits: list[int] = []
    for i in range(1, len(samples)):
        t_ms = int(samples[i][0] * 1000)
        delta = abs(samples[i][1] - samples[i - 1][1])
        if delta >= threshold:
            flash_hits.append(t_ms)

    segments: list[dict[str, Any]] = []
    i = 0
    while i < len(flash_hits):
        window = [flash_hits[i]]
        j = i + 1
        while j < len(flash_hits) and flash_hits[j] - window[-1] <= 1200:
            window.append(flash_hits[j])
            j += 1
        if len(window) >= 3:
            segments.append({
                "id": f"ai_flash_{uuid.uuid4().hex[:8]}",
                "start_ms": max(0, window[0] - 250),
                "end_ms": window[-1] + 500,
                "category": "flashing_lights",
                "severity": "high",
                "confidence": 0.88,
                "source": "local_ai",
                "note": f"Detected {len(window)} rapid luminance flashes",
            })
        i = j
    return segments


def scan_sidecar_subtitles(video_path: str, wordlist: list[str]) -> list[dict[str, Any]]:
    if not wordlist:
        return []
    vp = Path(video_path)
    base = vp.stem
    patterns = [re.compile(rf"\b{re.escape(w.strip())}\b", re.IGNORECASE) for w in wordlist if w.strip()]
    if not patterns:
        return []

    segments: list[dict[str, Any]] = []
    for sub in vp.parent.iterdir():
        if not sub.is_file() or sub.suffix.lower() not in {".srt", ".vtt"}:
            continue
        if not sub.name.startswith(base):
            continue
        text = sub.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n")
        for blk in text.split("\n\n"):
            start_ms = end_ms = None
            lines: list[str] = []
            for ln in blk.splitlines():
                m = CUE_TIME_RE.search(ln)
                if m:
                    start_ms = _to_ms(*m.groups()[:4])
                    end_ms = _to_ms(*m.groups()[4:])
                elif start_ms is not None:
                    lines.append(ln)
            if start_ms is None or end_ms is None:
                continue
            cue = " ".join(lines)
            if any(p.search(cue) for p in patterns):
                segments.append({
                    "id": f"ai_sub_{uuid.uuid4().hex[:8]}",
                    "start_ms": max(0, start_ms - 150),
                    "end_ms": end_ms + 200,
                    "category": "profanity_blasphemy",
                    "severity": "medium",
                    "confidence": 0.86,
                    "source": "local_ai",
                    "note": "Matched subtitle cue",
                })
    return segments


def classify_keyframes_ollama(
    video_path: str,
    ollama_url: str,
    model: str,
    interval_sec: int = 4,
    min_confidence: float = 0.65,
) -> list[dict[str, Any]]:
    """
    Samples keyframes on scene cuts plus every `interval_sec` seconds and sends
    them to a local Ollama VLM (e.g., qwen2.5vl:7b, qwen2.5vl:3b, moondream)
    for context-aware multi-category classification.
    """
    if not ollama_url:
        return []
    ensure_ollama_model(ollama_url, model)

    segments: list[dict[str, Any]] = []
    prompt = (
        "Inspect this video frame strictly for content filtering. "
        "Reply ONLY as compact JSON: {\"category\": \"none\" | "
        + " | ".join(f'"{c}"' for c in CATEGORIES)
        + ", \"confidence\": 0.0-1.0, \"note\": \"short reason\"}."
    )

    with tempfile.TemporaryDirectory(prefix="cd-ai-") as tmp:
        out_pat = os.path.join(tmp, "frame_%05d.jpg")
        # Scene-cut aware extraction + regular interval fallback so brief scenes are captured.
        vf = f"select='gt(scene,0.35)+isnan(prev_selected_t)+gte(t-prev_selected_t,{interval_sec})',scale=512:-1"
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-i", video_path,
            "-vf", vf,
            "-vsync", "vfr",
            "-q:v", "6",
            out_pat,
        ]
        subprocess.run(cmd, capture_output=True, timeout=900, check=False)
        frames = sorted(Path(tmp).glob("frame_*.jpg"))
        try:
            with httpx.Client(timeout=90.0) as client:
                for idx, frame in enumerate(frames):
                    img_b64 = base64.b64encode(frame.read_bytes()).decode("ascii")
                    try:
                        resp = client.post(
                            f"{ollama_url.rstrip('/')}/api/generate",
                            json={
                                "model": model,
                                "prompt": prompt,
                                "images": [img_b64],
                                "stream": False,
                                "format": "json",
                                "keep_alive": "2m",
                            },
                        )
                        if resp.status_code != 200:
                            continue
                        data = json.loads(resp.json().get("response", "{}"))
                        cat = data.get("category", "none")
                        conf = float(data.get("confidence", 0.0))
                        if cat in CATEGORIES and conf >= min_confidence:
                            start_ms = idx * interval_sec * 1000
                            segments.append({
                                "id": f"ai_vlm_{uuid.uuid4().hex[:8]}",
                                "start_ms": start_ms,
                                "end_ms": start_ms + interval_sec * 1000,
                                "category": cat,
                                "severity": "high" if conf >= 0.85 else "medium",
                                "confidence": round(conf, 3),
                                "source": "local_ai",
                                "note": str(data.get("note", ""))[:120],
                            })
                    except Exception:
                        continue
        finally:
            # Release GPU/RAM immediately once analysis completes so idle hardware stays fast.
            unload_ollama_model(ollama_url, model)
    return merge_adjacent_segments(segments)


def merge_adjacent_segments(segments: list[dict[str, Any]], gap_ms: int = 1500) -> list[dict[str, Any]]:
    if not segments:
        return []
    ordered = sorted(segments, key=lambda s: (s["category"], s["start_ms"], s["end_ms"]))
    merged: list[dict[str, Any]] = [ordered[0]]
    for seg in ordered[1:]:
        prev = merged[-1]
        if seg["category"] == prev["category"] and seg["start_ms"] <= prev["end_ms"] + gap_ms:
            prev["end_ms"] = max(prev["end_ms"], seg["end_ms"])
            prev["confidence"] = max(prev["confidence"], seg["confidence"])
        else:
            merged.append(seg)
    merged.sort(key=lambda s: (s["start_ms"], s["end_ms"]))
    return merged


def analyze_video(
    video_path: str,
    title: str,
    file_hash: str,
    runtime_ms: int,
    wordlist: list[str],
    ollama_url: str = "",
    ollama_model: str = "",
) -> dict[str, Any]:
    flash_thresh = float(os.getenv("FLASH_DELTA_THRESHOLD", "45"))
    effective_url = (ollama_url or os.getenv("OLLAMA_URL", "")).strip()
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b")).strip()
    min_conf = float(os.getenv("CONFIDENCE_THRESHOLD", "0.65"))
    interval_sec = int(os.getenv("SAMPLE_INTERVAL_SEC", "4"))

    segments: list[dict[str, Any]] = []
    segments.extend(detect_flashing_lights(video_path, flash_thresh))
    segments.extend(scan_sidecar_subtitles(video_path, wordlist))
    if effective_url:
        segments.extend(
            classify_keyframes_ollama(
                video_path,
                effective_url,
                effective_model,
                interval_sec=interval_sec,
                min_confidence=min_conf,
            )
        )

    segments = merge_adjacent_segments(segments)
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    status = "local_ai_analyzed" if (segments or effective_url) else "generated_skeleton"

    return {
        "schema_version": "1.0",
        "media": {
            "title": title,
            "runtime_ms": runtime_ms,
            "file_hash": file_hash,
            "release_label": "",
        },
        "status": status,
        "generated_at": now,
        "updated_at": now,
        "segments": segments,
    }
