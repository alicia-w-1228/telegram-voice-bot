# Tasks: Align Open Issues #22, #25, and #26

> 🌐 **Language**: **English** | [繁體中文](./tasks.md)

> **Change ID**: `align-issues-22-25-26`  
> **Workflow**: OpenSpec `spec-driven` (confirm `proposal.md`, `specs/*/spec.md`, and `design.md` before entering the implementation `apply` phase)

---

## Phase 1: Persistent Conversation Memory (Issue #26)
- [x] **1.1** Add `CONVERSATION_STORAGE` (`auto|redis|sqlite|memory`, default `auto`) to `telegram-voice-bot/bot/config.py` and validate that unrecognized values safely fall back to `memory` (`Completed: 2026-12-29`).
- [x] **1.2** Implement the L2 persistence interface along with `RedisConversationBackend` (key `tvb:conv:{bot_id}:{chat_id}` + TTL) and `SQLiteConversationBackend` (`${STATE_DIR}/conversations.sqlite3`, WAL mode, POSIX `0600`, `max_chats` LRU eviction) in `telegram-voice-bot/bot/memory.py` (`Completed: 2026-12-29`).
- [x] **1.3** Integrate `ConversationStore` startup/read hydration, write synchronization, dual-layer `/reset` clearing, automatic L2-failure degradation to L1 memory, and Prometheus counter metrics (`Completed: 2026-12-29`).
- [x] **1.4** Add unit tests in `telegram-voice-bot/tests/test_memory_persistence.py` covering restart hydration, TTL expiration cleanup, `max_turns`/`max_chats` bounds, persistent `/reset` deletion, Redis failure degradation, and tampered history role re-filtering (OWASP LLM04) (`Completed: 2026-12-29`).

## Phase 2: Pluggable TTS Provider Hardening (Issue #25)
- [x] **2.1** Add the `audio_format` property to `TTSProvider` in `telegram-voice-bot/bot/tts_provider.py` and fix `PiperTTSProvider` (output headered WAV and validate `.onnx` paths against directory traversal) (`Completed: 2026-12-29`).
- [x] **2.2** Update the audio concatenation pipelines in `telegram-voice-bot/bot/worker.py` and `bridge_lib/voice.py` to uniformly normalize non-MP3 (WAV) output into playable MP3 via bounded `ffmpeg -threads 1` (`Completed: 2026-12-29`).
- [x] **2.3** Add the `TTS_FALLBACK_PROVIDER` (`edge|none`) fallback degradation chain and `tts_fallback_total` Prometheus metric (`Completed: 2026-12-29`).
- [x] **2.4** Add the protected endpoint `GET /api/bot/tts/probe` in `server.ts` (reporting `edge`/`openai`/`piper` readiness and missing prerequisites with zero secret leakage), and add anti-SSRF validation for `TTS_API_BASE` plus pre-switch readiness checks in `POST /api/bot/config` (`Completed: 2026-12-29`).
- [x] **2.5** Update the settings panel in `src/components/BotLiveConsole.tsx` to add `TTS_MODEL`, `TTS_API_BASE`, `PIPER_MODEL_PATH`, `TTS_FALLBACK_PROVIDER`, and per-provider readiness status indicators (`Completed: 2026-12-29`).
- [x] **2.6** Add dual-stack tests: Python `test_tts_provider.py` (covering Piper WAV normalization, path-traversal rejection, and fallback degradation) and Node `tests/unit/tts-probe.test.ts` (covering zero-leakage probes and SSRF blocking) (`Completed: 2026-12-29`).

## Phase 3: Dynamic Admin Config & Sub-Second Hot Reload (Issue #22)
- [x] **3.1** Create `telegram-voice-bot/bot/runtime_config.py` (`RuntimeConfigManager`): support dual-mode hot reload via Redis `tvb:runtime_config` + Pub/Sub `tvb:config_reload` subscription, and `runtime-config.json` (500ms `mtime` polling) when Redis is absent, retaining the last-known-good config on corrupt payloads (Fail-Closed) (`Completed: 2026-12-29`).
- [x] **3.2** Update `handlers.py` (`ALLOWED_USER_IDS`), `worker.py` (TTS / memory / daily quota), `whisper.py` (`WHISPER_MODEL`, `WHISPER_LANGUAGE`), and `opencode_client.py` (`<operator_persona>` addendum) to read live values from `RuntimeConfigManager`, removing stale import-time static bindings (`Completed: 2026-12-29`).
- [x] **3.3** Add a 5-second periodic heartbeat snapshot (`tvb:bot_heartbeat` / `bot-heartbeat.json`) and a bounded ring buffer of up to 50 recent errors redacted via `_redact()` in `telegram-voice-bot/bot/observability.py` and `main.py` (`Completed: 2026-12-29`).
- [x] **3.4** Create `server/runtimeConfigStore.ts` and update `server.ts`: harden `POST /api/bot/config` with strict allowlist validation (explicitly rejecting all secret fields and screening `CUSTOM_SYSTEM_PROMPT_APPENDIX` against prompt injection), write to the sync bus (Redis + atomic file), and add `GET /api/bot/runtime-status` (`Completed: 2026-12-29`).
- [x] **3.5** Update `src/components/BotLiveConsole.tsx` and `src/components/SystemResourcesPanel.tsx`: add dynamic parameter editor fields and display live Telegram Bot connection status / applied config version / redacted error log panel (`Completed: 2026-12-29`).
- [x] **3.6** Update `docker-compose.yml` to mount the shared `shared_config` volume and verify that a single `docker compose up` coordinates both Web and Telegram Bot (`Completed: 2026-12-29`).
- [x] **3.7** Add dual-stack integration and security tests: `telegram-voice-bot/tests/test_runtime_config_hot_reload.py` (verifying `< 1s` hot reload, Fail-Closed on corrupt config, and heartbeat redaction) and Node `tests/unit/runtime-config.test.ts` (verifying strict allowlist rejection of secret fields, prompt-injection prevention, and unauthorized rejection) (`Completed: 2026-12-29`).

## Phase 4: Verification, Docs & Issue Closure
- [x] **4.1** Run the full dual-stack test and static-analysis suite: `pytest` (418 tests), `ruff check`, `ruff format --check`, `mypy`, `bandit`, `lizard`, `npm run lint`, `npm run build`, `npm run test:guard`, `npm run test:unit` (141 tests), and a `NODE_ENV=production npm start` startup smoke test (`Completed: 2026-12-29`).
- [x] **4.2** Synchronize documentation updates across `README.md`, `README.zh-TW.md`, `docs/測試覆蓋矩陣.md`, `telegram-voice-bot/Spec_bot_management_web.md` (marking ADR-01 as formally accepted), and `docs/TODO.md` (`Completed: 2026-12-29`).
- [x] **4.3** Create PRs (#110, #111, #122, #126, and the closing documentation PR), merge into `main` after passing all GitHub Actions / CodeQL / Codacy checks, and close GitHub Issues `#22`, `#25`, and `#26` with implementation and verification records (`Completed: 2026-12-29`).
