# Design: Align Open Issues #22, #25, and #26

> 🌐 **Language**: **English** | [繁體中文](./design.md)

> **Change ID**: `align-issues-22-25-26`  
> **Related Issues**: `#22` (Admin Dashboard & Hot Reload), `#25` (Pluggable TTS Providers), `#26` (Persistent Multi-Turn Memory)

---

## 1. Architectural Context & Goals

This project already has a mature dual-runtime architecture:
- **Web Console & Real-Time Voice Proxy**: Node.js / Express (`server.ts`) + React / Vite (`src/`)
- **Telegram Voice Bot Core**: Python 3.11+ asynchronous worker (`telegram-voice-bot/bot/`)
- **Optional Shared Component**: Redis 7 (included in `docker-compose.yml`; Tier-1 1C/1G hosts can run standalone without Redis)

The core goal of this design is to close all remaining gaps in `#22`, `#25`, and `#26` together **without adding a new runtime, exceeding the 1C/1G memory budget, or relaxing any security boundary**.

---

## 2. System Architecture

```mermaid
flowchart LR
    Admin["Admin Browser (Web Console)"] -->|"HTTPS + WEB_API_TOKEN + BotGuard"| Express["Express Server (server.ts)"]
    Express -->|"1. Validate schema & Security Gate"| CfgStore["RuntimeConfig Store"]

    subgraph SyncBus["Sub-Second Sync Bus (< 1s)"]
        CfgStore -->|"Tier-2: SET tvb:runtime_config + PUBLISH tvb:config_reload"| Redis["Redis 7 (128MB LRU)"]
        CfgStore -->|"Tier-1 No-Redis: atomic rename (0600)"| JsonFile["Shared Volume: runtime-config.json"]
    end

    Redis -->|"Pub/Sub push (< 50ms)"| PyCfg["Python RuntimeConfigManager"]
    JsonFile -->|"500ms mtime poll"| PyCfg

    subgraph PyBot["Python Telegram Bot (telegram-voice-bot)"]
        PyCfg -->|"Live allowlist / Whisper / Prompt / Quota"| Handlers["handlers.py & worker.py"]
        PyCfg -->|"Live TTS provider / voice / fallback"| TTS["TTSProvider (Edge / OpenAI / Piper)"]
        TTS -->|"Normalize PCM/WAV -> MP3/OGG"| FFmpeg["Bounded FFmpeg (-threads 1)"]
        Handlers <-->|"L1 LRU + L2 Persistent"| Mem["ConversationStore"]
        Handlers -->|"Every 5s heartbeat + redacted errors"| HB["tvb:bot_heartbeat / bot-heartbeat.json"]
    end

    Mem <-->|"Tier-2 (TTL)"| Redis
    Mem <-->|"Tier-1 fallback (WAL 0600)"| SQLite["STATE_DIR/conversations.sqlite3"]
    HB -->|"GET /api/bot/runtime-status"| Express
```

---

## 3. Architectural Decision Records (ADRs)

### ADR-01: Replace the Draft ASP.NET Core Proposal in Issue #22 with the Existing Node/Express + React Admin Console (Status: ✅ Accepted · 2026-12-29)
- **Context**: The early draft of Issue #22 referenced `.NET`'s `IOptionsMonitor` and Razor Pages, whereas the project's actual primary stack is Python + Node/React.
- **Decision (Formally Approved)**: Do not introduce `.NET` / ASP.NET Core; instead, extend the existing Node/Express + React management console and `RuntimeConfigManager` to satisfy 100% of Issue #22's FR-01, FR-02, FR-03, and NFR-01/02/03 requirements.
- **Rationale**:
  - Avoids carrying an additional 80–150 MB of `.NET` CLR memory overhead on 1C/1G hosts **`[Experience estimate — unbenchmarked]`**.
  - Directly reuses `SecurityGate`, `BotGuard`, `express-rate-limit`, and the redacted UI that have already passed CodeQL / Codacy verification, avoiding re-implementing a second security layer.
  - Preserves a single / streamlined Docker Compose topology without increasing operational complexity.

