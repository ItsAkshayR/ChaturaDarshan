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
    n_workers = max(1, min(32, int(extract_concurrency))) if total_sec >= 30.0 else 1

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


def _effective_threshold(
    cat_id: str,
    sub_id: str,
    default_min_conf: float,
    filter_tuning: dict[str, dict[str, Any]] | None,
) -> float:
    if not filter_tuning:
        return default_min_conf
    if sub_id:
        sub_cfg = filter_tuning.get(f"{cat_id}.{sub_id}")
        if isinstance(sub_cfg, dict) and sub_cfg.get("threshold") is not None:
            try:
                t = float(sub_cfg["threshold"])
                if 0.25 <= t <= 0.98:
                    return t
            except Exception:
                pass
    cat_cfg = filter_tuning.get(cat_id)
    if isinstance(cat_cfg, dict) and cat_cfg.get("threshold") is not None:
        try:
            t = float(cat_cfg["threshold"])
            if 0.25 <= t <= 0.98:
                return t
        except Exception:
            pass
    return default_min_conf


def _custom_prompts_map(filter_tuning: dict[str, dict[str, Any]] | None) -> dict[str, str]:
    out: dict[str, str] = {}
    if not filter_tuning:
        return out
    for key, cfg in filter_tuning.items():
        if isinstance(cfg, dict):
            p = str(cfg.get("prompt") or "").strip()
            if p:
                out[key] = p
    return out


def _cat_hint(cat_id: str, filter_tuning: dict[str, dict[str, Any]] | None) -> str:
    if not filter_tuning:
        return ""
    cfg = filter_tuning.get(cat_id)
    if isinstance(cfg, dict):
        p = str(cfg.get("prompt") or "").strip()
        if p:
            return f" [{p}]"
    return ""


def _build_main_prompt(
    active_cats: list[dict[str, Any]] | None = None,
    filter_tuning: dict[str, dict[str, Any]] | None = None,
) -> str:
    cats = active_cats if active_cats is not None else TAXONOMY["categories"]
    cat_lines = ", ".join(f'{c["id"]} ({c["label"]}{_cat_hint(c["id"], filter_tuning)})' for c in cats)
    return (
        f"Filter check. Categories: {cat_lines}.\n"
        'Reply ONLY JSON: {"category":"none" or id,"confidence":0.0-1.0,"note":"short"}.'
    )


def _build_grid_prompt(
    n_cells: int,
    active_cats: list[dict[str, Any]] | None = None,
    filter_tuning: dict[str, dict[str, Any]] | None = None,
) -> str:
    cats = active_cats if active_cats is not None else TAXONOMY["categories"]
    cat_lines = ", ".join(f'{c["id"]} ({c["label"]}{_cat_hint(c["id"], filter_tuning)})' for c in cats)
    return (
        f"Inspect the {n_cells} numbered video cells (1..{n_cells}). Categories: {cat_lines}.\n"
        'Reply ONLY JSON: {"hits":[{"cell":1,"category":"id","confidence":0.85,"note":"short"}]}. '
        'If all cells are safe, reply {"hits":[]}.'
    )


def _build_sub_prompt(
    cat_id: str,
    active_cat_map: dict[str, dict[str, Any]] | None = None,
    filter_tuning: dict[str, dict[str, Any]] | None = None,
) -> str:
    cat = (active_cat_map or CATEGORY_MAP)[cat_id]
    sub_lines = ", ".join(
        f'{s["id"]} ({s["label"]}{_cat_hint(cat_id + "." + s["id"], filter_tuning)})'
        for s in cat["subcategories"]
    )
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
    n_workers = max(1, min(32, int(extract_concurrency))) if total_sec >= 30.0 else 1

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


def _load_sidecar_subtitle_cues(video_path: str) -> list[dict[str, Any]]:
    """Parses sidecar .srt/.vtt subtitle files into timestamped cue dicts."""
    vp = Path(video_path)
    stem = vp.stem
    parent = vp.parent
    candidates = [
        p for p in parent.glob(f"{stem}*")
        if p.suffix.lower() in (".srt", ".vtt") and p.is_file()
    ]
    cues: list[dict[str, Any]] = []
    for sub in candidates[:2]:
        try:
            raw = sub.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        for blk in re.split(r"\r?\n\r?\n", raw):
            m = CUE_RE.search(blk)
            if not m:
                continue
            s_ms = _parse_ts_ms(m.group(1), m.group(2), m.group(3), m.group(4))
            e_ms = _parse_ts_ms(m.group(5), m.group(6), m.group(7), m.group(8))
            text_lines = [ln.strip() for ln in blk.splitlines()[1:] if not CUE_RE.search(ln)]
            txt = re.sub(r"<[^>]+>", "", " ".join(text_lines)).strip()
            if txt:
                cues.append({"start_ms": s_ms, "end_ms": e_ms, "text": txt})
        if cues:
            break
    cues.sort(key=lambda c: c["start_ms"])
    return cues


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


