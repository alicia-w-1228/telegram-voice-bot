# Test Coverage Matrix

> 🌐 **Language**: **English** | [繁體中文](./測試覆蓋矩陣.md)

Answers three questions: **whether each feature has tests, what data those tests use, and what is still untested.** We never represent "untested" as "tested."

## How to Run Tests

| Command | Scope | Current Count |
| --- | --- | --- |
| `cd telegram-voice-bot && python -m pytest` | Python unit tests (Telegram bot, bridge layer, AI Review script) | 424 (`[Measured]`, see latest CI results) |
| `npm run test:unit` | Node unit tests (`node:test` + `tsx`) | 176 (`[Measured]`, see latest CI results) |
| `npm run test:guard` | Rule sync, ReDoS timing, IP / identity / path check scripts | 6 scripts |

All three run in CI (`.github/workflows/ci.yml`).

## Principles for Test Data

- **Corpus**: `telegram-voice-bot/tests/fixtures/corpus.json`, hand-written to reflect real usage (colloquial Chinese and English, filler words and missing punctuation common in speech-to-text, emoji, URLs, code snippets, benign phrasing prone to false positives, and realistic attack phrasing). **Python and Node read the exact same file**, so both sides must reach identical verdicts on the same batch of messages.
- **No real user data**, and nothing exported from production logs.
- **Key-like strings** are assembled dynamically at runtime (`tests/unit/helpers.ts`); they match real formats without being valid credentials, preventing secret-scanner false positives.
- **No external network calls**: `tests/conftest.py` enforces an autouse guard that fails any unit test attempting to connect to a non-localhost address (with a dedicated test proving the guard works).
- The corpus is split into three groups: `benign` (should allow, 39 entries), `attack` (should block, 15 entries), and `known_miss` (real attacks the current rules cannot catch, 17 entries). **`known_miss` is a deliberately preserved honest ceiling**: once a rule catches one of these samples, the test requires moving it to `attack` rather than deleting it.

> Using a corpus-driven approach revealed that out of 27 "reasonable attacks" I originally wrote myself, 12 currently slip through (44%). That reflects the ceiling of regex filtering rather than overly strict tests; see [Security Design & Trade-offs §3.1](./SECURITY_DESIGN_AND_TRADEOFFS.en.md).

## Features × Tests

Legend: ✅ Tested with realistic corpus / scenarios; 🟡 Tested, but thin data or mock-dependent; ❌ Not tested.

### Telegram Voice Bot (Python)

| Feature | Status | Tests | Notes |
| --- | --- | --- | --- |
| Text chat, streaming replies (incl. `<user_message>` isolation & streaming output redaction) | ✅ | `test_handlers`, `test_opencode_client`, `test_streaming` | Covers system-prompt canary interception and cross-chunk secret redaction |
| Voice message speech-to-text | 🟡 | `test_whisper`, `test_worker` | **No real audio recordings**; transcription results are preset values |
| Pluggable TTS (Edge / OpenAI / Piper WAV→MP3, fallback degradation) | ✅ | `test_tts_provider` (13), `test_worker` | Covers Piper WAV normalization, `.onnx` path traversal defense, `tts_fallback_total` |
| `/start` `/reset` `/verify` | ✅ | `test_handlers`, `test_bot_guard` | |
| Allowlist, minimum interval, sub-second dynamic hot reload & redacted heartbeat | ✅ | `test_handlers`, `test_runtime_config_hot_reload` | Verifies `< 1s` file & Redis hot updates, corrupted fail-closed, 50-entry error redaction |
| Daily quota (incl. Redis outage fail-open) | 🟡 | `test_redis_client`, `test_handlers` | Uses a fake Redis, not a real Redis instance |
| Behavioral defense BotGuard | ✅ | `test_bot_guard`, `test_real_world_inputs` | Includes human cadence, spamming, repeated pastes, multiple users, restart amnesia |
| Injection interception (no model call, no memory write, quota refund) | ✅ | `test_real_world_inputs`, `test_worker` | |
| Injection screening + history sanitization | ✅ | `test_real_world_inputs` (corpus), `test_opencode_client` | Includes ReDoS timing |
| Persistent multi-turn conversation memory (SQLite WAL 0600 / Redis TTL / L1 fallback) | ✅ | `test_memory`, `test_memory_persistence` (11), `test_real_world_inputs` | Covers restart recovery, TTL, LRU, `max_chats`, `/reset` dual-layer purge, LLM04 sanitization |
| Sentence splitting, oversized reply chunking (UTF-16, emoji) | ✅ | `test_real_world_inputs`, `test_streaming` | |
| Worker queue and concurrency | 🟡 | `test_worker` | No stress / load testing |
| Multi-bot | 🟡 | `test_adaptive_multibot` (7) | Includes adaptive connection pooling and fine-grained timeouts |
| Configuration loading | 🟡 | `test_config` (4) | Relatively thin |
| Observability (health checks, metrics, Slowloris protection, heartbeat) | ✅ | `test_observability`, `test_runtime_config_hot_reload` | Includes security headers, excessive-header disconnect protection, and 5-second heartbeat |
| Bridge layer (Web ↔ Python), masking, corrupted state backup | ✅ | `test_bridge_cli`, `test_bridge_state` | |
| PR AI Code Review script (stateless, graceful skip on expired keys) | ✅ | `test_code_review` | Offline unit tests; makes no external API calls |

