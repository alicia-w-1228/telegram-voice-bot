# Proposal: Align Open Issues #22, #25, and #26 into Production Architecture

> 🌐 **Language**: **English** | [繁體中文](./proposal.md)

> **Change ID**: `align-issues-22-25-26`  
> **Created**: `2026-12-29`  
> **Baseline Commit**: `main @ 8ef8e71` (`v2.2.0` + PR #103 doc sync + PR #104 Email/ZIP removal)  
> **Related GitHub Issues**: `#22`, `#25`, `#26`

---

## Why

The project currently has **3 OPEN GitHub Issues** (`#22`, `#25`, `#26`). After reviewing the actual code on the `main` branch line by line, all three requirements are in a state where **"the foundational scaffolding is implemented, but key delivery criteria are not yet closed out"**:

| Issue | Title | Current Progress | Actual Gap Against Original Issue Requirements |
|---|---|---|---|
| **#26** | `[feature]無對話記憶（Stateless）限制` | 🟡 ~65% | `ConversationStore` on the Telegram Bot side (`telegram-voice-bot/bot/memory.py`) is currently a **pure in-memory `OrderedDict`**; conversation memory resets to zero immediately after a container or service restart, falling short of the issue's required **"persistent storage design"** (Redis / local SQLite fallback). |
| **#25** | `[feature]未來可預留 OpenAI TTS 或本機 Piper 的切換介面` | 🟡 ~70% | The `TTSProvider` abstraction (`EdgeTTSProvider`, `OpenAITTSProvider`, `PiperTTSProvider`) already exists, but **3 production gaps** remain:<br>1. **Piper audio format incompatibility bug**: `PiperTTSProvider` outputs headerless raw PCM via `--output-raw`, whereas downstream `worker.py` / `bridge_lib/voice.py` feed `.mp3` into `ffmpeg -f concat` and return `reply.mp3`, causing playback/transcoding failures when switching to Piper.<br>2. **Incomplete Web settings panel parameters**: The UI cannot configure `TTS_MODEL`, `TTS_API_BASE`, or `PIPER_MODEL_PATH`, and lacks a pre-switch health check (whether `piper` / model file / `TTS_API_KEY` is installed or configured).<br>3. **Missing runtime fallback degradation chain**: No optional automatic fallback to Edge-TTS is provided when the primary engine (OpenAI / Piper) fails. |
| **#22** | `[Feature] Implement a Lightweight ASP.NET Core Admin Dashboard for Dynamic Configuration` | 🟡 ~60% | The project already includes a full Node/Express + React management console (Web Bot, System Resources, Compliance, Security Gate), but **4 gaps** remain against the core requirements of Issue #22:<br>1. **Tech stack divergence requires formal resolution**: The issue draft proposed ASP.NET Core, while the existing system uses Python + Node/React; introducing `.NET` as a third runtime on a 1C/1G host would violate NFR-01 / NFR-03.<br>2. **Missing `< 1 second` zero-downtime hot reload (NFR-02)**: Python's `telegram-voice-bot/bot/config.py` reads `os.environ` only once at startup; changing the allowlist, `TTS_PROVIDER`, or other settings in the Web Console **does not synchronize in real time to the running Telegram Bot worker**.<br>3. **Missing several dynamic parameters (FR-01)**: Hot-editing is not yet exposed for `WHISPER_MODEL`, `WHISPER_LANGUAGE`, `SYSTEM_PROMPT` (protected by security boundaries), or `DAILY_REQUEST_LIMIT`.<br>4. **Missing live Telegram Bot connection status and redacted error log view (FR-02)**. |

Without closing these 3 gaps, we cannot honestly close `#22`, `#25`, and `#26`, and users in real deployments will continue to experience friction such as "settings changes do not take effect", "the bot loses memory on restart", and "selecting Piper produces no audio".

---

## What Changes

This change proposal integrates 3 complementary system capabilities to close `#22`, `#25`, and `#26` in one cohesive effort with minimal memory overhead and zero additional runtimes:

1. **Persistent Multi-Turn Conversation Memory (`persistent-conversation-memory`, corresponding to Issue #26)**
   - Retain the existing `ConversationStore` as an L1 bounded in-memory cache and add a pluggable **L2 persistent storage layer** (`CONVERSATION_STORAGE=auto|redis|sqlite|memory`).
   - Write to TTL-bounded Redis keys (`tvb:conv:{bot_id}:{chat_id}`) when Redis is available; automatically fall back to `STATE_DIR/conversations.sqlite3` (WAL mode, periodic cleanup of expired rows, and `MAX_CHATS` cap) on 1C/1G hosts without Redis.
   - Preserve Zero-OOM bounds, synchronized dual-layer `/reset` clearing, and safe fallback to pure in-memory operation during persistence failures (without interrupting conversations).

2. **Complete Pluggable TTS Provider Interface and Audio Normalization (`pluggable-tts-provider`, corresponding to Issue #25)**
   - Fix the `PiperTTSProvider` audio container incompatibility: explicitly declare provider output formats (`mp3` / `wav` / `pcm_s16le`) and normalize audio uniformly through the existing bounded `ffmpeg` pipeline into standard audio playable by both Telegram and browsers (`.mp3` / `.ogg`).
   - Add non-secret runtime provider configuration fields (`TTS_MODEL`, `TTS_API_BASE`, `PIPER_MODEL_PATH` with path allowlist validation) and a `GET /api/bot/tts/probe` readiness probe API (returning only readiness status and missing prerequisites, never secret key values).
   - Add a configurable fallback degradation policy (`TTS_FALLBACK_PROVIDER=edge|none`) that automatically degrades when OpenAI / Piper times out or fails, and records per-provider Prometheus metrics.

3. **Unified Lightweight Admin Dashboard and `< 1 second` Zero-Downtime Hot Reload (`dynamic-admin-config`, corresponding to Issue #22)**
   - **Architecture Decision (ADR-01)**: Formally supersede the draft ASP.NET Core proposal with the existing **Node/Express + React management console**, achieving streamlined single/dual-container deployment and low 1C/1G memory footprint (satisfying NFR-01 and NFR-03).
   - **Zero-Downtime Hot-Reload Bus (NFR-02)**: Introduce `RuntimeConfigManager` (Redis Hash `tvb:runtime_config` + Redis Pub/Sub channel `tvb:config_reload`; falling back to shared-volume atomic `runtime-config.json` writes + lightweight 500ms `mtime` polling when Redis is unavailable), allowing admin console updates to the allowlist, TTS, Whisper, System Prompt addendum, and daily quota to **take effect in `< 1 second` inside the running Python Telegram Bot worker** without restarting containers.
   - **Uncompromised Security Boundaries (FR-03)**: All hot-reload configuration routes enforce `WEB_API_TOKEN` + `ADMIN_API_TOKEN` (optional hardening) + `SecurityGate` + `BotGuard`; **API keys and secrets (`TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ZEN_API_KEY`, `TTS_API_KEY`) are strictly prohibited from being read/written via dynamic configuration or persisted to Redis**; dynamic allowlist updates strictly enforce Fail-Closed rules (empty lists or guessable `123456` are always rejected).
   - **Live Operational Status & Redacted Error Logs (FR-02)**: The Python Telegram Bot periodically publishes a heartbeat and a ring buffer of the last 50 **redacted** error events, enabling operators to inspect connection status, queue depth, and error records directly in the Admin Console without shelling into containers.

---

## Affected Capabilities

- `openspec/changes/align-issues-22-25-26/specs/persistent-conversation-memory/spec.md` (**ADDED** — Issue #26)
- `openspec/changes/align-issues-22-25-26/specs/pluggable-tts-provider/spec.md` (**ADDED** — Issue #25)
- `openspec/changes/align-issues-22-25-26/specs/dynamic-admin-config/spec.md` (**ADDED** — Issue #22)

---

## Non-Goals (Explicitly Out of Scope)

- **Do not introduce ASP.NET Core / .NET runtime**: Avoid adding a third language runtime and memory overhead on 1C/1G hosts (see `design.md` ADR-01).
- **Do not edit or display any API keys / secrets in the Web Admin Console**: All secrets remain managed exclusively via the host `.env` file (mode `0600`) to prevent credential exposure through XSS or operator error.
- **Do not add a multi-user account registration / login system**: This project is scoped as a single-operator / trusted-allowlist self-hosted console; any future multi-user real-time voice platform (mini LINE) will be developed as a separate project.
- **Do not implement the 4 additional OWASP hardening items in this change** (CSP/HSTS, `maxOutputTokens`, Python-side LLM output secret masking): These can be tracked in a separate OpenSpec Change or folded into a subsequent phase upon confirmation.
