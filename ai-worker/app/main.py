import os
from typing import Any
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

from .analyzer import (
    analyze_video,
    cancel_job,
    get_job_progress,
    get_model_status,
    list_ollama_models,
    onnx_model_status,
    recheck_segment,
)

app = FastAPI(title="ChaturaDarshan Local AI Worker", version="1.0.0")


class AnalyzeRequest(BaseModel):
    job_id: str = ""
    video_path: str
    output_path: str = ""
    title: str = ""
    file_hash: str = ""
    runtime_ms: int = 0
    wordlist: list[str] = Field(default_factory=list)
    ollama_url: str = ""
    ollama_model: str = ""
    sample_interval_sec: int = 0
    ai_engine: str = ""
    grid_size: int = 0
    concurrency: int = 0
    onnx_concurrency: int = 0
    ollama_concurrency: int = 0
    api_concurrency: int = 0
    extract_concurrency: int = 0
    scene_threshold: float = -1.0
    confidence_threshold: float = 0.0
    flash_threshold: float = 0.0
    external_api_url: str = ""
    external_api_key: str = ""
    external_api_model: str = ""
    prefiltered_segments: list[dict[str, Any]] | None = Field(default_factory=list)
    disabled_filters: list[str] | None = Field(default_factory=list)
    filter_tuning: dict[str, dict[str, Any]] | None = Field(default_factory=dict)


class RecheckRequest(BaseModel):
    video_path: str
    start_sec: float
    end_sec: float
    category: str
    subcategory: str = ""
    note: str = ""
    ollama_url: str = ""
    ollama_model: str = ""


@app.get("/health")
def health(
    ollama_url: str = Query(default=""),
    ollama_model: str = Query(default=""),
):
    effective_url = (ollama_url or os.getenv("OLLAMA_URL", "")).strip()
    effective_model = (ollama_model or os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b")).strip()
    return {
        "status": "ok",
        "ollama_configured": bool(effective_url),
        "ollama_model": effective_model,
        "model_status": get_model_status(effective_url, effective_model),
        "available_models": list_ollama_models(effective_url),
        "onnx_status": onnx_model_status(),
    }


@app.get("/progress/{job_id}")
def progress(job_id: str):
    info = get_job_progress(job_id)
    return {"job_id": job_id, "progress_pct": info["progress_pct"], "stage": info["stage"]}


@app.post("/cancel/{job_id}")
def cancel(job_id: str):
    cancel_job(job_id)
    return {"job_id": job_id, "status": "canceling"}


@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    if not os.path.isfile(req.video_path):
        raise HTTPException(status_code=404, detail=f"video not found: {req.video_path}")
    return analyze_video(
        video_path=req.video_path,
        title=req.title or os.path.basename(req.video_path),
        file_hash=req.file_hash,
        runtime_ms=req.runtime_ms,
        wordlist=req.wordlist,
        ollama_url=req.ollama_url,
        ollama_model=req.ollama_model,
        sample_interval_sec=req.sample_interval_sec,
        job_id=req.job_id,
        ai_engine=req.ai_engine,
        grid_size=req.grid_size,
        concurrency=req.concurrency,
        onnx_concurrency=req.onnx_concurrency,
        ollama_concurrency=req.ollama_concurrency,
        api_concurrency=req.api_concurrency,
        extract_concurrency=req.extract_concurrency,
        scene_threshold=req.scene_threshold,
        confidence_threshold=req.confidence_threshold,
        flash_threshold=req.flash_threshold,
        external_api_url=req.external_api_url,
        external_api_key=req.external_api_key,
        external_api_model=req.external_api_model,
        prefiltered_segments=req.prefiltered_segments or [],
        disabled_filters=req.disabled_filters or [],
        filter_tuning=req.filter_tuning or {},
    )


@app.post("/recheck")
def recheck(req: RecheckRequest):
    if not os.path.isfile(req.video_path):
        raise HTTPException(status_code=404, detail=f"video not found: {req.video_path}")
    return recheck_segment(
        video_path=req.video_path,
        start_sec=req.start_sec,
        end_sec=req.end_sec,
        category=req.category,
        subcategory=req.subcategory,
        note=req.note,
        ollama_url=req.ollama_url,
        ollama_model=req.ollama_model,
    )
