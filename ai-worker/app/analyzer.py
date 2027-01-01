import base64
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx

from .onnx_filter import ensure_onnx_loaded, onnx_model_status, score_frame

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
_job_progress: dict[str, tuple[float, str]] = {}
_canceled_jobs: set[str] = set()


def set_job_progress(job_id: str, pct: float, stage: str = "") -> None:
    if not job_id:
        return
    with _progress_lock:
        cur_pct, cur_stage = _job_progress.get(job_id, (0.0, ""))
        new_pct = max(0.0, min(100.0, round(float(pct), 2)))
        _job_progress[job_id] = (max(cur_pct, new_pct), stage or cur_stage)


def get_job_progress(job_id: str) -> dict[str, Any]:
    with _progress_lock:
        pct, stage = _job_progress.get(job_id, (0.0, ""))
        return {"progress_pct": round(pct, 2), "stage": stage}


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


def detect_flashing_lights(
    video_path: str,
    threshold: float = 45.0,
    job_id: str = "",
    runtime_ms: int = 0,
    extract_concurrency: int = 2,
) -> list[dict[str, Any]]:
    """Uses FFmpeg signalstats metadata to detect rapid luminance swings (strobe/flashing lights)."""
    total_sec = (runtime_ms / 1000.0) if runtime_ms > 0 else 0.0
    est_total_frames = max(1, int(round(total_sec * 4.0))) if total_sec > 0 else 0
    n_workers = max(1, min(8, int(extract_concurrency))) if total_sec >= 30.0 else 1

    def _flash_stage(done_frames: int) -> str:
        w_tag = f" ({n_workers}x)" if n_workers > 1 else ""
        if est_total_frames > 0:
            return f"Scanning flashing lights · {done_frames}/{est_total_frames} frames{w_tag}..."
        return f"Scanning flashing lights · {done_frames} frames{w_tag}..."

    set_job_progress(job_id, 12.0, _flash_stage(0))

    lock = threading.Lock()
    worker_pts: dict[int, float] = {}
    flash_frames_done = 0

    def _run_flash_chunk(w_idx: int, start_s: float, dur_s: float) -> list[tuple[float, float]]:
        nonlocal flash_frames_done
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
        if n_workers > 1:
            cmd.extend(["-ss", f"{start_s:.3f}", "-t", f"{dur_s:.3f}"])
        cmd.extend([
            "-threads", "1" if n_workers > 1 else "0",
            "-i", video_path,
            "-vf", "scale=160:-1,fps=4,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
            "-f", "null", "-",
        ])
        local_samples: list[tuple[float, float]] = []
        cur_t = start_s
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            assert proc.stdout is not None
            for line in proc.stdout:
                if is_job_canceled(job_id):
                    proc.terminate()
                    break
                if "pts_time:" in line:
                    try:
                        rel_t = float(line.split("pts_time:")[1].strip().split()[0])
                        cur_t = start_s + rel_t
                        with lock:
                            flash_frames_done += 1
                            if total_sec > 0:
                                worker_pts[w_idx] = min(rel_t, dur_s) if n_workers > 1 else rel_t
                                done_sec = min(total_sec, sum(worker_pts.values()))
                                pct = 12.0 + min(1.0, done_sec / total_sec) * 10.0
                            else:
                                pct = 12.0
                            set_job_progress(job_id, pct, _flash_stage(flash_frames_done))
                    except Exception:
                        pass
                elif "lavfi.signalstats.YAVG=" in line:
                    try:
                        yavg = float(line.split("=")[1].strip())
                        local_samples.append((cur_t, yavg))
                    except Exception:
                        pass
            proc.wait(timeout=30)
        except Exception:
            return []
        return local_samples

    samples: list[tuple[float, float]] = []
    if n_workers == 1:
        samples = _run_flash_chunk(0, 0.0, total_sec)
    else:
        chunk_len = total_sec / n_workers
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            futs = [pool.submit(_run_flash_chunk, w, w * chunk_len, chunk_len + 0.25) for w in range(n_workers)]
            for fut in as_completed(futs):
                if is_job_canceled(job_id):
                    break
                try:
                    samples.extend(fut.result())
                except Exception:
                    continue
        samples.sort(key=lambda pair: pair[0])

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


