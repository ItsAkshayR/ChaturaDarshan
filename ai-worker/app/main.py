import os
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .analyzer import analyze_video, get_model_status

app = FastAPI(title="ChaturaDarshan Local AI Worker", version="1.0.0")


class AnalyzeRequest(BaseModel):
    video_path: str
    output_path: str = ""
    title: str = ""
    file_hash: str = ""
    runtime_ms: int = 0
    wordlist: list[str] = Field(default_factory=list)


@app.get("/health")
def health():
    ollama_url = os.getenv("OLLAMA_URL", "").strip()
    ollama_model = os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b").strip()
    return {
        "status": "ok",
        "ollama_configured": bool(ollama_url),
        "ollama_model": ollama_model,
        "model_status": get_model_status(ollama_url, ollama_model),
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
    )