def _call_text_llm_json(
    client: httpx.Client,
    provider: str,
    ollama_url: str,
    ollama_model: str,
    external_url: str,
    external_key: str,
    external_model: str,
    prompt: str,
    max_tokens: int = 240,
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
                "messages": [{"role": "user", "content": prompt}],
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
            "stream": False,
            "format": "json",
            "keep_alive": "2m",
            "options": {"num_predict": max_tokens, "temperature": 0},
        },
    )
    if resp.status_code != 200:
        return {}
    return _parse_json_loose(resp.json().get("response", "{}"))


def scan_subtitles_with_llm(
    cues: list[dict[str, Any]],
    provider: str,
    ollama_url: str,
    ollama_model: str,
    external_url: str,
    external_key: str,
    external_model: str,
    disabled_set: set[str],
    min_confidence: float,
    tuning_map: dict[str, dict[str, Any]],
    job_id: str = "",
) -> list[dict[str, Any]]:
    """Uses a fast Text-only LLM to detect profanity, slurs, blasphemy, sexual talk, and self-harm dialogue."""
    if not cues or (not ollama_url and not external_url):
        return []
    text_rules = [
        ("language_religion", "strong_profanity", "Strong swearing/profanity"),
        ("language_religion", "mild_language", "Mild swear words"),
        ("language_religion", "sexual_dialogue_innuendo", "Sexually explicit talk/dirty jokes"),
        ("language_religion", "hate_speech_slurs", "Hate speech or slurs"),
        ("language_religion", "blasphemy_oaths", "Blasphemy or taking sacred names in vain"),
        ("language_religion", "religious_mockery", "Mocking religion, deities, or scriptures"),
        ("language_religion", "verbal_abuse_screaming", "Severe verbal abuse/harassment"),
        ("self_harm_trauma", "suicide_ideation_dialogue", "Suicidal thoughts or self-harm dialogue"),
    ]
    enabled_rules = [r for r in text_rules if _is_filter_enabled(r[0], r[1], disabled_set)]
    if not enabled_rules:
        return []

    rule_desc = ", ".join(f"{c}.{s} ({d})" for c, s, d in enabled_rules)
    valid_pairs = {(c, s) for c, s, _ in enabled_rules}
    batch_size = 25
    batches = [cues[i : i + batch_size] for i in range(0, len(cues), batch_size)]
    out: list[dict[str, Any]] = []

    with httpx.Client(timeout=45.0) as client:
        for b_idx, batch in enumerate(batches):
            if is_job_canceled(job_id):
                break
            lines = "\n".join(f"[{i}] {c['text']}" for i, c in enumerate(batch))
            prompt = (
                f"Check these movie subtitle lines for: {rule_desc}.\n"
                "Only flag clear matches (ignore normal conversation).\n"
                'Reply ONLY JSON: {"hits":[{"idx":0,"category":"id","subcategory":"sub_id","confidence":0.85,"note":"short"}]}. '
                'If none, reply {"hits":[]}.\n\n'
                f"{lines}"
            )
            try:
                res = _call_text_llm_json(
                    client, provider, ollama_url, ollama_model,
                    external_url, external_key, external_model, prompt, max_tokens=260,
                )
            except Exception:
                continue
            for h in res.get("hits", []) or []:
                try:
                    idx = int(h.get("idx", -1))
                    cat = str(h.get("category", ""))
                    sub = str(h.get("subcategory", ""))
                    conf = float(h.get("confidence", 0.0) or 0.0)
                    if 0 <= idx < len(batch) and (cat, sub) in valid_pairs:
                        eff_th = _effective_threshold(cat, sub, min_confidence, tuning_map)
                        if conf >= eff_th:
                            cue = batch[idx]
                            out.append({
                                "id": f"subllm_{uuid.uuid4().hex[:8]}",
                                "start_ms": max(0, cue["start_ms"] - 150),
                                "end_ms": cue["end_ms"] + 200,
                                "category": cat,
                                "subcategory": sub,
                                "severity": "high" if conf >= 0.85 else "medium",
                                "confidence": round(conf, 3),
                                "source": "subtitle_llm",
                                "note": str(h.get("note", "Subtitle dialogue match"))[:120],
                            })
                except Exception:
                    continue
    return out