def _is_filter_enabled(cat_id: str, sub_id: str, disabled: set[str]) -> bool:
    if cat_id in disabled:
        return False
    if sub_id and f"{cat_id}.{sub_id}" in disabled:
        return False
    return True


def _active_categories(disabled: set[str]) -> list[dict[str, Any]]:
    if not disabled:
        return list(TAXONOMY["categories"])
    out: list[dict[str, Any]] = []
    for cat in TAXONOMY["categories"]:
        cid = cat["id"]
        if cid in disabled:
            continue
        subs = [s for s in cat.get("subcategories", []) if f"{cid}.{s['id']}" not in disabled]
        if cat.get("subcategories") and not subs:
            continue
        out.append({**cat, "subcategories": subs})
    return out


def _build_main_prompt(active_cats: list[dict[str, Any]] | None = None) -> str:
    cats = active_cats if active_cats is not None else TAXONOMY["categories"]
    cat_lines = ", ".join(f'{c["id"]} ({c["label"]})' for c in cats)
    return (
        f"Filter check. Categories: {cat_lines}.\n"
        'Reply ONLY JSON: {"category":"none" or id,"confidence":0.0-1.0,"note":"short"}.'
    )


def _build_grid_prompt(n_cells: int, active_cats: list[dict[str, Any]] | None = None) -> str:
    cats = active_cats if active_cats is not None else TAXONOMY["categories"]
    cat_lines = ", ".join(f'{c["id"]} ({c["label"]})' for c in cats)
    return (
        f"Inspect the {n_cells} numbered video cells (1..{n_cells}). Categories: {cat_lines}.\n"
        'Reply ONLY JSON: {"hits":[{"cell":1,"category":"id","confidence":0.85,"note":"short"}]}. '
        'If all cells are safe, reply {"hits":[]}.'
    )


def _build_sub_prompt(cat_id: str, active_cat_map: dict[str, dict[str, Any]] | None = None) -> str:
    cat = (active_cat_map or CATEGORY_MAP)[cat_id]
    sub_lines = ", ".join(f'{s["id"]} ({s["label"]})' for s in cat["subcategories"])
    return (
        f'Matched "{cat["label"]}". Pick best sub-category from: {sub_lines}.\n'
        'Reply ONLY JSON: {"subcategory":"id","confidence":0.0-1.0,"note":"short"}.'
    )


