# AI Frontline Worker – voice service: speech to text (Whisper, optional IndicConformer) and local text to speech (Piper).
# Models download on first use into the "voice-models" volume (or copy them in for air-gapped sites).
ARG PYTHON_IMAGE=python:3.12-slim
FROM ${PYTHON_IMAGE}
ARG WITH_INDIC=0
ARG WITH_CUDA=0
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models/hf \
    LD_LIBRARY_PATH=/usr/local/lib/python3.12/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.12/site-packages/nvidia/cudnn/lib
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
 && if [ "$WITH_CUDA" = "1" ]; then pip install --no-cache-dir nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"; fi \
 && if [ "$WITH_INDIC" = "1" ]; then pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu torch torchaudio transformers "onnxruntime==1.20.1" "onnx==1.20.1"; fi
COPY server.py .
RUN useradd -m -u 10001 afwvoice && mkdir -p /models && chown afwvoice /models
USER afwvoice
VOLUME /models
EXPOSE 8110
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8110/healthz')"
CMD ["python", "-u", "server.py"]
