# Capability: non-llm-audio-transcription

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

Provide a standalone, zero-LLM audio file transcription endpoint (`POST /api/bot/transcribe`) and Web UI tab that converts uploaded audio files into verbatim transcripts (JSON, plain `.txt`, or `.srt` subtitles with timestamps) using dedicated acoustic ASR models only.

## ADDED Requirements

### Requirement: Strictly Zero-LLM Transcription Pipeline
`POST /api/bot/transcribe` SHALL transcribe supported audio formats (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.opus`, `.flac`, `.webm`) exclusively via a configured non-LLM `STTProvider` and SHALL NEVER invoke any generative Chat LLM (`@google/genai`, OpenAI `/chat/completions`, or Ollama chat) or TTS engine.

#### Scenario: Uploading an MP3 produces a verbatim JSON transcript with zero LLM invocations
- **GIVEN** a valid non-LLM `STTProvider` (e.g., `whisper_cpp`) is configured and ZERO LLM API keys (`GEMINI_API_KEY`, `LLM_API_KEY`, `OPENAI_API_KEY`) are set
- **WHEN** an authorized client sends a 30-second MP3 binary stream to `POST /api/bot/transcribe` with `X-Transcribe-Format: json`
- **THEN** the server SHALL return `HTTP 200` with `{ ok: true, usedLlm: false, engine, model, durationSec, sttMs, transcript, segments }`
- **AND** zero calls SHALL be made to any LLM or TTS client
- **AND** all temporary disk files created during normalization and transcription SHALL be deleted before returning

#### Scenario: Rejecting attempts to route /api/bot/transcribe to a generative LLM
- **GIVEN** a client sends `X-Transcribe-Provider: gemini` or `openai-chat` to `POST /api/bot/transcribe`
- **WHEN** the request validator inspects the requested provider
- **THEN** the server SHALL reject the request with `HTTP 400` stating that `/api/bot/transcribe` accepts dedicated non-LLM ASR providers only

### Requirement: Multiple Deterministic Output Formats (JSON, TXT, SRT)
The transcription endpoint SHALL support `json` (default), `txt` (`text/plain; charset=utf-8`), and `srt` (`application/x-subrip; charset=utf-8`) output formats formatted deterministically from ASR segment timestamps without LLM rewriting.

#### Scenario: Requesting SRT output returns valid SubRip cues with accurate timestamps
- **GIVEN** ASR produces segments `[{ startSec: 0.0, endSec: 2.5, text: "Hello world" }, { startSec: 2.5, endSec: 5.125, text: "Second line" }]`
- **WHEN** the client sends `X-Transcribe-Format: srt`
- **THEN** the server SHALL return `HTTP 200` with `Content-Type: application/x-subrip; charset=utf-8`
- **AND** the response body SHALL contain valid 1-indexed SRT blocks (`00:00:00,000 --> 00:00:02,500` and `00:00:02,500 --> 00:00:05,125`)

### Requirement: Long-Audio O(1) Memory Chunking with Timestamp Offset Preservation
Audio exceeding the single-chunk threshold (default `180 s`) SHALL be split on disk via bounded `ffmpeg -threads 1` into sequential WAV chunks, transcribed one chunk at a time, and stitched with cumulative timestamp offsets while deleting each chunk immediately after inference.

#### Scenario: 8-minute audio file is chunked cleanly with monotonically increasing timestamps
- **GIVEN** an 8-minute (480 s) MP3 uploaded on a Tier-1 host (`maxDurationSec = 600`, `chunkSec = 180`)
- **WHEN** the transcription pipeline processes the audio
- **THEN** FFmpeg SHALL produce 3 sequential chunks (`0–180s`, `180–360s`, `360–480s`)
- **AND** returned segment timestamps SHALL increase monotonically across chunk boundaries (`chunk 2` starts >= `180.0`, `chunk 3` starts >= `360.0`)
- **AND** no chunk temp file SHALL remain on disk after completion or error