def _extract_candidate_frames(
    video_path: str,
    tmp_dir: str,
    interval_sec: int,
    scene_threshold: float,
    job_id: str = "",
    runtime_ms: int = 0,
    extract_concurrency: int = 2,
) -> tuple[list[Path], list[float]]:
    total_sec = (runtime_ms / 1000.0) if runtime_ms > 0 else 0.0
    est_total = max(1, int(total_sec / max(1, interval_sec))) if total_sec > 0 else 0
    n_workers = max(1, min(8, int(extract_concurrency))) if total_sec >= 30.0 else 1

    if scene_threshold > 0:
        vf = (
            f"select='gt(scene,{scene_threshold:.2f})+isnan(prev_selected_t)+gte(t-prev_selected_t,{interval_sec})',"
            "scale=384:-1,"
            "showinfo"
        )
    else:
        vf = (
            f"fps=1/{interval_sec},"
            "mpdecimate=hi=768:lo=320:frac=0.33,"
            "scale=384:-1,"
            "showinfo"
        )

    lock = threading.Lock()
    extracted_count = 0
    worker_pts: dict[int, float] = {}

    def _stage_text() -> str:
        w_tag = f", {n_workers}x" if n_workers > 1 else ""
        if total_sec > 0:
            done_sec = min(total_sec, sum(worker_pts.values()))
            scan_pct = min(99, int((done_sec / total_sec) * 100))
            if scene_threshold <= 0 and est_total > 0 and extracted_count <= est_total:
                return f"Extracting key frames ({extracted_count}/~{est_total}{w_tag})..."
            return f"Extracting key frames ({extracted_count} frames · {scan_pct}% scanned{w_tag})..."
        return f"Extracting key frames ({extracted_count} frames{w_tag})..."

    set_job_progress(job_id, 22.0, _stage_text())

    def _run_chunk(w_idx: int, start_s: float, dur_s: float) -> list[tuple[float, Path]]:
        nonlocal extracted_count
        prefix = f"part{w_idx:02d}_"
        out_pat = os.path.join(tmp_dir, f"{prefix}%06d.jpg")
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "info"]
        if n_workers > 1:
            cmd.extend(["-ss", f"{start_s:.3f}", "-t", f"{dur_s:.3f}"])
        cmd.extend([
            "-threads", "1" if n_workers > 1 else "0",
            "-i", video_path,
            "-vf", vf,
            "-vsync", "vfr",
            "-q:v", "6",
            out_pat,
        ])
        local_pts: list[float] = []
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        assert proc.stderr is not None
        for line in proc.stderr:
            if is_job_canceled(job_id):
                proc.terminate()
                break
            if "pts_time:" in line:
                m = re.search(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)", line)
                if m:
                    rel_t = float(m.group(1))
                    abs_t = start_s + rel_t
                    local_pts.append(abs_t)
                    with lock:
                        extracted_count += 1
                        worker_pts[w_idx] = min(rel_t, dur_s) if n_workers > 1 else rel_t
                        if total_sec > 0:
                            done_sec = min(total_sec, sum(worker_pts.values()))
                            pct = 22.0 + min(1.0, done_sec / total_sec) * 14.0
                            set_job_progress(job_id, pct, _stage_text())
        proc.wait(timeout=30)
        chunk_files = sorted(Path(tmp_dir).glob(f"{prefix}*.jpg"))
        pairs: list[tuple[float, Path]] = []
        for idx, fpath in enumerate(chunk_files):
            t_val = local_pts[idx] if idx < len(local_pts) else (start_s + idx * interval_sec)
            pairs.append((t_val, fpath))
        return pairs

    all_pairs: list[tuple[float, Path]] = []
    if n_workers == 1:
        all_pairs = _run_chunk(0, 0.0, total_sec)
    else:
        chunk_len = total_sec / n_workers
        with ThreadPoolExecutor(max_workers=n_workers) as pool:
            futures = [
                pool.submit(_run_chunk, w, w * chunk_len, chunk_len + 0.05)
                for w in range(n_workers)
            ]
            for fut in as_completed(futures):
                if is_job_canceled(job_id):
                    break
                try:
                    all_pairs.extend(fut.result())
                except Exception:
                    continue

    all_pairs.sort(key=lambda pair: (pair[0], str(pair[1])))
    pts_times = [p[0] for p in all_pairs]
    frames = [p[1] for p in all_pairs]
    return frames, pts_times


def _extract_window_frames(
    video_path: str,
    tmp_dir: str,
    prefiltered_segments: list[dict[str, Any]],
    interval_sec: int,
    job_id: str = "",
    extract_concurrency: int = 2,
) -> tuple[list[Path], list[float]]:
    """Extracts frames only around pre-flagged ONNX windows (skipping full-video scan)."""
    raw_windows: list[tuple[float, float]] = []
    for seg in prefiltered_segments:
        s_ms = max(0, int(seg.get("start_ms", 0)) - 2000)
        e_ms = max(s_ms + 1000, int(seg.get("end_ms", s_ms + 2000)) + 2000)
        raw_windows.append((s_ms / 1000.0, e_ms / 1000.0))
    if not raw_windows:
        return [], []
    raw_windows.sort()
    merged: list[list[float]] = [[raw_windows[0][0], raw_windows[0][1]]]
    for s, e in raw_windows[1:]:
        if s <= merged[-1][1] + 2.0:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])

    set_job_progress(job_id, 24.0, f"Reusing {len(merged)} ONNX window(s) (skipping full scan)...")
    n_workers = max(1, min(int(extract_concurrency), len(merged), 8))

    def _run_win(idx: int, start_s: float, end_s: float) -> list[tuple[float, Path]]:
        if is_job_canceled(job_id):
            return []
        dur_s = max(1.0, end_s - start_s)
        prefix = f"win{idx:04d}_"
        out_pat = os.path.join(tmp_dir, f"{prefix}%05d.jpg")
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-ss", f"{start_s:.3f}", "-t", f"{dur_s:.3f}",
            "-i", video_path,
            "-vf", f"fps=1/{max(1, interval_sec)},scale=384:-1",
            "-q:v", "6",
            out_pat,
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120, check=False)
        files = sorted(Path(tmp_dir).glob(f"{prefix}*.jpg"))
        return [(start_s + i * max(1, interval_sec), fp) for i, fp in enumerate(files)]

    all_pairs: list[tuple[float, Path]] = []
    with ThreadPoolExecutor(max_workers=n_workers) as pool:
        futs = [pool.submit(_run_win, i, w[0], w[1]) for i, w in enumerate(merged)]
        done = 0
        for fut in as_completed(futs):
            done += 1
            pct = 24.0 + (done / max(1, len(merged))) * 34.0
            set_job_progress(job_id, pct, f"Extracting ONNX windows ({done}/{len(merged)})...")
            try:
                all_pairs.extend(fut.result())
            except Exception:
                continue

    all_pairs.sort(key=lambda pair: (pair[0], str(pair[1])))
    return [p[1] for p in all_pairs], [p[0] for p in all_pairs]


