# OpenSpec Registry (`openspec/`)

> 🌐 **Language**: **English** | [繁體中文](./README.zh-TW.md)

This directory tracks every major architectural change, design trade-off (ADR), and testable `GIVEN/WHEN/THEN` specification in **Telegram & Web AI Voice Bot**, governed by [`config.yaml`](./config.yaml) (`schema: spec-driven`).

## Change Index

| Change ID | Status | Scope & Key Trade-offs | Entry Documents |
|---|---|---|---|
| **`non-llm-audio-transcription`** | 🟡 **Proposed (Awaiting Approval — ZERO code changed)** | Standalone zero-LLM audio file transcription (`POST /api/bot/transcribe`, `.txt`/`.srt`/`json`), pluggable non-LLM ASR (`whisper_cpp` / `faster_whisper` / `http_whisper`), silence-aware chunking, zero-LLM-key `SecurityGate` decoupling, and anti-audio-bomb guards. | [Proposal](./changes/non-llm-audio-transcription/proposal.en.md) · [Design & ADRs](./changes/non-llm-audio-transcription/design.en.md) · [Tasks](./changes/non-llm-audio-transcription/tasks.en.md) |
| **`v2-3-1-pluggable-llm-and-security-hardening`** | ✅ **Completed (`main @ c760672`)** | Pluggable Web LLM (`server/llmProvider.ts`: OpenAI-compatible / zero-key Ollama + SSRF guard), `GEMINI_API_KEY` scope separation, BotGuard `human` bypass removal & HTTP 429 limits, `AQ.` key compatibility, Telegram User ID PII hygiene, and 100% bilingual & non-force-push preview release governance. | [Proposal](./changes/v2-3-1-pluggable-llm-and-security-hardening/proposal.en.md) · [Design & ADR-01–05](./changes/v2-3-1-pluggable-llm-and-security-hardening/design.en.md) · [Tasks](./changes/v2-3-1-pluggable-llm-and-security-hardening/tasks.en.md) |
| **`align-issues-22-25-26`** | ✅ **Completed (`v2.3.1-rc.1`)** | Persistent multi-turn memory (`Redis` TTL / `SQLite` WAL `0600`), pluggable TTS (`Piper` WAV→MP3 normalization + `/api/bot/tts/probe` + fallback), and sub-second dynamic admin hot-reload unified on Node/Express + React (ADR-01). | [Proposal](./changes/align-issues-22-25-26/proposal.en.md) · [Design & ADR-01–04](./changes/align-issues-22-25-26/design.en.md) · [Tasks](./changes/align-issues-22-25-26/tasks.en.md) |

## Workflow Rules
1. **Spec Before Code**: Every new non-trivial capability starts as `status: proposed` with bilingual `proposal`, `design` (ADRs + trade-offs + 1C/1G memory impact), canonical `specs/*/spec.{md,zh-TW.md}` (`GIVEN/WHEN/THEN`), and `tasks`.
2. **Approval Gate**: Application code is modified **only after** the operator reviews and approves the `proposed` OpenSpec and its open ADR decisions.
3. **100% Bilingual Parity**: Every Markdown file in `openspec/` ships with paired English and Traditional Chinese versions and zero broken relative links.
