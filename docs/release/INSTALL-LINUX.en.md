# Telegram & Web AI Voice Bot — Linux Installation & Secure Startup Guide

> 🌐 **Language**: **English** | [繁體中文](./INSTALL-LINUX.md)

> This guide is bundled with the **Linux release package** (located at the top level as `INSTALL.md` after extraction). Every step matches the actual `./start-linux.sh` startup script and automated release verification workflow.

---

## Before Installing: What Is in the Release Package & Why Is It Secure?

### Official Files on GitHub Releases
| Filename | Purpose | Required for Users? |
|---|---|---|
| `telegram-voice-bot-v2.2.0-linux.tar.gz` | Official Linux release archive (includes pre-built production frontend `dist/` and visual user guide; **guaranteed to contain zero `.env` files or secrets**) | **Required** |
| `SHA256SUMS.txt` | Official SHA-256 checksum manifest for all release files | **Required (for tamper verification)** |
| `sbom-npm.json` / `sbom-python.json` | CycloneDX Software Bill of Materials (for security/compliance audits of all dependencies) | Optional |

### 5 Built-In Security Safeguards
1. **SHA-256 File Integrity Verification**: Verify the downloaded archive against the official `SHA256SUMS.txt` before extracting to confirm it is intact and untampered.
2. **Blocks Arbitrary Third-Party Install Scripts**: Startup scripts strictly run `npm ci --ignore-scripts` (rebuilding only allowlisted `esbuild`) and `pip install --require-hashes -r telegram-voice-bot/requirements.lock`, never executing unverified third-party `postinstall` scripts.
3. **Loopback-Only Binding (`127.0.0.1`)**: Binds strictly to `127.0.0.1:3000` by default — devices on your LAN or the public internet **cannot reach it**, protecting you from external scanning and intrusion.
4. **Zero-Plaintext Keys with `600` Permissions**: `GEMINI_API_KEY` is entered with **masked terminal input**, saved locally to `.env` with automatic `chmod 600 .env` (readable/writable only by you), and is never exposed to the frontend web page.
5. **Default-Deny Stranger Identities (Fail-Closed)**: Requests from IDs not listed in `ALLOWED_USER_IDS` are rejected immediately; if any mandatory security invariant is unmet, the backend refuses to start or responds with `HTTP 403`.

---

## Step 1: Prerequisites (One-Time Setup)

Ensure your system has **Node.js 22+**, **Python 3.11+**, and **ffmpeg** installed:

```bash
# Ubuntu / Debian example
sudo apt update && sudo apt install -y python3 python3-venv ffmpeg curl
```