_CONTEXT_VERIFICATION_RUBRICS: dict[str, dict[str, str]] = {
    "romance_intimacy": {
        "fp": "Platonic family/friend hugs, comforting someone crying, CPR/first-aid, normal seated conversation, or non-romantic close-ups.",
        "keep": "Romantic intimacy, kissing, making out, bedroom intimacy, flirting, or sexual assault.",
    },
    "nudity_modesty": {
        "fp": "Fully clothed people in skin-toned/beige outfits, close-up faces or hands, or normal fully-clothed sports/swimming.",
        "keep": "Undressing, partial or full nudity, lingerie/bikini/revealing attire, showering, or suggestive dancing.",
    },
    "violence_combat": {
        "fp": "Sports or gym training, playful roughhousing, actors/stunt rehearsal, video games/TV-within-TV, or verbal arguments with no physical attack.",
        "keep": "Real physical fighting, slaps/beatings, weapon threats, gunfire, explosions, torture, or domestic abuse.",
    },
    "gore_medical": {
        "fp": "Red paint, ketchup/food, red stage lighting, verbal metaphors ('bloody hell'), or calm doctor consultation with no blood/needles.",
        "keep": "Real bleeding, graphic wounds, surgery/incisions, syringe injections, vomiting, or dead bodies.",
    },
    "horror_suspense": {
        "fp": "Normal nighttime/dimly lit conversation, power outage, harmless Halloween costume/party, or comedy.",
        "keep": "Genuine terror, monsters/ghosts/demons, jumpscares, stalking/home invasion, or drowning/trapped panic.",
    },
    "self_harm_trauma": {
        "fp": "Cooking/chopping food with a knife, shaving, figures of speech ('dying of boredom'), or routine hospital checkup.",
        "keep": "Self-harm, suicide attempts, child endangerment/abduction, or pregnancy/infant loss.",
    },
    "animal_harm": {
        "fp": "Petting or playing with pets, cooking/eating normal food, wildlife documentary, or stuffed animals.",
        "keep": "Animal injury, cruelty, death, hunting/slaughter, or forced animal fighting.",
    },
    "language_religion": {
        "fp": "Peaceful prayer, wedding, or respectful ceremony in a temple, church, or mosque.",
        "keep": "Fighting, vandalism, or overt disrespect inside a sacred place.",
    },
    "substances_addiction": {
        "fp": "Drinking coffee, tea, water, or juice; steam/fog/cold breath mistaken for smoke; candy/vitamins; or board games mistaken for casino gambling.",
        "keep": "Smoking/vaping/cannabis, alcohol/drunkenness, illegal drugs, drug needles/overdose, or casino gambling.",
    },
    "phobias": {
        "fp": "Toy snakes/spiders, patterned fabric/food mistaken for trypophobia, calm beach/pool swimming, or candles/campfire mistaken for dangerous fire.",
        "keep": "Real snakes/insects, dangerous heights, deep water/sharks, creepy clowns/dolls, hole clusters, or dangerous building fire.",
    },
    "sensitive_themes": {
        "fp": "Normal car driving/traffic, magic tricks/Halloween mistaken for occult, or normal religious discussion.",
        "keep": "Car/plane crashes or disasters, kidnapping/hostage, occult/dark rituals, or sacred figure depictions.",
    },
}


