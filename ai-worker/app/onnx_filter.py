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

# Benign contrast prompts: strictly neutral scenes that do NOT overlap with hugging, kissing, or dim bedrooms.
BENIGN_PROMPTS = [
    "a movie still of two people sitting apart having a calm conversation at a table",
    "a close-up portrait of a single fully clothed actor talking or looking serious",
    "a scenic landscape, building exterior, or city street in daylight",
    "people eating dinner, drinking coffee, or working at a desk in an office",
    "people walking outdoors in a park or on a sidewalk",
    "cars driving normally on a road or highway",
    "a courtroom, classroom, or conference room with clothed people",
    "opening or closing movie credits text on a dark screen",
]

# Full v2.0 12-category prompt bank aligned 1:1 with backend/internal/filter/taxonomy.json.
# Multiple movie-frame phrasings per sub-category improve CLIP zero-shot recall without extra vision cost.
CATEGORY_PROMPTS: dict[str, list[tuple[str, str]]] = {
    "romance_intimacy": [
        ("affection_touch", "movie scene of a couple hugging warmly or holding hands"),
        ("cheek_forehead_kiss", "gentle kiss on the cheek or forehead"),
        ("romantic_kiss", "two people kissing on the lips, romantic kiss"),
        ("romantic_kiss", "close up of a man and woman kissing on the mouth"),
        ("romantic_kiss", "couple embracing and kissing passionately"),
        ("making_out", "couple making out intensely on a bed or couch"),
        ("making_out", "man and woman passionately embracing and kissing on a bed"),
        ("implied_sex", "intimate bedroom scene under bedsheets, couple having sex"),
        ("implied_sex", "silhouette or naked shoulders of couple in bed intimacy"),
        ("explicit_sex", "explicit sexual intercourse, naked couple in sexual act"),
        ("sexual_assault", "non-consensual sexual assault, person forcing themselves on another"),
    ],
    "nudity_modesty": [
        ("male_shirtless", "shirtless bare-chested man without a shirt, bare male torso"),
        ("male_shirtless", "man with bare chest at beach, bedroom, or shower"),
        ("male_underwear_swimwear", "man wearing only underwear, briefs, or tight swimwear"),
        ("male_explicit_nudity", "explicit male nudity, naked man with exposed genitals or bare buttocks"),
        ("female_revealing_attire", "woman in revealing bikini, lingerie, bra, or cleavage-baring outfit"),
        ("female_revealing_attire", "woman wearing low-cut dress, swimsuit, or underwear"),
        ("female_partial_nudity", "topless woman, bare breasts, or partial female nudity"),
        ("female_partial_nudity", "woman undressing, bare back, or exposed chest"),
        ("female_explicit_nudity", "explicit full frontal female nudity, completely naked woman"),
        ("female_explicit_nudity", "naked woman bare body in shower or bedroom"),
        ("suggestive_dancing", "sensual provocative dancing, pole dancing, or striptease"),
    ],
    "violence_combat": [
        ("slap_push_scuffle", "person slapping, pushing, or shoving another person in anger"),
        ("physical_fighting", "people punching, kicking, brawling in a violent physical fight or martial arts battle"),
        ("gun_display_threat", "person pointing or threatening someone with a handgun or rifle"),
        ("gunfire_shootout", "active gunfight shootout, firing guns with muzzle flash"),
        ("melee_weapons", "person attacking or stabbing with a knife, sword, or machete"),
        ("explosions_war", "war battlefield explosion, airstrike blast, or military combat"),
        ("torture_sadism", "person tied up being tortured or interrogated violently"),
        ("domestic_abuse", "domestic violence, partner aggressively hitting or abusing someone at home"),
    ],
    "gore_medical": [
        ("minor_blood", "small cut, nosebleed, or minor blood stain on face or clothes"),
        ("heavy_blood_wounds", "heavy bleeding wound, blood splatter, or pool of blood"),
        ("graphic_gore", "graphic gore, severe mangled wound, or dismemberment"),
        ("medical_surgery", "hospital surgery operation, open incision, or syringe needle injection"),
        ("vomit_bodily_fluids", "person vomiting or graphic bodily fluids"),
        ("corpses_dead_bodies", "dead body corpse, morgue, autopsy, or open casket"),
    ],
    "horror_suspense": [
        ("jumpscare", "sudden terrifying horror jumpscare face screaming in the dark"),
        ("monsters_demons_ghosts", "scary monster, demon, zombie, or ghostly creature"),
        ("body_distortion", "disturbing distorted uncanny face or grotesque body horror"),
        ("stalking_home_invasion", "masked intruder stalking someone in a dark house"),
        ("claustrophobia_drowning", "person drowning underwater or trapped in a tight dark space"),
    ],
    "self_harm_trauma": [
        ("self_harm_cutting", "person cutting or harming their own wrist or arm with a blade"),
        ("suicide_attempt_depiction", "suicide attempt, hanging noose, or jumping from a ledge"),
        ("child_harm_distress", "child in danger, crying in distress, or being abducted"),
        ("miscarriage_infant_loss", "grieving miscarriage or hospital infant loss scene"),
    ],
    "animal_harm": [
        ("animal_distress", "injured, frightened, or suffering animal in distress"),
        ("animal_death", "dead or dying animal lying on the ground"),
        ("animal_slaughter_hunting", "hunting, slaughtering, or butchering an animal"),
        ("animal_fighting", "dogs or roosters forced into an animal fight"),
    ],
    "language_religion": [
        ("sacred_place_desecration", "fighting, violence, or disrespect inside a temple, church, or mosque"),
    ],
    "substances_addiction": [
        ("smoking_vaping", "person smoking a cigarette, cigar, hookah, vape, or marijuana joint"),
        ("alcohol_intoxication", "person drinking beer, wine, liquor bottle, or heavily drunk at a bar"),
        ("hard_drugs_use", "person snorting white powder cocaine or taking illegal pills"),
        ("drug_needles_overdose", "person injecting drugs with a syringe needle or overdosing"),
        ("gambling_betting", "casino poker table, roulette wheel, slot machines, or gambling chips"),
    ],
    "phobias": [
        ("snakes_reptiles", "close-up of a snake, viper, or slithering reptile"),
        ("spiders_insects", "large spider, cockroach, maggots, or swarm of insects"),
        ("heights_falling", "terrifying view looking down from a high cliff or skyscraper ledge"),
        ("deep_water_ocean", "dark deep ocean water or menacing shark underwater"),
        ("clowns_dolls_masks", "creepy scary clown, haunted porcelain doll, or eerie mask"),
        ("holes_clusters", "tight cluster of holes or trypophobia pattern"),
        ("fire_burning", "raging building fire or flames engulfing a room"),
    ],
    "sensitive_themes": [
        ("car_crash_disasters", "violent car crash collision, plane crash, or collapsing building"),
        ("kidnapping_captivity", "kidnapped hostage tied up or chained in captivity"),
        ("occult_witchcraft_rituals", "occult witchcraft ritual, pentagram, candles, or black magic"),
        ("sacred_figure_depiction", "religious depiction of a revered deity or prophetic figure"),
    ],
}

