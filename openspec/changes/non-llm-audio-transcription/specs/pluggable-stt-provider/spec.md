# Capability: pluggable-stt-provider

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

Define a unified, pluggable non-LLM `STTProvider` abstraction supporting `whisper_cpp`, `faster_whisper`, and `http_whisper`, along with a zero-secret readiness probe (`GET /api/bot/stt/probe`) and safe hardware-tier validation.

## ADDED Requirements

### Requirement: Pluggable Non-LLM STT Backends (`whisper_cpp`, `faster_whisper`, `http_whisper`)
The server (`server/sttProvider.ts`) SHALL implement a unified `STTProvider` contract supporting `STT_PROVIDER=auto|whisper_cpp|faster_whisper|http_whisper` with automatic detection in `auto` mode and strict non-shell subprocess invocation.

#### Scenario: `whisper_cpp` executes local `whisper-cli` with `-t 1` and parses JSON/SRT timestamps
- **GIVEN** `STT_PROVIDER=whisper_cpp`, valid `WHISPER_CPP_BIN`, and valid canonical `STT_MODEL_PATH` (`.bin` / `.gguf`)
- **WHEN** `transcribeWavFile()` runs on a Tier-1 host
- **THEN** the provider SHALL spawn `WHISPER_CPP_BIN` via `execFile` argument array (never `shell: true`) with `-t 1` and language flag
- **AND** SHALL return normalized `{ transcript, segments, language, engine: "whisper_cpp" }`

#### Scenario: `http_whisper` sends multipart audio to an SSRF-validated `/v1/audio/transcriptions` endpoint
- **GIVEN** `STT_PROVIDER=http_whisper` and `STT_API_BASE=http://127.0.0.1:8080/v1` (local self-hosted `whisper.cpp --server`)
- **WHEN** `transcribeWavFile()` runs without `STT_API_KEY`
- **THEN** the provider SHALL validate `STT_API_BASE` via the SSRF guard, upload the WAV via multipart form-data to `http://127.0.0.1:8080/v1/audio/transcriptions`, and parse `text` and `segments`

#### Scenario: `faster_whisper` rejects oversized models on Tier-1 1C/1G hosts before OOM
- **GIVEN** host effective RAM is `<= 1 GB` (Tier-1) and `STT_PROVIDER=faster_whisper` with `STT_MODEL=large-v3`
- **WHEN** `inspectSttConfig()` or `transcribeWavFile()` evaluates readiness
- **THEN** the system SHALL refuse to load `large-v3` on Tier-1 and return an actionable remediation message advising `whisper_cpp` (`tiny`/`base` Q5_1) or `http_whisper`

### Requirement: Zero-Secret STT Readiness Probe (`GET /api/bot/stt/probe`)
The server SHALL expose a protected endpoint `GET /api/bot/stt/probe` reporting availability, active engine, and missing prerequisites for each non-LLM backend without ever returning API keys or full internal filesystem paths.

#### Scenario: Probe reports per-engine readiness without leaking secrets or absolute host paths
- **GIVEN** an authorized client calls `GET /api/bot/stt/probe` when `STT_API_KEY` is configured for `http_whisper` and `whisper-cli` is not installed
- **WHEN** the probe executes
- **THEN** it SHALL return `HTTP 200` with structured flags for `whisper_cpp`, `faster_whisper`, and `http_whisper`
- **AND** the JSON payload SHALL NOT contain `STT_API_KEY` or raw sensitive host paths