### ADR-02: Dual-Mode `< 1 second` Zero-Downtime Hot Reload (Redis Pub/Sub Primary Bus + Shared Atomic JSON Fallback)
- **Context**: `bot/config.py` currently reads environment variables only once at module import time; in `docker-compose.yml`, `web` and `telegram-bot` mount separate volumes, preventing configuration sharing.
- **Decision**:
  - **Tier-2 (with Redis)**: Express executes `SET tvb:runtime_config <json>` and `PUBLISH tvb:config_reload <version>`; the Python Bot runs a background async subscriber (with automatic exponential-backoff reconnection + periodic 10-second reconciliation to prevent missed messages), targeting **< 50 ms** latency **`[Experience estimate — unbenchmarked]`**.
  - **Tier-1 (no-Redis single-host / single-container)**: Express and Python share the same `RUNTIME_CONFIG_PATH` (`runtime-config.json`, written atomically via temp file + `fsync` + `rename`, mode `0600`); Python runs a lightweight `500 ms` **`[Configured value]`** `stat().st_mtime_ns` polling loop to reload, targeting **< 600 ms** latency **`[Theoretical estimate: poll interval + file read]`**.
  - **Synchronized `docker-compose.yml` update**: Mount a shared `shared_config` volume on both `web` and `telegram-bot` so they can communicate even when Redis is disabled.
- **Fail-Closed Protection**: If a hot reload encounters corrupted JSON or fails validation, the Python Bot retains its last-known-good configuration and never empties `ALLOWED_USER_IDS` or reverts to an open state.

### ADR-03: L1 Bounded Memory + L2 Pluggable Persistent Memory (Issue #26)
- **Decision**: Preserve `ConversationStore`'s synchronous L1 cache interface (minimizing unnecessary churn) and add lightweight async/sync storage adapters underneath (`MemoryBackend`, `RedisConversationBackend`, `SQLiteConversationBackend`):
  - **Redis Key Schema**: `tvb:conv:{bot_id}:{chat_id}` -> JSON array `[{"role":"user","content":"..."}, ...]`, calling `SET ... EX <CONVERSATION_TTL_SEC>` on every write.
  - **SQLite Schema** (`${STATE_DIR}/conversations.sqlite3`, WAL mode, `chmod 0600`):
    ```sql
    CREATE TABLE IF NOT EXISTS conversations (
        chat_key   TEXT PRIMARY KEY,
        messages   TEXT NOT NULL,
        updated_at REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at);
    ```
  - **Zero-OOM & Disk Caps**: Truncate each message to `<= 2000` characters on write and retain only the latest `max_turns * 2` entries; when SQLite exceeds `max_chats`, delete `ORDER BY updated_at ASC LIMIT (count - max_chats)`.
  - **OWASP LLM04 Anti-Memory-Poisoning**: Every historical record hydrated from Redis / SQLite must re-pass `opencode_client._messages()`'s role allowlist (keeping only `user`/`assistant`) and `screen_user_text` / `screen_assistant_text` before being sent to the LLM.

### ADR-04: Standardized `TTSProvider` Audio Container Contract (Fixing Issue #25 Piper Incompatibility Bug)
- **Root Cause**: The existing `PiperTTSProvider` invokes `piper --output-raw` and emits headerless raw PCM, while `worker.py` (`_concat_mp3`) and `bridge_lib/voice.py` assume all TTS chunks are `.mp3`.
- **Decision**:
  1. Add a read-only property `audio_format: Literal["mp3", "wav"]` (default `"mp3"`) to the `TTSProvider` Protocol.
  2. Update `PiperTTSProvider` to invoke `piper --model <path> --output_file <tmp.wav>` (or stdout WAV) to produce WAV bytes with proper sample-rate/channel headers (declaring `audio_format = "wav"`), avoiding guessing the sample rate (16 kHz / 22.05 kHz) across different Piper voice models.
  3. When `provider.audio_format != "mp3"`, the bounded `ffmpeg` pipeline (`-threads 1`, with the existing semaphore and timeout guard) transcodes/concatenates WAV into standard MP3 before handing it to Telegram `reply.mp3` or the Web player.
  4. Add `TTS_FALLBACK_PROVIDER` (`edge` | `none`, default `edge`) to execute fallback within the remaining timeout budget when the primary engine fails, recording the `tts_fallback_total` metric.

