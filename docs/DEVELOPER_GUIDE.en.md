# Developer Guide (Technical Details)

> 🌐 **Language**: **English** | [繁體中文](./開發者說明.md)

> This document is intended for developers and operators. For the full bilingual overview, see the [English README](../README.md) and the [Traditional Chinese README](../README.zh-TW.md).

- No Telegram or BotFather Token required—a full-stack web voice assistant supporting both **Windows 11** and **Linux / macOS**, featuring the complete Python voice pipeline (`ConversationStore` multi-turn memory, Edge-TTS, pluggable `TTSProvider`, `ffmpeg -threads 1` audio normalization, Redis fail-open quota protection, and dynamic hot-reloaded configuration) as well as a low-latency, full-duplex real-time voice call mode powered by the **Gemini Live API (`gemini-live-1`)** (`/api/bot/live-ticket` + `/api/bot/live-ws`).

---

## Quick Start (3 Steps, Built-In Foolproof Checks)

### Prerequisites
- **Node.js 22+** (https://nodejs.org/ — the Live Voice proxy uses Node 22 native WebSocket)
- **Python 3.11+** (on Windows, check `Add python.exe to PATH` during installation)
- **ffmpeg** (required for standard voice recording transcoding and MP3 synthesis; Live Voice real-time call mode does not depend on ffmpeg):
  - Windows 11: `winget install Gyan.FFmpeg` (restart your terminal after installation)
  - Ubuntu / Debian: `sudo apt update && sudo apt install -y ffmpeg python3-venv`
- **Choose ANY ONE LLM backend (no Google lock-in!)**:
  - **OpenAI-compatible API (no Google key needed)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE` (OpenAI / Groq / OpenRouter / DeepSeek), `LLM_API_KEY`, and `LLM_MODEL` in `.env` (SSRF-guarded).
  - **Local Ollama / vLLM (zero API key)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE=http://127.0.0.1:11434/v1`, and `LLM_MODEL=llama3.2` in `.env`.
  - **Google Gemini (optional; required ONLY for Live Voice & Web Gemini STT)**: Create a Gemini API **auth key** in [Google AI Studio](https://aistudio.google.com/apikey) or **Google Cloud Console** (supports new `AQ.` formats; per [Google documentation](https://ai.google.dev/gemini-api/docs/api-key), Standard keys have been rejected since September 2026).

### Windows 11 One-Click Start
```powershell
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
powershell -ExecutionPolicy Bypass -File .\start-win11.ps1
```

### Linux / macOS One-Click Start
```bash
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
chmod +x ./start-linux.sh && ./start-linux.sh
```

Once startup completes, open **http://localhost:3000** in your browser to start voice messaging, real-time live calls, and text chat directly.

---

## Built-In Admin Foolproofing and Security Protections

To prevent setup pitfalls when self-hosting or accidentally pushing keys back to GitHub, this project ships with six built-in protection layers:

1. **Hidden Key Input & Mandatory Allowlist in Startup Scripts**: On first run of `Start-Windows.bat` / `start-win11.ps1` or `./start-linux.sh`, if `.env` already has `LLM_API_BASE` / `LLM_API_KEY` (such as OpenAI or zero-key local Ollama), the script automatically skips the Gemini key prompt; otherwise it guides you through **masked/hidden terminal input** for `GEMINI_API_KEY`, enforces a non-empty `ALLOWED_USER_IDS` (`123456` rejected), and locks `.env` permissions (Linux `chmod 600`, Windows user-only NTFS ACLs).
2. **Backend Fail-Closed Security Gate (`server/securityGate.ts`)**: Enforces checks on startup for `.env` permissions, Git tracking status, `LLM_API_BASE` SSRF rules, strong remote `WEB_API_TOKEN`, and banned IDs—refusing to start (`exit 1`) on any violation; at runtime, AI / voice / live-call endpoints enforce `HTTP 403` and the frontend displays the `SecurityGatePanel` lockout view.
3. **One-Click Environment & Security Diagnostics (`npm run doctor`)**: Run `npm run doctor` anytime to check Node.js version, Python 3.11+, virtualenv dependencies, `ffmpeg`, `.env` permissions and LLM/key configuration, Port 3000 availability, and Git tracking safety in one pass (never prints plaintext keys).
4. **Git Pre-Commit Secret Leak Guard (`.githooks/pre-commit` + `.gitleaks.toml`)**: Startup scripts automatically enable the built-in Git hook; if Gitleaks is installed via the `DeveloperSetting/` scripts, it runs `gitleaks protect --staged` first, with a zero-dependency fallback rule blocking `.env`, `firebase-applet-config.json`, `*service-account*.json`, private keys, and `AIza...` / `AQ....` keys.
5. **Default UI Redaction & Live Diagnostics**: `ALLOWED_USER_IDS` in `Config`, the conversation bar `ID`, message bubble `uid=***`, and Redis endpoints (`local-redis` / `remote-redis (masked)`) are all masked by default; even if startup scripts are bypassed, `/api/bot/status` and `/api/bot/live-status` continuously report missing prerequisites and the active LLM provider in real time.
6. **Developer Environment Automation (`DeveloperSetting/`)**: Provides workstation bootstrap scripts for Windows (Visual Studio), Linux, and macOS (auto-configuring Gitleaks, SonarQube for IDE, and safe `npm ci --ignore-scripts` installs); see [README_LOCAL_RUN.en.md](../README_LOCAL_RUN.en.md) for detailed local run instructions.

---

## Prompt Injection and AI Security Defenses

This project implements multi-layered Prompt Injection defenses (covering text input, transcribed speech-to-text output, and supplemental text sent during live calls):

1. **Architectural Isolation (Least Privilege)**: The AI model handles voice and text replies only—**it has zero tools for file read/write, shell execution, or reading environment variables**, and system prompts never contain any API keys, blocking RCE and secret exfiltration at the architectural layer.
2. **Input Sanitization & Pre-Screening (`promptGuard.ts` / `bot/opencode_client.py` / `server/voiceInputGuard.ts`)**: Automatically strips zero-width / bidirectional hidden characters, applies Unicode NFKC normalization during matching (preserving normal full-width Chinese punctuation), strictly rejects array/object parameter tampering, caps single-message length (preventing token flooding), and blocks instruction overrides, jailbreak patterns, system-prompt exfiltration, key exfiltration, and forged `[SYSTEM]` role tags before reaching the model (sharing the single rule file `telegram-voice-bot/bot/injection_rules.json` with the Telegram bot; conversation history undergoes the same screening). **Both Web and Telegram paths block immediately before invoking the model on a match**, returning a fixed response without consuming model quota or writing to multi-turn memory (and Telegram refunds that daily quota unit).
3. **Audio Indirect Injection Defense (Audio STT Lock)**: The speech-to-text stage locks an independent `STT_SYSTEM_INSTRUCTION` that strictly performs verbatim transcription without executing spoken commands, and the resulting transcript goes through the same Prompt Injection screening.
4. **Untrusted Data Boundaries & Output Masking**: All user messages are wrapped in `<user_message>...</user_message>` with closing tags escaped; model outputs (including live-call streaming transcripts) and structured logs pass through secret masking (covering Google / GitHub / OpenAI / Telegram Bot Tokens, Bearer Tokens, Redis URL passwords, and PEM private keys) and length caps before return.
5. **Localhost Binding, Dual-Layer Rate Limiting & Live WebSocket Endpoint Protection**: Local startup listens on `127.0.0.1` only by default; except for `/health` and `/ready`, every route (`/api/*`, `/metrics`) requires `WEB_API_TOKEN` for non-localhost connections (including requests arriving via reverse proxies or cloud environments)—see the [Specification Document](../telegram-voice-bot/Spec_bot_management_web.en.md) for details. All non-`/health` routes mount standard `express-rate-limit` (dual-layer global + protected API limiters). The Live Voice WebSocket (`/api/bot/live-ws`) additionally requires a 30-second, single-use, IP-bound ticket issued by `POST /api/bot/live-ticket` (passed via `Sec-WebSocket-Protocol`) and same-origin `Origin` verification. Public deployments can also configure `ADMIN_API_TOKEN` to lock down dynamic configuration and test endpoints.

---

## Common Commands

| Command | Description |
| :--- | :--- |
| `docker compose up -d` | Start the Web console + Redis in one command (add `--profile telegram` to also launch the Telegram Bot) |
| `npm run doctor` | Run cross-platform environment and security foolproofing diagnostics |
| `npm run dev` | Start the development server (default `http://localhost:3000`) |
| `npm run build` | Build the production frontend bundle into `dist/` |
| `npm run lint` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run test:guard` | Check Prompt Guard rule sync, ReDoS performance, Client IP, Actor Identity, and BotGuard paths |
| `npm run test:unit` | Run Node unit tests (including pluggable LLM SSRF guard, RFC 6455 WebSocket, and Gemini Live proxy tests) |
| `npm run gen:guard` | Regenerate `promptGuardRules.generated.ts` from `injection_rules.json` |
| `npm run clean` | Cross-platform cleanup of the `dist/` build cache |

To understand the threat model, why these defense layers were chosen, their failure modes, and their scale boundaries, see [Security Design & Trade-offs](./SECURITY_DESIGN_AND_TRADEOFFS.en.md).

Before modifying code, read [Security Development Guidelines](./SECURITY_DEVELOPMENT_GUIDELINES.en.md) (rules on keys, external routes, subprocesses and paths, alert suppression, and the pre-PR checklist); before deploying to production, verify the [Pre-Deployment Security & Operations Checklist](./SECURITY_CHECKLIST.md).

---

## Cloud Deployment and Secrets Configuration

- **Local Self-Hosting**: Store keys in a local `.env` protected by `.gitignore` (`chmod 600 .env` required on Linux).
- **Cloud Platforms (Cloud Run / Render / Fly.io / AI Studio) do NOT need a `.env` file created or edited**: inject the following variables directly through the platform's **Secrets / Environment Variables UI** (never bake `.env` into container images or commit it to the repository):
  - **Web LLM (choose either — no Google lock-in)**:
    - OpenAI-compatible endpoint: `LLM_PROVIDER=openai`, `LLM_API_BASE` (`https://` required), `LLM_API_KEY`, `LLM_MODEL` (runs Web Bot text chat + Edge-TTS without any `GEMINI_API_KEY`).
    - Or Google Gemini: `GEMINI_API_KEY` (create an **auth key** in [Google AI Studio](https://aistudio.google.com/apikey) or **Google Cloud Console**; supports new `AQ.` formats; required only if you use Live Voice or Web Gemini STT).
  - `WEB_API_TOKEN`: **Required**. This is **not** a Telegram Bot Token or LLM API Key—it is a **32+ character high-entropy random admin password you generate yourself** (run `openssl rand -hex 32` in a terminal).
    - **HTTP 403**: Non-local / cloud environment does not have `WEB_API_TOKEN` configured yet (cloud preview boots in "locked onboarding mode" to avoid `502 Bad Gateway`, returning `403` on all `/api/*` and `/metrics` routes).
    - **HTTP 401**: `WEB_API_TOKEN` is configured on the server, but the request is missing or has an invalid `Authorization: Bearer` token (the web UI automatically prompts for the same password to unlock).
  - `ALLOWED_USER_IDS`: **Required**. Enter numeric Telegram User IDs (queryable by messaging `@userinfobot` or inspecting `message.from.id` from Bot API `getUpdates`). **If using Web-only mode, enter any custom positive integer(s)** (comma-separated for multiple; empty values and `123456` are forbidden). **Sensitive Data Reminder**: Telegram User IDs are sensitive PII—never commit them, paste them into Issues, or expose them in screenshots.
  - `CSP_FRAME_ANCESTORS` (optional): When running inside an iframe preview such as AI Studio, set to `'self' https://aistudio.google.com`; when unset, defaults to the strictest `'none'` along with `X-Frame-Options: DENY`.
