# Design & Trade-offs: v2.3.1 Pluggable Web LLM, Security Hardening, and Bilingual Operations Governance

> 🌐 **Language**: **English** | [繁體中文](./design.md)

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Implemented Commit**: `main @ c42a463` (PRs `#131`–`#160`)

---

## 1. Architectural Context & Goals

This project maintains a lean dual-runtime architecture (Node.js 22 / Express + React Web Console; Python 3.11+ async Telegram Bot) bounded by **Tier-1 hardware constraints (1 vCPU / 1 GB RAM, optional Redis)**.

Every change in the `v2.3.1` cycle adheres to three non-negotiable engineering principles:

1. **No Vendor Lock-In**: General text chat and free/local voice replies (Edge-TTS / local Piper) must never force users into Google AI Studio or any single cloud LLM vendor.
2. **Deterministic Security (Fail-Closed & SSRF-Safe)**: Supporting custom LLM base URLs must never open an SSRF vector; BotGuard must never expose a privileged bypass around behavioral risk scoring.
3. **Auditable & Bilingual by Default**: Every trade-off, boundary, and key scope must be documented consistently across code, automated tests, and paired English / Traditional Chinese documentation.

---

## 2. System Architecture & Trust Boundaries

```mermaid
flowchart LR
    Browser["Browser Client\n(Web Bot / Live Voice)"] -->|"HTTPS / localhost\nWEB_API_TOKEN (remote)"| Guard["BotGuard + Rate Limits\n12/m challenge · 60/m token · 20/m write\n(no human bypass)"]
    Guard -->|"Uniform 300s browser token"| Gate["SecurityGate (Fail-Closed)\n.env 0600 · ALLOWED_USER_IDS\nLLM_API_BASE SSRF Guard"]

    Gate -->|"Text Chat /api/bot/chat"| Router["Web LLM Router\n(server/llmProvider.ts)"]
    Router -->|"LLM_PROVIDER=openai / auto\nSSRF: https:// only"| RemoteLLM["OpenAI / Groq /\nOpenRouter / DeepSeek"]
    Router -->|"SSRF: http:// loopback\n127.0.0.1 / localhost only"| LocalLLM["Local Ollama / vLLM\n(Zero Cloud Key)"]
    Router -->|"LLM_PROVIDER=gemini"| GeminiChat["Google Gemini\n(gemini-3.1-flash-lite)"]

    Gate -->|"Optional: Live Voice\n/api/bot/live-ws (30s 1-use ticket)"| LiveProxy["RFC 6455 WS Proxy\n(requires GEMINI_API_KEY +\nreverse-proxy Origin check)"]
    LiveProxy -->|"Proprietary Bidi PCM"| GeminiLive["Gemini Live API\n(gemini-live-1)"]

    Gate -->|"Free / Local Voice Reply"| TTS["Edge-TTS / Piper / OpenAI TTS"]
```