def _build_grid_image_b64(batch_frames: list[Path], grid_size: int) -> str:
    if grid_size <= 1 or len(batch_frames) <= 1:
        return base64.b64encode(batch_frames[0].read_bytes()).decode("ascii")

    from PIL import Image, ImageDraw

    imgs = [Image.open(p).convert("RGB") for p in batch_frames]
    orig_w, orig_h = imgs[0].size
    w = max(160, min(orig_w, 1536 // max(1, grid_size)))
    h = max(90, int(orig_h * (w / max(1, orig_w))))
    cols = grid_size
    rows = (len(imgs) + cols - 1) // cols
    canvas = Image.new("RGB", (w * cols, h * rows), (12, 12, 14))
    draw = ImageDraw.Draw(canvas)

    for idx, im in enumerate(imgs):
        r, c = divmod(idx, cols)
        x, y = c * w, r * h
        if im.size != (w, h):
            im = im.resize((w, h), Image.Resampling.BILINEAR)
        canvas.paste(im, (x, y))
        label = f" {idx + 1} "
        badge_w = 24 if idx + 1 < 10 else (30 if idx + 1 < 100 else 36)
        draw.rectangle([x + 3, y + 3, x + 3 + badge_w, y + 20], fill=(0, 0, 0))
        draw.text((x + 6, y + 6), label, fill=(255, 220, 80))

    buf = BytesIO()
    canvas.save(buf, format="JPEG", quality=82)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _parse_json_loose(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z]*\n?", "", raw)
        raw = re.sub(r"\n?```$", "", raw).strip()
    try:
        return json.loads(raw)
    except Exception:
        m = re.search(r"\{.*\}", raw, re.DOTALL)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                return {}
        return {}


def _call_vlm_json(
    client: httpx.Client,
    provider: str,
    ollama_url: str,
    ollama_model: str,
    external_url: str,
    external_key: str,
    external_model: str,
    prompt: str,
    img_b64: str,
    max_tokens: int = 120,
) -> dict[str, Any]:
    if provider == "external" and external_url:
        base = external_url.rstrip("/")
        endpoint = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        headers = {"Content-Type": "application/json"}
        if external_key:
            headers["Authorization"] = f"Bearer {external_key}"
        resp = client.post(
            endpoint,
            headers=headers,
            json={
                "model": external_model or "gpt-4o-mini",
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}"}},
                        ],
                    }
                ],
                "temperature": 0,
                "max_tokens": max_tokens,
                "response_format": {"type": "json_object"},
            },
        )
        if resp.status_code != 200:
            return {}
        content = resp.json().get("choices", [{}])[0].get("message", {}).get("content", "{}")
        return _parse_json_loose(content)

    if not ollama_url:
        return {}
    endpoint = f"{ollama_url.rstrip('/')}/api/generate"
    resp = client.post(
        endpoint,
        json={
            "model": ollama_model,
            "prompt": prompt,
            "images": [img_b64],
            "stream": False,
            "format": "json",
            "keep_alive": "2m",
            "options": {"num_predict": max_tokens, "temperature": 0},
        },
    )
    if resp.status_code != 200:
        return {}
    return _parse_json_loose(resp.json().get("response", "{}"))


