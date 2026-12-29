import os
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

from .analyzer import analyze_video, get_model_status, list_ollama_models

app = FastAPI(title="ChaturaDarshan Local AI Worker", version="1.0.0")


class AnalyzeRequest(BaseModel):
    video_path: str
    output_path: str = ""
    title: str = ""
    file_hash: str = ""
    runtime_ms: int = 0
    wordlist: list[str] = Field(default_factory=list)
    ollama_url: str = ""
    ollama_model: str = ""
    sample_interval_sec: int = 0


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
    }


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
    )
