# syntax=docker/dockerfile:1.7
# Ultra-lean, non-root image for the standalone 1C/1G Telegram Voice Bot

FROM python:3.12-slim-bookworm AS builder
WORKDIR /opt/bot-venv

COPY requirements.lock /tmp/requirements.lock
RUN python3 -m venv /opt/bot-venv \
    && /opt/bot-venv/bin/pip install --no-cache-dir --require-hashes -r /tmp/requirements.lock \
    && rm -f /tmp/requirements.lock

FROM python:3.12-slim-bookworm AS runtime
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 botgroup \
    && useradd --uid 10001 --gid botgroup --shell /usr/sbin/nologin --create-home botuser

COPY --from=builder /opt/bot-venv /opt/bot-venv
COPY main.py ./
COPY bot ./bot

RUN mkdir -p /var/lib/telegram-voice-bot /tmp/telegram-voice-bot \
    && chown -R botuser:botgroup /app /var/lib/telegram-voice-bot /tmp/telegram-voice-bot

ENV PATH="/opt/bot-venv/bin:$PATH" \
    STATE_DIR=/var/lib/telegram-voice-bot \
    TMP_DIR=/tmp/telegram-voice-bot \
    METRICS_HOST=0.0.0.0 \
    METRICS_PORT=9090 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

USER botuser
EXPOSE 9090

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9090/health', timeout=3)"

CMD ["python3", "main.py"]
