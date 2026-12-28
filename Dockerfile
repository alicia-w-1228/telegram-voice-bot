# syntax=docker/dockerfile:1.7
# Multi-stage production image for Web Voice Console + Python Voice Engine

# Stage 1: Build Vite frontend bundle
FROM node:22-bookworm-slim AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
COPY LOAD_TEST_REPORT.md ./
RUN npm run build

# Stage 2: Build Python virtualenv with hash-verified dependencies
FROM python:3.12-slim-bookworm AS py-builder
WORKDIR /opt/bot-venv

COPY telegram-voice-bot/requirements.lock /tmp/requirements.lock
RUN python3 -m venv /opt/bot-venv \
    && /opt/bot-venv/bin/pip install --no-cache-dir --require-hashes -r /tmp/requirements.lock \
    && rm -f /tmp/requirements.lock

# Stage 3: Minimal hardened runtime (Node 22 + Python 3.12 + FFmpeg, non-root)
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        ffmpeg \
        python3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 appgroup \
    && useradd --uid 10001 --gid appgroup --shell /usr/sbin/nologin --create-home appuser

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm cache clean --force

COPY --from=py-builder /opt/bot-venv /opt/bot-venv
COPY --from=web-builder /app/dist ./dist

# Server, security guards, Python bridge, and compliance docs
COPY server.ts actorIdentity.ts botGuard.ts clientIp.ts observability.ts promptGuard.ts promptGuardRules.generated.ts supplyChainGuard.ts ./
COPY guard ./guard
COPY server ./server
COPY bot_bridge.py ./
COPY bridge_lib ./bridge_lib
COPY telegram-voice-bot/bot ./telegram-voice-bot/bot
COPY telegram-voice-bot/main.py ./telegram-voice-bot/main.py
COPY telegram-voice-bot/requirements.txt telegram-voice-bot/requirements.lock ./telegram-voice-bot/
COPY docs/iso27036_supply_chain_governance.md docs/iso27036_supply_chain_governance.md.metadata.json ./docs/

RUN mkdir -p /var/lib/web-voice-bot /tmp/web-voice-bot \
    && chown -R appuser:appgroup /app /var/lib/web-voice-bot /tmp/web-voice-bot

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PYTHON_BIN=/opt/bot-venv/bin/python \
    XDG_STATE_HOME=/var/lib/web-voice-bot \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

USER appuser
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "server.ts"]
