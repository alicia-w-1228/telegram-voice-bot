# Changelog

All notable changes to **Telegram & Web AI Voice Bot** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **One-Command Docker Deployment**: Added multi-stage non-root `Dockerfile`, lightweight `telegram-voice-bot/Dockerfile`, `docker-compose.yml` (Web Console + Redis + optional `--profile telegram` bot), and `.dockerignore`.
- **Open-Source Presentation & Community Kit**: Added English-first `README.md` with hero banner, Mermaid architecture diagram, feature comparison matrix, bilingual `README.zh-TW.md`, root MIT `LICENSE`, and GitHub Issue Form templates.
- **Node Graceful Shutdown & Security Headers**: Added `SIGTERM`/`SIGINT` server draining, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy` headers, plus scoped JSON body limits (`256kb` default, `25mb` voice-only).
- **Frontend Code Splitting**: Added `React.lazy` + `<Suspense>` for secondary tabs (`SystemResourcesPanel`, `CompliancePanel`, `LoadTestReportPanel`, `EmailDeliveryPanel`), unified `<ErrorBoundary>` coverage, and enabled React `<StrictMode>`.

### Fixed
- **Bridge State Security & Integrity (P0)**: Prevented client-supplied `dayKey` from triggering global retention wipes across all bots/users (`bridge_lib/botstate.py`, `bridge_lib/chat_commands.py`).
- **Telegram Duplicate Final Reply (P0)**: Tracked last streamed text and handled `BadRequest("Message is not modified")` as a no-op instead of sending a duplicate final message (`bot/worker.py`). Also respected Telegram `RetryAfter` during streaming edits.
- **Unintended Voice Upload on Unmount (P0)**: Cancelled and detached `MediaRecorder` handlers during unmount cleanup in `BotLiveConsole.tsx` so switching tabs mid-recording never uploads partial audio.
- **Double-Counted FFmpeg Metrics (P0)**: Removed duplicate `ffmpegQueueLength.inc()/dec()` wrapping in `server.ts`.
- **Recursive Log Redaction (P1)**: Extended `logJson()` in `observability.ts` to recursively redact secrets in `extra` fields and prevent callers from overwriting structured metadata fields.
- **Unicode NFKC Prompt Guard Parity (P1)**: Added NFKC normalization in both `promptGuard.ts` and `bot/opencode_client.py` to block fullwidth-character prompt injection bypasses, plus Python-side output secret redaction.
- **Gmail MIME Header Injection (P1)**: Stripped CR/LF and sanitized header values and attachment parameters in `src/services/gmail.ts`.
- **Retry Jitter & Voice Resilience (P1)**: Added equal jitter to exponential backoff (`bot/retry.py`), sanitized raw exception text from `tts_note`, fixed Markdown code-block regex typo, and tolerated per-sentence TTS failures in `bridge_lib/voice.py`.
- **Timing-Safe Auth & Subprocess Safety (P1)**: Replaced length-leaking `timingSafeEqualStr` with SHA-256 `constantTimeHashEquals`, added `stdin.on('error')` + bounded output buffers to child processes, cached `GoogleGenAI` clients, and protected `DELETE /api/observability/voice-diagnostics` with `verifyOptionalAdminToken`.

## [1.9.0] - 2026-12

### Added
- Defense-in-depth security hardening: shared cross-language Prompt Injection Guard (`injection_rules.json`), AES-256-GCM BotGuard PoW/Challenge tokens, supply-chain governance (`ISO/IEC 27036`), CycloneDX 1.5 SBOM export, and malicious-package lockfile scanner.
- Fail-closed default identity (removed guessable default `123456` user ID) and tightened CI/release pipelines with SHA-pinned Actions and `pip --require-hashes`.