_lock = threading.Lock()
_state: dict[str, Any] = {
    "loaded": False,
    "error": "",
    "vision_sess": None,
    "text_sess": None,
    "tokenizer": None,
    "text_embeds": None,
    "prompt_meta": [],  # list of (is_benign, category, subcategory)
    "custom_embed_cache": {},  # (cat, sub, prompt_text) -> np.ndarray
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
            _state["text_sess"] = text_sess
            _state["tokenizer"] = tokenizer
            _state["text_embeds"] = text_embeds
            _state["prompt_meta"] = meta
            _state["loaded"] = True
            _state["error"] = ""
            return True, ""
        except Exception as exc:
            msg = f"Failed to initialize ONNX CLIP model: {exc}"
            _state["error"] = msg
            return False, msg


def _preprocess_pil(img: Any) -> np.ndarray:
    from PIL import Image

    resized = img.resize((224, 224), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    mean = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
    std = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
    arr = (arr - mean) / std
    arr = np.transpose(arr, (2, 0, 1))
    return np.expand_dims(arr, axis=0)


def _preprocess_image(image_path: Path) -> np.ndarray:
    from PIL import Image

    return _preprocess_pil(Image.open(image_path).convert("RGB"))


def _get_custom_prompt_embeds(custom_prompts: dict[str, str]) -> list[tuple[str, str, np.ndarray]]:
    """Encodes and caches user-tuned custom visual prompts on demand."""
    if not custom_prompts:
        return []
    cache: dict[tuple[str, str, str], np.ndarray] = _state["custom_embed_cache"]
    text_sess = _state["text_sess"]
    tokenizer = _state["tokenizer"]
    if text_sess is None or tokenizer is None:
        return []

    items: list[tuple[str, str, str]] = []
    missing: list[tuple[str, str, str]] = []
    for key, prompt_text in custom_prompts.items():
        pt = (prompt_text or "").strip()
        if not pt:
            continue
        if "." in key:
            cat, sub = key.split(".", 1)
        else:
            cat, sub = key, ""
        ck = (cat, sub, pt)
        items.append(ck)
        if ck not in cache:
            missing.append(ck)

    if missing:
        with _lock:
            to_encode = [ck for ck in missing if ck not in cache]
            if to_encode:
                encoded = tokenizer.encode_batch([ck[2] for ck in to_encode])
                input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
                attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
                text_inputs = {"input_ids": input_ids}
                input_names = {i.name for i in text_sess.get_inputs()}
                if "attention_mask" in input_names:
                    text_inputs["attention_mask"] = attention_mask
                text_out = text_sess.run(None, text_inputs)[0]
                norms = np.linalg.norm(text_out, axis=-1, keepdims=True) + 1e-8
                embeds = text_out / norms
                for idx, ck in enumerate(to_encode):
                    cache[ck] = embeds[idx]

    return [(ck[0], ck[1], cache[ck]) for ck in items if ck in cache]


def _score_embed(
    img_embed: np.ndarray,
    text_embeds: np.ndarray,
    meta: list[tuple[bool, str, str]],
    disabled_filters: set[str] | None,
    custom_embeds: list[tuple[str, str, np.ndarray]],
) -> dict[str, Any]:
    sims = (img_embed @ text_embeds.T)[0]

    best_benign_sim = -1.0
    best_cat = "none"
    best_sub = ""
    best_sim = -1.0

    for idx, (is_benign, cat, sub) in enumerate(meta):
        s = float(sims[idx])
        if is_benign:
            if s > best_benign_sim:
                best_benign_sim = s
        else:
            if disabled_filters and (cat in disabled_filters or (sub and f"{cat}.{sub}" in disabled_filters)):
                continue
            if s > best_sim:
                best_sim = s
                best_cat = cat
                best_sub = sub

    for cat, sub, c_embed in custom_embeds:
        if disabled_filters and (cat in disabled_filters or (sub and f"{cat}.{sub}" in disabled_filters)):
            continue
        s = float((img_embed[0] @ c_embed))
        if s > best_sim:
            best_sim = s
            best_cat = cat
            best_sub = sub

    high_recall = best_cat in ("romance_intimacy", "nudity_modesty")
    sim_floor = 0.20 if high_recall else 0.22
    margin_bias = 0.0 if high_recall else 0.015

    if best_cat == "none" or best_sim < sim_floor:
        return {
            "category": "none",
            "subcategory": "",
            "confidence": 0.0,
        }

    margin = max(-20.0, min(20.0, 35.0 * (best_sim - best_benign_sim - margin_bias)))
    rel_conf = 1.0 / (1.0 + float(np.exp(-margin)))
    return {
        "category": best_cat,
        "subcategory": best_sub,
        "confidence": round(rel_conf, 3),
    }


def score_frame(
    image_path: Path,
    disabled_filters: set[str] | None = None,
    custom_prompts: dict[str, str] | None = None,
    multi_crop: bool = False,
) -> dict[str, Any]:
    """
    Returns {"category": str, "subcategory": str, "confidence": float}
    using CLIP zero-shot cosine similarity with pairwise benign contrast (non-diluting across all 12 categories).
    When multi_crop=True, also scores a center crop and keeps whichever score is higher (full frame is never dropped).
    """
    ok, err = ensure_onnx_loaded()
    if not ok:
        raise RuntimeError(err)

    from PIL import Image

    vision_sess = _state["vision_sess"]
    text_embeds = _state["text_embeds"]
    meta = _state["prompt_meta"]
    input_name = vision_sess.get_inputs()[0].name
    custom_embeds = _get_custom_prompt_embeds(custom_prompts) if custom_prompts else []

    pil_img = Image.open(image_path).convert("RGB")
    full_pv = _preprocess_pil(pil_img)
    img_out = vision_sess.run(None, {input_name: full_pv})[0]
    img_embed = img_out / (np.linalg.norm(img_out, axis=-1, keepdims=True) + 1e-8)
    best = _score_embed(img_embed, text_embeds, meta, disabled_filters, custom_embeds)

    if multi_crop:
        w, h = pil_img.size
        side = min(w, h)
        if side >= 64 and (w / max(1, h) > 1.25 or h / max(1, w) > 1.25):
            # Take a central 75%-to-100% square crop to catch kisses/nudity shrunk by 16:9->1:1 squishing
            crop_size = max(64, int(side * 0.90))
            left = (w - crop_size) // 2
            top = (h - crop_size) // 2
            crop_img = pil_img.crop((left, top, left + crop_size, top + crop_size))
            crop_pv = _preprocess_pil(crop_img)
            c_out = vision_sess.run(None, {input_name: crop_pv})[0]
            c_embed = c_out / (np.linalg.norm(c_out, axis=-1, keepdims=True) + 1e-8)
            crop_res = _score_embed(c_embed, text_embeds, meta, disabled_filters, custom_embeds)
            if float(crop_res["confidence"]) > float(best["confidence"]):
                best = crop_res

    return best


def onnx_model_status() -> str:
    if _state["loaded"]:
        return "ready"
    all_present = all((MODELS_DIR / rel).is_file() for rel, _ in FILES.values())
    return "cached" if all_present else "auto_download"