### Trust Boundaries
- **Boundary A (Browser → Express)**: All LLM credentials (`LLM_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) stay strictly server-side. Status endpoints expose only `provider`, `state`, `liveVoiceAvailable`, and redacted guidance—**zero secret exposure**.
- **Boundary B (Express → Upstream LLM)**: `validateLlmApiBaseUrl()` runs **both at startup (`SecurityGate`) and before every HTTP request (`callOpenAiCompatibleChat`)**, preventing SSRF to cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) or plaintext internal services.
- **Boundary C (Browser → `/api/bot/live-ws`)**: Protected by 30-second single-use IP-bound tickets (`POST /api/bot/live-ticket`), reverse-proxy-aware same-origin `Origin` validation (`APP_URL`, `Host`, `X-Forwarded-Host`), and a dedicated `LIVE_SYSTEM_INSTRUCTION`.

---

## 3. Architectural Decision Records & Trade-offs (ADRs)

### ADR-01: Pluggable Web LLM Provider & `auto` Resolution Precedence (Status: ✅ Accepted · 2026-12-30)

- **Problem**: Previously, `server.ts` hardcoded `@google/genai` for all Web Bot replies, forcing users to obtain a Google AI Studio key even though the Telegram Bot already supported OpenAI-compatible endpoints and local Ollama.
- **Decision**: Added zero-dependency `server/llmProvider.ts` (using Node 22 native `fetch`), supporting `LLM_PROVIDER=auto|openai|gemini`, `LLM_API_BASE`, `LLM_API_KEY`, and `LLM_MODEL`.
- **Deliberate Trade-off in `auto` Precedence**:
  1. When project-specific `LLM_API_BASE` or `LLM_API_KEY` is explicitly configured → **prefer OpenAI-compatible / local Ollama**, even if `GEMINI_API_KEY` is also present (keeping `liveVoiceAvailable = true`, enabling hybrid "OpenAI/Ollama text + Gemini Live Voice" setups).
  2. When only ambient `OPENAI_API_KEY` exists alongside `GEMINI_API_KEY` → **keep Gemini as default**, preventing unexpected provider switches when a developer happens to have `OPENAI_API_KEY` globally exported in their shell.
  3. When only `OPENAI_API_KEY` is present (no `GEMINI_API_KEY`) → auto-select OpenAI cleanly.
- **Rejected Alternative**:
  - *Adopting LangChain or Vercel AI SDK*: Significantly expands `node_modules` supply-chain surface and maintenance burden; standard `/chat/completions` requires ~80 lines of native `fetch` with zero new dependencies and 100% deterministic unit tests.
- **1C/1G Memory Impact**: `~0 MB` **`[Architectural estimate — unprofiled]`** (`0` new npm packages **`[Measured]`**, no persistent connection pools).

---

### ADR-02: Strict SSRF Guard on `LLM_API_BASE` with Loopback Exception for Ollama (Status: ✅ Accepted · 2026-12-30)

- **Problem**: Allowing an arbitrary `LLM_API_BASE` without URL validation risks cloud-metadata SSRF on GCP/AWS/Alibaba Cloud or leaking API keys over plaintext remote HTTP.
- **Decision**: `validateLlmApiBaseUrl()` enforces four allowlist invariants:
  1. Schemes restricted strictly to `https:` and `http:` (blocks `file:`, `gopher:`, `data:`, etc.).
  2. Embedded URL credentials (`https://user:pass@...`) are rejected; secrets must use `LLM_API_KEY`.
  3. Cloud metadata and link-local addresses are blocked (`169.254.169.254`, `169.254.*`, `metadata.google.internal`, `metadata.goog`, `100.100.100.200`, `169.254.170.2`, `fe80:*`, `0.0.0.0`, `::`).
  4. Plaintext `http://` is permitted **exclusively for explicit loopback hosts** (`127.0.0.1`, `localhost`, `::1`), enabling zero-key local Ollama / vLLM / LM Studio without TLS friction (defaulting to a harmless `Bearer ollama` header when `LLM_API_KEY` is empty).
- **Honest Trade-offs & Limitations**:
  - *Plaintext LAN IPs (e.g., `http://192.168.1.50:11434/v1`) are intentionally rejected*: Multi-host LAN operators must front remote Ollama with HTTPS (Caddy/Nginx) or an SSH tunnel; this prevents SSRF scanning across private networks and plaintext credential transit.
  - *No custom DNS-rebinding double-lookup layer*: `LLM_API_BASE` is an operator-controlled `.env` / cloud secret (never supplied by untrusted HTTP clients), so static URL validation plus fail-closed startup enforcement matches the single-operator threat model.

---

### ADR-03: Scoping `GEMINI_API_KEY` to Live Voice & Web Gemini STT Only (Status: ✅ Accepted · 2026-12-30)

- **Problem**: Users rightly pointed out that while Gemini Live Voice inherently requires a Google Gemini key, documentation and startup checks made it look like the entire project required Google AI Studio.
- **Decision**:
  - Updated `SecurityGate`, `scripts/doctor.mjs`, `start-linux.sh`, `start-win11.ps1`, and `/ready` to validate `inspectWebLlmConfig().state === 'ready'`. Any valid OpenAI-compatible endpoint or zero-key local Ollama passes startup and `/api/bot/chat`, setting `liveVoiceAvailable = false` instead of blocking the app.
  - Calling `transcribeVoiceAudio()` (`/api/bot/voice*`) or `/api/bot/live-ticket` without `GEMINI_API_KEY` returns a clear, actionable message explaining that only that specific feature requires a Google key while text chat + Edge-TTS remain fully functional.
- **Deliberate Trade-off (Why Web Mic STT Was Not Rewritten in `v2.3.1`)**:
  - Web `/api/bot/voice*` currently performs audio transcription via `@google/genai`. Adding an OpenAI-compatible `/audio/transcriptions` multipart upload client with separate `STT_API_BASE` / `STT_API_KEY` SSRF validation is a minor-version feature addition, not a patch fix.
  - For `v2.3.1`, we chose to **make the Feature × API Key Matrix unmistakable across all 11 doc/template files** and clearly point Google-free users to Web text chat + Edge-TTS/Piper or the Telegram Bot (which already supports OpenAI / self-hosted Whisper STT).

---

### ADR-04: BotGuard Hardening — Removing `human` Bypass & Adding Dual HTTP 429 Limits (Status: ✅ Accepted · 2026-12-30, Issue #146)

- **Problem**: Earlier BotGuard tokens with `scope: "human"` bypassed behavioral risk scoring, and `/api/bot/challenge` lacked dedicated per-IP throttling.
- **Decision**:
  1. Removed the privileged `human` bypass completely; all verified browsers receive a uniform 300-second `browser` token and **continue undergoing behavioral risk evaluation on every request**.
  2. Enforced non-automated User-Agent checks, HMAC-SHA256 challenge signatures, and SHA-256 Proof-of-Work across all challenge modes.
  3. Added dual HTTP 429 rate limits: **12 req/min** per IP on `/api/bot/challenge*`, and **60 req/min** per token (**20 mutating req/min**).
- **Trade-offs & Honest Ceiling**:
  - State remains in-memory (zero Redis dependency for 1C/1G), meaning limits reset on restart and are not shared across horizontal replicas.
  - Explicitly documented as anti-scraper friction—**never authentication**—requiring `WEB_API_TOKEN` plus edge WAF / Cloudflare Turnstile when exposed publicly.

---

### ADR-05: `AQ.` Key Compatibility, PII Hygiene, Bilingual Parity & Non-Force-Push Preview Branches (Status: ✅ Accepted · 2026-12-30, Issues #148, #150)

- **Decision 1 (`AQ.` Auth Keys & Redaction)**: Google rejects Standard keys starting Sept 2026 and issues `AQ.` auth keys containing `.`. Startup scripts now validate `^[A-Za-z0-9._-]{20,}$`, while `promptGuard.ts`, `bot/observability.py`, and `.githooks/pre-commit` redact/block `AQ.` tokens consistently.
- **Decision 2 (Telegram User ID as Sensitive PII)**: All install guides, `.env.example`, and default UI masking explicitly warn against committing, pasting, or screenshotting real Telegram User IDs, and document custom local positive integers (excluding `123456`) for Web-only setups.
- **Decision 3 (100% EN ↔ Traditional Chinese Parity)**: Every Markdown document maintains a paired translation with bidirectional top-of-file language switchers; `.github/workflows/release.yml` and preview archives bundle both `INSTALL.md` and `INSTALL.en.md` at archive root.
- **Decision 4 (Non-Force-Push Preview Branch Governance)**: Every pre-release bundle is published on a fresh incremented branch (e.g., `preview/v2.3.1-rc.5` → `rc.6`) while deleting the superseded branch, preserving auditable history without force-pushing; official SemVer tags are cut only after cross-model verification and explicit operator sign-off.

---

### ADR-06: Zero-SDK Native Anthropic Claude Messages API Integration Across Both Runtimes (Status: ✅ Accepted · 2026-12-30)

- **Problem**: While Anthropic offers an OpenAI compatibility layer (`https://api.anthropic.com/v1`) for quick evaluation, Anthropic's official documentation positions it as non-production and recommends the native Messages API (`POST /v1/messages`) for full features such as prompt caching, native `system` fields, accurate overload handling (`HTTP 529`), and reliable SSE streaming.
- **Decision**:
  1. **Zero New External SDK Dependencies**: Rejected adding `@anthropic-ai/sdk` or Python `anthropic`; implemented `callAnthropicMessagesChat()` in `server/llmProvider.ts` on Node 22 native `fetch`, and extended `telegram-voice-bot/bot/opencode_client.py` on existing `httpx` for both `chat()` and native SSE `chat_stream()` (`content_block_delta` / `text_delta`). New runtime dependencies: `0` **`[Measured]`**; frontend bundle growth: `0 bytes` **`[Measured]`**.
  2. **Strict Protocol Normalization & Optional Enhancements**:
     - Hoists system instruction into top-level `system` (attaching `cache_control: { type: "ephemeral" }` when `ANTHROPIC_PROMPT_CACHE=true`).
     - Normalizes history via `buildAnthropicMessages()` / `_build_anthropic_messages()` (`model` → `assistant`, drops leading non-`user` turns, merges consecutive same-role turns) to guarantee strict user/assistant alternation without HTTP 400 errors.
     - Supports `ANTHROPIC_API_VERSION` (default `2023-06-01`), optional `ANTHROPIC_WORKSPACE_ID` (allowlist regex `^[A-Za-z0-9._-]{1,128}$` preventing header injection), and configurable `LLM_TIMEOUT_MS` (default `20000`, clamped to `5000–120000`).
  3. **Synchronized Security & Secret Redaction Hardening**:
     - `ANTHROPIC_API_BASE` shares `validateLlmApiBaseUrl()` SSRF validation; `.githooks/pre-commit` adds a zero-dependency `sk-ant-[0-9A-Za-z_-]{20,}` blocker; Python `opencode_client.py` widens `_SUSPICIOUS_TAIL_RE` `sk-` holdback from `60` to `140` chars so ~108-char `sk-ant-api03-...` keys cannot leak across SSE chunks; `main.py` registers `ANTHROPIC_API_KEY` in `TokenRedactingFormatter` and the error ring buffer.
- **Honest Trade-offs & Scope**:
  - Native Claude powers text chat (paired with free Edge-TTS / local Piper for voice output); Web mic Gemini STT and the Gemini Live Voice tab still require optional `GEMINI_API_KEY`.
  - Without a live paid Claude API key in CI, verification covers mocked HTTP & SSE unit suites on both runtimes (Node `176/176` **`[Measured]`**, Python `424/424` **`[Measured]`**); live cloud round-trip verification occurs when the operator supplies their own key.

---

## 4. Failure & Degradation Modes

| Component | Failure Scenario | System Behavior | User Impact & Remediation |
|---|---|---|---|
| `llmProvider.ts` | No `GEMINI_API_KEY`, valid native Claude or OpenAI-compatible / local Ollama set | **Starts & chats normally**; `liveVoiceAvailable = false` | Web Bot chat + Edge-TTS work normally; Live tab guides optional Gemini key setup |
| `llmProvider.ts` | `ANTHROPIC_API_BASE` / `LLM_API_BASE` points to `169.254.169.254` or remote `http://` | **Fail-closed startup refusal** (`llm_api_base_invalid`) | Prints SSRF remediation; zero outbound network request issued |
| `llmProvider.ts` | Claude API returns HTTP `401/403`, `429`, `529`, or times out | Request fails with redacted guidance (zero secret leak) | Server stays healthy; check key / `ANTHROPIC_WORKSPACE_ID` or raise `LLM_TIMEOUT_MS` |
| `llmProvider.ts` | Local Ollama stopped or times out (> `LLM_TIMEOUT_MS`) | Request fails with secret-free error message | Server stays healthy; resumes immediately once Ollama is up |
| `transcribeVoiceAudio` | Claude / OpenAI / Ollama mode (no `GEMINI_API_KEY`) invokes Web mic STT | Rejects with clear guidance before client init | Guides user to text chat + Edge-TTS or optional `GEMINI_API_KEY` |
| `botGuard.ts` | Single token exceeds 60 req/min or 20 mutating req/min | Returns **HTTP 429** + `Retry-After` | Normal humans unaffected; automated bursts throttled |

---

## 5. 1C/1G Memory & Resource Impact

- **New runtime dependencies**: `0` **`[Measured]`** (`server/llmProvider.ts` relies purely on Node 22 native `fetch`, `URL`, and `AbortController`).
- **Resident memory overhead**: `< 1 MB` **`[Architectural estimate — unprofiled]`** (bounded sliding-window token usage counters with periodic pruning).
- **Frontend bundle impact**: `0 bytes` **`[Measured]`** (all LLM routing, SSRF guards, and BotGuard rate limiters run strictly server-side).