---

## 4. Runtime Config JSON Schema (Strict Allowlist, Zero Secrets)

```json
{
  "version": 12,
  "updatedAt": "2026-12-29T07:20:00Z",
  "allowedUserIds": [700123456],
  "ttsProvider": "edge",
  "ttsVoice": "zh-TW-HsiaoChenNeural",
  "ttsModel": "tts-1",
  "ttsApiBase": "https://api.openai.com/v1",
  "piperModelPath": "",
  "ttsFallbackProvider": "edge",
  "whisperModel": "whisper-large-v3-turbo",
  "whisperLanguage": "zh",
  "conversationMaxTurns": 6,
  "conversationTtlSec": 3600,
  "dailyRequestLimit": 50,
  "customSystemPromptAppendix": ""
}
```

**Fields strictly forbidden from appearing in this schema** (immediately return `HTTP 400` if present):  
`TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ZEN_API_KEY`, `WHISPER_API_KEY`, `TTS_API_KEY`, `WEB_API_TOKEN`, `ADMIN_API_TOKEN`, `BOT_GUARD_SECRET`, `REDIS_URL`.

---

## 5. Trust Boundaries & Security Controls

| Boundary | Risk | Security Control |
|---|---|---|
| Admin UI → `POST /api/bot/config` | Unauthorized allowlist modification or SSRF (`TTS_API_BASE`) | Enforce `protectedApiLimiter` + `requireApiGuard` + `ADMIN_API_TOKEN` (optional) + `BotGuard` + `SecurityGate`; `TTS_API_BASE` rejects non-HTTP(S) schemes and link-local/metadata IPs; `PIPER_MODEL_PATH` rejects `..` and non-allowlisted extensions (must be `.onnx`) |
| `CUSTOM_SYSTEM_PROMPT_APPENDIX` → LLM | Admin accidentally pastes or suffers indirect injection overriding safety rules (OWASP LLM01) | Capped at 500 characters and screened via `detectPromptInjection`; strictly appended inside an `<operator_persona>` block after immutable core system safety rules |
| Python Error Ring Buffer → Admin UI | Error messages accidentally leak tokens / Redis passwords (OWASP A09 / LLM02) | Must pass through `JsonLogFormatter._redact()` before entering the heartbeat ring buffer; capped at 50 entries and 300 characters per entry |
| Redis / SQLite → `ConversationStore` | Tampered persistent history causing memory poisoning (OWASP LLM04) | Re-run `screen_user_text` / `screen_assistant_text` and role allowlist filtering on hydrated history before every LLM request |

---

## 6. Failure Modes & 1C/1G Resource Budget

> ⚠️ Memory figures in the table below are **`[Architectural estimate — unprofiled]`**; entry and concurrency caps are **`[Design Limit]`**.

| Component | Estimated Extra Memory (1C/1G) | Failure Degradation Behavior |
|---|---|---|
| SQLite `conversations.sqlite3` (WAL) | ~2–4 MB **`[Estimated]`** (capped at 100 chats **`[Design Limit]`**) | Automatically falls back to pure L1 memory on I/O error without interrupting replies |
| `RuntimeConfigManager` (500ms `stat` / Redis Pub/Sub) | < 1 MB **`[Estimated]`** | Retains last-known-good configuration on disconnect or corrupt JSON (Fail-Closed) |
| Bot Heartbeat + 50-entry Error Ring Buffer | < 100 KB **`[Estimated]`** | Displays "Telegram Bot Offline" when heartbeat is stale > 20s without affecting Web Bot |
| Piper WAV → MP3 Transcoding | Reuses existing `FFMPEG_CONCURRENCY=1` + `-threads 1` **`[Configured value]`** | Falls back to Edge-TTS or text-only reply per `TTS_FALLBACK_PROVIDER` on Piper or transcoding failure |
