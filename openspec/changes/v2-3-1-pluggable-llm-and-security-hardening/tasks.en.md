# Tasks: v2.3.1 Pluggable Web LLM, Security Hardening, and Bilingual Operations Governance

> 🌐 **Language**: **English** | [繁體中文](./tasks.md)

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Workflow**: OpenSpec `spec-driven` (every task maps to a capability requirement, unit/security tests, PR anchor, and completion date)

---

## Phase 1: BotGuard Hardening & Rate Limits (Capability: `botguard-hardening` · Issue #146)
- [x] **1.1** Removed privileged `human` risk-scoring bypass in `server/botGuard.ts`, unified 300s `browser` token scope, and enforced non-automated UA + HMAC signature + SHA-256 PoW across all challenge modes (PR `#147` · `Completed: 2026-12-30`).
- [x] **1.2** Added per-IP challenge throttling (12 req/min) and per-token usage rate limits (60 req/min total, 20 mutating req/min returning HTTP 429) (PR `#147` · `Completed: 2026-12-30`).
- [x] **1.3** Expanded `tests/unit/bot-guard.test.ts` covering non-privileged scoring and HTTP 429 limits, and updated security docs clarifying BotGuard is anti-scraper friction rather than auth and recommending `WEB_API_TOKEN` + Cloudflare Turnstile / WAF (PR `#147` · `Completed: 2026-12-30`).

## Phase 2: `AQ.` Key Compatibility, PII Hygiene & Lockfile Discipline (Capability: `auth-key-pii-and-bilingual-ops` · Issues #148, #150, #128–#141)
- [x] **2.1** Updated `start-linux.sh` and `start-win11.ps1` regex (`^[A-Za-z0-9._-]{20,}$`) for `AQ.` Gemini auth keys and added `AQ.` secret redaction/blocking across TS, Python, and `.githooks/pre-commit` (PR `#149` · `Completed: 2026-12-30`).
- [x] **2.2** Standardized Telegram User ID PII warnings, `@userinfobot` / `getUpdates` lookup instructions, and custom web-only positive integer guidance across `.env.example`, `README*.md`, `docs/release/INSTALL-*.md`, and developer guides (PR `#151` · `Completed: 2026-12-30`).
- [x] **2.3** Landed reverse-proxy WebSocket `Origin` validation, `LIVE_SYSTEM_INSTRUCTION` vs. `BOT_SYSTEM_INSTRUCTION` separation, canonical lockfile hygiene (removed `bun.lock`, synced Python `uv` hash lockfiles), and regression tests (PRs `#131`, `#137`, `#142`, `#144`, `#145` · `Completed: 2026-12-30`).
- [x] **2.4** Achieved 100% EN ↔ Traditional Chinese documentation parity (with bidirectional switchers and 0 broken relative links) and updated `.github/workflows/release.yml` to bundle both `INSTALL.md` and `INSTALL.en.md` at archive root (PR `#159` · `Completed: 2026-12-30`).

## Phase 3: Pluggable Web LLM Provider & SSRF Guard (Capability: `pluggable-web-llm` · PR #160)
- [x] **3.1** Created zero-dependency `server/llmProvider.ts`: strict `validateLlmApiBaseUrl` SSRF guard, multi-provider `inspectWebLlmConfig` (OpenAI-compatible / zero-key local Ollama / Gemini), and native `fetch` `callOpenAiCompatibleChat` client (PR `#160` · `Completed: 2026-12-30`).
- [x] **3.2** Wired into `server.ts`, `server/securityGate.ts`, `scripts/doctor.mjs`, `start-linux.sh`, and `start-win11.ps1` so OpenAI-compatible / zero-key Ollama passes Security Gate and `doctor` without `GEMINI_API_KEY`, scoping Gemini keys strictly to Live Voice and Web Gemini STT (PR `#160` · `Completed: 2026-12-30`).
- [x] **3.3** Added the explicit **Feature × API Key Matrix** and copy-ready OpenAI / Groq / Ollama examples to `.env.example` and 5 complete EN/zh-TW documentation pairs (PR `#160` · `Completed: 2026-12-30`).
- [x] **3.4** Added `tests/unit/llm-provider.test.ts` and expanded `tests/unit/security-gate.test.ts` (zero-key Ollama pass, hybrid mode, SSRF startup rejection, mock `/chat/completions`); verified 170/170 Node tests and 421/421 Python tests pass (PR `#160` · `Completed: 2026-12-30`).

## Phase 4: OpenSpec Archival & Preview Release Governance
- [x] **4.1** Authored complete bilingual OpenSpec documentation under `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/` (`.openspec.yaml`, `proposal.{md,en.md}`, `design.{md,en.md}` with ADR-01 through ADR-05, 3 `specs/*/spec.{md,zh-TW.md}`, and `tasks.{md,en.md}`) per `openspec/config.yaml` (`Completed: 2026-12-30`).
- [x] **4.2** Cross-linked `openspec/changes/` from `README.md`, `README.zh-TW.md`, `docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md`, and `docs/安全設計與取捨.md` so contributors and reviewers immediately discover every architectural decision and trade-off (`Completed: 2026-12-30`).
- [x] **4.3** Published the refreshed preview verification bundle on an incremented branch (deleting the superseded `preview/v2.3.1-rc.*` branch without force-push) while holding the official `v2.3.1` Git tag for operator sign-off after cross-model verification (`Completed: 2026-12-30`).
