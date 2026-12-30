# Capability: stt-security-and-resource-guard

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

Ensure that zero-LLM audio transcription upholds every defense-in-depth security invariant of the platform—decoupling `SecurityGate` so transcribe-only instances start with zero LLM keys while blocking SSRF, path traversal, audio decompression bombs, and OOM concurrency floods.

## ADDED Requirements

### Requirement: SecurityGate Decoupling for Zero-LLM Transcribe-Only Deployments
`server/securityGate.ts` SHALL distinguish always-mandatory **Core Security Invariants** (`.env 0600`, untracked `.env`, valid `ALLOWED_USER_IDS`, strong remote `WEB_API_TOKEN`, SSRF-clean URLs, non-loopback `BotGuard`) from **Feature Readiness** so `/api/bot/transcribe` passes without any LLM API key when a valid non-LLM `STTProvider` is ready.

#### Scenario: Zero-LLM-key transcribe-only host passes SecurityGate for /api/bot/transcribe
- **GIVEN** `STT_PROVIDER=http_whisper`, `STT_API_BASE=http://127.0.0.1:8080/v1`, `ALLOWED_USER_IDS=10001`, `.env` mode `0600`, and ZERO LLM keys configured
- **WHEN** `evaluateSecurityGate()` runs and a client calls `POST /api/bot/transcribe`
- **THEN** core startup checks SHALL pass and `POST /api/bot/transcribe` SHALL be permitted
- **AND** `POST /api/bot/chat` and `POST /api/bot/live-ticket` SHALL still return `HTTP 403` because no Chat LLM / Gemini Live key is configured

### Requirement: Audio Upload Anti-Bomb, Magic-Byte, and Bounded Concurrency Guards
`POST /api/bot/transcribe` SHALL verify audio container magic bytes, inspect true duration via `ffprobe` prior to decoding, strip non-audio tracks (`-vn -sn -dn`), and enforce bounded concurrency (`sttSemaphore`) to prevent DoS and OOM.

#### Scenario: Compressed-silence audio decompression bomb is rejected before decoding
- **GIVEN** a 200 KB `.ogg` file whose `ffprobe` duration reports `36000 s` (10 hours), exceeding the Tier-1 limit of `600 s`
- **WHEN** uploaded to `POST /api/bot/transcribe`
- **THEN** the server SHALL reject it with `HTTP 413` (or `HTTP 422`) before invoking `ffmpeg` transcode or the ASR engine
- **AND** SHALL unlink the temp upload file immediately

#### Scenario: Non-audio file disguised with .mp3 header is rejected cleanly
- **GIVEN** an HTML/script payload uploaded with `Content-Type: audio/mpeg`
- **WHEN** magic-byte and `ffprobe` stream inspection run
- **THEN** the server SHALL reject it with `HTTP 415` or `HTTP 422` without invoking ASR

### Requirement: Model Path Traversal & SSRF Prevention
`STT_MODEL_PATH` SHALL reject `..` traversal, symlink escapes outside allowed model directories, and non-allowlisted extensions (only `.bin`, `.gguf`, `.onnx`), while `STT_API_BASE` SHALL pass the same strict SSRF validator as `LLM_API_BASE`.

#### Scenario: Path traversal in STT_MODEL_PATH or SSRF in STT_API_BASE fails startup hard
- **GIVEN** `STT_MODEL_PATH=../../etc/passwd` OR `STT_API_BASE=http://169.254.169.254/latest/meta-data`
- **WHEN** `evaluateSecurityGate()` runs at startup
- **THEN** `startupPassed` SHALL be `false` with violation ID `stt_model_path_invalid` or `stt_api_base_invalid`
- **AND** zero subprocess or HTTP network requests SHALL be executed
