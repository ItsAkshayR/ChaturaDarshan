import base64
import json
import os
import re
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

TAXONOMY_PATH = Path(__file__).with_name("taxonomy.json")
with TAXONOMY_PATH.open("r", encoding="utf-8") as _tf:
    TAXONOMY = json.load(_tf)

CATEGORY_MAP: dict[str, dict[str, Any]] = {c["id"]: c for c in TAXONOMY["categories"]}
MAIN_CATEGORIES: list[str] = list(CATEGORY_MAP.keys())

CUE_TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})"
)

_pull_lock = threading.Lock()
_pulling_models: set[str] = set()

_progress_lock = threading.Lock()
_job_progress: dict[str, int] = {}
_canceled_jobs: set[str] = set()


def set_job_progress(job_id: str, pct: int) -> None:
    if not job_id:
        return
    with _progress_lock:
        _job_progress[job_id] = max(0, min(100, int(pct)))


def get_job_progress(job_id: str) -> int:
    with _progress_lock:
        return _job_progress.get(job_id, 0)


def cancel_job(job_id: str) -> None:
    if not job_id:
        return
    with _progress_lock:
        _canceled_jobs.add(job_id)


def is_job_canceled(job_id: str) -> bool:
    if not job_id:
        return False
    with _progress_lock:
        return job_id in _canceled_jobs


def clear_job_progress(job_id: str) -> None:
    if not job_id:
        return
    with _progress_lock:
        _job_progress.pop(job_id, None)
        _canceled_jobs.discard(job_id)


def _to_ms(h: str, m: str, s: str, ms: str) -> int:
    return (int(h) * 3600 + int(m) * 60 + int(s)) * 1000 + int(ms)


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
        pass
    finally:
        with _pull_lock:
            _pulling_models.discard(model)


def detect_flashing_lights(video_path: str, threshold: float = 45.0) -> list[dict[str, Any]]:
    """Uses FFmpeg signalstats metadata to detect rapid luminance swings (strobe/flashing lights)."""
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
                "category": "sensory_medical",
                "subcategory": "rapid_strobe_flashing",
                "severity": "high",
                "confidence": 0.88,
                "source": "local_ai",
                "note": f"Detected {len(window)} rapid luminance flashes",
            })
        i = j
    return segments


def scan_sidecar_subtitles(video_path: str, wordlist: list[str]) -> list[dict[str, Any]]:
    """Optional bonus pass when .srt/.vtt subtitles exist on disk."""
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
                    "category": "language_religion",
                    "subcategory": "strong_profanity",
                    "severity": "medium",
                    "confidence": 0.86,
                    "source": "local_ai",
                    "note": "Matched subtitle cue",
                })
    return segments


def _build_main_prompt() -> str:
    cat_lines = "\n".join(f'- "{c["id"]}": {c["label"]} ({c["desc"]})' for c in TAXONOMY["categories"])
    return (
        "Inspect this video frame for content filtering. Does it depict ANY of these 12 categories?\n"
        f"{cat_lines}\n"
        'Reply ONLY as compact JSON: {"category": "none" or one category id above, "confidence": 0.0-1.0, "note": "short reason"}.'
    )


def _build_sub_prompt(cat_id: str) -> str:
    cat = CATEGORY_MAP[cat_id]
    sub_lines = "\n".join(f'- "{s["id"]}": {s["label"]} — {s["desc"]}' for s in cat["subcategories"])
    return (
        f'This frame matched "{cat["label"]}". Pick the single most accurate sub-category:\n'
        f"{sub_lines}\n"
        'Reply ONLY as compact JSON: {"subcategory": one id above, "confidence": 0.0-1.0, "note": "short reason"}.'
    )