def _build_context_verification_prompt(
    cat: str,
    sub: str,
    conf: float,
    dialogue: str,
    active_cat_map: dict[str, dict[str, Any]],
    note: str = "",
) -> str:
    cat_obj = active_cat_map.get(cat) or CATEGORY_MAP.get(cat, {})
    cat_label = cat_obj.get("label", cat)
    sub_obj = next((s for s in cat_obj.get("subcategories", []) if s["id"] == sub), None)
    sub_desc = f" -> {sub} ({sub_obj['label']}: {sub_obj['desc']})" if sub_obj else (f" -> {sub}" if sub else "")
    rubric = _CONTEXT_VERIFICATION_RUBRICS.get(cat, {
        "fp": "Harmless everyday conversation, props, metaphors, or unrelated scenes.",
        "keep": f"Scene genuinely depicts {cat_label}.",
    })
    valid_subs = [f"{s['id']} ({s['label']})" for s in cat_obj.get("subcategories", [])]
    return (
        f"Flagged by ONNX Visual AI: {cat} ({cat_label}){sub_desc} [confidence {conf:.2f}]"
        + (f" ({note})" if note else "")
        + f".\nSurrounding dialogue (+/-15s): {dialogue}\n"
        f"FALSE POSITIVE criteria for {cat}: {rubric['fp']}\n"
        f"KEEP criteria for {cat}: {rubric['keep']}\n"
        + (f"Valid subcategories: {', '.join(valid_subs)}.\n" if valid_subs else "")
        + 'If dialogue clearly matches FALSE POSITIVE criteria, set keep=false; otherwise (or if unsure) set keep=true.\n'
        + 'Reply ONLY JSON: {"keep": true|false, "subcategory": "optional_id", "reason": "short 1-sentence reason"}.'
    )


def _verify_onnx_with_subtitle_context(
    segments: list[dict[str, Any]],
    cues: list[dict[str, Any]],
    provider: str,
    ollama_url: str,
    ollama_model: str,
    external_url: str,
    external_key: str,
    external_model: str,
    active_cat_map: dict[str, dict[str, Any]],
    job_id: str = "",
) -> list[dict[str, Any]]:
    """Uses surrounding +/-15s subtitle text with a fast Text LLM to filter false positives on borderline ONNX hits."""
    if not segments or not cues or (not ollama_url and not external_url):
        return segments

    verified: list[dict[str, Any]] = []
    candidates = [i for i, s in enumerate(segments) if float(s.get("confidence", 0.0)) < 0.86]
    if not candidates:
        return segments

    set_job_progress(job_id, 95.5, f"Verifying {len(candidates)} scene(s) with subtitle context...")
    with httpx.Client(timeout=30.0) as client:
        for idx, seg in enumerate(segments):
            if is_job_canceled(job_id) or float(seg.get("confidence", 0.0)) >= 0.86:
                verified.append(seg)
                continue
            s_ms = seg["start_ms"] - 15000
            e_ms = seg["end_ms"] + 15000
            nearby = [c["text"] for c in cues if c["end_ms"] >= s_ms and c["start_ms"] <= e_ms]
            if not nearby:
                # Silent scene (no dialogue): keep ONNX detection as-is
                verified.append(seg)
                continue
            dialogue = " | ".join(nearby[:12])
            cat = seg["category"]
            sub = seg.get("subcategory", "")
            valid_sub_ids = {s["id"] for s in active_cat_map.get(cat, {}).get("subcategories", [])}
            prompt = _build_context_verification_prompt(
                cat, sub, float(seg.get("confidence", 0.0)), dialogue, active_cat_map,
            )
            try:
                res = _call_text_llm_json(
                    client, provider, ollama_url, ollama_model,
                    external_url, external_key, external_model, prompt, max_tokens=120,
                )
                if res.get("keep") is False:
                    continue
                cand_sub = str(res.get("subcategory", "")).strip()
                if cand_sub and cand_sub in valid_sub_ids:
                    seg["subcategory"] = cand_sub
                if res.get("reason"):
                    seg["note"] = f"{seg.get('note', '')} · {str(res['reason'])[:60]}".strip(" ·")
            except Exception:
                pass
            verified.append(seg)
    return verified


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


SENSITIVE_CATEGORIES = {"romance_intimacy", "nudity_modesty"}


