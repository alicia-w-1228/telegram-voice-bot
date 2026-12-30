# OWASP Top 10 (Web + LLM 2025) Security Compliance Report

> 🌐 **Language**: **English** | [繁體中文](./OWASP_SECURITY_COMPLIANCE.md)

> **Audit & Remediation Date**: `2026-12-29`  
> **Scope**: Full-stack `telegram-voice-bot` (Node.js/Express Web Console, React frontend, Python Telegram Bot core)

---

## 1. OWASP Top 10 (Web Application Security Baseline)

| Item | Status | Implemented Controls (Corresponding Code & Tests) |
|---|---|---|
| **A01 Broken Access Control** | ✅ Hardened | Fail-Closed [`server/securityGate.ts`](../server/securityGate.ts) (mandatory interception at startup and runtime), mandatory `ALLOWED_USER_IDS` (`123456` banned), mandatory 32+ character `WEB_API_TOKEN` for non-loopback bindings (constant-time comparison), 30-second single-use IP-bound ticket + same-origin validation for real-time voice calls ([`server/live/geminiLiveProxy.ts`](../server/live/geminiLiveProxy.ts)) |
| **A02 Cryptographic Failures** | ✅ Hardened | AES-256-GCM IP/UA-bound short-lived tokens, `crypto.randomUUID()`, POSIX `.env` enforced `0600`, mandatory HTTPS `APP_URL` for remote access, automatic **`Strict-Transport-Security` (HSTS)** over HTTPS / trusted proxies ([`server/owaspHeaders.ts`](../server/owaspHeaders.ts)) |
| **A03 Injection** | ✅ Hardened | Zero SQL query surface, `spawn()` exclusively uses argument arrays (never `shell: true`), [`server/voiceInputGuard.ts`](../server/voiceInputGuard.ts) prevents parameter type confusion, cross-language shared `injection_rules.json`, React default escaping (no `dangerouslySetInnerHTML`) |
| **A04 Insecure Design** | ✅ Hardened | Fail-Closed startup gate, 3-tier rate limiting (`express-rate-limit` + `checkRateLimit` + Redis Lua), Observability Slowloris connection and header limits, hidden form-field honeypot + IP quarantine |
| **A05 Security Misconfiguration** | ✅ Hardened | Disabled `x-powered-by`, site-wide **`Content-Security-Policy` (CSP)** (production `script-src 'self'; object-src 'none'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` ([`server/owaspHeaders.ts`](../server/owaspHeaders.ts) + `tests/unit/owasp-hardening.test.ts`) |
| **A06 Vulnerable & Outdated Components** | ✅ Hardened | `npm ci --ignore-scripts`, Python `--require-hashes`, `scripts/check-malicious-packages.mjs`, CI `dependency-review` + `pip-audit` + CodeQL + Codacy + CycloneDX SBOM |
| **A07 Identification & Authentication Failures** | ✅ Hardened | Mandatory high-entropy 32+ character tokens, single-use anti-replay (PoW challenge + Live WS Ticket), blocking of Telegram Bot account loops |
| **A08 Software & Data Integrity Failures** | ✅ Hardened | Comprehensive SHA-256 verification for release archives and developer scripts, automatic backup of corrupted state files, GitHub Actions pinned to full commit SHAs |
| **A09 Security Logging & Monitoring Failures** | ✅ Hardened | Structured JSON logging + Prometheus `/metrics`, BotGuard block and honeypot metrics, recursive log redaction for API keys / Telegram tokens / Redis passwords |
| **A10 SSRF** | ✅ Hardened | Express sole local probe locked strictly to `127.0.0.1`, GitHub URL host and owner regex validation, model ID allowlist regex |

---

## 2. OWASP Top 10 for LLM Applications (2025 Large Language Model Security Baseline)

| Item | Status | Implemented Controls (Corresponding Code & Tests) |
|---|---|---|
| **LLM01 Prompt Injection** | ✅ Dual-Side Synchronized Hardening | Web ([`promptGuard.ts`](../promptGuard.ts)) and Python ([`opencode_client.py`](../telegram-voice-bot/bot/opencode_client.py)) share a single `injection_rules.json`, NFKC normalization + stripping of zero-width/bidirectional invisible characters, **both sides isolate user input with `<user_message>...</user_message>` boundary tags and escape tag breakout attempts**, secondary filtering after speech transcription |
| **LLM02 Sensitive Information Disclosure** | ✅ Dual-Side Synchronized Hardening | Web [`sanitizeBotOutput`](../promptGuard.ts) and Python [`sanitize_bot_output`](../telegram-voice-bot/bot/opencode_client.py) (including SSE `chat_stream` sliding-window redaction) comprehensively mask Gemini/GitHub/OpenAI/Telegram tokens, `redis://` passwords, and private keys; `GEMINI_API_KEY` is never sent to the browser |
| **LLM03 Supply Chain** | ✅ Hardened | Official API endpoints pinned, model identifier allowlist regex, dependency hash pinning and malicious package scanning |
| **LLM04 Data & Model Poisoning** | ✅ Hardened | Conversation history passes through a role allowlist before being sent to the model (dropping forged `system`/`tool` roles) along with injection/secret screening |
| **LLM05 Improper Output Handling** | ✅ Hardened | Model responses are rendered strictly as plain text and truncated at the character limit (4,000 chars), never passed to `eval` / `spawn` / SQL / `innerHTML` |
| **LLM06 Excessive Agency** | ✅ Hardened | Zero Function Calling / Shell / file tool grants (principle of least privilege) |
| **LLM07 System Prompt Leakage** | ✅ Dual-Side Synchronized Hardening | Both Web and Python embed `SYSTEM_POLICY_SENTINEL` (`UNTRUSTED_USER_DATA_BOUNDARY`); if model output contains the sentinel string, the entire response is immediately intercepted and replaced |
| **LLM08 Vector & Embedding Weaknesses** | ➖ Not Applicable | System does not use RAG or a vector database |
| **LLM09 Misinformation** | ✅ Baseline Protection | Strict verbatim STT instructions and silence/noise filtering; not an automated medical/financial decision system |
| **LLM10 Unbounded Consumption** | ✅ Dual-Side Synchronized Hardening | Python side enforces `ZEN_MAX_TOKENS` + Redis quota + 5–10 MB audio file limits; Web side explicitly applies **`maxOutputTokens`** to Gemini Chat/STT calls (`GEMINI_MAX_OUTPUT_TOKENS`, clamped to `64..4096`, default `1024` / STT `512`) + 3-tier rate limiting + Live 4-connection / 5-minute idle caps |
