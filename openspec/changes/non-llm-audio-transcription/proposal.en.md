# Proposal: Non-LLM Audio File Transcription System

> 🌐 **Language**: **English** | [繁體中文](./proposal.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Created**: `2026-12-30`  
> **Status**: `proposed` (**Awaiting operator review & sign-off; ZERO code changes before approval**)  
> **Baseline Commit**: `main @ c760672`

---

## Why

Auditing the current speech-to-text (STT) paths on `main` reveals four gaps:

| Current Path | Current Implementation | Gap |
|---|---|---|
| **Web Mic Recording** (`server.ts:transcribeVoiceAudio`) | Calls **Gemini multimodal generative LLM** via `@google/genai` | 1. Forces a `GEMINI_API_KEY` and cloud LLM quota.<br>2. Generative LLMs can hallucinate text on silence/noise and expose an indirect prompt-injection surface. |
| **Web Audio File Transcription** | ❌ **No standalone endpoint or UI** | `/api/bot/voice*` always runs `normalize → STT → Chat LLM → TTS`; users cannot upload an `.mp3`/`.wav`/`.m4a`/`.ogg` file simply to get a clean transcript (with optional timestamps / `.txt` / `.srt`). |
| **Backend Security Gate** (`server/securityGate.ts`) | Requires at least one Chat LLM provider (OpenAI / Ollama / Gemini) | Deploying a **zero-LLM, local-only audio transcription** instance is currently blocked by `SecurityGate`. |
| **Telegram Bot** (`telegram-voice-bot/bot/whisper.py`) | Supports only external HTTP Whisper endpoints (`WHISPER_URL` / `WHISPER_API_KEY`) | Lacks built-in local non-LLM engines (`whisper.cpp` / `faster-whisper`) and has no transcribe-only command that skips Chat LLM & TTS. |

**Core Value**: Using dedicated **non-LLM acoustic ASR models** (Encoder-Decoder / CTC / Transducer — never a generative Chat LLM) delivers:
1. **Zero LLM Dependency & Zero Cloud Billing**: Transcribe audio files with zero OpenAI / Gemini / Ollama chat models.
2. **Eliminates STT-Layer Prompt Injection by Construction**: Dedicated ASR models cannot follow spoken instructions; adversarial audio is simply transcribed verbatim as text.
3. **100% Offline Local Privacy**: Sensitive meeting recordings and voice memos never leave the host.
4. **Removes the Final Google Key Dependency from Web Voice Chat**: Existing Web Bot mic input can optionally route through the same non-LLM `STTProvider`.

---

## What Changes

This proposal defines a **pluggable, zero-LLM, 1C/1G-safe** audio transcription capability across three modules:

1. **Standalone Non-LLM Audio Transcription Endpoint & UI (`non-llm-audio-transcription`)**
   - New protected endpoint `POST /api/bot/transcribe` (zero-copy binary stream to disk temp file — never Base64 in Node heap), supporting `.mp3`, `.wav`, `.m4a`, `.ogg`, `.opus`, `.flac`, and `.webm`.
   - **Strict Zero-LLM / Zero-TTS Guarantee**: Executes only `magic-byte check → ffprobe anti-bomb duration check → bounded ffmpeg (-threads 1, 16 kHz mono WAV, chunked for long audio) → non-LLM ASR inference → optional Traditional Chinese normalization & timestamp formatting`.
   - Supports 3 output formats: `json` (with `segments: [{ startSec, endSec, text }]`, `language`, `durationSec`, `engine`, `sttMs`), `txt`, and `srt`.
   - Dedicated Web UI **"Audio Transcribe (No-LLM)"** tab/panel: drag-and-drop audio upload, language selector (`auto`/`zh`/`en`/`ja`), timestamped transcript viewer, one-click copy, and `.txt`/`.srt` download.

2. **Pluggable Non-LLM ASR Engine Abstraction (`pluggable-stt-provider`)**
   - Unified `STT_PROVIDER=auto|whisper_cpp|faster_whisper|http_whisper|gemini` interface (with this feature strictly invoking non-LLM backends):
     - **`whisper_cpp` (Recommended for Tier-1 1C/1G)**: Native C++ `whisper-cli` (`980 KB` compiled binary `[Measured]`) + quantized GGML models with `-t 1` single-thread lock, zero PyTorch/CUDA bloat, and lowest RAM (`tiny-q5_1` Peak RSS **`124.9–185.5 MiB`** `[Measured]`, `base-q5_1` **`192.6–254.0 MiB`** `[Measured]`; `base-q5_1` yields dramatically higher Mandarin accuracy than `tiny` while staying safely within 1C/1G limits).
     - **`faster_whisper` (Recommended for >= 2 GB RAM / Desktop)**: Optional Python CTranslate2 INT8 backend (no PyTorch) — **2.3x–3.3x faster** than `whisper.cpp` on a single core `[Measured]` with built-in Silero VAD, at higher Peak RSS (`tiny-int8` **`264.8–350.6 MiB`**, `base-int8` **`353.4–454.2 MiB`**, `small-int8` **`761.6–911.7 MiB`** `[Measured]`).
     - **`http_whisper` (No local inference RAM `[Design Property]`)**: SSRF-guarded OpenAI-compatible `/v1/audio/transcriptions` client for self-hosted `whisper.cpp --server` / `faster-whisper-server` or dedicated remote ASR servers (non-LLM).
   - New zero-secret readiness probe `GET /api/bot/stt/probe` (mirroring `GET /api/bot/tts/probe`).
   - Optionally lets Web Bot mic voice chat (`/api/bot/voice*`) use the same non-LLM `STTProvider` instead of Gemini STT.

3. **Zero-LLM Security Gate Decoupling & Audio DoS Hardening (`stt-security-and-resource-guard`)**
   - Splits `SecurityGate` into **Core Security Invariants** (`.env 0600`, `ALLOWED_USER_IDS`, remote `WEB_API_TOKEN`, SSRF checks — always enforced) vs. **Feature Readiness** (valid non-LLM `STT_PROVIDER` allows startup and `/api/bot/transcribe` with **zero LLM keys** configured).
   - Hardens upload and subprocess boundaries: magic-byte sniffing, `ffprobe` duration caps (defending against compressed-silence decompression bombs), `ffmpeg -vn -sn -dn`, canonical model path traversal checks + optional SHA-256 verification, and bounded ASR concurrency semaphore (`1` on Tier-1).

---

## Affected Capabilities

- `openspec/changes/non-llm-audio-transcription/specs/non-llm-audio-transcription/spec.md` ([繁體中文](./specs/non-llm-audio-transcription/spec.zh-TW.md) — **ADDED**)
- `openspec/changes/non-llm-audio-transcription/specs/pluggable-stt-provider/spec.md` ([繁體中文](./specs/pluggable-stt-provider/spec.zh-TW.md) — **ADDED**)
- `openspec/changes/non-llm-audio-transcription/specs/stt-security-and-resource-guard/spec.md` ([繁體中文](./specs/stt-security-and-resource-guard/spec.zh-TW.md) — **ADDED**)

---

## Non-Goals (Explicitly Out of Scope)

- **Zero Generative LLM Post-Processing**: Transcripts come strictly verbatim from dedicated acoustic ASR models — no LLM rewriting, polishing, or summarization in this change.
- **No Model Weights Committed to Git or Bundled in Release Archives**: Model files are downloaded separately by operators (with optional SHA-256 verification) to keep repo and release archives lightweight.
- **No Speaker Diarization**: Multi-speaker clustering (e.g., pyannote) requires heavy PyTorch weights/GPU beyond 1C/1G constraints and is deferred.
- **No Replacement of Gemini Live Real-Time Call Tab**: Bidirectional real-time voice calling remains on Gemini Live API; this proposal targets offline/file audio transcription and non-LLM STT.

---

## 3 Key Decisions for Your Approval

Full trade-off comparisons are documented in [`design.en.md` §3](./design.en.md#3-architectural-decision-records--trade-offs-adrs):

1. **Default Local Non-LLM Engine Strategy (ADR-01)**: Approve **(A) 3-backend pluggable `STTProvider` (`whisper_cpp` + `faster_whisper` + `http_whisper`, recommended for both 1C/1G and desktop)**, or prefer a single engine (e.g., only `faster_whisper` or `sherpa-onnx` SenseVoice)?
2. **Zero-LLM-Key Startup in Transcribe-Only Mode (ADR-03)**: Approve splitting `SecurityGate` into always-on core security invariants + per-feature readiness so `/api/bot/transcribe` runs with zero LLM keys?
3. **Entry-Point Scope (ADR-04)**: Beyond **(1) Web "Audio Transcribe" tab + `POST /api/bot/transcribe`**, should Phase 2–3 also include **(2) routing Web Bot mic input (`/api/bot/voice*`) to non-LLM STT** and **(3) Telegram Bot `/transcribe` transcribe-only command**?