def _make_segment(
    idx: int,
    pts_times: list[float],
    interval_sec: int,
    cat: str,
    subcat: str,
    conf: float,
    source: str,
    note: str,
) -> dict[str, Any]:
    pts_sec = pts_times[idx] if idx < len(pts_times) else idx * interval_sec
    start_ms = int(pts_sec * 1000)
    if idx + 1 < len(pts_times):
        next_ms = int(pts_times[idx + 1] * 1000)
        end_ms = min(next_ms, start_ms + max(interval_sec * 1000, 2000))
    else:
        end_ms = start_ms + interval_sec * 1000
    if end_ms <= start_ms:
        end_ms = start_ms + interval_sec * 1000
    return {
        "id": f"ai_{uuid.uuid4().hex[:8]}",
        "start_ms": start_ms,
        "end_ms": end_ms,
        "category": cat,
        "subcategory": subcat,
        "severity": "high" if conf >= 0.85 else "medium",
        "confidence": round(conf, 3),
        "source": source,
        "note": note[:120],
    }


def classify_visual_frames(
    video_path: str,
    ai_engine: str,
    ollama_url: str,
    ollama_model: str,
    external_url: str,
    external_key: str,
    external_model: str,
    interval_sec: int = 2,
    grid_size: int = 3,
    scene_threshold: float = 0.22,
    min_confidence: float = 0.65,
    job_id: str = "",
    runtime_ms: int = 0,
    concurrency: int = 2,
    onnx_concurrency: int = 0,
    ollama_concurrency: int = 0,
    api_concurrency: int = 0,
    extract_concurrency: int = 2,
    prefiltered_segments: list[dict[str, Any]] | None = None,
    disabled_filters: set[str] | None = None,
) -> list[dict[str, Any]]:
    disabled_set = disabled_filters or set()
    active_cats = _active_categories(disabled_set)
    active_cat_map = {c["id"]: c for c in active_cats}
    if not active_cats:
        return []
    grid_size = max(1, min(10, int(grid_size)))
    concurrency = max(1, min(8, int(concurrency)))
    extract_concurrency = max(1, min(8, int(extract_concurrency)))
    vlm_provider = "external" if (ai_engine == "external" or (ai_engine == "hybrid" and external_url)) else "ollama"
    eff_onnx = max(1, min(8, int(onnx_concurrency) if onnx_concurrency > 0 else concurrency))
    eff_vlm = max(
        1,
        min(
            8,
            (int(api_concurrency) if api_concurrency > 0 else concurrency)
            if vlm_provider == "external"
            else (int(ollama_concurrency) if ollama_concurrency > 0 else concurrency),
        ),
    )
    needs_vlm = ai_engine in ("ollama", "external", "hybrid")

    if ai_engine == "ollama" and not ollama_url:
        return []
    if ai_engine == "external" and not external_url:
        return []
    if ai_engine == "hybrid" and not ollama_url and not external_url:
        ai_engine = "onnx"
        needs_vlm = False

    if needs_vlm and vlm_provider == "ollama":
        set_job_progress(job_id, 21.0, f"Checking Ollama model ({ollama_model})...")
        ensure_ollama_model(ollama_url, ollama_model)

    segments: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="cd-ai-") as tmp:
        reuse_onnx = ai_engine == "hybrid" and bool(prefiltered_segments)
        if reuse_onnx:
            frames, pts_times = _extract_window_frames(
                video_path, tmp, prefiltered_segments or [], interval_sec,
                job_id=job_id, extract_concurrency=extract_concurrency,
            )
            total_frames = max(1, len(frames))
            set_job_progress(job_id, 60.0, f"Reusing ONNX windows ({len(frames)} frames) for VLM...")
        else:
            frames, pts_times = _extract_candidate_frames(
                video_path, tmp, interval_sec, scene_threshold,
                job_id=job_id, runtime_ms=runtime_ms, extract_concurrency=extract_concurrency,
            )
            total_frames = max(1, len(frames))
            set_job_progress(job_id, 36.0, f"Extracted {len(frames)} frames")

        candidate_indices: list[int] = list(range(len(frames)))

        if ai_engine in ("onnx", "hybrid") and not reuse_onnx:
            ensure_onnx_loaded(progress_cb=lambda msg: set_job_progress(job_id, 36.2, msg))
            prefilter_thresh = max(0.35, min_confidence - 0.25)
            suspicious_indices: list[int] = []
            onnx_failed = False
            pct_end = 96.0 if ai_engine == "onnx" else 60.0
            onnx_workers = eff_onnx
            completed_onnx = 0
            onnx_lock = threading.Lock()
            set_job_progress(job_id, 36.5, f"ONNX CLIP scoring frame 0/{total_frames}")

            def _score_one(idx: int) -> tuple[int, dict[str, Any]]:
                return idx, score_frame(frames[idx], disabled_filters=disabled_set)

            with ThreadPoolExecutor(max_workers=onnx_workers) as pool:
                futures = [pool.submit(_score_one, idx) for idx in range(len(frames))]
                for fut in as_completed(futures):
                    if is_job_canceled(job_id):
                        break
                    try:
                        idx, res = fut.result()
                    except Exception:
                        onnx_failed = True
                        break
                    with onnx_lock:
                        completed_onnx += 1
                        pct = 36.5 + (completed_onnx / total_frames) * (pct_end - 36.5)
                        set_job_progress(job_id, pct, f"ONNX CLIP scoring frame {completed_onnx}/{total_frames}")
                    cat = res["category"]
                    conf = float(res["confidence"])
                    if ai_engine == "onnx":
                        if cat in active_cat_map and conf >= min_confidence:
                            segments.append(
                                _make_segment(
                                    idx, pts_times, interval_sec, cat, res["subcategory"],
                                    conf, "onnx_clip", f"ONNX CLIP match ({conf:.2f})",
                                )
                            )
                    else:
                        if cat in active_cat_map and conf >= prefilter_thresh:
                            suspicious_indices.append(idx)

            suspicious_indices.sort()
            if ai_engine == "onnx" or is_job_canceled(job_id):
                return merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))
            if not onnx_failed:
                candidate_indices = suspicious_indices

        if not needs_vlm or not candidate_indices:
            return merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))

        batch_cap = grid_size * grid_size
        batches = [candidate_indices[i : i + batch_cap] for i in range(0, len(candidate_indices), batch_cap)]
        total_batches = max(1, len(batches))
        total_vlm_frames = len(candidate_indices)
        start_pct = 60.0 if ai_engine == "hybrid" else 36.5
        grid_label = f"{grid_size}x{grid_size}" if grid_size > 1 else "1x1"
        batch_lock = threading.Lock()
        completed_batches = 0
        completed_vlm_frames = 0
        set_job_progress(
            job_id,
            start_pct,
            f"VLM ({vlm_provider}, {grid_label} grid, {eff_vlm}x) · 0/{total_vlm_frames} frames (batch 0/{total_batches})",
        )

        def _process_batch(b_idx: int, batch_idxs: list[int]) -> list[dict[str, Any]]:
            nonlocal completed_batches
            if is_job_canceled(job_id):
                return []
            batch_paths = [frames[i] for i in batch_idxs]
            grid_b64 = _build_grid_image_b64(batch_paths, grid_size)
            out_segs: list[dict[str, Any]] = []
            with httpx.Client(timeout=90.0) as client:
                hits: list[tuple[int, str, float, str]] = []
                if len(batch_idxs) == 1:
                    d1 = _call_vlm_json(
                        client, vlm_provider, ollama_url, ollama_model,
                        external_url, external_key, external_model,
                        _build_main_prompt(active_cats), grid_b64, max_tokens=90,
                    )
                    cat = str(d1.get("category", "none"))
                    conf = float(d1.get("confidence", 0.0) or 0.0)
                    if cat in active_cat_map and conf >= min_confidence:
                        hits.append((batch_idxs[0], cat, conf, str(d1.get("note", ""))))
                else:
                    d1 = _call_vlm_json(
                        client, vlm_provider, ollama_url, ollama_model,
                        external_url, external_key, external_model,
                        _build_grid_prompt(len(batch_idxs), active_cats), grid_b64, max_tokens=200,
                    )
                    for h in d1.get("hits", []) or []:
                        try:
                            cell = int(h.get("cell", 0)) - 1
                            cat = str(h.get("category", "none"))
                            conf = float(h.get("confidence", 0.0) or 0.0)
                            if 0 <= cell < len(batch_idxs) and cat in active_cat_map and conf >= min_confidence:
                                hits.append((batch_idxs[cell], cat, conf, str(h.get("note", ""))))
                        except Exception:
                            continue

                def _refine_hit(hit: tuple[int, str, float, str]) -> dict[str, Any]:
                    frame_idx, cat, conf, note = hit
                    subcat = ""
                    valid_subs = {s["id"] for s in active_cat_map[cat]["subcategories"]}
                    if valid_subs:
                        single_b64 = base64.b64encode(frames[frame_idx].read_bytes()).decode("ascii")
                        with httpx.Client(timeout=90.0) as sub_client:
                            d2 = _call_vlm_json(
                                sub_client, vlm_provider, ollama_url, ollama_model,
                                external_url, external_key, external_model,
                                _build_sub_prompt(cat, active_cat_map), single_b64, max_tokens=90,
                            )
                        cand = str(d2.get("subcategory", ""))
                        if cand in valid_subs:
                            subcat = cand
                        if d2.get("note"):
                            note = str(d2.get("note", ""))
                    src = "hybrid_ai" if ai_engine == "hybrid" else ("external_ai" if vlm_provider == "external" else "local_ai")
                    return _make_segment(frame_idx, pts_times, interval_sec, cat, subcat, conf, src, note)

                if len(hits) == 1 or eff_vlm <= 1:
                    for hit in hits:
                        if is_job_canceled(job_id):
                            break
                        out_segs.append(_refine_hit(hit))
                elif hits:
                    with ThreadPoolExecutor(max_workers=min(len(hits), eff_vlm)) as sub_pool:
                        sub_futs = [sub_pool.submit(_refine_hit, hit) for hit in hits]
                        for sf in as_completed(sub_futs):
                            if is_job_canceled(job_id):
                                break
                            try:
                                out_segs.append(sf.result())
                            except Exception:
                                continue

            with batch_lock:
                completed_batches += 1
                completed_vlm_frames += len(batch_idxs)
                pct = start_pct + (completed_batches / total_batches) * (96.0 - start_pct)
                set_job_progress(
                    job_id,
                    pct,
                    f"VLM ({vlm_provider}, {grid_label} grid, {eff_vlm}x) · {completed_vlm_frames}/{total_vlm_frames} frames (batch {completed_batches}/{total_batches})",
                )
            return out_segs

        try:
            with ThreadPoolExecutor(max_workers=eff_vlm) as pool:
                futures = [pool.submit(_process_batch, b_idx, batch_idxs) for b_idx, batch_idxs in enumerate(batches)]
                for fut in as_completed(futures):
                    if is_job_canceled(job_id):
                        break
                    try:
                        segments.extend(fut.result())
                    except Exception:
                        continue
        finally:
            if vlm_provider == "ollama" and ollama_url:
                unload_ollama_model(ollama_url, ollama_model)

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
    ai_engine: str = "",
    grid_size: int = 0,
    concurrency: int = 0,
    onnx_concurrency: int = 0,
    ollama_concurrency: int = 0,
    api_concurrency: int = 0,
    extract_concurrency: int = 0,
    scene_threshold: float = -1.0,
    confidence_threshold: float = 0.0,
    flash_threshold: float = 0.0,
    external_api_url: str = "",
    external_api_key: str = "",
    external_api_model: str = "",
    prefiltered_segments: list[dict[str, Any]] | None = None,
    disabled_filters: list[str] | None = None,
) -> dict[str, Any]:
    started = time.monotonic()
    disabled_set = {str(x).strip() for x in (disabled_filters or []) if str(x).strip()}
    flash_thresh = flash_threshold if flash_threshold > 0 else float(os.getenv("FLASH_DELTA_THRESHOLD", "45"))
    effective_url = (ollama_url or os.getenv("OLLAMA_URL", "")).strip()
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b")).strip()
    ext_url = (external_api_url or os.getenv("EXTERNAL_API_URL", "")).strip()
    ext_key = (external_api_key or os.getenv("EXTERNAL_API_KEY", "")).strip()
    ext_model = (external_api_model or os.getenv("EXTERNAL_API_MODEL", "gpt-4o-mini")).strip()

    min_conf = confidence_threshold if confidence_threshold > 0 else float(os.getenv("CONFIDENCE_THRESHOLD", "0.65"))
    env_interval = int(os.getenv("SAMPLE_INTERVAL_SEC", "2"))
    interval_sec = max(1, min(15, sample_interval_sec if sample_interval_sec > 0 else env_interval))
    raw_grid = grid_size if grid_size > 0 else int(os.getenv("AI_GRID_SIZE", "3"))
    eff_grid = max(1, min(10, raw_grid))
    eff_concurrency = max(1, min(8, concurrency if concurrency > 0 else int(os.getenv("AI_CONCURRENCY", "2"))))
    eff_onnx = max(1, min(8, onnx_concurrency if onnx_concurrency > 0 else int(os.getenv("AI_ONNX_CONCURRENCY", str(eff_concurrency)))))
    eff_ollama = max(1, min(8, ollama_concurrency if ollama_concurrency > 0 else int(os.getenv("AI_OLLAMA_CONCURRENCY", "1"))))
    eff_api = max(1, min(8, api_concurrency if api_concurrency > 0 else int(os.getenv("AI_API_CONCURRENCY", "4"))))
    eff_extract = max(1, min(8, extract_concurrency if extract_concurrency > 0 else int(os.getenv("AI_EXTRACT_CONCURRENCY", "2"))))
    eff_scene = scene_threshold if scene_threshold >= 0 else float(os.getenv("SCENE_THRESHOLD", "0.22"))

    engine = (ai_engine or os.getenv("AI_ENGINE", "")).strip().lower()
    if not engine:
        if ext_url:
            engine = "external"
        elif effective_url:
            engine = "ollama"
        else:
            engine = "none"

    run_flash = _is_filter_enabled("sensory_medical", "flashing_lights", disabled_set)
    run_subs = _is_filter_enabled("language_religion", "", disabled_set)

    try:
        segments: list[dict[str, Any]] = []
        if run_flash or run_subs:
            set_job_progress(job_id, 11.0, "Scanning flashing lights & subtitles...")
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_flash = pool.submit(detect_flashing_lights, video_path, flash_thresh, job_id, runtime_ms, eff_extract) if run_flash else None
                f_subs = pool.submit(scan_sidecar_subtitles, video_path, wordlist) if run_subs else None
                if f_flash is not None:
                    segments.extend(f_flash.result())
                if f_subs is not None:
                    segments.extend(f_subs.result())

        if engine in ("onnx", "hybrid", "ollama", "external") and not is_job_canceled(job_id):
            segments.extend(
                classify_visual_frames(
                    video_path=video_path,
                    ai_engine=engine,
                    ollama_url=effective_url,
                    ollama_model=effective_model,
                    external_url=ext_url,
                    external_key=ext_key,
                    external_model=ext_model,
                    interval_sec=interval_sec,
                    grid_size=eff_grid,
                    scene_threshold=eff_scene,
                    min_confidence=min_confidence_clamp(min_conf),
                    job_id=job_id,
                    runtime_ms=runtime_ms,
                    concurrency=eff_concurrency,
                    onnx_concurrency=eff_onnx,
                    ollama_concurrency=eff_ollama,
                    api_concurrency=eff_api,
                    extract_concurrency=eff_extract,
                    prefiltered_segments=prefiltered_segments,
                    disabled_filters=disabled_set,
                )
            )

        set_job_progress(job_id, 98.0, "Merging & finalizing manifest...")
        segments = merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        status = "local_ai_analyzed" if (segments or engine != "none") else "generated_skeleton"

        cat_counts: dict[str, int] = {}
        sub_counts: dict[str, int] = {}
        for s in segments:
            c = s.get("category", "")
            if c:
                cat_counts[c] = cat_counts.get(c, 0) + 1
            sub = s.get("subcategory", "")
            if c and sub:
                k = f"{c}.{sub}"
                sub_counts[k] = sub_counts.get(k, 0) + 1

        if engine == "onnx":
            engine_label = "ONNX CLIP (CPU)"
        elif engine == "hybrid":
            vlm_name = ext_model if ext_url else effective_model
            engine_label = f"Hybrid (ONNX + {eff_grid}x{eff_grid} {vlm_name})"
        elif engine == "external":
            engine_label = f"External ({eff_grid}x{eff_grid} {ext_model})"
        elif engine == "ollama":
            engine_label = f"Ollama ({eff_grid}x{eff_grid} {effective_model})"
        else:
            engine_label = "No AI (subtitles + flash)"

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
            "analysis_stats": {
                "engine": engine_label,
                "grid_size": eff_grid if engine in ("hybrid", "ollama", "external") else 0,
                "duration_sec": round(time.monotonic() - started, 1),
                "total_segments": len(segments),
                "categories": cat_counts,
                "subcategories": sub_counts,
            },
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