def _refine_onnx_boundaries(
    video_path: str,
    segments: list[dict[str, Any]],
    interval_sec: int,
    min_confidence: float,
    tuning_map: dict[str, dict[str, Any]],
    disabled_set: set[str],
    custom_prompts: dict[str, str],
    job_id: str,
    runtime_ms: int = 0,
    onnx_concurrency: int = 2,
) -> list[dict[str, Any]]:
    """Probes lead-in/lead-out edges for sub-second boundary accuracy (4fps + adaptive expansion for sensitive categories)."""
    if not segments or is_job_canceled(job_id):
        return segments
    total_sec = (runtime_ms / 1000.0) if runtime_ms > 0 else 0.0
    eff_workers = max(1, min(32, int(onnx_concurrency)))
    with tempfile.TemporaryDirectory(prefix="cd-onnx-edge-") as edge_tmp:
        total_segs = len(segments)
        for s_idx, seg in enumerate(segments):
            if is_job_canceled(job_id):
                break
            cat = seg["category"]
            sub = seg.get("subcategory", "")
            is_sensitive = cat in SENSITIVE_CATEGORIES
            eff_thresh = _effective_threshold(cat, sub, min_confidence, tuning_map)

            if is_sensitive:
                probe_fps = 4
                step_s = 0.25
                probe_win_s = max(5.0, float(interval_sec) * 2.5)
                max_expansions = 2
                max_miss_streak = 3
                probe_thresh = max(0.40, eff_thresh - 0.20)
                match_cats = SENSITIVE_CATEGORIES
                pad_before_ms = 750
                pad_after_ms = 900
            else:
                probe_fps = 2
                step_s = 0.5
                probe_win_s = max(2.0, float(interval_sec) + 1.0)
                max_expansions = 0
                max_miss_streak = 2
                probe_thresh = max(0.46, eff_thresh - 0.14)
                match_cats = {cat}
                pad_before_ms = 400
                pad_after_ms = 400

            orig_start_s = seg["start_ms"] / 1000.0
            orig_end_s = seg["end_ms"] / 1000.0

            def _probe_edge(win_start_s: float, win_end_s: float, tag: str, exp_idx: int) -> list[tuple[float, bool]]:
                dur_s = max(step_s, win_end_s - win_start_s)
                prefix = f"e{s_idx:03d}_{tag}_{exp_idx}_"
                out_pat = os.path.join(edge_tmp, f"{prefix}%04d.jpg")
                cmd = [
                    "ffmpeg", "-hide_banner", "-loglevel", "error",
                    "-ss", f"{win_start_s:.3f}", "-t", f"{dur_s:.3f}",
                    "-i", video_path,
                    "-vf", f"fps={probe_fps},scale=384:-1",
                    "-q:v", "6",
                    out_pat,
                ]
                subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, check=False)
                fps_files = sorted(Path(edge_tmp).glob(f"{prefix}*.jpg"))
                if not fps_files:
                    return []

                def _score_probe(item: tuple[int, Path]) -> tuple[float, float]:
                    f_idx, fp = item
                    t_s = win_start_s + f_idx * step_s
                    try:
                        res = score_frame(
                            fp,
                            disabled_filters=disabled_set,
                            custom_prompts=custom_prompts,
                            multi_crop=is_sensitive,
                        )
                        score = float(res["confidence"]) if res["category"] in match_cats else 0.0
                    except Exception:
                        score = 0.0
                    return t_s, score

                if eff_workers > 1 and len(fps_files) > 2:
                    with ThreadPoolExecutor(max_workers=min(eff_workers, len(fps_files))) as pool:
                        raw_scores = list(pool.map(_score_probe, enumerate(fps_files)))
                else:
                    raw_scores = [_score_probe(item) for item in enumerate(fps_files)]

                n = len(raw_scores)
                smoothed: list[tuple[float, bool]] = []
                for idx, (t_s, sc) in enumerate(raw_scores):
                    if n >= 3:
                        prev_sc = raw_scores[idx - 1][1] if idx > 0 else sc
                        next_sc = raw_scores[idx + 1][1] if idx + 1 < n else sc
                        eff_sc = 0.25 * prev_sc + 0.50 * sc + 0.25 * next_sc
                    else:
                        eff_sc = sc
                    smoothed.append((t_s, eff_sc >= probe_thresh))
                return smoothed

            lead_in_end = orig_start_s
            for exp_idx in range(max_expansions + 1):
                if is_job_canceled(job_id):
                    break
                lead_in_start = max(0.0, lead_in_end - probe_win_s)
                if lead_in_end <= lead_in_start + step_s:
                    break
                in_probes = _probe_edge(lead_in_start, lead_in_end, "in", exp_idx)
                if not in_probes:
                    break
                miss_streak = 0
                matched_outer = False
                for f_i, (t_s, matched) in enumerate(reversed(in_probes)):
                    if matched:
                        seg["start_ms"] = min(seg["start_ms"], int(t_s * 1000))
                        miss_streak = 0
                        if f_i == len(in_probes) - 1:
                            matched_outer = True
                    else:
                        miss_streak += 1
                        if miss_streak >= max_miss_streak:
                            break
                if not matched_outer or lead_in_start <= 0.0:
                    break
                lead_in_end = lead_in_start

            lead_out_start = orig_end_s
            for exp_idx in range(max_expansions + 1):
                if is_job_canceled(job_id):
                    break
                lead_out_end = lead_out_start + probe_win_s
                if total_sec > 0:
                    lead_out_end = min(total_sec, lead_out_end)
                if lead_out_end <= lead_out_start + step_s:
                    break
                out_probes = _probe_edge(lead_out_start, lead_out_end, "out", exp_idx)
                if not out_probes:
                    break
                miss_streak = 0
                matched_outer = False
                for f_i, (t_s, matched) in enumerate(out_probes):
                    if matched:
                        seg["end_ms"] = max(seg["end_ms"], int((t_s + step_s) * 1000))
                        miss_streak = 0
                        if f_i == len(out_probes) - 1:
                            matched_outer = True
                    else:
                        miss_streak += 1
                        if miss_streak >= max_miss_streak:
                            break
                if not matched_outer or (total_sec > 0 and lead_out_end >= total_sec):
                    break
                lead_out_start = lead_out_end

            # Protective safety pad (wider on sensitive scenes so nothing leaks before/after)
            seg["start_ms"] = max(0, seg["start_ms"] - pad_before_ms)
            seg["end_ms"] = seg["end_ms"] + pad_after_ms
            if runtime_ms > 0:
                seg["end_ms"] = min(runtime_ms, seg["end_ms"])
            set_job_progress(
                job_id,
                92.0 + ((s_idx + 1) / max(1, total_segs)) * 5.0,
                f"Refining scene boundaries ({s_idx + 1}/{total_segs})...",
            )
    return segments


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
    filter_tuning: dict[str, dict[str, Any]] | None = None,
    subtitle_cues: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    disabled_set = disabled_filters or set()
    tuning_map = filter_tuning or {}
    custom_prompts = _custom_prompts_map(tuning_map)
    active_cats = _active_categories(disabled_set)
    active_cat_map = {c["id"]: c for c in active_cats}
    if not active_cats:
        return []
    concurrency = max(1, min(8, int(concurrency)))
    extract_concurrency = max(1, min(32, int(extract_concurrency)))
    eff_onnx = max(1, min(32, int(onnx_concurrency) if onnx_concurrency > 0 else concurrency))
    llm_provider = "external" if external_url else "ollama"

    segments: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="cd-ai-") as tmp:
        frames, pts_times = _extract_candidate_frames(
            video_path, tmp, interval_sec, scene_threshold,
            job_id=job_id, runtime_ms=runtime_ms, extract_concurrency=extract_concurrency,
        )
        total_frames = max(1, len(frames))
        set_job_progress(job_id, 36.0, f"Extracted {len(frames)} frames")

        if not frames or is_job_canceled(job_id):
            return []

        ensure_onnx_loaded(progress_cb=lambda msg: set_job_progress(job_id, 36.2, msg))
        pct_end = 90.0
        completed_onnx = 0
        onnx_lock = threading.Lock()
        onnx_scores: dict[int, tuple[str, str, float, float]] = {}
        set_job_progress(job_id, 36.5, f"ONNX CLIP scoring frame 0/{total_frames}")

        def _score_one(idx: int) -> tuple[int, dict[str, Any]]:
            return idx, score_frame(frames[idx], disabled_filters=disabled_set, custom_prompts=custom_prompts)

        with ThreadPoolExecutor(max_workers=eff_onnx) as pool:
            futures = [pool.submit(_score_one, idx) for idx in range(len(frames))]
            for fut in as_completed(futures):
                if is_job_canceled(job_id):
                    break
                try:
                    idx, res = fut.result()
                except Exception:
                    break
                with onnx_lock:
                    completed_onnx += 1
                    pct = 36.5 + (completed_onnx / total_frames) * (pct_end - 36.5)
                    set_job_progress(job_id, pct, f"ONNX CLIP scoring frame {completed_onnx}/{total_frames}")
                cat = res["category"]
                sub = res["subcategory"]
                conf = float(res["confidence"])
                eff_thresh = _effective_threshold(cat, sub, min_confidence, tuning_map)
                if cat in active_cat_map:
                    onnx_scores[idx] = (cat, sub, conf, eff_thresh)

        if is_job_canceled(job_id):
            return []

        # 1. Seed strong hits, never drop sensitive 1-frame hits, and extend into adjacent dips
        seed_idxs = {i for i, (c, _s, cf, th) in onnx_scores.items() if cf >= th}
        kept: dict[int, tuple[str, str, float, float]] = {}
        for i in sorted(seed_idxs):
            c, s, cf, th = onnx_scores[i]
            if c in SENSITIVE_CATEGORIES:
                kept[i] = (c, s, cf, th)
                continue
            has_neighbor = any(
                j != i and j in onnx_scores and onnx_scores[j][0] == c and onnx_scores[j][2] >= max(0.45, th - 0.14)
                for j in range(i - 2, i + 3)
            )
            if has_neighbor or cf >= min(0.88, th + 0.08):
                kept[i] = (c, s, cf, th)

        for i in list(kept.keys()):
            c, _s, _cf, th = kept[i]
            is_sens = c in SENSITIVE_CATEGORIES
            ext_thresh = max(0.42, th - 0.18) if is_sens else max(0.46, th - 0.14)
            valid_nb_cats = SENSITIVE_CATEGORIES if is_sens else {c}
            for nb in (i - 1, i + 1):
                if nb not in kept and nb in onnx_scores:
                    nc, ns, ncf, nth = onnx_scores[nb]
                    if nc in valid_nb_cats and ncf >= ext_thresh:
                        kept[nb] = (nc, ns, ncf, nth)

        for i in sorted(kept.keys()):
            c, s, cf, _th = kept[i]
            segments.append(
                _make_segment(
                    i, pts_times, interval_sec, c, s,
                    cf, "onnx_clip", f"ONNX CLIP match ({cf:.2f})",
                )
            )

    segments = merge_adjacent_segments(segments, gap_ms=max(2000, interval_sec * 1500))
    segments = _refine_onnx_boundaries(
        video_path, segments, interval_sec, min_confidence,
        tuning_map, disabled_set, custom_prompts, job_id,
        runtime_ms=runtime_ms, onnx_concurrency=eff_onnx,
    )
    segments = merge_adjacent_segments(segments, gap_ms=max(1500, interval_sec * 1000))

    if subtitle_cues and (ollama_url or external_url) and not is_job_canceled(job_id):
        segments = _verify_onnx_with_subtitle_context(
            segments=segments,
            cues=subtitle_cues,
            provider=llm_provider,
            ollama_url=ollama_url,
            ollama_model=ollama_model,
            external_url=external_url,
            external_key=external_key,
            external_model=external_model,
            active_cat_map=active_cat_map,
            job_id=job_id,
        )
        if llm_provider == "ollama" and ollama_url:
            unload_ollama_model(ollama_url, ollama_model)

    return segments


