# Proposal: v2.3.1 Pluggable Web LLM, Security Hardening, and Bilingual Operations Governance

> 🌐 **Language**: **English** | [繁體中文](./proposal.md)

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Created**: `2026-12-30`  
> **Status**: `completed` (implemented and merged on `main @ c42a463`)  
> **Related Issues**: `#113`, `#117`–`#121`, `#125`, `#128`, `#129`, `#132`–`#136`, `#138`, `#140`, `#141`, `#146`, `#148`, `#150`  
> **Related PRs**: `#131`, `#137`, `#142`, `#143`, `#144`, `#145`, `#147`, `#149`, `#151`, `#159`, `#160`

---

## Why

Following `align-issues-22-25-26`, the `v2.3.1` pre-release cycle landed a series of high-impact security, compatibility, and usability improvements across PRs `#131`–`#160`. Leaving those changes only inside commit messages and PR discussions—without formal **OpenSpec specifications and Architecture Decision Records (ADRs)**—makes it difficult for contributors and external reviewers to see **what changed and why specific trade-offs were made**:

1. **Why was Web Bot decoupled to support OpenAI-compatible APIs and zero-key local Ollama while `GEMINI_API_KEY` remains required for Live Voice?**
2. **Why did BotGuard remove its privileged `human` risk-scoring bypass and add HTTP 429 rate limits while explicitly stating it is anti-scraper friction rather than authentication?**
3. **Why do startup scripts and redactors support `AQ.` auth keys, classify Telegram User IDs as sensitive PII, mandate 100% EN/zh-TW bilingual documentation parity, and require non-force-pushed `preview/v2.3.1-rc.N` branches?**

The table below maps every issue and requirement in the `v2.3.1` cycle against its current implementation status on `main`:

| Source Issue / Request | Topic | Status | PR / Implementation Anchors |
|---|---|---|---|
| **User feedback (no Google lock-in)** | Decouple Web Bot from Google Gemini lock-in via pluggable OpenAI-compatible / zero-key local Ollama support, and clearly document that only Live Voice & Web Gemini STT require `GEMINI_API_KEY` | ✅ Done | PR `#160` (`server/llmProvider.ts`, `server.ts`, `server/securityGate.ts`, `scripts/doctor.mjs`, `start-*.{sh,ps1}`, `.env.example`, and 5 bilingual doc pairs) |
| **#146** | Harden BotGuard: remove `human` scoring bypass, enforce non-automated UA + HMAC + SHA-256 PoW across all challenge modes, add per-IP challenge throttling (12/min) & per-token rate limits (60/min, 20 mutating/min returning HTTP 429) | ✅ Done | PR `#147` (`server/botGuard.ts`, `tests/unit/bot-guard.test.ts`) |
| **#148** | Allow `.` in `AQ.` Gemini auth key regex in startup scripts, add Sept 2026 Standard key rejection guidance, and add `AQ.` secret redaction across TS/Python/pre-commit | ✅ Done | PR `#149` (`start-linux.sh`, `start-win11.ps1`, `promptGuard.ts`, `bot/observability.py`, `.githooks/pre-commit`) |
| **#150** | Standardize Telegram User ID PII warnings across install docs and `.env.example`, document `@userinfobot` / `getUpdates` lookup, and document custom positive integer option for web-only usage | ✅ Done | PR `#151` (`.env.example`, `README*.md`, `docs/release/INSTALL-*.md`, `docs/DEVELOPER_GUIDE.en.md`) |
| **#138, #140, #141** | Reverse-proxy WebSocket `Origin` validation, strict separation of `LIVE_SYSTEM_INSTRUCTION` vs. `BOT_SYSTEM_INSTRUCTION` to prevent hallucinations, and documentation sync | ✅ Done | PR `#142`, PR `#144` (`server/live/`, `server/systemInstructions.ts`) |
| **#113, #117–#121, #125, #128, #129, #132–#136** | Cloud preview (AI Studio / Cloud Run) safe startup, canonical lockfile hygiene (removed `bun.lock`), POST debounce fix, default UI allowlist masking, Python `uv` hash lockfile sync | ✅ Done | PR `#131`, PR `#137`, PR `#144`, PR `#145` |
| **Bilingual docs & release governance** | 100% EN ↔ Traditional Chinese parity for all Markdown docs, release archives bundling both `INSTALL.md` and `INSTALL.en.md`, and non-force-push `preview/v2.3.1-rc.N` verification branches | ✅ Done | PR `#143`, PR `#159` (`.github/workflows/release.yml`, 62+ bilingual Markdown files) |

