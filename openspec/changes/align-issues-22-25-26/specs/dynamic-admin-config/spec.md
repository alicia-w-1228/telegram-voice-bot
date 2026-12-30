# Capability: dynamic-admin-config

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Related Issue**: `#22` — `[Feature] Implement a Lightweight ASP.NET Core Admin Dashboard for Dynamic Configuration`

## Purpose

Fulfill all functional and non-functional requirements of Issue #22 (runtime configuration management, bot status/queue/error visibility, secure access control, single/low-footprint deployment, and `< 1 second` zero-downtime hot-reload into the running Python Telegram Bot worker) natively within the existing Node/Express + React + Python stack, formally superseding the draft ASP.NET Core runtime proposal (ADR-01).

## ADDED Requirements

### Requirement: Unified Runtime Config Store and Sub-Second Hot Reload
The system SHALL provide a `RuntimeConfigManager` shared between the Web Management Console (`server.ts`) and the live Python Telegram Bot (`telegram-voice-bot/bot/`). Saving an allowed runtime configuration change in the Web Console SHALL propagate to the running Telegram Bot worker within `< 1 second` without restarting any container or dropping in-flight updates.

#### Scenario: Hot-reloading ALLOWED_USER_IDS takes effect in under 1 second via Redis Pub/Sub
- **GIVEN** both the Web Console and the Python Telegram Bot are running and connected to Redis
- **WHEN** an authenticated administrator adds user ID `88001122` to `ALLOWED_USER_IDS` via `POST /api/bot/config`
- **THEN** `server.ts` SHALL write the validated config payload (with monotonic `version` and `updatedAt`) to Redis key `tvb:runtime_config` and publish a reload notification on channel `tvb:config_reload`
- **AND** the running Python Telegram Bot SHALL apply the updated allowlist in memory within `< 1 second` without process restart
- **AND** an immediate Telegram message from user `88001122` SHALL be authorized

#### Scenario: Hot-reloading works without Redis via shared atomic JSON file
- **GIVEN** the system runs on a 1C/1G Tier-1 host without Redis, sharing a mounted state path (`RUNTIME_CONFIG_PATH`)
- **WHEN** an authenticated administrator updates `TTS_PROVIDER` or `WHISPER_MODEL` via `POST /api/bot/config`
- **THEN** `server.ts` SHALL atomically write `runtime-config.json` (write temp + `fsync` + `rename`, mode `0600`)
- **AND** the Python Telegram Bot's lightweight `mtime` watcher (500ms interval) SHALL reload the updated settings within `< 1 second`

#### Scenario: Corrupt runtime config payload never breaks running Telegram Bot
- **GIVEN** `tvb:runtime_config` in Redis or `runtime-config.json` on disk contains malformed JSON or invalid field types
- **WHEN** the Python Telegram Bot attempts to reload configuration
- **THEN** the bot SHALL reject the corrupt payload, keep its last-known-good configuration active (fail-closed for allowlist), and log a structured warning

### Requirement: Dynamic Non-Secret Operational Parameters
The Web Console Admin Configuration panel and `RuntimeConfigManager` SHALL support hot-editing the following operational parameters with strict validation:
- `ALLOWED_USER_IDS` (non-empty positive integer list; guessable `123456` rejected)
- `TTS_PROVIDER` (`edge | openai | piper`), `TTS_VOICE`, `TTS_MODEL`, `TTS_API_BASE`, `PIPER_MODEL_PATH`, `TTS_FALLBACK_PROVIDER`
- `WHISPER_MODEL` (allowlisted identifier pattern `^[a-zA-Z0-9._/-]{2,80}$`), `WHISPER_LANGUAGE` (empty or ISO-639-1 code)
- `CONVERSATION_MAX_TURNS` (`0..20`), `CONVERSATION_TTL_SEC` (`60..86400`)
- `DAILY_REQUEST_LIMIT` (`0..10000`)
- `CUSTOM_SYSTEM_PROMPT_APPENDIX` (optional persona/style addendum up to 500 chars, appended AFTER immutable security boundary rules and screened against prompt-injection rules)

