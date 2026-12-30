# Capability: pluggable-tts-provider

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Related Issue**: `#25` — `[feature]未來可預留 OpenAI TTS 或本機 Piper 的切換介面`

## Purpose

Make the pluggable TTS abstraction (`edge`, `openai`, `piper`) production-ready end-to-end across both the Python Telegram Bot and the Web Voice Console by fixing Piper audio container incompatibility, exposing safe runtime provider settings & readiness probes, and adding optional fallback degradation.

## ADDED Requirements

### Requirement: Standardized Audio Output Format Across All TTS Providers
Every `TTSProvider` implementation (`EdgeTTSProvider`, `OpenAITTSProvider`, `PiperTTSProvider`) SHALL declare its output container format (`mp3` or `wav` or `pcm_s16le`) and the audio pipeline SHALL normalize non-MP3 outputs (specifically local Piper synthesis) into a valid playable audio container before concatenation or delivery.

#### Scenario: Local Piper synthesis produces valid playable MP3/OGG audio
- **GIVEN** `TTS_PROVIDER=piper` with a valid `PIPER_BIN` and `PIPER_MODEL_PATH`
- **WHEN** `PiperTTSProvider.synthesize("你好，這是測試語音")` runs
- **THEN** Piper SHALL output valid audio (WAV with RIFF header or explicit sample-rate PCM transcoded via `ffmpeg -threads 1`)
- **AND** the downstream `worker.py` and `bridge_lib/voice.py` pipelines SHALL concatenate and emit a valid playable `reply.mp3` (non-zero bytes with valid MP3 header) without `ffmpeg` demuxer failure

#### Scenario: Piper model path rejects path traversal and missing files
- **GIVEN** `PIPER_MODEL_PATH` points to a non-existent file, a directory, or a path containing `..` traversal outside allowed model directories
- **WHEN** `PiperTTSProvider` is instantiated or probed
- **THEN** the provider SHALL reject the path with a descriptive, non-secret validation error before spawning any subprocess

### Requirement: Safe Runtime TTS Provider Configuration and Readiness Probe
The system SHALL allow switching non-secret TTS provider settings (`TTS_PROVIDER`, `TTS_VOICE`, `TTS_MODEL`, `TTS_API_BASE`, `PIPER_MODEL_PATH`, `TTS_FALLBACK_PROVIDER`) dynamically at runtime without reading stale startup constants, and SHALL provide a protected readiness probe endpoint `GET /api/bot/tts/probe` that reports availability of each backend without exposing secrets.

#### Scenario: Probe reports per-provider readiness without leaking keys
- **GIVEN** an authenticated administrator calls `GET /api/bot/tts/probe`
- **WHEN** `TTS_API_KEY` is empty and `piper` binary is not installed on the host
- **THEN** the response SHALL return `200 OK` with structured readiness flags:
  - `edge`: `{ available: true }`
  - `openai`: `{ available: false, reason: "missing_tts_api_key" }`
  - `piper`: `{ available: false, reason: "piper_binary_not_found" }`
- **AND** the response body SHALL NOT contain `TTS_API_KEY` or any environment secret value

#### Scenario: Switching to unconfigured OpenAI TTS is rejected with remediation hint
- **GIVEN** `TTS_API_KEY` is not configured in `.env`
- **WHEN** an administrator attempts to save `TTS_PROVIDER=openai` via `POST /api/bot/config`
- **THEN** the server SHALL reject the change with `HTTP 400` and an actionable remediation message explaining that `TTS_API_KEY` must be configured in `.env` first

#### Scenario: OpenAI TTS API base URL is validated against SSRF
- **GIVEN** an administrator supplies `TTS_API_BASE` in runtime configuration
- **WHEN** the URL uses a non-HTTP(S) scheme (e.g., `file://`, `gopher://`) or targets link-local cloud metadata IPs (`169.254.169.254`, `[fe80::]`)
- **THEN** the configuration validator SHALL reject the update with `HTTP 400`

### Requirement: Optional Provider Fallback Chain and Per-Provider Metrics
The system SHALL support `TTS_FALLBACK_PROVIDER` (`edge` or `none`, default `edge`). When a non-default primary TTS provider (`openai` or `piper`) fails or times out, the pipeline SHALL optionally attempt the configured fallback provider within remaining timeout budget before degrading to text-only reply, and SHALL emit per-provider Prometheus counters.

#### Scenario: OpenAI TTS timeout automatically falls back to Edge-TTS
- **GIVEN** `TTS_PROVIDER=openai` and `TTS_FALLBACK_PROVIDER=edge`
- **WHEN** `OpenAITTSProvider.synthesize` raises a timeout or HTTP 5xx error
- **THEN** the pipeline SHALL invoke `EdgeTTSProvider.synthesize` as fallback
- **AND** the user SHALL still receive a voice reply with a diagnostic log noting fallback from `openai` to `edge`
- **AND** Prometheus metric `tts_fallback_total{from="openai",to="edge"}` SHALL increment by 1

#### Scenario: Fallback disabled degrades cleanly to text-only reply
- **GIVEN** `TTS_PROVIDER=piper` and `TTS_FALLBACK_PROVIDER=none`
- **WHEN** `PiperTTSProvider.synthesize` fails
- **THEN** the bot SHALL NOT call `EdgeTTSProvider`
- **AND** the user SHALL still receive the full text reply without crashing the worker
