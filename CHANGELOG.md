# Changelog

> 🌐 **Language**: **English** | [繁體中文](./CHANGELOG.zh-TW.md)

All notable changes to **Telegram & Web AI Voice Bot** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased] — `v2.3.1` Pre-Release Cycle (Verification Bundles on `preview/v2.3.1-rc.*`)

> See also the structured root/subpackage update logs: [`VERSION_UPDATE.en.md`](./VERSION_UPDATE.en.md) ([繁體中文](./VERSION_UPDATE.md)) and formal OpenSpec ADRs under [`openspec/README.md`](./openspec/README.md).

### Added (v2.3.1 Pre-Release)
- **Native Anthropic Claude Messages API (Zero Extra SDKs, Both Web & Telegram Bots)**: Added native `POST /v1/messages` support on Web Bot (`server/llmProvider.ts`, `LLM_PROVIDER=anthropic|claude`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_PROMPT_CACHE`, `ANTHROPIC_WORKSPACE_ID`, configurable `LLM_TIMEOUT_MS`) and Python Telegram Bot (`bot/opencode_client.py`, `ZEN_PROVIDER=anthropic|claude`, full SSE `content_block_delta` streaming), plus `sk-ant-` pre-commit blocking, widened 140-char SSE secret holdback, and `main.py` log redaction (0 new npm/pip packages; 176 Node + 424 Python unit tests passing).
- **Pluggable Web LLM Provider & Zero-Key Local Ollama (`server/llmProvider.ts`, PR `#160`)**: Decoupled Web Bot text chat from Google Gemini lock-in — supports any OpenAI-compatible API (`LLM_PROVIDER=openai`, `LLM_API_BASE`, `LLM_API_KEY`, `LLM_MODEL`), zero-key local Ollama/vLLM (`http://127.0.0.1:11434/v1`), or Google Gemini, with strict SSRF validation on `LLM_API_BASE` and clear **Feature × API Key Matrix** docs scoping `GEMINI_API_KEY` to Live Voice & Web Gemini STT only.
- **Persistent Multi-Turn Memory, Pluggable TTS & Sub-Second Dynamic Admin Hot-Reload (`openspec/changes/align-issues-22-25-26/`, PRs `#109`–`#126`, Issues `#22`, `#25`, `#26`)**: Added `CONVERSATION_STORAGE=auto|redis|sqlite|memory` (Redis TTL / SQLite WAL `0600`), fixed `PiperTTSProvider` WAV→MP3 normalization + `TTS_FALLBACK_PROVIDER` + zero-secret `GET /api/bot/tts/probe`, and shipped `RuntimeConfigManager` (< 1s Redis Pub/Sub + 500ms atomic `0600` JSON hot-reload) with 5s redacted Telegram Bot heartbeat diagnostics (`GET /api/bot/runtime-status`).
- **100% Bilingual Documentation Parity & OpenSpec Archive (PRs `#159`, `#161`)**: Achieved full EN ↔ Traditional Chinese parity across all documentation pairs, bundled both `INSTALL.md` and `INSTALL.en.md` at archive root in `.github/workflows/release.yml`, archived `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/` (ADR-01–05), and drafted the awaiting-approval OpenSpec `openspec/changes/non-llm-audio-transcription/`.

### Security & Hardening (v2.3.1 Pre-Release)
- **BotGuard Hardening & Dual HTTP 429 Rate Limits (PR `#147`, Issue `#146`)**: Removed the privileged `human` risk-scoring bypass (uniform 300s `browser` token scope), enforced non-automated UA + HMAC + SHA-256 PoW across all challenge modes, added per-IP challenge throttling (12 req/min) and per-token usage rate limits (60 req/min, 20 mutating req/min), and documented BotGuard as anti-scraper friction rather than authentication.
- **OWASP Web + LLM Controls (`server/owaspHeaders.ts`, `opencode_client.py`, PR `#110`)**: Enforced CSP/HSTS headers, bounded `maxOutputTokens`, Python `<user_message>` delimiters, and cross-chunk stream secret/system-prompt canary interception.
- **Auth Key Compatibility, PII Hygiene & Lockfile Discipline (PRs `#131`, `#137`, `#142`, `#144`, `#145`, `#149`, `#151`)**: Supported `AQ.` Gemini auth keys (`^[A-Za-z0-9._-]{20,}$`) + cross-language redaction, standardized Telegram User ID PII warnings, added reverse-proxy WebSocket `Origin` validation & dedicated `LIVE_SYSTEM_INSTRUCTION`, removed unused Email/ZIP + `firebase` (147 packages) and `bun.lock`, and synced Python `uv` hash lockfiles.

## [2.2.0] - 2026-12-29

### Added & Hardened
- **Audit Gap Closure & Expanded TDD Coverage (`promptGuard.ts`, `observability.ts`, `sbomAndSupplierService.ts`, `tests/unit/bot-guard.test.ts`, `tests/unit/observability.test.ts`)**:
  - Closed the documented Telegram bot token output-redaction gap in `sanitizeBotOutput()` and added Telegram bot token + `redis://` URL credential redaction to structured JSON logs (`observability.ts`).
  - Masked Redis endpoint summaries in the Compliance supplier inventory (`local-redis` / `remote-redis (masked)`) and removed the final legacy `RepoFetch` string from `src/App.tsx`.
  - Added TDD unit test suites for Web BotGuard (`bot-guard.test.ts`: AES-256-GCM tokens, challenges, honeypot quarantine) and Observability (`observability.test.ts`: W3C TraceContext, recursive log redaction, Prometheus exposition), bringing Node unit tests to **127** (and total automated unit tests to **521**).
- **UI Privacy Masking & Picture-First Visual User Guide (`src/components/BotLiveConsole.tsx`, `server.ts`, `src/components/SystemResourcesPanel.tsx`, `index.html`, `docs/USER_GUIDE_VISUAL.md`)**:
  - Masked `ALLOWED_USER_IDS` in Config (password field with explicit show/hide toggle), masked Chat `ID` input (`type="password"`), masked chat bubble `uid` badges (`uid=***` / `***321`), and masked Redis target endpoints (`local-redis` / `remote-redis (masked)`) so screenshots and live sessions never leak user IDs or internal network addresses.
  - Updated `index.html` title/meta to `Web Voice Bot — AI Voice Assistant Console` and added a sanitized picture-first visual guide (`docs/USER_GUIDE_VISUAL.md`, bundled into both Linux & Windows release archives).
- **CodeQL Security Scanning Remediation (`server.ts`, `server/voiceInputGuard.ts`, `src/services/github/githubUrlAndTreeUtils.ts`, `src/components/LiveVoicePanel.tsx`)**:
  - **Parameter-Tampering Type Confusion (Critical ×4)**: Added strict ingress guards (`toStrictAudioBuffer`, `extractStrictString`, `parseVoiceBase64Buffer`) rejecting tampered strings/arrays/objects and switched audio buffer sizing to `Buffer.byteLength`.
  - **Standard Express Rate Limiting (High)**: Mounted `express-rate-limit` (`globalRateLimiter` and `protectedApiLimiter`) ahead of all non-liveness routes, authorization middlewares (`requireNetworkAuth`, `requireApiGuard`, `botGuardMiddleware`), file downloads, and production SPA `sendFile` fallback.
  - **Strict GitHub URL Parsing (High)**: Replaced `.includes('github.com')` substring check with dot-free GitHub owner syntax in `parseGitHubUrl()` and strict hostname verification.
  - **Cryptographic IDs & TDD Coverage**: Replaced `Math.random()` transcript IDs with `crypto.randomUUID()` and added `tests/unit/codeql-hardening.test.ts`.
- **Frontend Bundle Lazy-Loading (`src/services/github.ts`)**: Dynamically imports `jszip` only inside `downloadFilesAsZip()`, trimming ~96 KB from the initial Web UI JS bundle.
- **Redis Quota & Distributed Lease Accuracy (`telegram-voice-bot/bot/redis_client.py`, `bridge_lib/admin_commands.py`)**:
  - Updated `_QUOTA_SCRIPT` to check `current >= limit` before `INCR` so rejected requests never inflate daily counters.
  - Switched distributed semaphore Lua scripts (`_SEM_ACQUIRE_SCRIPT`, `_SEM_RENEW_SCRIPT`, `_SEM_COUNT_SCRIPT`) to Redis server `TIME` (guarded with `redis.replicate_commands()`) to eliminate cross-node NTP clock skew.
  - Added read-only `check_redis_health()` using `PING` and switched `cmd_status()` to use it so status polling never burns user `12345`'s daily quota.
- **Observability HTTP Server Slowloris Defense (`telegram-voice-bot/bot/observability.py`)**: Bounded concurrent connections via `asyncio.Semaphore(32)`, capped readline buffer at 16 KB, enforced a single 2.0s total deadline and 64-line ceiling across all HTTP headers, bounded `writer.drain()`, and added `X-Content-Type-Options: nosniff` + `Cache-Control: no-store`.
- **Corrupt State Preservation (`bridge_lib/botstate.py`)**: Backs up unreadable `live-state.json` to `live-state.json.corrupt.<timestamp>` before resetting to defaults so operator history is never silently overwritten.
- **Profile-Adaptive HTTP Connection Pool (`telegram-voice-bot/bot/http_client.py`)**: Scales `httpx.Limits` dynamically (`10/5` on 1C/1G constrained hosts vs `max(20, bot_workers * 4)` on Tier-2) with granular `httpx.Timeout(connect=10s, read=timeout, write=30s, pool=10s)`.

## [2.1.0] - 2026-12-28

### Added
- **Backend-Enforced Fail-Closed Security Gate (`server/securityGate.ts`, `GET /api/security/gate`, `src/components/SecurityGatePanel.tsx`)**:
  - **Startup Hard Block (exit 1)**: Server refuses to start if `.env` has group/world permissions on POSIX (`!= 0600`), if `.env` is tracked by Git, if `HOST` is non-loopback or `TRUST_PROXY=1` without a strong 32+ char high-entropy `WEB_API_TOKEN`, if `WEB_API_TOKEN`/`ADMIN_API_TOKEN` is weak, if `BOT_GUARD_ENABLED=false` on non-loopback/proxied hosts, if `GEMINI_API_KEY` is a placeholder, or if `ALLOWED_USER_IDS` contains the banned guessable ID `123456`.
  - **Runtime Backend Blocking (HTTP 403)**: Protected AI/voice endpoints (`/api/bot/chat`, `/api/bot/voice`, `/api/bot/voice-stream`, `/api/bot/live-ticket`, `/api/bot/live-ws`) enforce the backend security gate on every request (including mandatory `ALLOWED_USER_IDS` and HTTPS `APP_URL` for remote hosts), and the Web UI locks the console behind `SecurityGatePanel` until the backend gate passes.
  - **Enforced Launchers & Python Preflight**: `start-linux.sh`, `start-win11.ps1`, `scripts/doctor.mjs`, and `telegram-voice-bot/main.py` now hard-fail if mandatory security invariants are unmet (no skipping `ALLOWED_USER_IDS`, strict `.env` `0600` check on POSIX).
  - **Tests & Negative Release Smoke Tests**: Added `tests/unit/security-gate.test.ts`, Python preflight security gate tests in `telegram-voice-bot/tests/test_main.py`, and negative startup-refusal checks in `.github/workflows/release.yml`.

## [2.0.0] - 2026-12-28

### Added
- **Official Linux & Windows Release Packages**: Upgraded `.github/workflows/release.yml` to build and live-verify platform-specific packages (`telegram-voice-bot-v2.0.0-linux.tar.gz` and `telegram-voice-bot-v2.0.0-windows.zip`) with pre-built `dist/`, platform-tailored `INSTALL.md`, `Start-Windows.bat` launcher, `SHA256SUMS.txt`, and CycloneDX SBOMs; hardened `start-linux.sh` and `start-win11.ps1` with Node 22+, hash-verified `requirements.lock`, `.env` owner-only permissions (`chmod 600` / Windows NTFS `icacls`), and interactive `ALLOWED_USER_IDS` setup.
- **Gemini Live API Real-Time Bidirectional Voice Mode**: Added zero-dependency RFC 6455 WebSocket server (`server/live/wsServer.ts`), server-side Gemini Live proxy (`server/live/geminiLiveProxy.ts`, default `gemini-live-1`, configurable via `GEMINI_LIVE_MODEL`), single-use IP-bound ticket handshake (`POST /api/bot/live-ticket` + `Sec-WebSocket-Protocol` + same-origin check), browser `AudioWorklet` 16 kHz PCM capture + gapless 24 kHz PCM player with instant Barge-in (`src/services/liveVoiceAudio.ts`, `src/components/LiveVoicePanel.tsx`), and unit/loopback integration tests (`tests/unit/live-voice.test.ts`).
- **Stateless AI PR Code Review**: Replaced the external CLI workflow with a tool-less, hash-verified Python reviewer (`.github/scripts/code_review.py` + `.github/workflows/ai-code-review.yml`) supporting Gemini (`GEMINI_API_KEY` / `GOOGLE_API_KEY`) and OpenAI-compatible providers (`AI_REVIEW_API_KEY` + `AI_REVIEW_API_BASE` + `AI_REVIEW_MODEL`), with graceful skip when keys are absent or expired.
- **Security Operations Baseline & Codacy Config**: Added bilingual pre-deployment checklist (`docs/SECURITY_CHECKLIST.md`) and tuned `.codacy.yml` exclusions for lockfiles and generated files.
- **One-Command Docker Deployment**: Added multi-stage non-root `Dockerfile`, lightweight `telegram-voice-bot/Dockerfile`, `docker-compose.yml` (Web Console + Redis + optional `--profile telegram` bot), and `.dockerignore`.
- **Open-Source Presentation & Community Kit**: Added English-first `README.md` with hero banner, Mermaid architecture diagram, feature comparison matrix, 1-to-1 synchronized `README.zh-TW.md`, root MIT `LICENSE`, and GitHub Issue Form templates.
- **Node Graceful Shutdown & Security Headers**: Added `SIGTERM`/`SIGINT` server draining (including live WebSocket session teardown), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy` headers, plus scoped JSON body limits (`256kb` default, `25mb` voice-only).
- **Frontend Code Splitting**: Added `React.lazy` + `<Suspense>` for secondary tabs (`LiveVoicePanel`, `SystemResourcesPanel`, `CompliancePanel`, `LoadTestReportPanel`, `EmailDeliveryPanel`), unified `<ErrorBoundary>` coverage, and enabled React `<StrictMode>`.

### Fixed
- **Bridge State Security & Integrity (P0)**: Prevented client-supplied `dayKey` from triggering global retention wipes across all bots/users (`bridge_lib/botstate.py`, `bridge_lib/chat_commands.py`).
- **Telegram Duplicate Final Reply (P0)**: Tracked last streamed text and handled `BadRequest("Message is not modified")` as a no-op instead of sending a duplicate final message (`bot/worker.py`). Also respected Telegram `RetryAfter` during streaming edits.
- **Unintended Voice Upload on Unmount (P0)**: Cancelled and detached `MediaRecorder` handlers during unmount cleanup in `BotLiveConsole.tsx` so switching tabs mid-recording never uploads partial audio.
- **Double-Counted FFmpeg Metrics (P0)**: Removed duplicate `ffmpegQueueLength.inc()/dec()` wrapping in `server.ts`.
- **Recursive Log Redaction (P1)**: Extended `logJson()` in `observability.ts` to recursively redact secrets in `extra` fields and prevent callers from overwriting structured metadata fields.
- **Unicode NFKC Prompt Guard Parity (P1)**: Added NFKC normalization inside pattern matching in both `promptGuard.ts` and `bot/opencode_client.py` to block fullwidth-character prompt injection bypasses while preserving benign CJK punctuation, plus Python-side output secret redaction.
- **Gmail MIME Header Injection (P1)**: Stripped CR/LF and sanitized header values and attachment parameters in `src/services/gmail.ts`.
- **Retry Jitter & Voice Resilience (P1)**: Added equal jitter to exponential backoff (`bot/retry.py`), sanitized raw exception text from `tts_note`, fixed Markdown code-block regex typo, and tolerated per-sentence TTS failures in `bridge_lib/voice.py`.
- **Timing-Safe Auth & Subprocess Safety (P1)**: Upgraded `timingSafeEqualStr` to zero-padded fixed-length `crypto.timingSafeEqual` (no secret hashing), added `stdin.on('error')` + bounded output buffers to child processes, cached `GoogleGenAI` clients by `apiVersion`, and protected `DELETE /api/observability/voice-diagnostics` with `requireNetworkAuth` + per-IP `checkRateLimit`.

## [1.9.0] - 2026-12

### Added
- Defense-in-depth security hardening: shared cross-language Prompt Injection Guard (`injection_rules.json`), AES-256-GCM BotGuard PoW/Challenge tokens, supply-chain governance (`ISO/IEC 27036`), CycloneDX 1.5 SBOM export, and malicious-package lockfile scanner.
- Fail-closed default identity (removed guessable default `123456` user ID) and tightened CI/release pipelines with SHA-pinned Actions and `pip --require-hashes`.
