"""
Fast CPU-friendly ONNX visual pre-filter & classifier using quantized CLIP ViT-B/32.
Models are downloaded once on first use into CD_MODELS_DIR (/app/models) so the Docker
image stays small and CPU-only servers can run AI scene detection in ~30-60s per movie.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import httpx
import numpy as np

MODELS_DIR = Path(os.getenv("CD_MODELS_DIR", "/app/models"))
HF_BASE = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main"
FILES = {
    "vision": ("onnx/vision_model_quantized.onnx", f"{HF_BASE}/onnx/vision_model_quantized.onnx"),
    "text": ("onnx/text_model_quantized.onnx", f"{HF_BASE}/onnx/text_model_quantized.onnx"),
    "tokenizer": ("tokenizer.json", f"{HF_BASE}/tokenizer.json"),
}

# Benign contrast prompts so neutral dialogue/landscape frames don't trigger false positives.
BENIGN_PROMPTS = [
    "two people having a normal calm conversation indoors",
    "a scenic landscape, building exterior, or city street",
    "people eating dinner, walking, or working in an office",
    "opening or closing movie credits text on a dark screen",
]

# Prompt bank per category (and key sub-categories) for CLIP zero-shot cosine scoring.
CATEGORY_PROMPTS: dict[str, list[tuple[str, str]]] = {
    "nudity": [
        ("", "explicit nudity, naked human body, exposed genitals or bare breasts"),
        ("underwear_swimwear", "person in revealing lingerie, underwear, or skimpy bikini"),
    ],
    "romance_intimacy": [
        ("kiss_passionate", "two people passionately kissing on the lips, romantic embrace"),
        ("sex_implied", "intimate bedroom scene, couple making out on a bed"),
    ],
    "violence_fights": [
        ("fistfight", "people punching, kicking, brawling in a violent physical fight"),
        ("gunfire", "person aiming or firing a gun, shootout action scene"),
        ("weapons_blade", "person attacking with a knife, sword, or sharp weapon"),
    ],
    "gore": [
        ("blood_visible", "heavy blood, bleeding wound, bloody injury"),
        ("graphic_injury", "graphic gore, severe wound, mangled body"),
    ],
    "horror_jumpscares": [
        ("monster_demon", "scary monster, demon, or terrifying horror creature"),
        ("dark_suspense", "creepy haunted dark room, horror movie scare"),
    ],
    "substance_use": [
        ("smoking_vaping", "person smoking a cigarette, cigar, or vaping smoke"),
        ("alcohol", "person drinking alcohol, liquor bottle, bar shots"),
        ("hard_drugs", "person injecting drugs with a syringe or snorting powder"),
    ],
    "self_harm": [
        ("cutting", "person hurting themselves, self-harm with a blade"),
        ("suicide_attempt", "person attempting suicide, hanging noose or overdose"),
    ],
    "medical_phobia": [
        ("needles", "close-up medical syringe needle injection"),
        ("spiders_snakes", "large spider, snake, or crawling insects"),
        ("surgery", "hospital surgery, open incision, medical procedure"),
    ],
    "gambling": [
        ("casino_betting", "casino poker table, roulette wheel, slot machines, gambling chips"),
    ],
    "disturbing_abuse": [
        ("domestic_violence", "person aggressively hitting or threatening another person"),
    ],
}

_lock = threading.Lock()
_state: dict[str, Any] = {
    "loaded": False,
    "error": "",
    "vision_sess": None,
    "text_embeds": None,
    "prompt_meta": [],  # list of (is_benign, category, subcategory)
}


def _download_if_missing(progress_cb: Any = None) -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    items = list(FILES.items())
    for idx, (name, (rel, url)) in enumerate(items):
        dest = MODELS_DIR / rel
        if dest.is_file() and dest.stat().st_size > 1024:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".tmp")
        if progress_cb:
            progress_cb(f"Downloading ONNX {name} model ({idx + 1}/{len(items)})...")
        with httpx.Client(timeout=180.0, follow_redirects=True) as client:
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                total = int(resp.headers.get("Content-Length", "0") or 0)
                done = 0
                last_pct = -1
                with open(tmp, "wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        f.write(chunk)
                        done += len(chunk)
                        if progress_cb and total > 0:
                            pct = int((done / total) * 100)
                            if pct >= last_pct + 5:
                                last_pct = pct
                                progress_cb(f"Downloading ONNX {name} model ({pct}%)...")
        tmp.replace(dest)


def ensure_onnx_loaded(progress_cb: Any = None) -> tuple[bool, str]:
    if _state["loaded"]:
        return True, ""
    with _lock:
        if _state["loaded"]:
            return True, ""
        try:
            import onnxruntime as ort
            from tokenizers import Tokenizer
        except Exception as exc:
            msg = f"ONNX dependencies unavailable: {exc}"
            _state["error"] = msg
            return False, msg

        try:
            _download_if_missing(progress_cb=progress_cb)
            vision_path = str(MODELS_DIR / FILES["vision"][0])
            text_path = str(MODELS_DIR / FILES["text"][0])
            tok_path = str(MODELS_DIR / FILES["tokenizer"][0])

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
            vision_sess = ort.InferenceSession(vision_path, sess_options=opts, providers=["CPUExecutionProvider"])
            text_sess = ort.InferenceSession(text_path, sess_options=opts, providers=["CPUExecutionProvider"])
            tokenizer = Tokenizer.from_file(tok_path)
            tokenizer.enable_padding(length=77, pad_id=49407)
            tokenizer.enable_truncation(max_length=77)

            prompts: list[str] = []
            meta: list[tuple[bool, str, str]] = []
            for p in BENIGN_PROMPTS:
                prompts.append(p)
                meta.append((True, "none", ""))
            for cat, entries in CATEGORY_PROMPTS.items():
                for subcat, p in entries:
                    prompts.append(p)
                    meta.append((False, cat, subcat))

            encoded = tokenizer.encode_batch(prompts)
            input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
            attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)

            text_inputs = {"input_ids": input_ids}
            input_names = {i.name for i in text_sess.get_inputs()}
            if "attention_mask" in input_names:
                text_inputs["attention_mask"] = attention_mask

            text_out = text_sess.run(None, text_inputs)[0]
            norms = np.linalg.norm(text_out, axis=-1, keepdims=True) + 1e-8
            text_embeds = text_out / norms

            _state["vision_sess"] = vision_sess
            _state["text_embeds"] = text_embeds
            _state["prompt_meta"] = meta
            _state["loaded"] = True
            _state["error"] = ""
            return True, ""
        except Exception as exc:
            msg = f"Failed to initialize ONNX CLIP model: {exc}"
            _state["error"] = msg
            return False, msg


def _preprocess_image(image_path: Path) -> np.ndarray:
    from PIL import Image

    img = Image.open(image_path).convert("RGB").resize((224, 224), Image.Resampling.BILINEAR)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    mean = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
    std = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
    arr = (arr - mean) / std
    arr = np.transpose(arr, (2, 0, 1))
    return np.expand_dims(arr, axis=0)


def score_frame(image_path: Path, disabled_filters: set[str] | None = None) -> dict[str, Any]:
    """
    Returns {"category": str, "subcategory": str, "confidence": float, "suspicious": bool}
    using CLIP zero-shot softmax against benign vs. flagged prompts.
    """
    ok, err = ensure_onnx_loaded()
    if not ok:
        raise RuntimeError(err)

    vision_sess = _state["vision_sess"]
    text_embeds = _state["text_embeds"]
    meta = _state["prompt_meta"]

    pixel_values = _preprocess_image(image_path)
    input_name = vision_sess.get_inputs()[0].name
    img_out = vision_sess.run(None, {input_name: pixel_values})[0]
    img_embed = img_out / (np.linalg.norm(img_out, axis=-1, keepdims=True) + 1e-8)

    # Cosine similarity scaled by CLIP logit scale (~100)
    logits = (img_embed @ text_embeds.T)[0] * 35.0
    exp = np.exp(logits - np.max(logits))
    probs = exp / np.sum(exp)

    best_benign = 0.0
    best_cat = "none"
    best_sub = ""
    best_prob = 0.0
    flagged_sum = 0.0

    for idx, (is_benign, cat, sub) in enumerate(meta):
        p = float(probs[idx])
        if is_benign:
            if p > best_benign:
                best_benign = p
        else:
            if disabled_filters and (cat in disabled_filters or (sub and f"{cat}.{sub}" in disabled_filters)):
                continue
            flagged_sum += p
            if p > best_prob:
                best_prob = p
                best_cat = cat
                best_sub = sub

    # Normalized confidence comparing top flagged prompt vs top benign prompt
    rel_conf = best_prob / max(1e-6, best_prob + best_benign)
    return {
        "category": best_cat,
        "subcategory": best_sub,
        "confidence": round(rel_conf, 3),
        "flagged_mass": round(flagged_sum, 3),
    }


def onnx_model_status() -> str:
    if _state["loaded"]:
        return "ready"
    all_present = all((MODELS_DIR / rel).is_file() for rel, _ in FILES.values())
    return "cached" if all_present else "auto_download"