---

## What Changes

This OpenSpec change formally captures and anchors three capability specifications so any collaborator or automated reviewer can audit both implementation behavior and engineering trade-offs directly from `openspec/`:

1. **Pluggable Web LLM Provider & SSRF Gate (`pluggable-web-llm`)**
   - Web Bot text chat supports any OpenAI-compatible API (OpenAI, Groq, OpenRouter, DeepSeek), zero-key local Ollama / vLLM, or Google Gemini.
   - Enforces strict SSRF validation on `LLM_API_BASE` (`https://` for remote hosts; `http://` strictly for loopback `127.0.0.1` / `localhost` / `::1`; blocks cloud metadata, link-local ranges, embedded credentials, and non-HTTP schemes).
   - Cleanly scopes `GEMINI_API_KEY` to **Gemini Live Voice (`gemini-live-1`)** and **Web Gemini STT** — omitting it never blocks startup, `npm run doctor`, `SecurityGate`, or OpenAI/Ollama Web Bot chat.

2. **BotGuard Anti-Scraper Hardening & Multi-Layer Rate Limits (`botguard-hardening`)**
   - Removes the privileged `human` risk-scoring bypass and unifies challenge tokens into a 300-second `browser` scope.
   - Enforces non-automated User-Agent checks, HMAC challenge signatures, and SHA-256 Proof-of-Work across all challenge modes.
   - Adds per-IP challenge issuance throttling (12 req/min) and per-token usage rate limits (60 req/min total, 20 mutating/min) returning HTTP 429.
   - Explicitly codifies BotGuard as lightweight anti-scraper friction—**not** authentication—requiring `WEB_API_TOKEN` plus an edge WAF / Cloudflare Turnstile for public exposure.

3. **Auth Key Compatibility, PII Hygiene, Bilingual Parity & Preview Release Ops (`auth-key-pii-and-bilingual-ops`)**
   - Standardizes `AQ.` Gemini auth key regex validation and cross-language secret redaction.
   - Classifies Telegram User IDs as sensitive PII with default UI masking, lookup guidance, and web-only numeric ID alternatives.
   - Enforces 100% EN ↔ Traditional Chinese documentation parity, bilingual `INSTALL.{md,en.md}` bundling in release archives, and non-force-push preview branches (`preview/vX.Y.Z-rc.N`) with cross-model verification prior to cutting official release tags.

---

## Affected Capabilities

- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/pluggable-web-llm/spec.md` ([繁體中文](./specs/pluggable-web-llm/spec.zh-TW.md) — **ADDED**)
- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/botguard-hardening/spec.md` ([繁體中文](./specs/botguard-hardening/spec.zh-TW.md) — **ADDED**)
- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/auth-key-pii-and-bilingual-ops/spec.md` ([繁體中文](./specs/auth-key-pii-and-bilingual-ops/spec.zh-TW.md) — **ADDED**)

---

## Non-Goals (Explicitly Out of Scope for `v2.3.1`)

- **No self-hosted / OpenAI Whisper STT pipeline on the Web server yet**: Web mic audio uploads (`/api/bot/voice*`) continue to use Gemini audio transcription in `v2.3.1` to keep the patch release lean and zero-regression. Users without a Google key can run Web text chat + free Edge-TTS / Piper or run the Telegram Bot (which already supports OpenAI / self-hosted Whisper STT). Adding an OpenAI-compatible `/audio/transcriptions` adapter for Web mic uploads is deferred to a future minor OpenSpec change.
- **No non-Google replacement for Gemini Live API bidirectional audio**: The Live Voice tab relies on Google's proprietary `gemini-live-1` full-duplex PCM WebSocket protocol and cannot be emulated over standard REST `/chat/completions`.
- **No distributed Redis WAF or built-in CAPTCHA vendor inside BotGuard**: In-memory zero-infra state is deliberately retained for Tier-1 1C/1G self-hosted deployments; public deployments should pair `WEB_API_TOKEN` with edge protection such as Cloudflare Turnstile / WAF.
- **No automated `v2.3.1` release tag**: Per release governance, official Git tags are only created after the operator verifies the `preview/v2.3.1-rc.N` archive across models/hosts and explicitly approves tagging.
