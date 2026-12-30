# Capability: botguard-hardening

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Related Issue / PR**: `#146` / PR `#147` (`add0b67`) — Harden BotGuard challenge, remove privileged `human` bypass & enforce multi-layer rate limits

## Purpose

Eliminate the privileged `human` risk-scoring bypass in BotGuard, enforce cryptographic challenge verification across all modes, bound challenge issuance and per-token usage with HTTP 429 rate limits, and document BotGuard accurately as anti-scraper friction rather than authentication.

## ADDED Requirements

### Requirement: Uniform Non-Privileged Challenge Token Scope
BotGuard (`server/botGuard.ts`) SHALL NOT issue any token scope that bypasses behavioral risk scoring; all verified browser tokens SHALL use a uniform 300-second `browser` scope and remain subject to risk evaluation on every subsequent request.

#### Scenario: Verified browser token still undergoes behavioral risk scoring
- **GIVEN** a client completes a valid BotGuard challenge and obtains an AES-256-GCM IP/UA-bound `browser` token (TTL 300s)
- **WHEN** subsequent requests present that valid token alongside high-risk automated behavior (e.g., burst abuse or suspicious headers)
- **THEN** BotGuard SHALL NOT skip risk scoring based on token scope
- **AND** the token payload SHALL NOT carry a privileged `human` bypass flag

### Requirement: Mandatory Non-Automated UA, HMAC Signature, and PoW Verification
Challenge verification (`POST /api/bot/challenge/verify`) SHALL require a non-automated User-Agent, a valid server-side HMAC challenge signature, and a valid SHA-256 Proof-of-Work solution across every challenge mode.

#### Scenario: Automated User-Agent or invalid PoW is rejected with HTTP 403
- **GIVEN** a client requests `/api/bot/challenge` or submits `/api/bot/challenge/verify` with an automated User-Agent (e.g., `curl`, `python-requests`) or an invalid PoW nonce / tampered HMAC
- **WHEN** BotGuard validates the submission
- **THEN** BotGuard SHALL reject the request with `HTTP 403` and SHALL NOT issue an `X-Bot-Guard-Token`

### Requirement: Per-IP Challenge Throttling and Per-Token Usage Rate Limits
BotGuard SHALL enforce dedicated sliding-window rate limits returning `HTTP 429` with `Retry-After`: at most **12 requests/minute per IP** on `/api/bot/challenge*`, and at most **60 total requests/minute** (**20 mutating requests/minute**) per issued token.

#### Scenario: Excessive challenge requests from a single IP return HTTP 429
- **GIVEN** a single client IP sends more than 12 requests within 60 seconds to `/api/bot/challenge`
- **WHEN** the 13th request arrives within the window
- **THEN** BotGuard SHALL return `HTTP 429` with a positive `Retry-After` header

#### Scenario: Single token exceeding 20 mutating requests/min is throttled with HTTP 429
- **GIVEN** a verified `browser` token submits 20 paced mutating (`POST`) requests within 60 seconds
- **WHEN** the 21st mutating request arrives using the same token within the 60-second window
- **THEN** BotGuard SHALL reject the request with `HTTP 429`

### Requirement: Explicit Security Boundary Documentation (Anti-Scraper Friction, Not Auth)
Project documentation (`README*.md`, `docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md`, `docs/安全設計與取捨.md`) SHALL explicitly state that BotGuard is lightweight anti-scraper friction—not authentication—and that public internet deployments MUST enforce `WEB_API_TOKEN` plus an edge WAF / Cloudflare Turnstile.

#### Scenario: Public deployment guidance mandates WEB_API_TOKEN and edge WAF
- **GIVEN** an operator reads the security section of `README.md` or `README.zh-TW.md`
- **WHEN** evaluating BotGuard for internet-facing deployments
- **THEN** the documentation SHALL state that BotGuard is not authentication and SHALL recommend `WEB_API_TOKEN` + Cloudflare Turnstile / WAF
