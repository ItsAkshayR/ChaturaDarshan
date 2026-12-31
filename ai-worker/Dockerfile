FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Optional heavy ML extras (uncomment in GPU/full profile):
# RUN pip install --no-cache-dir faster-whisper pillow

COPY app/ ./app/

RUN mkdir -p /app/models

ENV OLLAMA_URL="" \
    OLLAMA_MODEL="qwen2.5vl:3b" \
    CD_MODELS_DIR="/app/models" \
    FLASH_DELTA_THRESHOLD="45" \
    CONFIDENCE_THRESHOLD="0.65"

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
