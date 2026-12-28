# Changelog

All notable changes to **Telegram & Web AI Voice Bot** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