def classify_chunks_ollama(
    video_path: str,
    ollama_url: str,
    model: str,
    interval_sec: int = 2,
    min_confidence: float = 0.65,
    job_id: str = "",
) -> list[dict[str, Any]]:
    """
    Divides the video into low-resolution (384px wide) 1-2s chunks:
      Step 1: Ask Ollama if any of the 12 main categories exist. If "none", move on immediately.
      Step 2: If hit, ask Ollama for the exact sub-category within that matched category.
    Works even when videos have no subtitles.
    """
    if not ollama_url:
        return []
    set_job_progress(job_id, 26)
    ensure_ollama_model(ollama_url, model)
    set_job_progress(job_id, 28)

    main_prompt = _build_main_prompt()
    segments: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="cd-ai-") as tmp:
        out_pat = os.path.join(tmp, "chunk_%06d.jpg")
        # Low-resolution (384px) chunk sampling + mpdecimate to skip near-duplicate frames.
        # showinfo logs exact pts_time for every kept frame so timestamps stay frame-accurate.
        vf = (
            f"fps=1/{interval_sec},"
            "mpdecimate=hi=768:lo=320:frac=0.33,"
            "scale=384:-1,"
            "showinfo"
        )
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "info",
            "-i", video_path,
            "-vf", vf,
            "-vsync", "vfr",
            "-q:v", "6",
            out_pat,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900, check=False)
        pts_times: list[float] = []
        for line in proc.stderr.splitlines():
            if "pts_time:" in line:
                m = re.search(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)", line)
                if m:
                    pts_times.append(float(m.group(1)))

        frames = sorted(Path(tmp).glob("chunk_*.jpg"))
        total_frames = max(1, len(frames))
        set_job_progress(job_id, 30)
        try:
            with httpx.Client(timeout=90.0) as client:
                endpoint = f"{ollama_url.rstrip('/')}/api/generate"
                for idx, frame in enumerate(frames):
                    if is_job_canceled(job_id):
                        break
                    set_job_progress(job_id, 30 + int(((idx + 1) / total_frames) * 65))
                    img_b64 = base64.b64encode(frame.read_bytes()).decode("ascii")
                    try:
                        # Step 1: Fast 12-category check
                        r1 = client.post(
                            endpoint,
                            json={
                                "model": model,
                                "prompt": main_prompt,
                                "images": [img_b64],
                                "stream": False,
                                "format": "json",
                                "keep_alive": "2m",
                            },
                        )
                        if r1.status_code != 200:
                            continue
                        d1 = json.loads(r1.json().get("response", "{}"))
                        cat = d1.get("category", "none")
                        conf = float(d1.get("confidence", 0.0))
                        if cat not in CATEGORY_MAP or conf < min_confidence:
                            continue

                        # Step 2: Targeted sub-category refinement on hit
                        subcat = ""
                        note = str(d1.get("note", ""))[:120]
                        valid_subs = {s["id"] for s in CATEGORY_MAP[cat]["subcategories"]}
                        try:
                            r2 = client.post(
                                endpoint,
                                json={
                                    "model": model,
                                    "prompt": _build_sub_prompt(cat),
                                    "images": [img_b64],
                                    "stream": False,
                                    "format": "json",
                                    "keep_alive": "2m",
                                },
                            )
                            if r2.status_code == 200:
                                d2 = json.loads(r2.json().get("response", "{}"))
                                candidate_sub = d2.get("subcategory", "")
                                if candidate_sub in valid_subs:
                                    subcat = candidate_sub
                                if d2.get("note"):
                                    note = str(d2.get("note", ""))[:120]
                        except Exception:
                            pass

                        # Exact video timestamp from showinfo pts_time (fallback to idx * interval_sec)
                        pts_sec = pts_times[idx] if idx < len(pts_times) else idx * interval_sec
                        start_ms = int(pts_sec * 1000)
                        if idx + 1 < len(pts_times):
                            next_ms = int(pts_times[idx + 1] * 1000)
                            end_ms = min(next_ms, start_ms + max(interval_sec * 1000, 2000))
                        else:
                            end_ms = start_ms + interval_sec * 1000
                        if end_ms <= start_ms:
                            end_ms = start_ms + interval_sec * 1000

                        segments.append({
                            "id": f"ai_vlm_{uuid.uuid4().hex[:8]}",
                            "start_ms": start_ms,
                            "end_ms": end_ms,
                            "category": cat,
                            "subcategory": subcat,
                            "severity": "high" if conf >= 0.85 else "medium",
                            "confidence": round(conf, 3),
                            "source": "local_ai",
                            "note": note,
                        })
                    except Exception:
                        continue
        finally:
            unload_ollama_model(ollama_url, model)

    return merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))