- **Node.js 22 LTS or newer**: https://nodejs.org/ (confirm `node -v` shows `v22.x` or newer)
- **Choose ANY ONE LLM backend (no Google lock-in!)**:
  - **Option A (Native Anthropic Claude — no Google key needed)**: Set `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_MODEL=claude-haiku-5-5` (or `claude-sonnet-5-6`; optional `ANTHROPIC_PROMPT_CACHE=true`, `LLM_TIMEOUT_MS=20000`) in `.env`.
  - **Option B (Any OpenAI-compatible API — no Google key needed)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE` (e.g., OpenAI `https://api.openai.com/v1`, Groq `https://api.groq.com/openai/v1`), `LLM_API_KEY`, and `LLM_MODEL` in `.env`.
  - **Option C (Local Ollama / vLLM — zero API key, zero cloud billing)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE=http://127.0.0.1:11434/v1`, and `LLM_MODEL=llama3.2` in `.env`.
  - **Option D (Google Gemini — optional; required ONLY for Live Voice & Web Gemini STT)**: Create a Gemini API **auth key** in [Google AI Studio](https://aistudio.google.com/apikey) or **Google Cloud Console** (supports new `AQ.` formats; per [Google documentation](https://ai.google.dev/gemini-api/docs/api-key), Standard keys have been rejected since September 2026).

| Feature / Mode | `GEMINI_API_KEY` Required? |
|---|---|
| Web Bot text chat + free Edge-TTS / local Piper voice | **No** (Native Claude / OpenAI-compatible / zero-key Ollama / Gemini) |
| Telegram Bot (`telegram-voice-bot/.env`) | **No** (independent Native Claude / OpenAI-compatible / Ollama + Whisper) |
| **Live Voice tab (Gemini Live API bidi WebSocket)** & Web Gemini STT | **Yes** (omitting it only disables these two features — does not block Claude / OpenAI / Ollama chat) |

---

## Step 2: Verify the Download's SHA-256 Checksum (Tamper Protection — Required)

Place `telegram-voice-bot-v2.2.0-linux.tar.gz` and `SHA256SUMS.txt` in the same directory and run:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

- Seeing `telegram-voice-bot-v2.2.0-linux.tar.gz: OK` confirms the archive is intact and untampered — proceed to Step 3.
- **If it shows `FAILED` or even a single character mismatches**: **Immediately delete the file — do NOT extract or execute it**, and re-download from the official GitHub Releases page.

---

## Step 3: Extract & Launch

```bash
tar -xzf telegram-voice-bot-v2.2.0-linux.tar.gz
cd telegram-voice-bot-v2.2.0-linux
chmod +x ./start-linux.sh
./start-linux.sh
```

> **Important Note**: The release archive already includes the pre-built production frontend `dist/`, so you do not need to run `npm run build`. If you install dependencies manually, **never run an unprotected `npm install`** — always use the script's hardened command:
> ```bash
> npm ci --ignore-scripts && npm rebuild esbuild
> ```

On the first run of `./start-linux.sh`, the script automatically performs the following steps with **mandatory system enforcement** (failure on any check blocks startup):
1. Checks Node.js 22+, Python 3.11+, and ffmpeg.
2. Safely installs Node dependencies with `npm ci --ignore-scripts` and runs `npm rebuild esbuild` exclusively for the allowlisted package.
3. Creates an isolated virtual environment at `telegram-voice-bot/.venv` and installs production Python packages with `--require-hashes`.
4. Creates local `.env` (automatically applying `chmod 600`): if you already configured an OpenAI-compatible API or local Ollama (`LLM_API_BASE` / `LLM_API_KEY`) in `.env`, the script **skips the Gemini key prompt automatically**; otherwise it prompts you for **masked input of `GEMINI_API_KEY`**.
5. Prompts you for **`ALLOWED_USER_IDS`** (**required**; comma-separated for multiple users; the system automatically rejects empty values and the banned example ID `123456`):
   - **Sensitive PII Warning**: Your Telegram User ID is sensitive personally identifiable information (PII). **Never commit it to Git, paste it into GitHub Issues, or expose it in screenshots.**
   - **Web-Only Usage**: You may use any custom local positive integer (excluding `123456`) without entering your real Telegram User ID.
   - **How to Look Up Your Telegram User ID**: Direct-message `@userinfobot` on Telegram (or send a message to your own Bot and inspect `message.from.id` in the Telegram Bot API `getUpdates` response for the numeric ID), then enter it strictly in your local `.env`.
6. Automatically runs mandatory security verification (`node scripts/doctor.mjs` + backend `SecurityGate`): if `.env` permissions are not `600`, if non-loopback binding lacks a 32+ character high-entropy `WEB_API_TOKEN`, if `LLM_API_BASE` violates SSRF protections, or if `.env` is tracked by Git, **the backend directly refuses to start or returns HTTP 403 to lock the UI**.
7. Once all checks pass, starts the server with the production frontend (`dist/`) at `http://localhost:3000`.

> **Low-Memory (`<= 1 GB RAM`) VPS Note**: If the script detects `<= 1 GB` of available host memory, it automatically switches to **1C/1G Protection Mode**, starting only a single lightweight Telegram Bot (configure `telegram-voice-bot/.env` first and ensure `chmod 600 telegram-voice-bot/.env`).

---

## Step 4: Open Your Browser & Start Using

Open Chrome / Edge / Firefox and go to: **`http://localhost:3000`**

- **Web Bot Tab (`Web Bot`)**: Supports text chat (OpenAI-compatible / zero-key local Ollama / Gemini), multi-turn memory, and free Edge-TTS / local Piper / Gemini TTS voice responses (Web mic audio upload STT requires `GEMINI_API_KEY`).
- **Live Voice Tab (`即時通話 Live`, optional — requires `GEMINI_API_KEY`)**: Select a voice persona → click **"Start Live Voice Call" (開始即時語音通話)** → allow microphone permission for direct two-way real-time voice conversations (supports barge-in interruption and bilingual transcripts).
- **Visual User Guide**: Bundled at `docs/USER_GUIDE_VISUAL.md` (English version: `docs/USER_GUIDE_VISUAL.en.md`), complete with redacted real-machine operational screenshots.

> **Browser Microphone Permission & Proxy Notes**:
> - Browsers only grant microphone recording and live voice access on **`http://localhost:3000`** (loopback) or **`https://`** origins. Never use a plaintext LAN IP (such as `http://192.168.x.x:3000`), or the browser will block microphone access and the backend will reject the connection by security policy.
> - If your machine uses a corporate/system proxy, be sure to add `localhost,127.0.0.1` to your proxy bypass list (`NO_PROXY`) so local requests are not tagged with `X-Forwarded-For` and blocked by the backend anti-spoofing guard (`HTTP 403`).

Run environment and security diagnostics anytime (output is automatically redacted and never prints plaintext keys):

```bash
npm run doctor
```

---

## Step 5: Mandatory Backend Security Gate & Troubleshooting Reference

The system does not rely on documentation reminders alone — all rules below are enforced in backend code. If startup is blocked or you receive `HTTP 403`, refer to the table below:

| Symptom / Error Code | Cause | Fix |
|---|---|---|
| `env_file_permissions` (exits immediately on startup) | `.env` permissions are too permissive (readable by other accounts on the same host) | Run `chmod 600 .env` and restart |
| `llm_api_base_invalid` (exits immediately on startup) | `LLM_API_BASE` uses a disallowed scheme, embedded credentials, cloud metadata host, or non-loopback plaintext HTTP (SSRF protection) | Use `https://` for remote endpoints (e.g., `https://api.openai.com/v1`); `http://` is allowed only for loopback (`127.0.0.1` / `localhost`, e.g., Ollama `http://127.0.0.1:11434/v1`) |
| `non_loopback_missing_web_token` or `trust_proxy_missing_web_token` | `HOST` is not `127.0.0.1` or `TRUST_PROXY=1` is set without a 32+ character high-entropy `WEB_API_TOKEN` | For local use, reset `HOST=127.0.0.1` and leave `TRUST_PROXY` empty; for remote or cloud deployment, run `openssl rand -hex 32` to generate a custom random token and set it as `WEB_API_TOKEN` in `.env` or your cloud platform Secrets (this is NOT your Telegram or LLM key) |
| `allowed_user_ids_missing` or `allowed_user_ids_banned_default` | `ALLOWED_USER_IDS` is empty or set to the banned example value `123456` | Enter your numeric Telegram User ID (obtainable via `@userinfobot`) or a custom positive integer for Web-only mode in `.env` (or cloud Secrets; comma-separated for multiple IDs; treat as sensitive PII and never leak it), then restart |
| `HTTP 403` (blocked immediately on localhost) | System proxy routes `localhost` through an external proxy, attaching `X-Forwarded-For` | Add `localhost,127.0.0.1` to your system proxy bypass list (`NO_PROXY`) |
| `Port 3000` already in use | Another local service is occupying port 3000 | Set `PORT=3001` in `.env` (keeping `HOST=127.0.0.1`) and restart |
| Missing `esbuild` binary error | Manually ran `npm ci --ignore-scripts` without rebuilding `esbuild` | Run `npm rebuild esbuild` and restart |

> If you plan to **expose the service publicly or deploy to the cloud (Cloud Run / AI Studio, etc.)**, no `.env` file is required in cloud environments — inject any LLM backend (`LLM_API_BASE` + `LLM_API_KEY` + `LLM_MODEL` or `GEMINI_API_KEY`), `WEB_API_TOKEN` (`openssl rand -hex 32`), and `ALLOWED_USER_IDS` (`123456` banned) via platform Secrets, and complete every item in the bundled `docs/SECURITY_CHECKLIST.md` (mandatory HTTPS reverse proxy, firewall allowing only port 443, never exposing Redis 6379 or metrics 9090 publicly).

---

## Step 6: Upgrading & Preventing Secret / PII Leakage

- **Safe Upgrade Procedure**: Extract the new `.tar.gz` archive into a **brand-new directory**, copy only `.env` (and `telegram-voice-bot/.env` if using the Telegram Bot) from the old folder, and re-run `chmod 600 .env`. **Never extract directly over an existing `node_modules` or `.venv` directory**, which can leave stale dependencies behind.
- **Pre-Report / Pre-Screenshot Checklist**: **Never** commit `.env`, `telegram-voice-bot/.env`, local `live-state.json`, or your real **Telegram User ID** (sensitive PII) to Git, paste them into GitHub Issues, or include them in screenshots. When sharing diagnostics, paste the redacted output of `npm run doctor`.
- **Transparent Release Verification**: Every official release automatically passes full CI, live Windows startup verification, Linux release archive extraction smoke testing, and negative security gate tests prior to publication. See `docs/release/RELEASE_PROCESS.en.md` (or `docs/release/RELEASE_PROCESS.md`).

---

## Quick Steps Summary

1. **Verify checksum** (never extract if verification fails):
   ```bash
   sha256sum -c SHA256SUMS.txt --ignore-missing
   ```
2. **Extract & run** (pre-built `dist/` is bundled; no `npm run build` needed):
   ```bash
   tar -xzf telegram-voice-bot-v2.2.0-linux.tar.gz
   cd telegram-voice-bot-v2.2.0-linux
   chmod +x ./start-linux.sh && ./start-linux.sh
   ```
   *(If installing dependencies manually, always run `npm ci --ignore-scripts && npm rebuild esbuild` instead of plain `npm install`.)*
3. **Complete mandatory security prompts**: Configure any LLM backend (pre-set `LLM_API_BASE` + `LLM_API_KEY` for OpenAI/Groq/Ollama in `.env` to skip the Gemini prompt, or enter `GEMINI_API_KEY` when prompted — required only for Live Voice & Web Gemini STT) and a non-empty numeric `ALLOWED_USER_IDS` (`123456` is rejected; for Web-only usage you may use any custom positive integer, or look up your Telegram User ID via `@userinfobot` / Bot API `getUpdates` `message.from.id`). **Treat your Telegram User ID as sensitive PII** — never commit it, paste it into issues, or expose it in screenshots. The backend Security Gate automatically blocks startup or AI/voice requests (`HTTP 403`) if any security invariant is unmet.
4. **Open `http://localhost:3000`** (bound strictly to `127.0.0.1` by default; required for browser microphone access). Keep `localhost,127.0.0.1` out of system proxies. Run `npm run doctor` anytime for redacted diagnostics.
5. **Upgrading**: Extract the new release into a fresh directory and copy only `.env` (re-verify `chmod 600 .env`). Never share `.env`, `live-state.json`, or your real Telegram User ID when reporting issues.
