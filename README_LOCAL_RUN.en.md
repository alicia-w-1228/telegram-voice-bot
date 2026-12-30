# Web Voice Bot — Complete Windows 11 / Linux Dual-Platform Project

> 🌐 **Language**: **English** | [繁體中文](./README_LOCAL_RUN.md)

This project integrates the React + Express frontend with the hardened Python `telegram-voice-bot` core. **A single codebase supports both Windows 11 and Linux**, with all personal email addresses and local Firebase key configurations removed so it can be pushed directly to GitHub (`.github/workflows/ci.yml` paths have been synchronized accordingly).

---

## Directory Structure

```text
telegram-voice-bot/
├── .github/                # GitHub Actions CI, CodeQL, stateless AI PR Review
├── Dockerfile              # Multi-stage non-root container image for the Web Console
├── docker-compose.yml      # One-command launch for Web + Redis (with --profile telegram)
├── package.json            # Node.js / Vite / Express (cross-platform clean command)
├── server.ts               # Express + pluggable LLM (OpenAI-compatible / local Ollama / Gemini) + ffmpeg + express-rate-limit
├── server/                 # Pluggable LLM provider (llmProvider.ts), security gate (securityGate.ts), input type guard (voiceInputGuard.ts), RFC 6455 Gemini Live proxy (live/)
├── bot_bridge.py           # Cross-platform Python core bridge (UTF-8 / Windows+Linux)
├── .env.example            # Environment variable template (zero real keys)
├── Start-Windows.bat       # Windows double-click launcher (automatically invokes start-win11.ps1)
├── start-win11.ps1         # Windows 11 one-click launch script (with mandatory security verification)
├── start-linux.sh          # Linux / macOS one-click launch script (with mandatory security verification)
├── docs/                   # Visual user guide, security design, development standards, test coverage matrix, and TODO list
├── src/                    # Web Voice Bot frontend (7 tabs including Live Voice and default privacy masking)
└── telegram-voice-bot/     # Python core and 420+ automated tests (plus 150+ Node tests at root; see CI for latest counts)
```

> **No Google Lock-In**: To use **OpenAI / Groq / OpenRouter / DeepSeek** or **zero-key local Ollama** (`LLM_API_BASE=http://127.0.0.1:11434/v1`), simply set `LLM_API_BASE` (and `LLM_API_KEY` for remote endpoints) in `.env` first — the startup scripts automatically skip the Gemini key prompt. **Only the Live Voice tab and Web Gemini STT require `GEMINI_API_KEY`.**

---

## Option A: Running on Windows 11 (PowerShell)

1. Install prerequisites: Node.js 22+, Python 3.11+ (check "Add to PATH"), and ffmpeg:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   (Reopen a new PowerShell window after installation.)
2. Navigate to the project folder and double-click **`Start-Windows.bat`**, or run the one-click launch script:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
   ```
3. On first run, if `.env` does not already set `LLM_API_BASE` / `LLM_API_KEY` (OpenAI-compatible or zero-key local Ollama), the script guides you via **masked input** to configure `GEMINI_API_KEY` (an auth key created in Google AI Studio or Google Cloud Console; required only for Live Voice & Web Gemini STT) and the required numeric-only `ALLOWED_USER_IDS` (cannot be left blank or set to `123456`; for Web-only usage you can enter any custom positive integer; to look up your Telegram User ID, DM `@userinfobot` or inspect `message.from.id` from the Bot API `getUpdates` response — treat it as sensitive personal data and never commit it, post it in Issues, or include it in screenshots). It also locks down `.env` with owner-only Windows NTFS permissions and runs backend security gate validation.
4. Open **http://localhost:3000** in your browser (beginners can follow [docs/USER_GUIDE_VISUAL.en.md](docs/USER_GUIDE_VISUAL.en.md)).

---

## Option B: Running on Linux (Bash)

1. Install prerequisites (Ubuntu / Debian example):
   ```bash
   sudo apt update && sudo apt install -y ffmpeg python3-venv
   ```
2. Navigate to the project folder and run the one-click launch script:
   ```bash
   chmod +x ./start-linux.sh && ./start-linux.sh
   ```
3. On first run, the script automatically creates `.env` (and enforces `chmod 600`): if `LLM_API_BASE` / `LLM_API_KEY` (OpenAI-compatible or zero-key Ollama) is already configured it skips the Gemini prompt; otherwise it prompts with masked input for `GEMINI_API_KEY` (required only for Live Voice & Web Gemini STT) and the required numeric-only `ALLOWED_USER_IDS` (for Web-only usage you can enter any custom positive integer; for Telegram User ID, DM `@userinfobot` or check Bot API `getUpdates` — treat it as sensitive personal data and never commit it, post it in Issues, or include it in screenshots), and launches once backend security gate validation passes.
4. Open **http://localhost:3000** in a local browser (if deploying to a remote Linux IP, you must configure a high-entropy `WEB_API_TOKEN` of at least 32 characters and serve over HTTPS so browser microphone permissions work).

## 🛠️ One-Click Dev Environment & Security Guard Setup (DeveloperSetting)

The project includes cross-platform automated provisioning scripts to install **Gitleaks**, **Node.js LTS**, and **SonarQube for IDE**, and automatically configure a **Git Pre-commit Hook** to prevent leaking sensitive data.

> Security notice: The scripts never execute unverified remote code. Linux downloads a **pinned version** of Gitleaks and verifies its SHA-256 digest (you can supply your own hash via the `GITLEAKS_SHA256` environment variable for stricter verification); macOS requires **installing Homebrew first** (https://brew.sh); on Windows, SonarQube for IDE must be **installed manually** from the Visual Studio Extension Manager.

### 1. How to Run (On Windows, close Visual Studio first)
* **Windows 10 / 11 (Visual Studio 2022 / 2026)**:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\DeveloperSetting\setup-dev-win10orabove-visualstudio.ps1
  ```
* **Linux (Ubuntu / Debian / Fedora / Arch)**:
  ```bash
  chmod +x ./DeveloperSetting/setup-dev-linux.sh && ./DeveloperSetting/setup-dev-linux.sh
  ```
* **macOS (Apple Silicon & Intel)**:
  ```bash
  chmod +x ./DeveloperSetting/setup-dev-mac.sh && ./DeveloperSetting/setup-dev-mac.sh
  ```

### 2. Pre-Execution Integrity Verification (SHA-256)
Before running a script, compute the local file's SHA-256 fingerprint and verify that it matches the baseline below:
* `setup-dev-win10orabove-visualstudio.ps1`: `4695255a5384df31f31ce775df5b002b904d6d430d835b365b5d7bff548289e5`
* `setup-dev-linux.sh`: `bd8f67ab2ffd84100e9d5ed8a94cb6e7593fd6aeceda0b6436a055364ecc1895`
* `setup-dev-mac.sh`: `d77a7389269acba90dbdbd1871402d5442029d523c1cb35f7645625938b9b048`

Verification commands:
* **Windows**: `Get-FileHash .\DeveloperSetting\* -Algorithm SHA256 | Format-List`
* **Linux**: `sha256sum ./DeveloperSetting/*.sh`
* **macOS**: `shasum -a 256 ./DeveloperSetting/*.sh`