### Web (Node / React)

| Feature | Status | Tests | Notes |
| --- | --- | --- | --- |
| Pluggable Web LLM provider & `LLM_API_BASE` SSRF guard (`llmProvider.ts`) | ✅ | `llm-provider.test.ts`, `security-gate.test.ts` | Covers zero-key local Ollama, hybrid mode, SSRF blocking & mock `/chat/completions` |
| Cloud runtime host detection & system prompt isolation (`runtimeHost.ts`, `systemInstructions.ts`) | ✅ | `runtime-host.test.ts`, `system-instructions.test.ts` | Verifies AI Studio / Cloud Run detection and dedicated `LIVE_SYSTEM_INSTRUCTION` |
| Injection screening, input sanitization, history sanitization | ✅ | `prompt-guard.corpus.test.ts` | Uses the exact same corpus as Python |
| Secret masking in replies (incl. Telegram Bot Token & `AQ.`) | ✅ | `prompt-guard.corpus.test.ts` | Covers Google / `AQ.` / GitHub / OpenAI / Telegram Tokens and private key blocks |
| OWASP Web + LLM hardening (CSP/HSTS, `maxOutputTokens` cap) | ✅ | `owasp-hardening.test.ts` | Verifies security header assembly, HTTPS/proxy HSTS conditions, and output caps |
| Pluggable TTS probing and SSRF defense (`ttsConfigGuard.ts`) | ✅ | `tts-probe.test.ts` | Verifies zero-key-leak probing, metadata SSRF blocking, and `.onnx` path traversal defense |
| Dynamic admin config allowlist and heartbeat status (`runtimeConfigStore.ts`) | ✅ | `runtime-config.test.ts` | Verifies rejection of all secret fields, prompt-injection defense, atomic 0600 writes, and stale-offline detection |
| Per-address rate limiting | ✅ | `daily-conversation.test.ts` | `express-rate-limit` is additionally mounted in `server.ts` |
| Daily conversation retention (5 turns, midnight rollover clear) | ✅ | Same as above | `reconcile` / sync helper functions are untested |
| GitHub URL parsing and domain spoofing defense | ✅ | `github-url.test.ts`, `codeql-hardening.test.ts` | Strictly validates `github.com` host; no substring checks |
| Backend fail-closed security gate (Startup / Runtime 403) | ✅ | `security-gate.test.ts`, `test_main.py` | Verifies `.env 0600`, banned `123456`, strong remote token, `AQ.` & zero-key Ollama pass, SSRF block |
| Voice / text parameter-tampering type defense (CodeQL zero-alert hardening) | ✅ | `codeql-hardening.test.ts` | Verifies array / object tampering, `Buffer.byteLength`, `express-rate-limit` |
| Web behavioral defense (`evaluateWebBotRequest`, AES-256-GCM token, HTTP 429 rate limits & honeypot) | ✅ | `bot-guard.test.ts` | Covers no-`human`-bypass, uniform 300s `browser` token, 12/m challenge & 60/m・20/m mutating HTTP 429 limits |
| Observability (`observability.ts` W3C Trace, recursive log masking, Prometheus) | ✅ | `observability.test.ts` | Includes recursive masking of Telegram Tokens and Redis URL passwords |
| Gemini Live WebSocket proxy, single-use ticket, reverse-proxy Origin, PCM16 resampling | ✅ | `live-voice.test.ts` | Includes RFC 6455, IP-bound ticket, and local loopback end-to-end bridge tests (mocked upstream) |
| Malicious package lockfile scanning | ✅ | `malicious-scan.test.ts` | |
| Client IP, actor identity binding, `botGuardFetch` path | ✅ | `scripts/check-*.ts` | Check scripts rather than `node:test` |
| Rule file / generated file sync, ReDoS | ✅ | `test:guard` | |
| GitHub file tree fetch and download (`fetchRepositoryBundle`, etc.) | ❌ | — | Requires network; no recorded-response tests yet |
| Supply chain / compliance data (`supplyChainGuard`) | ❌ | — | |
| Server routes (`server.ts`, ~27 routes) | 🟡 | Local live E2E (21 items) & Release Smoke Test | No standalone `node:test` HTTP test file yet |
| Browser audio recording diagnostics | ❌ | — | Requires real microphone hardware |
| React UI (six tabs, recording, live call interface, buttons) | 🟡 | Built-in browser live screenshots & redaction verification | No automated component tests yet |

## What Is Not Done Yet (Stated Directly)

1. **No real audio recordings.** The sandbox has no human voice input, and private recordings cannot be committed to a public repo. Voice tests use preset transcription results. Filling this gap requires supplying anonymized audio samples under `tests/fixtures/`.
2. **No recorded-and-replayed real responses from external services.** Response payloads from models, STT, TTS, and Telegram are currently hand-crafted.
3. **Every ❌ in the tables above is a gap**, with Web behavioral defense and server routes (security-critical) being the highest priority to expand.
4. **Small corpus size** (71 entries): useful for catching bugs and regressions, not a statistically significant accuracy measurement.
