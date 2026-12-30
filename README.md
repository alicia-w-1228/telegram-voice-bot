<div align="center">

<img src="docs/assets/hero-banner.jpg" alt="Telegram Voice Bot — Low-Resource AI Voice Assistant" width="100%" />

# Telegram & Web AI Voice Bot

**Production-hardened, resource-adaptive AI voice assistant for Telegram and Browser — runs smoothly on a 1 vCPU / 1 GB RAM VPS and auto-scales up to a 16-bot high-concurrency fleet.**

[English](README.md) · [繁體中文完整說明](README.zh-TW.md) · [Telegram Bot Docs](telegram-voice-bot/README.md) · [Security Checklist](docs/SECURITY_CHECKLIST.md) · [Security Design](docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md)

[![CI](https://github.com/alicia-w-1228/telegram-voice-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/alicia-w-1228/telegram-voice-bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alicia-w-1228/telegram-voice-bot?style=flat&color=10b981)](https://github.com/alicia-w-1228/telegram-voice-bot/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](telegram-voice-bot/README.md)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](package.json)
[![Docker Ready](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

</div>

---

## Why This Project?

Most open-source Telegram voice bots are fragile single-file scripts that crash under 1 GB RAM, buffer entire audio files in memory, expose API keys in stack traces, or break under concurrent users.

**Telegram & Web AI Voice Bot** is engineered from the ground up with **systems-level reliability, defense-in-depth security, and zero-OOM discipline**:

| Capability | Typical Hobby Voice Bot | This Project |
|---|---|---|
| **1 vCPU / 1 GB RAM VPS** | OOM crashes under ffmpeg/audio bursts | Auto-detects Linux `cgroup` v1/v2 & `/proc/meminfo` → locks `-threads 1`, bounded queues & disk-backed audio |
| **Scaling Up** | Manual rewrite for multiple bots | Auto-scales from **1C/1G single-bot** up to **16-bot fleet** with Weighted Fair Queuing (WFQ) & Redis Lua semaphores |
| **Voice Latency** | Waits for full LLM reply → slow TTS | **SSE LLM streaming** → incremental $O(n)$ sentence splitting → **parallel TTS** → lossless `-c copy` FFmpeg concat |
| **Real-Time Live Call** | Push-to-talk only | Native **Gemini Live API (`gemini-live-1`, free-tier friendly)** over full-duplex WebSocket — 16 kHz AudioWorklet PCM ↑ / 24 kHz PCM ↓ with instant **Barge-in** & live bilingual transcripts |
| **Browser Console** | None (Telegram only) | Built-in **Web Voice Console** & **Live Voice Call** tab with zero-copy binary audio streaming, live mic diagnostics & Prometheus dashboard |
| **AI & API Security** | Raw prompt pass-through | Shared Python/TS **Prompt Injection Guard** (NFKC + delimiters + secret redaction) + **AES-256-GCM BotGuard** PoW + single-use WS tickets |
| **Observability** | `print()` debugging | Native **Prometheus `/metrics`**, **W3C TraceContext**, structured JSON logs with secret redaction, `/health` & `/ready` |
| **Supply Chain** | Unpinned deps | SHA-pinned Actions, `pip --require-hashes`, `npm ci --ignore-scripts`, gitleaks, malicious-package scanner & **CycloneDX SBOM** |

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    TG["Telegram App\n(Voice & Text)"]
    WEB["Web Voice Console\n(React 19 + Zero-Copy Audio)"]
    LIVE["Live Voice Call Tab\n(AudioWorklet 16kHz ↑ / 24kHz ↓)"]
  end

  subgraph Edge["Edge & Guard Layer"]
    BG["BotGuard\n(AES-256-GCM + PoW)"]
    PG["Prompt Guard\n(Shared NFKC + Rules SSOT)"]
    WS["Zero-Dep RFC 6455 Proxy\n(Single-Use Ticket + Origin Check)"]
  end

  subgraph Core["Adaptive Voice Pipeline"]
    WFQ["Bounded Priority / WFQ\nWorkerPool"]
    STT["Whisper / Gemini STT\n(Disk-Streamed)"]
    LLM["OpenAI-Compatible /\nGemini LLM (SSE Stream)"]
    TTS["Parallel TTS\n(Edge / OpenAI / Piper / Gemini)"]
    FF["Single-Thread FFmpeg\n(-c copy / MP3 fallback)"]
  end

  subgraph Realtime["Real-Time Voice"]
    GL["Gemini Live API\n(gemini-live-1 Bidi WS)"]
  end

  subgraph Infra["State & Observability"]
    RD["Redis (Optional)\nLua Quota & Semaphores\n(Fail-Open)"]
    OBS["Prometheus /metrics\nW3C Traces & JSON Logs"]
  end

  TG --> PG
  WEB --> BG --> PG
  LIVE --> BG --> WS --> GL
  PG --> WFQ --> STT --> LLM --> TTS --> FF
  WFQ -.-> RD
  Core -.-> OBS
  WS -.-> OBS
```

---

## 60-Second Quick Start

### Option 1: Download Pre-Built Release (Easiest — Windows & Linux)

Download the verified release archive for your OS from [**GitHub Releases**](https://github.com/alicia-w-1228/telegram-voice-bot/releases/latest) (each package includes pre-built `dist/`, `INSTALL.md`, `docs/USER_GUIDE_VISUAL.md`, `SHA256SUMS.txt`, and CycloneDX SBOMs):

- **Windows 11 / 10**: Download `telegram-voice-bot-v2.2.0-windows.zip` + `SHA256SUMS.txt` → verify `Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256` → extract → double-click **`Start-Windows.bat`** (or run `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1`). Full guide: [`docs/release/INSTALL-WINDOWS.en.md`](docs/release/INSTALL-WINDOWS.en.md).
- **Linux / macOS**: Download `telegram-voice-bot-v2.2.0-linux.tar.gz` + `SHA256SUMS.txt` → verify `sha256sum -c SHA256SUMS.txt --ignore-missing` → extract → run `chmod +x ./start-linux.sh && ./start-linux.sh`. Full guide: [`docs/release/INSTALL-LINUX.en.md`](docs/release/INSTALL-LINUX.en.md).

### Option 2: Docker Compose (Zero Local Runtime Setup)

Run the **Web Voice Console + Redis** in one command:

```bash
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
cp .env.example .env
# Edit .env: set ALLOWED_USER_IDS, WEB_API_TOKEN (e.g. openssl rand -hex 32),
# and ANY ONE LLM backend: OpenAI-compatible (LLM_API_BASE + LLM_API_KEY),
# zero-key local Ollama (LLM_API_BASE=http://127.0.0.1:11434/v1), or GEMINI_API_KEY
docker compose up -d
```

Open **`http://localhost:3000`** in your browser.

Want the **Telegram Bot** running alongside it?

```bash
cp telegram-voice-bot/.env.example telegram-voice-bot/.env
# Add TELEGRAM_BOT_TOKEN, ALLOWED_USER_IDS, ZEN_API_KEY, WHISPER_API_KEY
docker compose --profile telegram up -d
```

### Option 3: One-Click Local Run from Source (Web Console + Python Voice Engine)

**Prerequisites**: Node.js 22+, Python 3.11+, and `ffmpeg`.

- **Linux / macOS**:
  ```bash
  chmod +x ./start-linux.sh && ./start-linux.sh
  ```
- **Windows 11 (PowerShell)**:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
  ```

Run `npm run doctor` anytime to verify your local environment, Python venv, FFmpeg, and API keys.

### Feature × API Key Matrix (No Google Lock-In!)

> **You do NOT need a Google / AI Studio API key unless you use the Gemini Live Voice tab or Web Gemini STT.**  
> **Zero hardcoded keys**: This repository ships with **no built-in or author API keys**. All model calls run strictly on the backend (never exposed to browser JS) using **your own** provider, key, or local Ollama instance (`chmod 600 .env` locally, or platform **Secrets** on cloud hosts).

| Feature / Mode | Google `GEMINI_API_KEY` Required? | Supported LLM / Audio Providers |
|---|---|---|
| **Web Bot Text Chat + Free Edge-TTS / Local Piper Voice Reply** | **No** | **Native Anthropic Claude** (`LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `claude-haiku-5-5` / `claude-sonnet-5-6`, zero extra SDKs), any **OpenAI-compatible API** (OpenAI, Groq, OpenRouter, DeepSeek via `LLM_API_BASE` + `LLM_API_KEY` + `LLM_MODEL`), **zero-key local Ollama / vLLM** (`LLM_API_BASE=http://127.0.0.1:11434/v1`), OR Google Gemini |
| **Telegram Bot (Voice Notes + Text)** | **No** | Configured independently in `telegram-voice-bot/.env`: **Native Anthropic Claude Messages API** (`ZEN_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`, full SSE streaming) OR any OpenAI-compatible SSE endpoint (`ZEN_API_BASE`, including local Ollama) + Whisper / Edge-TTS / Piper |
| **Live Voice Call Tab (`即時通話 Live`, Bidi WebSocket)** | **Yes (Optional Feature)** | Uses Google's proprietary **Gemini Live API** (`gemini-live-1`). Omitting `GEMINI_API_KEY` only disables this tab — it does **not** block startup or Web Bot chat when Claude / OpenAI-compatible / Ollama is set |
| **Web Mic Audio Upload STT (`/api/bot/voice*`)** | **Yes (Optional Feature)** | Currently uses Gemini audio transcription; omit it if you only use Web text chat + Edge-TTS or the Telegram Bot (which uses Whisper) |

#### Environment Variable Quick Reference

| Variable | Purpose | Where to get / set it |
|---|---|---|
| **`LLM_PROVIDER`** / **`ANTHROPIC_API_KEY`** / **`ANTHROPIC_MODEL`** | **Native Claude Messages API** (`claude-haiku-5-5`, `claude-sonnet-5-6`, etc.) | Set `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_MODEL` (optional: `ANTHROPIC_PROMPT_CACHE=true`, `ANTHROPIC_WORKSPACE_ID`, `LLM_TIMEOUT_MS=20000`). Zero extra npm packages; SSRF-guarded (`https://api.anthropic.com/v1` default). |
| **`LLM_PROVIDER`** / **`LLM_API_BASE`** / **`LLM_API_KEY`** / **`LLM_MODEL`** | **Pluggable OpenAI-Compatible Web LLM** (OpenAI, Groq, OpenRouter, DeepSeek, or zero-key local Ollama / vLLM) | Set `LLM_PROVIDER=openai`, `LLM_API_BASE=https://api.openai.com/v1` (or `http://127.0.0.1:11434/v1` for zero-key Ollama), `LLM_MODEL`, and `LLM_API_KEY` (optional for loopback). SSRF-guarded (`https://` remote or loopback-only `http://`). |
| **`GEMINI_API_KEY`** *(optional if using Claude/OpenAI/Ollama)* | Required **only** for **Gemini Live Voice** (`gemini-live-1`), Web Gemini STT/TTS, or choosing Gemini as Web LLM | Create a Gemini API **auth key** in [Google AI Studio](https://aistudio.google.com/apikey) or **Google Cloud Console** → set in `.env` (local) or platform **Secrets**. Supports new `AQ.` auth key formats (per [Google docs](https://ai.google.dev/gemini-api/docs/api-key), Standard keys are rejected starting Sept 2026). |
| **`WEB_API_TOKEN`** | Protects non-loopback / reverse-proxied `/api/*` and `/metrics` endpoints | **Self-generated** 32+ char random password (`openssl rand -hex 32`) — **not** a Telegram or LLM key. Returns **HTTP 403** when unset on non-loopback/cloud hosts, and **HTTP 401** when set but missing/mismatched in `Authorization: Bearer` (kept only in tab `sessionStorage`). |
| **`ALLOWED_USER_IDS`** | Fail-closed user allowlist (comma-separated positive integers) | Your numeric Telegram User ID (look up via `@userinfobot` on Telegram or Bot API `getUpdates` → `message.from.id`), or any custom positive integer for **Web-only** use (`123456` is rejected). **Sensitive PII**: never commit your real Telegram User ID, paste it into issues, or expose it in screenshots. |
| **`CSP_FRAME_ANCESTORS`** *(optional)* | Allows embedding inside trusted iframe previews | Defaults to `'none'` + `X-Frame-Options: DENY`. Set e.g. `'self' https://aistudio.google.com` only if hosting behind an iframe preview. |

- **Default Gemini models** (only used when Gemini is active; overridable via `.env`): primary chat / STT `gemini-3.1-flash-lite` (`GEMINI_MODEL`), automatic fallback `gemini-4-hydrogen` (`GEMINI_FALLBACK_MODEL`), Gemini TTS `gemini-3.8-flash-lite-tts`, and real-time bidirectional voice `gemini-live-1` (`GEMINI_LIVE_MODEL`).


### Option 4: Lightweight Telegram Bot Only (1C/1G VPS)

```bash
cd telegram-voice-bot
python3 -m venv .venv && source .venv/bin/activate
pip install --require-hashes -r requirements.lock
cp .env.example .env && chmod 600 .env
./start.sh --check   # Preflight validation
./start.sh           # Launch bot
```

Systemd unit templates for 1C/1G and standard hosts are included in [`telegram-voice-bot/deploy/`](telegram-voice-bot/deploy/).

---

## Key Features

### Multi-Mode Voice & Multi-Turn Chat
- **Telegram Bot**: Handles voice notes (`.ogg`/Opus, disk-streamed, capped at 5 MB on Tier-1 1C/1G and 10 MB on Tier-2) and text with SSE streaming edits, automatic UTF-16 message chunking (4,096 code-unit safe), **persistent multi-turn memory** (`CONVERSATION_STORAGE=auto|redis|sqlite|memory` with Redis TTL or WAL `0600` SQLite + fail-open L1 fallback), `/reset`, and `/verify`.
- **Web Voice Console & Dynamic Admin (`Web Bot`)**: Browser microphone capture with live dB level metering, zero-copy binary upload (`/api/bot/voice-stream`), multi-bot switching, live voice stream diagnostics, **sub-second zero-downtime hot-reload** to the running Telegram Bot (`POST /api/bot/config` via Redis Pub/Sub + `500 ms` atomic `0600` JSON sync), and **live 5s Telegram Bot heartbeat + 50-entry redacted error log viewer** (`GET /api/bot/runtime-status`).
- **Real-Time Live Call (`即時通話 Live`, optional — requires `GEMINI_API_KEY`)**: Full-duplex WebSocket streaming to **Gemini Live API** (`gemini-live-1`, configurable via `GEMINI_LIVE_MODEL`), using browser `AudioWorklet` 16 kHz PCM capture, gapless 24 kHz PCM playback, instant **Barge-in** interruption, voice preset selection, and live bilingual transcripts — no Python/FFmpeg required for Live Call mode.

### Adaptive Resource Profiles (`cgroup` v1/v2 Aware)
Automatically detects host RAM and container cgroup limits to choose the safest concurrency profile (override via `DEPLOYMENT_PROFILE`):

| Profile Tier | Effective RAM | Max Bots | Workers | Queue Depth | Max Voice Size | FFmpeg Concurrency | Redis Semaphores |
|---|---:|---:|---:|---:|---:|---:|---|
| **Tier-1 (1C/1G)** | `<= 1 GB` | 1 | 1 | 10 | 5 MB | 1 | Disabled (local) |
| **Tier-2S** | `1 – 2 GB` | 3 | 4 | 32 | 10 MB | up to 2 | Enabled |
| **Tier-2M** | `2 – 4 GB` | 8 | 6 | 64 | 10 MB | up to 3 | Enabled |
| **Tier-2L** | `> 4 GB` | 16 | 8 – 16 | 128 | 10 MB | up to 4 | Enabled |

### Pluggable AI Providers (Cloud or Local)
- **LLM**: **Pluggable on both Web and Telegram** — use any OpenAI-compatible API (OpenAI, Groq, OpenRouter, DeepSeek) or **zero-key local Ollama / vLLM** (`LLM_API_BASE` on Web, `ZEN_API_BASE` on Telegram), OR Google Gemini (`GEMINI_API_KEY`, additionally unlocking Gemini Live `gemini-live-1`).
- **STT**: OpenAI Whisper API or self-hosted Whisper (`WHISPER_URL`) on Telegram (model & language hot-reloadable via Admin UI); Gemini audio transcription on Web (optional, requires `GEMINI_API_KEY`).
- **TTS**: Microsoft **Edge-TTS** (free, zero key), **OpenAI TTS** (SSRF-guarded `TTS_API_BASE`), local **Piper** (`.onnx` traversal-guarded WAV → MP3 via `-threads 1` FFmpeg), and **Gemini TTS** — with `TTS_FALLBACK_PROVIDER=edge|none`, `GET /api/bot/tts/probe` zero-secret readiness badges, and graceful text-only degradation.

### Defense-in-Depth Security
- **Prompt Injection Guard (Cross-Language SSOT)**: Single rule source ([`injection_rules.json`](telegram-voice-bot/bot/injection_rules.json)) compiled into both Python and TypeScript, featuring Unicode NFKC normalization, invisible/bidi character stripping, `<user_message>` delimiters, bounded lower-priority `<operator_persona>` block, strict parameter-tampering guards (`server/voiceInputGuard.ts`), and output/stream/log secret redaction (`AIza...`, `ghp_...`, `sk-...`, Telegram bot tokens, `redis://` credentials, PEM private keys, and system-prompt sentinel blocking).
- **Backend-Enforced Fail-Closed Security Gate (`server/securityGate.ts`) & OWASP Hardening (`server/owaspHeaders.ts`)**: Refuses startup (`exit 1`) on POSIX `.env != 0600`, Git-tracked `.env`, remote/proxied hosts without a 32+ char high-entropy `WEB_API_TOKEN`, or guessable `ALLOWED_USER_IDS=123456`; enforces strict CSP/HSTS headers, bounded LLM output tokens, and zero-secret config allowlists (`server/runtimeConfigValidation.ts`).
- **BotGuard, Multi-Layer Rate Limiting & Live WebSocket Auth**: Standard `express-rate-limit` across all non-liveness routes plus dedicated `/api/bot/challenge*` throttling (`12 req/min`) and per-token usage rate limits (`60 req/min`, `20 mutating/min`), AES-256-GCM IP/UA-bound 5-minute non-privileged tokens (no challenge token bypasses behavioral scoring), SHA-256 Proof-of-Work challenges, hidden form-field honeypot traps, and **30-second single-use IP-bound tickets** (`POST /api/bot/live-ticket` + `Sec-WebSocket-Protocol` + same-origin check) keeping `GEMINI_API_KEY` strictly server-side. *(Note: BotGuard is lightweight anti-scraper friction, **not** authentication — public internet deployments must enforce `WEB_API_TOKEN` and add an edge service such as **Cloudflare Turnstile / WAF**.)*
- **Default UI Privacy Masking & Zero-Secret Logging**: Masks `ALLOWED_USER_IDS`, chat `ID` input, chat `uid=***` badges, and Redis endpoints (`local-redis` / `remote-redis (masked)`) by default; structured JSON logger & Telegram Bot error ring buffer redact credentials before persistence.
- **Operator Baseline & Compliance**: Review the [Pre-Deployment Security & Operations Checklist](docs/SECURITY_CHECKLIST.md), [OWASP Web & LLM Security Compliance Matrix](docs/OWASP_SECURITY_COMPLIANCE.en.md), and [Project TODO & Roadmap](docs/TODO.en.md).

### Built-In Observability & Compliance
- **Endpoints**: `/health` (liveness), `/ready` (cached single-flight readiness), `/metrics` (Prometheus v0.0.4 exposition format including `conversation_persistence_errors_total` and `tts_fallback_total`), `/api/bot/runtime-status` (live Telegram Bot heartbeat & redacted errors), plus live UI telemetry charts.
- **Tracing**: W3C `traceparent` propagation across HTTP → Queue → Worker → STT/LLM/TTS/FFmpeg.
- **Supply Chain**: Automated CycloneDX 1.5 SBOM export (`/api/observability/sbom` & release artifacts) and ISO/IEC 27036 governance panel.

---

## Testing & Verification

```bash
# TypeScript / Web checks
npm run lint          # TypeScript type-check
npm run test:guard    # PromptGuard + BotGuard + ClientIP + ActorIdentity checks
npm run test:unit     # Unit tests (Node built-in test runner)
npm run build         # Production Vite bundle

# Supply-chain check (zero-dependency)
node scripts/check-malicious-packages.mjs

# Python Bot & Bridge checks
cd telegram-voice-bot
ruff check . && ruff format --check .
mypy bot/ main.py --ignore-missing-imports
pytest -v --cov=.
```

See [`LOAD_TEST_REPORT.en.md`](LOAD_TEST_REPORT.en.md) ([繁體中文](LOAD_TEST_REPORT.md)) for benchmark methodology and latency/throughput results.

---

## Documentation

- [Visual Step-by-Step User Guide](docs/USER_GUIDE_VISUAL.en.md) ([繁體中文](docs/USER_GUIDE_VISUAL.md))
- [Release Install Guides — Linux](docs/release/INSTALL-LINUX.en.md) · [Windows 11](docs/release/INSTALL-WINDOWS.en.md) · [Release Verification & Assurance](docs/release/RELEASE_PROCESS.en.md)
- [Pre-Deployment Security & Operations Checklist](docs/SECURITY_CHECKLIST.md) ([繁體中文](docs/SECURITY_CHECKLIST.zh-TW.md))
- [繁體中文完整使用手冊（新手友好）](README.zh-TW.md)
- [Telegram Bot Technical Guide](telegram-voice-bot/README.md) ([繁體中文](telegram-voice-bot/README.zh-TW.md))
- [Developer Guide](docs/DEVELOPER_GUIDE.en.md) ([繁體中文](docs/開發者說明.md))
- [Local Run & Dev Setup Guide](README_LOCAL_RUN.en.md) ([繁體中文](README_LOCAL_RUN.md))
- [Security Design & Trade-offs](docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md) ([繁體中文](docs/安全設計與取捨.md))
- [OpenSpec Registry & ADRs](openspec/README.md) ([繁體中文](openspec/README.zh-TW.md)) · [v2.3.1 Pluggable LLM & Security](openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/design.en.md) · [Proposed: Non-LLM Audio Transcription](openspec/changes/non-llm-audio-transcription/proposal.en.md)
- [Secure Development Guidelines](docs/SECURITY_DEVELOPMENT_GUIDELINES.en.md) ([繁體中文](docs/開發安全規範.md))
- [Test Coverage Matrix](docs/TEST_COVERAGE_MATRIX.en.md) ([繁體中文](docs/測試覆蓋矩陣.md))
- [Version Update Log (`VERSION_UPDATE`)](VERSION_UPDATE.en.md) ([繁體中文](VERSION_UPDATE.md)) · [Changelog](CHANGELOG.md) · [Contributing](.github/CONTRIBUTING.md) · [Security Policy](.github/SECURITY.md)

---

## Contributing & Support

Contributions, issues, and feature requests are warmly welcome! Check the [Contributing Guide](.github/CONTRIBUTING.md) or open an issue using our [Bug Report](https://github.com/alicia-w-1228/telegram-voice-bot/issues/new?template=bug_report.yml) / [Feature Request](https://github.com/alicia-w-1228/telegram-voice-bot/issues/new?template=feature_request.yml) templates.

If this project helps you build or deploy a voice AI assistant, please consider giving it a **Star** — it helps others discover the project!

## License

Released under the [MIT License](LICENSE).
