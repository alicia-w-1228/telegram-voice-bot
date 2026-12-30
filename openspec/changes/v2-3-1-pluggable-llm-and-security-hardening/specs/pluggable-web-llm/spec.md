# Capability: pluggable-web-llm

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Related PR**: `#160` (`c42a463`) — Decouple Web Bot LLM from Google Gemini lock-in with SSRF protection

## Purpose

Allow Web Bot text chat and free/local voice replies (Edge-TTS / Piper) to run on any OpenAI-compatible API (OpenAI, Groq, OpenRouter, DeepSeek) or zero-key local Ollama / vLLM without requiring a Google AI Studio key, while cleanly scoping `GEMINI_API_KEY` to Gemini Live Voice and Web Gemini STT.

## ADDED Requirements

### Requirement: Pluggable Web LLM Selection Without Google Lock-In
The backend (`server/llmProvider.ts`, `server.ts`, `server/securityGate.ts`, `scripts/doctor.mjs`, and startup scripts) SHALL support `LLM_PROVIDER=auto|openai|gemini`, `LLM_API_BASE`, `LLM_API_KEY`, and `LLM_MODEL` so operators can run Web Bot chat without setting `GEMINI_API_KEY`.

#### Scenario: Zero-key local Ollama passes Security Gate and doctor without GEMINI_API_KEY
- **GIVEN** `LLM_PROVIDER=openai`, `LLM_API_BASE=http://127.0.0.1:11434/v1`, `LLM_MODEL=llama3.2`, `ALLOWED_USER_IDS=10001`, and `GEMINI_API_KEY` is unset
- **WHEN** `evaluateSecurityGate()`, `inspectWebLlmConfig()`, and `node scripts/doctor.mjs` execute
- **THEN** `evaluateSecurityGate()` SHALL return `startupPassed: true` and `passed: true` with 0 violations
- **AND** `inspectWebLlmConfig()` SHALL return `provider: "openai"`, `state: "ready"`, `isLoopbackBase: true`, and `liveVoiceAvailable: false`
- **AND** `node scripts/doctor.mjs` SHALL exit with code `0` and emit a non-blocking warning stating that only Live Voice requires `GEMINI_API_KEY`

#### Scenario: Hybrid setup uses explicit OpenAI-compatible LLM for chat while keeping Live Voice enabled
- **GIVEN** `LLM_PROVIDER=auto`, `LLM_API_BASE=https://api.openai.com/v1`, a valid `LLM_API_KEY`, and a valid `GEMINI_API_KEY`
- **WHEN** `inspectWebLlmConfig()` resolves the active provider
- **THEN** it SHALL return `provider: "openai"`, `state: "ready"`, and `liveVoiceAvailable: true`
- **AND** `/api/bot/chat` SHALL dispatch to `callOpenAiCompatibleChat()` while `/api/bot/live-ticket` remains available

#### Scenario: Remote OpenAI-compatible endpoint without API key is rejected cleanly
- **GIVEN** `LLM_PROVIDER=openai`, `LLM_API_BASE=https://api.openai.com/v1`, and `LLM_API_KEY` is empty
- **WHEN** `inspectWebLlmConfig()` runs
- **THEN** it SHALL return `state: "missing"` without exposing any secret values

### Requirement: Strict SSRF Protection on LLM_API_BASE
Both startup validation (`server/securityGate.ts`) and runtime dispatch (`callOpenAiCompatibleChat`) SHALL enforce strict SSRF rules on `LLM_API_BASE`: remote hosts MUST use `https://`, `http://` is permitted ONLY for explicit loopback (`127.0.0.1`, `localhost`, `::1`), and cloud metadata, link-local ranges, embedded credentials, and non-HTTP schemes MUST be rejected.

#### Scenario: Cloud metadata URL fails startup and blocks outbound fetch
- **GIVEN** `LLM_PROVIDER=openai` and `LLM_API_BASE=http://169.254.169.254/latest/meta-data`
- **WHEN** `evaluateSecurityGate()` and `callOpenAiCompatibleChat()` are called
- **THEN** `evaluateSecurityGate()` SHALL return `startupPassed: false` with violation ID `llm_api_base_invalid`
- **AND** `callOpenAiCompatibleChat()` SHALL reject before invoking `fetch`

#### Scenario: Plaintext remote HTTP, credentials-in-URL, and file schemes are rejected
- **GIVEN** `LLM_API_BASE` is set to `http://remote.example.com/v1`, `https://user:pass@api.openai.com/v1`, or `file:///etc/passwd`
- **WHEN** `validateLlmApiBaseUrl()` validates the URL
- **THEN** it SHALL return `ok: false` with a descriptive, non-secret error message

### Requirement: Scoped Error Guidance for Gemini-Only Features
When operating without `GEMINI_API_KEY`, Gemini-exclusive endpoints (`transcribeVoiceAudio` on `/api/bot/voice*` and `/api/bot/live-ticket`) SHALL fail gracefully with a clear message explaining that only those features require `GEMINI_API_KEY` while Web text chat + Edge-TTS remain operational.

#### Scenario: Web mic Gemini STT returns actionable guidance when GEMINI_API_KEY is absent
- **GIVEN** Web Bot is configured with local Ollama and `GEMINI_API_KEY` is unset
- **WHEN** a request invokes `transcribeVoiceAudio()`
- **THEN** the function SHALL throw an actionable error explaining that server-side Web STT requires `GEMINI_API_KEY` while text chat + Edge-TTS work without a Google key
