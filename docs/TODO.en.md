# Project Backlog & Improvement Tracking List (TODO)

> 🌐 **Language**: **English** | [繁體中文](./TODO.md)

> This list was compiled by comparing project Markdown documentation line-by-line against the current codebase. It includes items already completed and checked off (with completion dates) as well as pending backlog items scheduled for future work.
> **Last Audited Date**: `2026-12-30`

---

## 1. Completed Items (Checked Off with Completion Date)

- [x] **Resolved open GitHub CodeQL security alerts (Critical ×4 parameter tampering, High rate limiting, and incomplete URL validation)** — `Completed: 2026-12-29` (PR #100, `server/voiceInputGuard.ts`, `express-rate-limit`, `githubUrlAndTreeUtils.ts`)
- [x] **Core performance and stability optimizations (JSZip lazy loading, Redis read-only health probe and server `TIME` lease, Observability Slowloris protection, automatic backup of corrupted state, `httpx` adaptive connection pool)** — `Completed: 2026-12-29` (PR #99)
- [x] **Applied full sensitive-field redaction across frontend and Compliance UI and re-captured 7 clean, redacted operational screenshots** — `Completed: 2026-12-29` (PR #101, `BotLiveConsole.tsx`, `server.ts`, `SystemResourcesPanel.tsx`, `sbomAndSupplierService.ts`)
- [x] **Created the "Visual Quick-Start" illustrated user guide `docs/USER_GUIDE_VISUAL.md`** — `Completed: 2026-12-29` (PR #101, bundled with the `v2.2.0` release archives)
- [x] **Closed known gaps in output/log redaction (added Telegram Bot Token and `redis://` URL password redaction)** — `Completed: 2026-12-29` (PR #102, `promptGuard.ts`, `observability.ts`)
- [x] **Added high-priority security module TDD tests (Web BotGuard and Observability; Node tests expanded to 127, total project tests to 521)** — `Completed: 2026-12-29` (PR #102, `tests/unit/bot-guard.test.ts`, `tests/unit/observability.test.ts`)
- [x] **Removed the final occurrence of the legacy template name `RepoFetch`** — `Completed: 2026-12-29` (PR #101–#102, `index.html`, `src/App.tsx`)
- [x] **Published official release `v2.2.0` verified with real-machine Linux + Windows smoke tests** — `Completed: 2026-12-29` (including `SHA256SUMS.txt` and CycloneDX SBOM)
- [x] **Audited project Markdown files individually and corrected every discrepancy against the codebase** — `Completed: 2026-12-29`
- [x] **Removed the `Email / ZIP` tab, Gmail/Firebase OAuth services, and backend dynamic project ZIP packaging endpoints** — `Completed: 2026-12-29` (PR #104, deleted `EmailDeliveryPanel.tsx`, `gmail.ts`, `googleAuth.ts`, uninstalled `firebase`, trimming 147 packages)
- [x] **Completed dual-platform release installation guides, release verification docs, and SemVer / Pre-release / weekly cadence release policy** — `Completed: 2026-12-29` (PR #105–#106, `docs/release/INSTALL-{LINUX,WINDOWS}.md`, `docs/release/RELEASE_PROCESS.md`, `.github/workflows/release.yml`)
- [x] **Fixed Issue #107 (switched `npm start` to `tsx server.ts`, moved `tsx` to `dependencies`, and added a CI startup smoke test)** — `Completed: 2026-12-29` (PR #108)
- [x] **Finalized roadmap decision for Issue #22 and `Spec_bot_management_web.md` (ADR-01)**: Officially unified the dynamic management console on **Node/Express + React + Python** and created OpenSpec `openspec/changes/align-issues-22-25-26/` — `Completed: 2026-12-29` (PR #109)
- [x] **Completed 4 security hardenings identified by the OWASP Web + LLM compliance audit (CSP/HSTS, `maxOutputTokens`, Python `<user_message>` boundary tags + model output/stream secret & system prompt sentinel interception)** — `Completed: 2026-12-29` (PR #110, `server/owaspHeaders.ts`, `opencode_client.py`)
- [x] **Fully implemented Issues #26, #25, and #22 per the approved OpenSpec (`align-issues-22-25-26`), passing dual-side TDD and static security checks** — `Completed: 2026-12-29` (PRs #111, #122, #126)
- [x] **Cleared open CodeQL alerts, removed `bun.lock`, synced Python `uv` hash lockfiles, and fixed cloud preview / reverse-proxy WebSocket Origin validation (Issues #112–#141)** — `Completed: 2026-12-30` (PRs #131, #137, #142–#145)
- [x] **Hardened BotGuard (removed `human` bypass, unified 300s `browser` scope, added per-IP 12/m and per-token 60/m・20/m mutating HTTP 429 rate limits, Issue #146)** — `Completed: 2026-12-30` (PR #147)
- [x] **Added `AQ.` Gemini auth key regex support & cross-language redaction (Issue #148), plus consistent Telegram User ID PII protection warnings (Issue #150)** — `Completed: 2026-12-30` (PRs #149, #151)
- [x] **Completed 100% EN ↔ Traditional Chinese documentation parity and bilingual `INSTALL.{md,en.md}` in release archives** — `Completed: 2026-12-30` (PR #159)
- [x] **Added pluggable Web LLM provider (`server/llmProvider.ts`: OpenAI-compatible / zero-key local Ollama + SSRF guard), eliminating Google Gemini lock-in and adding the Feature × API Key Matrix across all bilingual docs** — `Completed: 2026-12-30` (PR #160; 170 Node + 421 Python unit tests)
- [x] **Archived `v2.3.1` bilingual OpenSpec & ADR-01–05, synchronized `VERSION_UPDATE` / `CHANGELOG` / `openspec/README`, and drafted the awaiting-approval `non-llm-audio-transcription` OpenSpec** — `Completed: 2026-12-30` (PR #161, PR #162)
- [x] **Explicitly labeled number provenance across OpenSpec & `VERSION_UPDATE` docs (`[Measured]`, `[Estimated — Unmeasured]`, `[Design Limit]`, `[Schema Example]`) and corrected `TODO` line counts to exact `wc -l` measurements** — `Completed: 2026-12-30` (`v2.3.1-rc.8`, docs-only)

---

## 2. Pending Backlog Items (Not Yet Executed, Ordered by Priority)

### High Priority (Proposed OpenSpec / Security & Testing Hardening)
- [ ] **Implement Non-LLM Audio File Transcription System (`openspec/changes/non-llm-audio-transcription/`)** — `Proposed: 2026-12-30`
  - Status: 🟡 **`proposed` (awaiting operator review & approval on ADR-01–04 before any code changes)**.
- [ ] **Add a standalone Express HTTP routing layer integration test file (`tests/unit/server-routes.test.ts`)** — `Created: 2026-12-29`
  - Notes: Currently covered by the live E2E script (21 checks) and the Release Smoke Test, but not yet included in `npm run test:unit` for automatic execution on every PR.
- [ ] **Add unit tests for `supplyChainGuard` (ISO 27036 / SBOM) and `GitHub Explorer` (recorded responses)** — `Created: 2026-12-29`
  - Notes: Closes the remaining web-side ❌ test gaps in `docs/TEST_COVERAGE_MATRIX.en.md`.

### Medium Priority (Code Architecture Refactoring & Live-Machine Verification)
- [ ] **Incrementally split oversized files `server.ts` (3,921 lines `[Measured]`) and `BotLiveConsole.tsx` (3,756 lines `[Measured]`) according to `refactory.md`** — `Created: 2026-12-29`
  - Notes: Decompose into routes / controllers / services and React hooks / sub-components while keeping external APIs and behavior 100% unchanged (with regression tests added).
- [ ] **Run live-machine verification for `DeveloperSetting/setup-dev-linux.sh` and `DeveloperSetting/setup-dev-mac.sh`** — `Created: 2026-12-29`
  - Notes: `start-linux.sh` and `start-win11.ps1` are already verified on real runners in CI, but the developer machine bootstrap scripts have not yet completed a full run on standalone machines.
- [ ] **Provide de-identified real voice audio samples (`telegram-voice-bot/tests/fixtures/`) to complete real STT / TTS testing** — `Created: 2026-12-29`
  - Notes: Requires the project owner to supply test audio recordings free of personal privacy data.

### New Projects & Extensible Module Roadmap
- [ ] **Switchable authentication module (one-click toggle between Firebase Auth / Supabase Auth) and a new standalone project: "Mini LINE 1-on-1 WebRTC Real-Time Voice Call Platform"** — `Created: 2026-12-29`
  - Notes: Pending confirmation on whether to build inside the existing repository or as a new standalone repository, and whether to connect Google Cloud Starter Tier to automatically provision and deploy a Firebase project.
