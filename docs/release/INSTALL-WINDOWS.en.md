# Telegram & Web AI Voice Bot — Windows 11 Installation & Secure Startup Guide

> 🌐 **Language**: **English** | [繁體中文](./INSTALL-WINDOWS.md)

> This guide is bundled with the **Windows release package** (located at the top level as `INSTALL.md` after extraction). Every step matches the actual `Start-Windows.bat` / `start-win11.ps1` startup scripts and automated Windows verification workflow.

---

## Before Installing: What Is in the Release Package & Why Is It Secure?

### Official Files on GitHub Releases
| Filename | Purpose | Required for Users? |
|---|---|---|
| `telegram-voice-bot-v2.2.0-windows.zip` | Official Windows release archive (includes pre-built production frontend `dist\` and visual user guide; **guaranteed to contain zero `.env` files or secrets**) | **Required** |
| `SHA256SUMS.txt` | Official SHA-256 checksum manifest for all release files | **Required (for tamper verification)** |
| `sbom-npm.json` / `sbom-python.json` | CycloneDX Software Bill of Materials (for security/compliance audits of all dependencies) | Optional |

### 5 Built-In Security Safeguards
1. **SHA-256 File Integrity Verification**: Verify the downloaded ZIP archive against the official `SHA256SUMS.txt` before extracting to confirm it has not been tampered with.
2. **Blocks Arbitrary Third-Party Install Scripts**: Startup scripts strictly run `npm ci --ignore-scripts` (rebuilding only allowlisted `esbuild`) and `pip install --require-hashes -r telegram-voice-bot\requirements.lock`, never executing unverified `postinstall` scripts.
3. **Loopback-Only Binding (`127.0.0.1`)**: Binds strictly to `127.0.0.1:3000` by default — attackers on the same Wi-Fi or the public internet **cannot reach it**, and you do not need to open external ports in Windows Firewall (if a Windows Defender Firewall prompt appears, simply click **Cancel**; do not allow access on public networks).
4. **Masked Key Input & Owner-Only NTFS Permissions**: `GEMINI_API_KEY` is entered using PowerShell `Read-Host -AsSecureString`, saved locally to `.env`, and automatically locked via `icacls` so only your currently signed-in Windows account can read/write it. The frontend web page never sees the key.
5. **Default-Deny Stranger Identities (Fail-Closed)**: Requests from IDs not listed in `ALLOWED_USER_IDS` are rejected immediately; if any mandatory security invariant is unmet, the backend refuses to start or responds with `HTTP 403`.

---

## Step 1: Prerequisites (One-Time Setup)

Install the following official tools (after installation, **close and reopen PowerShell** so `PATH` updates take effect):

1. **Node.js 22 LTS or newer**: https://nodejs.org/
2. **Python 3.11 or newer**: https://www.python.org/downloads/ (be sure to check **`Add python.exe to PATH`** in the installer)
3. **ffmpeg** (run in PowerShell):
   ```powershell
   winget install Gyan.FFmpeg
   ```
4. **Choose ANY ONE LLM backend (no Google lock-in!)**:
   - **Option A (Native Anthropic Claude — no Google key needed)**: Set `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_MODEL=claude-haiku-5-5` (or `claude-sonnet-5-6`; optional `ANTHROPIC_PROMPT_CACHE=true`, `LLM_TIMEOUT_MS=20000`) in `.env`.
   - **Option B (Any OpenAI-compatible API — no Google key needed)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE` (e.g., OpenAI `https://api.openai.com/v1`, Groq `https://api.groq.com/openai/v1`), `LLM_API_KEY`, and `LLM_MODEL` in `.env`.
   - **Option C (Local Ollama / vLLM — zero API key, zero cloud billing)**: Set `LLM_PROVIDER=openai`, `LLM_API_BASE=http://127.0.0.1:11434/v1`, and `LLM_MODEL=llama3.2` in `.env`.
   - **Option D (Google Gemini — optional; required ONLY for Live Voice & Web Gemini STT)**: Create a Gemini API **auth key** in [Google AI Studio](https://aistudio.google.com/apikey) or **Google Cloud Console** (supports new `AQ.` formats; per [Google documentation](https://ai.google.dev/gemini-api/docs/api-key), Standard keys have been rejected since September 2026).

| Feature / Mode | `GEMINI_API_KEY` Required? |
|---|---|
| Web Bot text chat + free Edge-TTS / local Piper voice | **No** (Native Claude / OpenAI-compatible / zero-key Ollama / Gemini) |
| Telegram Bot (`telegram-voice-bot\.env`) | **No** (independent Native Claude / OpenAI-compatible / Ollama + Whisper) |
| **Live Voice tab (Gemini Live API bidi WebSocket)** & Web Gemini STT | **Yes** (omitting it only disables these two features — does not block Claude / OpenAI / Ollama chat) |

---

## Step 2: Verify the Download's SHA-256 Checksum (Tamper Protection — Required)

Open PowerShell in your Downloads folder and compute the ZIP archive's SHA-256 hash:

```powershell
Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256
```

Compare the output `Hash` with the matching entry in **`SHA256SUMS.txt`** from the official release page (case-insensitive):
- **Exact match**: Safe to proceed to Step 3.
- **Even a single character mismatches**: **Immediately delete the ZIP file — do NOT extract or execute it**, and re-download from the official GitHub Releases page.

---

## Step 3: Extract & Launch

1. Right-click `telegram-voice-bot-v2.2.0-windows.zip` → **"Extract All..."** (recommended: extract to a **short path without spaces or non-ASCII characters**, such as `C:\Apps\telegram-voice-bot`, to avoid Windows' 260-character path limit).
2. Open the extracted `telegram-voice-bot-v2.2.0-windows` folder and start using either method:
   - **Easiest**: Double-click **`Start-Windows.bat`**
   - **Or via PowerShell**:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
     ```

> **Windows SmartScreen Notice**: Because this personal open-source project does not purchase a paid code-signing certificate, Windows SmartScreen may display "Windows protected your PC" on the first double-click of `.bat`. After confirming that the **SHA-256 hash in Step 2 matches exactly**, click **"More info" → "Run anyway"**, or launch directly using the PowerShell command above.
>
> **Secure Installation Note**: The release archive already includes the pre-built production frontend `dist\`, so you do not need to run `npm run build`. If you install dependencies manually, **never run an unprotected `npm install`** — always run:
> ```powershell
> npm ci --ignore-scripts
> npm rebuild esbuild
> ```

On the first run, the script automatically performs the following steps with **mandatory system enforcement** (failure on any check blocks startup):
1. Checks Node.js 22+, Python 3.11+, and ffmpeg.
2. Safely installs Node dependencies with `npm ci --ignore-scripts` and runs `npm rebuild esbuild` exclusively for the allowlisted package.
3. Creates an isolated virtual environment at `telegram-voice-bot\.venv` and installs production Python packages with `--require-hashes`.
4. Creates local `.env` and locks its NTFS ACL via `icacls` to the current Windows user only: if you already configured an OpenAI-compatible API or local Ollama (`LLM_API_BASE` / `LLM_API_KEY`) in `.env`, the script **skips the Gemini key prompt automatically**; otherwise it prompts you for **masked input of `GEMINI_API_KEY`**.
5. Prompts you for **`ALLOWED_USER_IDS`** (**required**; comma-separated for multiple users; the system automatically rejects empty values and the banned example ID `123456`):
   - **Sensitive PII Warning**: Your Telegram User ID is sensitive personally identifiable information (PII). **Never commit it to Git, paste it into GitHub Issues, or expose it in screenshots.**
   - **Web-Only Usage**: You may use any custom local positive integer (excluding `123456`) without entering your real Telegram User ID.
   - **How to Look Up Your Telegram User ID**: Direct-message `@userinfobot` on Telegram (or send a message to your own Bot and inspect `message.from.id` in the Telegram Bot API `getUpdates` response for the numeric ID), then enter it strictly in your local `.env`.
6. Automatically runs mandatory security verification (`node scripts/doctor.mjs` + backend `SecurityGate`): if non-loopback binding lacks a 32+ character high-entropy `WEB_API_TOKEN`, if `LLM_API_BASE` violates SSRF protections, or if mandatory settings are incomplete, **the backend directly refuses to start or returns HTTP 403 to lock the UI**.
7. Once all checks pass, starts the server with the production frontend (`dist\`) at `http://localhost:3000`.

---

## Step 4: Open Your Browser & Start Using

Open Chrome or Edge and go to: **`http://localhost:3000`**

- **Web Bot Tab (`Web Bot`)**: Supports text chat (OpenAI-compatible / zero-key local Ollama / Gemini), multi-turn memory, and free Edge-TTS / local Piper / Gemini TTS voice responses (Web mic audio upload STT requires `GEMINI_API_KEY`).
- **Live Voice Tab (`即時通話 Live`, optional — requires `GEMINI_API_KEY`)**: Select a voice persona → click **"Start Live Voice Call" (開始即時語音通話)** → allow microphone permission for direct two-way real-time voice conversations (supports barge-in interruption and bilingual transcripts).
- **Visual User Guide**: Bundled at `docs\USER_GUIDE_VISUAL.md` (English version: `docs\USER_GUIDE_VISUAL.en.md`), complete with redacted real-machine operational screenshots.

> **Browser Microphone Permission & Proxy Notes**:
> - Browsers only grant microphone recording and live voice access on **`http://localhost:3000`** (loopback) or **`https://`** origins. Never use a plaintext LAN IP (such as `http://192.168.x.x:3000`), or the browser will block microphone access and the backend will reject the connection by security policy.
> - If your machine uses a corporate/system proxy, go to Windows **Settings → Network & internet → Proxy** and ensure **"Don't use the proxy server for local (intranet) addresses"** is checked so local requests are not tagged with `X-Forwarded-For` and blocked by the backend anti-spoofing guard (`HTTP 403`).

Run environment and security diagnostics anytime in PowerShell (output is automatically redacted and never prints plaintext keys):

```powershell
npm run doctor
```

---

## Step 5: Mandatory Backend Security Gate & Troubleshooting Reference

The system does not rely on documentation reminders alone — all rules below are enforced in backend code. If startup is blocked or you receive `HTTP 403`, refer to the table below:

| Symptom / Error Code | Cause | Fix |
|---|---|---|
| `llm_api_base_invalid` (exits immediately on startup) | `LLM_API_BASE` uses a disallowed scheme, embedded credentials, cloud metadata host, or non-loopback plaintext HTTP (SSRF protection) | Use `https://` for remote endpoints (e.g., `https://api.openai.com/v1`); `http://` is allowed only for loopback (`127.0.0.1` / `localhost`, e.g., Ollama `http://127.0.0.1:11434/v1`) |
| `non_loopback_missing_web_token` or `trust_proxy_missing_web_token` | `HOST` is not `127.0.0.1` or `TRUST_PROXY=1` is set without a 32+ character high-entropy `WEB_API_TOKEN` | For local use, reset `HOST=127.0.0.1` and leave `TRUST_PROXY` empty; for remote or cloud deployment, generate a 32-byte (64-character hex) high-entropy random secret (Git Bash: `openssl rand -hex 32`, or PowerShell: `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToHexString($b)`) and set it as `WEB_API_TOKEN` in `.env` or cloud Secrets (this is NOT your Telegram or LLM key) |
| `allowed_user_ids_missing` or `allowed_user_ids_banned_default` | `ALLOWED_USER_IDS` is empty or set to the banned example value `123456` | Enter your numeric Telegram User ID (obtainable via `@userinfobot`) or a custom positive integer for Web-only mode in `.env` (or cloud Secrets; comma-separated for multiple IDs; treat as sensitive PII and never leak it), then restart |
| `HTTP 403` (blocked immediately on localhost) | System proxy routes `localhost` through an external proxy, attaching `X-Forwarded-For` | Enable the "Don't use the proxy server for local (intranet) addresses" option in Windows Proxy settings |
| `Port 3000` already in use | Another local service is occupying port 3000 | Set `PORT=3001` in `.env` (keeping `HOST=127.0.0.1`) and restart |
| `python` / `ffmpeg` command not found | Terminal was not reopened after installation, or `Add python.exe to PATH` was not checked during Python install | Close and reopen PowerShell; if still not found, re-run the Python installer and check `Add python.exe to PATH` |
| Missing `esbuild` binary error | Manually ran `npm ci --ignore-scripts` without rebuilding `esbuild` | Run `npm rebuild esbuild` and restart |

> If you plan to **expose the service publicly or deploy to the cloud (Cloud Run / AI Studio, etc.)**, no `.env` file is required in cloud environments — inject any LLM backend (`LLM_API_BASE` + `LLM_API_KEY` + `LLM_MODEL` or `GEMINI_API_KEY`), `WEB_API_TOKEN` (`openssl rand -hex 32`), and `ALLOWED_USER_IDS` (`123456` banned) via platform Secrets, and complete every item in the bundled `docs\SECURITY_CHECKLIST.md` (mandatory HTTPS reverse proxy, firewall allowing only port 443, never exposing Redis 6379 or metrics 9090 publicly).

---

## Step 6: Upgrading & Preventing Secret / PII Leakage

- **Safe Upgrade Procedure**: Extract the new `.zip` archive into a **brand-new directory**, copy only `.env` from the old folder, and confirm owner-only NTFS permissions:
  ```powershell
  icacls .env /inheritance:r /grant:r "${env:USERNAME}:(R,W)"
  ```
  **Never extract directly over an existing `node_modules` or `.venv` directory**, which can leave stale dependencies behind.
- **Pre-Report / Pre-Screenshot Checklist**: **Never** commit `.env`, `telegram-voice-bot\.env`, local `live-state.json`, or your real **Telegram User ID** (sensitive PII) to Git, paste them into GitHub Issues, or include them in screenshots. When sharing diagnostics, paste the redacted output of `npm run doctor`.
- **Transparent Release Verification**: Every official release automatically passes full CI, live Windows startup verification, Linux release archive extraction smoke testing, and negative security gate tests prior to publication. See `docs\release\RELEASE_PROCESS.en.md` (or `docs\release\RELEASE_PROCESS.md`).

---

## Quick Steps Summary

1. **Verify checksum in PowerShell** (delete immediately if hash mismatches):
   ```powershell
   Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256
   ```
   Compare with `SHA256SUMS.txt` from the official GitHub Release page.
2. **Extract & run** (extract to a short path such as `C:\Apps\telegram-voice-bot`; pre-built `dist\` is bundled):
   Double-click `Start-Windows.bat` or run:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
   ```
   *(If installing dependencies manually, always run `npm ci --ignore-scripts` followed by `npm rebuild esbuild` instead of plain `npm install`.)*
3. **Complete mandatory security prompts**: Configure any LLM backend (pre-set `LLM_API_BASE` + `LLM_API_KEY` for OpenAI/Groq/Ollama in `.env` to skip the Gemini prompt, or enter `GEMINI_API_KEY` when prompted — required only for Live Voice & Web Gemini STT) and a non-empty numeric `ALLOWED_USER_IDS` (`123456` is rejected; for Web-only usage you may use any custom positive integer, or look up your Telegram User ID via `@userinfobot` / Bot API `getUpdates` `message.from.id`). **Treat your Telegram User ID as sensitive PII** — never commit it, paste it into issues, or expose it in screenshots. The backend Security Gate automatically blocks startup or AI/voice requests (`HTTP 403`) if any security invariant is unmet.
4. **Open `http://localhost:3000`** (bound strictly to `127.0.0.1` by default; required for browser microphone access). Bypass system proxies for local addresses. Run `npm run doctor` anytime for redacted diagnostics.
5. **Upgrading**: Extract the new release into a fresh directory, copy only `.env`, and re-apply owner-only `icacls`. Never share `.env`, `live-state.json`, or your real Telegram User ID when reporting issues.