def merge_adjacent_segments(segments: list[dict[str, Any]], gap_ms: int = 1500) -> list[dict[str, Any]]:
    if not segments:
        return []
    ordered = sorted(segments, key=lambda s: (s["category"], s["start_ms"], s["end_ms"]))
    merged: list[dict[str, Any]] = [ordered[0]]
    for seg in ordered[1:]:
        prev = merged[-1]
        if seg["category"] == prev["category"] and seg["start_ms"] <= prev["end_ms"] + gap_ms:
            prev["end_ms"] = max(prev["end_ms"], seg["end_ms"])
            if seg["confidence"] > prev["confidence"]:
                prev["confidence"] = seg["confidence"]
                if seg.get("subcategory"):
                    prev["subcategory"] = seg["subcategory"]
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
    filter_tuning: dict[str, dict[str, Any]] | None = None,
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
    eff_onnx = max(1, min(32, onnx_concurrency if onnx_concurrency > 0 else int(os.getenv("AI_ONNX_CONCURRENCY", str(eff_concurrency)))))
    eff_ollama = max(1, min(8, ollama_concurrency if ollama_concurrency > 0 else int(os.getenv("AI_OLLAMA_CONCURRENCY", "1"))))
    eff_api = max(1, min(8, api_concurrency if api_concurrency > 0 else int(os.getenv("AI_API_CONCURRENCY", "4"))))
    eff_extract = max(1, min(32, extract_concurrency if extract_concurrency > 0 else int(os.getenv("AI_EXTRACT_CONCURRENCY", "2"))))
    eff_scene = scene_threshold if scene_threshold >= 0 else float(os.getenv("SCENE_THRESHOLD", "0.22"))

    engine = (ai_engine or os.getenv("AI_ENGINE", "")).strip().lower()
    if not engine:
        if ext_url:
            engine = "external"
        elif effective_url:
            engine = "ollama"
        else:
            engine = "none"

    run_flash = _is_filter_enabled("sensory_medical", "rapid_strobe_flashing", disabled_set) or _is_filter_enabled(
        "sensory_medical", "color_flicker_sirens", disabled_set
    )
    run_subs = _is_filter_enabled("language_religion", "", disabled_set)

    try:
        segments: list[dict[str, Any]] = []
        subtitle_cues = _load_sidecar_subtitle_cues(video_path)
        llm_provider = "external" if ext_url else "ollama"
        has_text_llm = bool(ext_url or effective_url)
        use_text_llm = (engine == "onnx_llm") and has_text_llm and bool(subtitle_cues)

        if run_flash or run_subs:
            set_job_progress(job_id, 11.0, "Scanning flashing lights & subtitles...")
            with ThreadPoolExecutor(max_workers=3) as pool:
                f_flash = pool.submit(detect_flashing_lights, video_path, flash_thresh, job_id, runtime_ms, eff_extract) if run_flash else None
                f_subs = pool.submit(scan_sidecar_subtitles, video_path, wordlist) if run_subs else None
                f_sub_llm = (
                    pool.submit(
                        scan_subtitles_with_llm,
                        subtitle_cues, llm_provider, effective_url, effective_model,
                        ext_url, ext_key, ext_model, disabled_set, min_confidence_clamp(min_conf),
                        filter_tuning or {}, job_id,
                    )
                    if use_text_llm
                    else None
                )
                if f_flash is not None:
                    segments.extend(f_flash.result())
                if f_subs is not None:
                    segments.extend(f_subs.result())
                if f_sub_llm is not None:
                    segments.extend(f_sub_llm.result())

        if engine != "none" and not is_job_canceled(job_id):
            segments.extend(
                classify_visual_frames(
                    video_path=video_path,
                    ai_engine="onnx",
                    ollama_url=effective_url,
                    ollama_model=effective_model,
                    external_url=ext_url,
                    external_key=ext_key,
                    external_model=ext_model,
                    interval_sec=interval_sec,
                    grid_size=0,
                    scene_threshold=eff_scene,
                    min_confidence=min_confidence_clamp(min_conf),
                    job_id=job_id,
                    runtime_ms=runtime_ms,
                    concurrency=eff_concurrency,
                    onnx_concurrency=eff_onnx,
                    ollama_concurrency=eff_ollama,
                    api_concurrency=eff_api,
                    extract_concurrency=eff_extract,
                    disabled_filters=disabled_set,
                    filter_tuning=filter_tuning,
                    subtitle_cues=subtitle_cues if use_text_llm else None,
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

        if engine != "none":
            if use_text_llm:
                llm_name = ext_model if ext_url else effective_model
                engine_label = f"ONNX + Subtitle LLM ({llm_name})"
            else:
                engine_label = "ONNX CLIP (CPU)"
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
                "grid_size": 0,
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
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5:3b")).strip()
    if not effective_url:
        return {
            "ai_used": False,
            "confirmed": True,
            "explanation": "Text LLM (Ollama) is not configured; cannot run subtitle-context re-verification.",
        }

    cues = _load_sidecar_subtitle_cues(video_path)
    s_ms = int(max(0.0, start_sec - 15.0) * 1000)
    e_ms = int((end_sec + 15.0) * 1000)
    nearby = [c["text"] for c in cues if c["end_ms"] >= s_ms and c["start_ms"] <= e_ms]
    if not nearby:
        return {
            "ai_used": False,
            "confirmed": True,
            "explanation": "No subtitle dialogue found around this timestamp; keeping visual ONNX detection.",
        }

    dialogue = " | ".join(nearby[:14])
    prompt = _build_context_verification_prompt(
        category, subcategory, 0.70, dialogue, CATEGORY_MAP, note=note,
    )
    try:
        with httpx.Client(timeout=45.0) as client:
            data = _call_text_llm_json(
                client, "ollama", effective_url, effective_model, "", "", "", prompt, max_tokens=120,
            )
            if not data:
                return {
                    "ai_used": True,
                    "confirmed": True,
                    "explanation": "Text LLM returned an empty response; keeping segment.",
                }
            confirmed = bool(data.get("keep", data.get("confirmed", True)))
            explanation = str(data.get("reason", data.get("explanation", ""))).strip() or (
                "Subtitle context supports keeping this segment."
                if confirmed
                else "Subtitle context indicates this segment is a false positive."
            )
            return {
                "ai_used": True,
                "confirmed": confirmed,
                "explanation": explanation[:240],
            }
    finally:
        unload_ollama_model(effective_url, effective_model)

