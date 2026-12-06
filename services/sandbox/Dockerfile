# AI Frontline Worker – code sandbox: Python for workflow code steps, workers' analysis and report files.
# Runs on the platform (on-prem), on an internal network with no internet, as a non-root user.
ARG PYTHON_IMAGE=python:3.12-slim
FROM ${PYTHON_IMAGE}
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MPLBACKEND=Agg TZ=Asia/Kolkata
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-noto-core tzdata && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && python -c "import matplotlib.pyplot"
COPY server.py reports.py ./
# The server keeps only the rights to hand each job to user "nobody" (see docker-compose.yml cap_add);
# the code itself runs as nobody, so it cannot read the server's token or stop it.
RUN mkdir -p /work
ENV MPLCONFIGDIR=/tmp/mpl
VOLUME /work
EXPOSE 8100
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8100/healthz')"
CMD ["python", "-u", "server.py"]
