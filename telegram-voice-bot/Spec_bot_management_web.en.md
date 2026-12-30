# Specification: Telegram Voice Bot Web Management System

> 🌐 **Language**: **English** | [繁體中文](./Spec_bot_management_web.md)

Nov 19, 2026 · @Alicia.W

> **Architecture Decision Update (2026-12-29 · ADR-01 Approved)**: As formally decided by the project owner, Issue #22 is implemented using the existing **Node/Express + React + Python** management console and `RuntimeConfigManager`, **without building a separate ASP.NET Core / Blazor version** (avoiding introducing a third runtime on a 1C/1G host). The verified security boundaries and hot-reload requirements in this document have been formally carried forward by [`openspec/changes/align-issues-22-25-26/`](../openspec/changes/align-issues-22-25-26/proposal.md).

## Background & Goals

The management backend allows administrators to modify Telegram Voice Bot settings via a web UI so changes take effect without restarting the bot (corresponding to Issue #22).

Current state: `bot/config.py` reads environment variables once at startup, and other modules copy those values individually (for example, `handlers.py` imports `ALLOWED_USER_IDS` directly), so any configuration change requires a restart.

Goals:

- Administrators can view and edit hot-reloadable settings from a web interface.
- The Python bot remains the core and is not rewritten.
- All services run concurrently on the same 1 GB RAM, single-core Debian host.

## Scope & Non-Goals

This specification only covers the phase of "managing Python bot settings via a web UI".

In scope:

- ASP.NET Core management backend: login, viewing, and editing settings.
- Shared configuration storage, plus configuration reading and reloading on the Python bot side.
- Conversation memory (corresponding to #26), since it requires configurable settings.

Out of scope:

- Replacing Telegram with a Blazor web UI as the end-user input/output interface — deferred to a separate future phase with its own issue.
- Rewriting the Python bot.
- Switching the bot to call a local `opencode` instance (see "LLM Provider Decision & Conversation Memory").

## Deployment Environment & Memory Budget

The target host is a 1 GB RAM, single-core Debian machine running five components simultaneously, making memory the tightest constraint. The figures below are estimates and have not yet been measured on the target machine.

| Component | Runtime Mode | Rough Memory Estimate | Notes |
| --- | --- | --- | --- |
| Debian OS | System | 100–150 MB | Keep minimal; avoid unnecessary services |
| Python bot | Host process | 100–200 MB | `ffmpeg` briefly increases usage during voice processing |
| ASP.NET Core backend | Host process | 80–200 MB | Depends on GC configuration and connection count |
| Redis | Docker container | 10–60 MB | Plus ~50–100 MB for the Docker daemon |
| opencode | Host process | Unknown | Needs measurement; bot does not depend on it |

Control principles:

- Configure `MemoryHigh` and `MemoryMax` in `systemd` for each service, calibrated after real measurements.
- Explicitly configure .NET to use workstation GC with a heap cap (`DOTNET_gcServer=0`, `DOTNET_GCHeapHardLimit`).
- Set `--memory` on the Redis container, configure a smaller `maxmemory` inside Redis itself, and choose an eviction policy instead of the default `noeviction`.
- Enable swap or zram on the host to prevent brief spikes from immediately triggering OOM.
- Do not compile .NET on this host; run `dotnet publish` elsewhere and deploy the build artifacts.
- If Docker is only used to run Redis, evaluate switching to `apt`-installed Redis or SQLite to save Docker daemon RAM.

Measurement method: run `free -m`, `swapon --show`, and `ps -eo pid,rss,comm --sort=-rss | head -15` on the host, and replace the estimates above with real numbers.

## Configuration Items & Application Behavior

Settings fall into three categories that the backend must handle differently.

| Category | Setting Items | How Changes Take Effect |
| --- | --- | --- |
| Hot-reload | `ALLOWED_USER_IDS`, `DAILY_REQUEST_LIMIT`, `ZEN_MODEL`, `WHISPER_MODEL`, `WHISPER_LANGUAGE`, `TTS_VOICE`, system prompt, conversation memory turns | Backend writes to shared storage; bot reads on use |
| Restart required | `TELEGRAM_BOT_TOKEN`, `BOT_WORKERS`, `CONCURRENT_UPDATES` | Editable in backend, but must prompt the admin to restart the bot |
| Secrets | `ZEN_API_KEY`, `WHISPER_API_KEY`, `TELEGRAM_BOT_TOKEN` | Write/replace only in backend; never display existing values |

Required changes on the Python side:

1. Convert module-level constants in `bot/config.py` into a configuration object so every module reads values at point of use instead of copying them via `from bot.config import X`.
2. Build authentication headers in `opencode_client.py` per request instead of freezing them at import time.
3. Configuration precedence: shared storage first, then `.env`, then built-in code defaults.
4. The system prompt is currently hardcoded in `build_system_prompt()` (assisting C# .NET learners); make it configurable from the backend while preserving the current default.

## Security

Because the backend can modify the allowlist and API keys, it effectively holds full control of the bot. Protection therefore focuses on authentication, secrets, and network boundaries.

- **Backend authentication:** All `/admin` routes require login. Use cookie authentication (`HttpOnly`, `Secure`, `SameSite`); initial admin credentials are injected via environment variables on first startup, and passwords are stored only as hashes.
- **Secrets:** The backend never returns existing key values and never writes them to logs; keys are not stored in plaintext.
- **Fail-closed allowlist:** If settings cannot be read, keep the last successfully loaded value or fall back to `.env` — never default to "allow everyone".
- **Redis (Docker):** Publish the port to localhost only (`-p 127.0.0.1:6379:6379`), never `-p 6379:6379`, because Docker port publishing bypasses standard firewall rules; also configure `requirepass`.
- **Co-located `opencode` isolation:** Because `opencode` stores credentials and can execute tools, run it under a separate system user from the bot and backend with `systemd` sandboxing options; if it exposes a `serve` port, bind it strictly to `127.0.0.1`.
- **Bot `.env`:** Maintain `chmod 600`.
- **External exposure of the backend:** Expose only when needed; place behind a reverse proxy with TLS, or restrict access to a private network / VPN.

### Access Control for the Existing Web Service (Node/Express)

Until an ASP.NET Core backend is completed, the existing Web Voice Bot (`server.ts`) is the only external HTTP entrypoint. It can likewise modify the allowlist, run tests, and download source code, so the exact same principle applies: **trust direct localhost only by default; require credentials for all remote access**.

**Decision Rules (`enforceNetworkAuth`)**

| Condition | Result |
| --- | --- |
| `WEB_API_TOKEN` is configured | All protected routes must include `Authorization: Bearer <token>`; missing or invalid token returns `401` |
| Not configured, and request is a **direct** localhost connection (`127.0.0.1` / `::1` with no forwarding headers) | Allow |
| Not configured, all other cases (remote, or routed via reverse proxy) | Return `403` |

- **No "cloud environment" exemption.** The earlier behavior that bypassed rejection when `K_SERVICE` or `APP_URL` indicated a cloud environment has been removed; public URLs require a token as well.
- **Reverse proxies do not count as localhost.** An `nginx` or `Caddy` instance on the same host also connects from `127.0.0.1`. Any request carrying `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP`, or `Forwarded` is treated as remote.
- **Constant-time token comparison** (`timingSafeEqual`).
- If listening on a non-loopback address or running with `TRUST_PROXY=1` without a strong `WEB_API_TOKEN` of at least 32 characters, the backend security gate (`server/securityGate.ts`) refuses startup immediately (`exit 1`).

**Route Tiers**

| Tier | Paths | Protection |
| --- | --- | --- |
| Public | `/health`, `/ready`, frontend static assets | `/ready` and static assets go through global `express-rate-limit`; `/health` is unauthenticated and exposes no secrets |
| Protected (network layer + rate limit) | `/metrics`, `/api/security/gate`, `/api/observability/*`, `/api/compliance/*`, `/api/download/*` | `protectedApiLimiter` + `requireNetworkAuth` |
| Protected (network + application + security gate) | `/api/bot/*` (including `/api/bot/live-ws`) | `protectedApiLimiter` + `requireApiGuard` + BotGuard + `requireSecurityGate` (AI / voice / live call) |
| Additional admin token | Writes to `/api/bot/config`, `/api/bot/run-tests`, `/api/bot/bots`, supply-chain checklist | Also requires admin token when `ADMIN_API_TOKEN` is set |

**BotGuard is not authentication.** It evaluates whether a caller "looks like a bot" (honeypot fields, automated User-Agent, request cadence, duplicate content) and passes callers who solve a SHA-256 Proof-of-Work or challenge — anyone can solve it. It supplements `WEB_API_TOKEN` and cannot replace it. Verified in testing: in cloud mode without a token, solving the PoW was enough to overwrite `ALLOWED_USER_IDS`.

**Frontend behavior.** The browser automatically attaches the token to protected same-origin requests (`src/services/apiAuth.ts` wraps `fetch` for same-origin paths only and never sends it to GitHub or Google); receiving `401`, or a `403` whose message indicates `WEB_API_TOKEN` is required, opens a token prompt modal. The token is stored in `sessionStorage` and cleared when the tab closes.

**The ASP.NET Core backend inherits the exact same boundary.** Once the backend and Blazor client go live, the backend's login mechanism replaces `WEB_API_TOKEN` for the "Protected" routes above, while three invariants remain unchanged: remote access always requires credentials, forwarded headers are never treated as localhost, and nothing outside `/health` and `/ready` is public.

## Failure Handling

The bot must not go down because the backend or Redis fails, nor may it loosen access permissions when failures occur.

| Failure Scenario | Bot Behavior |
| --- | --- |
| Backend is down | Bot continues operating normally using existing settings in shared storage; settings just cannot be edited temporarily |
| Redis temporarily unreachable | Use the last successfully loaded settings in memory; if none exist, fall back to `.env` |
| Daily quota check fails | Keep current behavior: allow request and log a warning (fail-open), retry after 30s cooldown |
| Allowlist read fails | Keep the last valid allowlist; if none exists, fall back to `.env`; if still empty, deny all |
| Malformed setting value | Ignore that entry and log a warning, keep the previous value, do not crash the bot |

Quota is fail-open while the allowlist is fail-closed by design: a quota failure only misses counting a request, whereas an allowlist failure is an authorization breach.

## LLM Provider Decision & Conversation Memory

Decision: the bot continues calling remote OpenCode Zen rather than connecting to a local `opencode` instance.

Rationale:

- Models run remotely and do not consume RAM on this 1 GB host.
- Responses are text-only with no tools capable of executing server commands, keeping blast radius smaller if the allowlist is bypassed.
- The existing codebase already works this way and requires no rewrite.

Accepted trade-offs: reliance on an external service and its default free-tier model (no stability SLA; quotas or models may change); no `opencode` tools or `AGENTS.md` capabilities. If those capabilities are needed later, evaluate separately and lock down tool permissions to least privilege first.

Conversation memory (#26) is implemented on the bot side:

- Store the most recent N turns per user in Redis with a TTL, and include them with each LLM request.
- Make N, TTL, and total length cap configurable in the backend to prevent unbounded token and memory growth.
- Conversation contents constitute personal data; retention duration must be clearly displayed in the backend, with a clear/delete action provided.

Provider abstraction (#25): wrap both LLM and TTS behind interfaces. Only Zen and `edge-tts` are implemented initially so switching providers later does not require changing the main `WorkerPool` flow.

A local `opencode` installation may be kept for personal development, but should not stay resident in memory solely for the bot.

## Implementation Phases & Task Checklist

Proceed sequentially; complete acceptance verification for each phase before starting the next.

**Phase 0: Baseline Measurements**

- [ ] Run the three measurement commands on the target host to capture actual per-process RSS and swap usage.
- [ ] Update "Deployment Environment & Memory Budget" with real numbers and decide whether to keep Docker for Redis.

**Phase 1: Python Configuration Layer**

- [ ] Refactor `bot/config.py` into a config object so modules read values on use.
- [ ] Implement shared storage loading, caching, and periodic reloading (following the "Failure Handling" table on failure).
- [ ] Make the system prompt configurable.
- [ ] Add tests: fail-closed allowlist, malformed config values, Redis disconnect.

**Phase 2: ASP.NET Core Backend**

- [ ] Create project with cookie auth and password hashing protecting `/admin` routes.
- [ ] Build settings view/edit pages with write-only secret fields.
- [ ] Apply memory limits: workstation GC, heap hard limit, and `systemd` `MemoryHigh` / `MemoryMax`.

**Phase 3: Conversation Memory**

- [ ] Store each user's last N turns in Redis with TTL, length cap, and a clear action.
- [ ] Wire N, TTL, and length cap into backend settings.

**Phase 4: Deployment & Verification**

- [ ] Run `dotnet publish` off-host and deploy artifacts to the target machine.
- [ ] Bind the Redis container to localhost only, configure `requirepass`, and set `--memory` and `maxmemory`.
- [ ] Verify every item against the acceptance criteria.

## Acceptance Criteria

- [ ] **Hot reload:** Updating the allowlist, model, or system prompt in the backend takes effect on the very next message without restarting the bot.
- [ ] **Login protection:** Unauthenticated access to `/admin` redirects to the login page.
- [ ] **No secret leakage:** Existing secret values never appear in backend UI pages, HTTP responses, or logs.
- [ ] **Fail-closed allowlist:** After disconnecting Redis, users not on the allowlist remain denied, while allowlisted users continue working.
- [ ] **Backend outage isolation:** Stopping the backend service leaves bot text and voice features working normally.
- [ ] **Memory:** With all three services plus Redis running concurrently while processing a voice reply, the host does not OOM and swap stays within the post-measurement budget.
- [ ] **Redis boundary:** Port 6379 is unreachable from outside the host.
- [ ] **Conversation memory:** Follow-up questions reference prior context; context expires after the configured turn limit or TTL; clear functionality works.
- [x] **All non-public routes protected (Completed: 2026-12-29):** Without `WEB_API_TOKEN`, requests from non-localhost addresses (including cloud mode) to `/metrics`, `/api/security/gate`, `/api/observability/*`, `/api/compliance/*`, `/api/download/*`, and `/api/bot/*` return `401` or `403`; only `/health` and `/ready` remain accessible.
- [x] **Reverse proxies not treated as localhost (Completed: 2026-12-29):** Requests originating from `127.0.0.1` carrying `X-Forwarded-For` (or `Forwarded`, `X-Real-IP`, `X-Forwarded-Proto`) return `403` when no token is configured (automatically verified in Linux/Windows Release Smoke Tests).
- [x] **Token required to pass (Completed: 2026-12-29):** With `WEB_API_TOKEN` set, missing or wrong tokens return `401`; valid tokens return `200` on protected routes (`/api/bot/*` additionally requires passing BotGuard and Security Gate).
- [x] **Local usage unaffected (Completed: 2026-12-29):** Opening the web UI directly via `http://localhost` with no token configured shows no prompt modal and loads all panels normally.
- [x] **Token never leaked cross-origin (Completed: 2026-12-29):** Requests from the web UI to external domains such as `api.github.com` do not include the `Authorization` header.
- [x] **Existing quality gates (Completed: 2026-12-29):** `pytest` (394 tests), `ruff check`, `ruff format --check`, `mypy`, `npm run lint`, `npm run test:guard`, and `npm run test:unit` (127 tests) all pass.

## Open Questions & Risks

Open questions:

- [ ] Should shared configuration storage use Redis or SQLite? Redis is already running, but running it in Docker costs extra RAM.
- [ ] Should bot status, queue, and log inspection (FR-02 of #22) be included in the ASP.NET Core phase (already implemented in the current Node/React Web Console)?
- [ ] Should the backend be exposed publicly or restricted to private network / VPN access only?
- [ ] Should the target host spec standardize on 1 GB? README and Issue #24 currently state 1.4 GiB.
- [ ] What should the default turn count and TTL be for conversation memory? (`CONVERSATION_MAX_TURNS` currently defaults to 5 turns.)

Risks:

- **Insufficient memory:** Five components sharing 1 GB is unmeasured and may be tighter than expected. Mitigation: measure in Phase 0 first, and drop Docker or trim services if necessary.
- **(Resolved, Completed: 2026-12-29) Spoofable client IP in BotGuard:** Fixed in `clientIp.ts` to distrust `X-Forwarded-For` by default and take the rightmost entry only when `TRUST_PROXY=1`, covered by `npm run test:guard` (`scripts/check-client-ip.ts`).
- **Behavior change for cloud deployments:** Cloud or AI Studio deployments without `WEB_API_TOKEN` are now refused at startup (`exit 1`) by `server/securityGate.ts` and must configure a strong token of at least 32 characters.
- **High-value target:** Because the backend can change the allowlist and API keys, any auth or network boundary flaw hands over control of the bot.
- **Conversation logs are personal data:** Storing them in Redis requires explicit retention limits and deletion controls.
- **Original Issue #22 text needs updating:** It describes an ASP.NET Core app embedding the Telegram worker with `IOptionsMonitor`, which conflicts with keeping the Python bot as the core; this spec supersedes it once confirmed.
- **(Historical) Conflict with open PRs:** PR #28 and #31 were closed in earlier versions.