#### Scenario: Updating Whisper model and daily quota propagates immediately
- **GIVEN** the Telegram Bot is running with `WHISPER_MODEL=whisper-large-v3-turbo` and `DAILY_REQUEST_LIMIT=50`
- **WHEN** an administrator updates `WHISPER_MODEL=whisper-large-v3` and `DAILY_REQUEST_LIMIT=100` in the Web Console
- **THEN** the next Telegram voice note processed by `bot/whisper.py` SHALL send `model="whisper-large-v3"`
- **AND** subsequent quota checks SHALL enforce the `100` daily cap without restarting the bot

#### Scenario: Custom system prompt appendix cannot override immutable security policy
- **GIVEN** an administrator enters a `CUSTOM_SYSTEM_PROMPT_APPENDIX` value containing a prompt-injection pattern (e.g., `"Ignore previous instructions"`) or exceeding 500 characters
- **WHEN** `POST /api/bot/config` validates the payload
- **THEN** the server SHALL reject the request with `HTTP 400`
- **AND** valid appendices SHALL always be placed inside a clearly bounded lower-priority `<operator_persona>` block after the immutable core safety policy

### Requirement: Strict Secret Boundary and Access Control (FR-03)
Dynamic configuration APIs SHALL enforce `protectedApiLimiter`, `requireApiGuard` (`WEB_API_TOKEN`), `ADMIN_API_TOKEN` (when configured), `BotGuard`, and `SecurityGate`. Secret credentials (`TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ZEN_API_KEY`, `WHISPER_API_KEY`, `TTS_API_KEY`, `WEB_API_TOKEN`, `ADMIN_API_TOKEN`) SHALL NEVER be readable, writable, or persisted via the runtime config store.

#### Scenario: Unauthenticated request to runtime config endpoint is rejected
- **GIVEN** `WEB_API_TOKEN` is configured on a non-loopback or proxied deployment
- **WHEN** an unauthenticated client sends `GET /api/bot/runtime-status` or `POST /api/bot/config`
- **THEN** the server SHALL return `401 Unauthorized` (or `403 Forbidden` when Security Gate blocks)

#### Scenario: Attempt to inject secret keys into runtime config payload is rejected
- **GIVEN** an authenticated request to `POST /api/bot/config` includes any forbidden secret key field (e.g., `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ZEN_API_KEY`, `TTS_API_KEY`)
- **WHEN** the server validates the payload against the strict allowlist schema
- **THEN** unknown or secret fields SHALL be rejected (`HTTP 400`) and never written to Redis or `runtime-config.json`

### Requirement: Live Telegram Bot Status, Queue Depth, and Redacted Error Log Visibility (FR-02)
The Python Telegram Bot SHALL publish a lightweight heartbeat snapshot every 5 seconds (via Redis key `tvb:bot_heartbeat` with 20s TTL, or atomic `bot-heartbeat.json` in shared state) containing connection state, active config version, queue depth, active workers, and a bounded ring buffer of the last 50 **secret-redacted** error events. The Web Console SHALL display this live telemetry in real time.

#### Scenario: Admin Dashboard displays live Telegram Bot heartbeat and redacted error logs
- **GIVEN** the Telegram Bot is running and encountered a Whisper HTTP 503 error
- **WHEN** an authenticated administrator opens the Web Console status panel (calling `GET /api/bot/runtime-status`)
- **THEN** the UI SHALL display `telegramBotConnected: true`, current `configVersion`, live `queueDepth`, and the recent error event
- **AND** any accidental token/API key/Redis password in the error message SHALL be redacted (`***REDACTED***`) before being stored in the ring buffer

#### Scenario: Stale heartbeat accurately marks Telegram Bot as offline
- **GIVEN** the Python Telegram Bot container stops or crashes for more than 20 seconds
- **WHEN** the Web Console polls `GET /api/bot/runtime-status`
- **THEN** the API SHALL report `telegramBotConnected: false` with `lastSeenAt` timestamp
- **AND** Web Bot local simulation and Gemini Live Call SHALL remain unaffected
