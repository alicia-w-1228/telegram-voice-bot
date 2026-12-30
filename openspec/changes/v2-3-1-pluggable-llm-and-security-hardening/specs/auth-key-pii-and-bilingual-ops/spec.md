# Capability: auth-key-pii-and-bilingual-ops

> 🌐 **Language**: **English** | [繁體中文](./spec.zh-TW.md)

> **Related Issues / PRs**: `#148` (PR `#149`), `#150` (PR `#151`), `#138`–`#141` (PR `#142`, `#144`), PR `#143`, PR `#159`

## Purpose

Standardize support and secret redaction for `AQ.` Gemini auth keys, enforce Telegram User ID PII protection guidance, guarantee 100% EN ↔ Traditional Chinese documentation parity across the repository and release packages, and codify non-force-push preview release governance.

## ADDED Requirements

### Requirement: AQ.-Prefixed Gemini Auth Key Compatibility & Secret Redaction
Startup scripts (`start-linux.sh`, `start-win11.ps1`) and `server/securityGate.ts` SHALL accept valid `AQ.`-prefixed Gemini auth keys containing `.` (`^[A-Za-z0-9._-]{20,}$`), while TypeScript (`promptGuard.ts`), Python (`bot/observability.py`), and `.githooks/pre-commit` SHALL redact or block leaked `AQ.` tokens.

#### Scenario: AQ. auth key passes startup validation and Security Gate
- **GIVEN** a syntactically valid `AQ.`-prefixed Gemini auth key (`length >= 20`, containing `.`)
- **WHEN** validated by `start-linux.sh`, `start-win11.ps1`, and `evaluateSecurityGate()`
- **THEN** validation SHALL succeed without requiring an `AIza` prefix

#### Scenario: Leaked AQ. auth key is redacted from logs and blocked by pre-commit hook
- **GIVEN** a log payload or staged commit diff contains an `AQ.`-prefixed auth token
- **WHEN** processed by output/log redactors or `.githooks/pre-commit`
- **THEN** the token SHALL be replaced with a redacted placeholder in logs/outputs and blocked prior to commit

### Requirement: Telegram User ID PII Hygiene & Web-Only Alternative
All setup documentation (`.env.example`, `README*.md`, `docs/release/INSTALL-*.md`, `docs/DEVELOPER_GUIDE.en.md`, `docs/開發者說明.md`) SHALL explicitly warn that real Telegram User IDs are sensitive PII (never committed, posted in Issues, or shown in screenshots), document `@userinfobot` / Bot API `getUpdates` lookup, and document custom positive integers (excluding `123456`) for Web-only mode.

#### Scenario: Banned default ID 123456 fails startup while custom web-only integer passes
- **GIVEN** `ALLOWED_USER_IDS="123456"`
- **WHEN** `evaluateSecurityGate()` runs
- **THEN** `startupPassed` SHALL be `false` with violation `banned_default_user_id`
- **AND** setting a custom positive integer (e.g., `ALLOWED_USER_IDS="10001"`) SHALL pass allowlist validation without requiring a real Telegram account

### Requirement: 100% Bilingual Documentation Parity & Release Archive Inclusion
Every Markdown documentation file in the repository SHALL have both English and Traditional Chinese counterparts with bidirectional top-of-file language switchers and zero broken relative links, and both Linux and Windows release archives SHALL include `INSTALL.md` (zh-TW) and `INSTALL.en.md` (English) at the top level.

#### Scenario: Release archives contain both bilingual INSTALL guides and zero secrets
- **GIVEN** a Linux `.tar.gz` or Windows `.zip` archive generated from `main`
- **WHEN** inspected prior to publishing
- **THEN** the archive SHALL contain both top-level `INSTALL.md` and `INSTALL.en.md`
- **AND** the archive SHALL contain zero `.env` files

### Requirement: Non-Force-Push Preview Branch & Cross-Model Release Gate
Pre-release verification bundles SHALL be pushed to a fresh incremented branch (`preview/vX.Y.Z-rc.N`) while deleting the superseded `preview/vX.Y.Z-rc.(N-1)` branch (never force-pushing), and official SemVer release tags SHALL NOT be created without explicit operator approval following cross-model verification.

#### Scenario: Publishing a new preview candidate replaces the old branch cleanly without force-push
- **GIVEN** an existing remote preview branch `preview/v2.3.1-rc.N`
- **WHEN** a new verification bundle is packaged after new commits land on `main`
- **THEN** the automation SHALL push a brand-new branch `preview/v2.3.1-rc.(N+1)` and delete `preview/v2.3.1-rc.N`
- **AND** SHALL NOT push a `v2.3.1` Git tag until the operator explicitly approves release
