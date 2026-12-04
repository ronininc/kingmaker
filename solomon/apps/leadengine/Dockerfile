FROM python:3.11-slim

# System deps: ffmpeg (yt-dlp media vetting), git (to install OSINT CLIs), build tools for wheels.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg git curl ca-certificates build-essential \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Python deps first (layer cache).
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Heavier OSINT tools that aren't clean pip libraries. Best-effort: the pipeline is tool-gated, so a
# tool that fails to install just degrades that enrichment stage to an honest coverage note.
RUN pip install --no-cache-dir maigret sherlock-project theHarvester || true

# Photon (URL/email recon) as a CLI shim.
RUN git clone --depth 1 https://github.com/s0md3v/Photon.git /opt/photon || true; \
    printf '#!/bin/sh\nexec python3 /opt/photon/photon.py "$@"\n' > /usr/local/bin/photon; \
    chmod +x /usr/local/bin/photon || true

# App
COPY backend /app/backend
COPY frontend /app/frontend

WORKDIR /app/backend
ENV PYTHONUNBUFFERED=1 PYTHONPATH=/app/backend
EXPOSE 8830

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8830"]