def merge_adjacent_segments(segments: list[dict[str, Any]], gap_ms: int = 1500) -> list[dict[str, Any]]:
    if not segments:
        return []
    ordered = sorted(segments, key=lambda s: (s["category"], s.get("subcategory", ""), s["start_ms"], s["end_ms"]))
    merged: list[dict[str, Any]] = [ordered[0]]
    for seg in ordered[1:]:
        prev = merged[-1]
        same_group = seg["category"] == prev["category"] and seg.get("subcategory", "") == prev.get("subcategory", "")
        if same_group and seg["start_ms"] <= prev["end_ms"] + gap_ms:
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
    sample_interval_sec: int = 0,
    job_id: str = "",
) -> dict[str, Any]:
    flash_thresh = float(os.getenv("FLASH_DELTA_THRESHOLD", "45"))
    effective_url = (ollama_url or os.getenv("OLLAMA_URL", "")).strip()
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b")).strip()
    min_conf = float(os.getenv("CONFIDENCE_THRESHOLD", "0.65"))
    env_interval = int(os.getenv("SAMPLE_INTERVAL_SEC", "2"))
    interval_sec = max(1, min(10, sample_interval_sec if sample_interval_sec > 0 else env_interval))

    try:
        set_job_progress(job_id, 25)
        segments: list[dict[str, Any]] = []
        segments.extend(detect_flashing_lights(video_path, flash_thresh))
        segments.extend(scan_sidecar_subtitles(video_path, wordlist))
        if effective_url:
            segments.extend(
                classify_chunks_ollama(
                    video_path,
                    effective_url,
                    effective_model,
                    interval_sec=interval_sec,
                    min_confidence=min_confidence_clamp(min_conf),
                    job_id=job_id,
                )
            )

        set_job_progress(job_id, 98)
        segments = merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        status = "local_ai_analyzed" if (segments or effective_url) else "generated_skeleton"

        return {
            "schema_version": "2.0",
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
    finally:
        clear_job_progress(job_id)


def min_confidence_clamp(val: float) -> float:
    return max(0.1, min(0.99, val))


def recheck_segment(
    video_path: str,
    start_sec: float,
    end_sec: float,
    category: str,
    subcategory: str = "",
    note: str = "",
    ollama_url: str = "",
    ollama_model: str = "",
) -> dict[str, Any]:
    effective_url = (ollama_url or os.getenv("OLLAMA_URL", "")).strip()
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b")).strip()
    if not effective_url:
        return {
            "ai_used": False,
            "confirmed": True,
            "explanation": "Ollama is not configured; cannot run AI re-verification.",
        }

    ensure_ollama_model(effective_url, effective_model)
    clip_start = max(0.0, start_sec - 2.0)
    clip_end = max(clip_start + 1.0, end_sec + 2.0)
    duration = min(30.0, clip_end - clip_start)

    target_desc = f"{category}" + (f" ({subcategory})" if subcategory else "")
    prompt = (
        f"A previous automated pass flagged this clip as '{target_desc}'"
        + (f" with note: {note!r}. " if note else ". ")
        + "Inspect these sequential video frames carefully. Is this category genuinely present, "
        + "or is it a benign false positive (such as normal hugging, CPR, stage makeup, harmless props, or an unrelated scene)? "
        + 'Respond strictly as JSON: {"confirmed": true|false, "explanation": "short 1-sentence reason"}.'
    )

    with tempfile.TemporaryDirectory(prefix="cd-recheck-") as tmp:
        out_pat = os.path.join(tmp, "recheck_%04d.jpg")
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-ss", f"{clip_start:.2f}",
            "-t", f"{duration:.2f}",
            "-i", video_path,
            "-vf", "fps=1,scale=512:-1",
            "-q:v", "5",
            out_pat,
        ]
        subprocess.run(cmd, capture_output=True, text=True, timeout=120, check=False)
        frames = sorted(Path(tmp).glob("recheck_*.jpg"))[:8]
        if not frames:
            return {
                "ai_used": True,
                "confirmed": True,
                "explanation": "Could not extract frames for re-check; keeping segment for safety.",
            }

        images_b64 = [base64.b64encode(f.read_bytes()).decode("ascii") for f in frames]
        endpoint = f"{effective_url.rstrip('/')}/api/generate"
        try:
            with httpx.Client(timeout=90.0) as client:
                resp = client.post(
                    endpoint,
                    json={
                        "model": effective_model,
                        "prompt": prompt,
                        "images": images_b64,
                        "stream": False,
                        "format": "json",
                        "keep_alive": "1m",
                    },
                )
                if resp.status_code != 200:
                    return {
                        "ai_used": True,
                        "confirmed": True,
                        "explanation": f"Ollama returned HTTP {resp.status_code}; keeping segment.",
                    }
                data = json.loads(resp.json().get("response", "{}"))
                confirmed = bool(data.get("confirmed", True))
                explanation = str(data.get("explanation", "")).strip() or (
                    "AI confirmed the flagged content is present."
                    if confirmed
                    else "AI determined this segment is a false positive."
                )
                return {
                    "ai_used": True,
                    "confirmed": confirmed,
                    "explanation": explanation[:240],
                }
        finally:
            unload_ollama_model(effective_url, effective_model)

