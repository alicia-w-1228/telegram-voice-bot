# Security Design and Trade-offs (Threat Model & Trade-offs)

> 🌐 **Language**: **English** | [繁體中文](./安全設計與取捨.md)

> This document answers four questions: **what the threat model is, why these defense layers were chosen over alternatives, how each layer fails, and at what scale they break down.**
> For the rule checklist and PR checklist, see [Security Development Guidelines](./SECURITY_DEVELOPMENT_GUIDELINES.en.md); for supplier governance, see the [ISO 27036 Checklist](./iso27036_supply_chain_governance.md).
> This document focuses strictly on the "why" and "where the boundaries lie." Every claim maps to code or tests; anything not proven by tests is explicitly called out.

## 1. Scope and Design Premises

This project has two deployment forms with different threat surfaces:

| Form | Description | Trust Premise |
| --- | --- | --- |
| Telegram Voice Bot (`telegram-voice-bot/`) | Public Telegram account that anyone can message | **Zero trust in user input**; default-deny via `ALLOWED_USER_IDS` (empty list = nobody permitted) |
| Web Voice Bot (root `server.ts` + `bot_bridge.py`) | Self-hosted for individuals / small teams; binds to localhost by default | Single operator; not a multi-tenant service |

**Design Premise (Deliberate): This is a single-machine, single-operator, small-scale self-hosted tool.** Every trade-off below rests on this premise; Section 7 explains which controls fail first when this premise no longer holds.

### Assets to Protect (by Priority)

1. **API keys and credentials** (Telegram token, LLM / Gemini key, `.env`) — leakage = billing abuse and account takeover.
2. **Operator's host machine** (files, environment variables, home directory) — target of supply-chain attacks.
3. **Model quota and availability** (daily requests, worker queue) — abuse = runaway bills or denial of service.
4. **Conversation content** (user voice / text, history) — privacy-sensitive, though this project does not perform long-term centralized storage.

## 2. Threat Model

### Adversaries

| Adversary | Capabilities | Motivation |
| --- | --- | --- |
| A. Anonymous Telegram users / malicious bots | Send arbitrary text, voice, duplicate, and burst traffic | Exhaust quota, coerce the model into leaking secrets, spam |
| B. Indirect sources of malicious content | Control quoted text (e.g., pasted content, assistant messages in conversation history) | Indirect prompt injection |
| C. Upstream supply chain | Hijack package maintainer accounts, publish malicious versions | Execute code during installation, steal credentials |
| D. Same-network / remote Web visitors | Reach the Web service port | Read configuration, impersonate identity, abuse the LLM |

### Trust Boundaries

```
 User Input  ──► [BotGuard Scoring] ──► [Allowlist / Rate Limit / Quota] ──► [Injection Filter] ──► LLM
 (Untrusted)                                                                                         │
                                                                                                     ▼
 Operator Host ◄── [Locked Deps, No Install Scripts] ◄── Package Registry               [Output / Log Masking ****]
```

### Explicitly In Scope

- Direct and (history-based) indirect prompt injection targeting the LLM with the goal of coercing secret leakage.
- Secrets appearing in logs / responses / configuration views.
- Known malicious package versions, tampered install scripts, and tampered hashes.
- Low-cost abuse (spamming, duplicate messages, burst requests).

### Explicitly **Out of** Scope

- Defending the model itself against jailbreaks by a determined attacker who iterates to bypass filters (regex cannot do this; see §3.1).
- Already-compromised hosts or OS-level attacks.
- Multi-tenant isolation and compliance certifications.
- Distributed (multi-host) abuse protection (see §3.3 and §7).

## 3. Defense Layers: Decisions, Alternatives, Failure Modes

Every layer uses the same structure: **Decision → Why not alternatives → Failure modes → Scale ceiling → Verification**.

### 3.1 Prompt Injection: Shared Rules + High-Confidence Regex Blocking

**Decision.** A single rule file, `telegram-voice-bot/bot/injection_rules.json`, is read directly by Python, while Node generates `promptGuardRules.generated.ts` from it (`npm run gen:guard`; `npm run test:guard` verifies synchronization). Screening covers both the current message and `user` / `assistant` history; any other role (such as a forged `system` role) is dropped outright. If loading the rule file fails, an explicit `RuntimeError` is raised—it **never** degrades to "no rules."

**Why not alternatives.**

| Alternative | Reason Not Adopted |
| --- | --- |
| Using another LLM as a classifier | Extra call latency and cost; the classifier itself can be injected; non-deterministic results make unit testing hard. |
| Maintaining separate rules on each side | That guarantees drift. A shared file + generator + sync test makes "identical behavior on both sides" a verifiable fact. |
| No filtering at all, relying solely on the system prompt | A system prompt is a request, not a control. |
| Strict input allowlisting | A voice bot takes free-form natural language; an allowlist would make it unusable. |

Regex was chosen because it is **deterministic, zero marginal cost, and unit-testable**; the trade-off is limited recall, so only high-confidence patterns are included (biasing toward fewer false positives).

**Failure modes.**

- **Paraphrasing, switching languages, encoding, or splitting across turns** bypasses it; regex cannot understand semantics. This is a known design ceiling, not a bug.
- False positives: technical discussions mentioning strings like `GEMINI_API_KEY` may be blocked. Left-boundary lookbehinds narrow the scope and positive examples live in `cases.allow`, but false positives cannot be reduced to zero.
- On a match, both Telegram and Web paths block **before** calling the model (Telegram replies with a fixed message, does not write to memory, and refunds the quota).
- Corrupted rule file → startup fails (deliberate: prefer refusing to start over running silently unprotected).

**Therefore, it is not the only line of defense.** Defense in depth comes from: the model has no tool or filesystem permissions (least-privilege architecture, see README), output is masked (§3.2), and secrets never enter the prompt (in principle, the model cannot see anything worth leaking). Regex reduces noise and low-cost attacks; it is not a hard security boundary.

**Scale ceiling.** Maintenance cost as the rule set grows is the real bottleneck (every rule requires `allow` / `deny` cases). Performance: every rule must guard against ReDoS. `role_spoofing` previously exhibited quadratic behavior due to `^\s*###` (32,000 newlines took ~0.5–0.9 s); this has been fixed and is guarded by `scripts/check-guard-perf.ts` (CI) and Python tests—any new rule must pass the same timing tests. The true failure point remains attacker adaptation speed, not traffic volume.

**Verification.** Differential fuzzing between Python and Node (25,664 strings, 0 discrepancies; executed manually as a one-off run, not in CI); `test:guard` checks generated-file sync in CI; the rule file includes built-in `allow` / `deny` test cases.

### 3.2 Secret Masking: Fixed `****`, Report Counts Only

**Decision.** Secrets in outputs and logs are unconditionally replaced with the fixed string `****`, and `masked_count` reports only "how many occurrences" without leaking length, prefixes, or suffixes. API responses omit unnecessary fields (`prepare` no longer includes `config`, `history` no longer returns `chatId`, verification responses no longer return `token`). The admin configuration view is an explicit exception.

**Why not alternatives.**

| Alternative | Reason Not Adopted |
| --- | --- |
| Partial masking (showing first/last few characters) | Leaks length and format, aiding both brute-force guessing and manual correlation. |
| Relying on discipline ("just don't log it") | Discipline is not testable; a masking function is. |
| Centralized secret manager (Vault, etc.) | Over-engineered for a single-machine self-hosted tool and introduces new operational and failure surfaces. |

**Failure modes.**

- Only masks **known formats** of secrets at **output points wired to the masking function**. Adding a new log line or response field without passing through masking will leak—this is a discipline gap guarded by the PR checklist rather than automated proof.
- Cannot mask secrets that the model itself transforms (for example, into another encoding).
- Masking occurs at output; if a secret has already entered the model context, this layer is only the last resort.

**Scale ceiling.** Not an issue on a single machine. As the number of output sites and developers grows, "remembering to mask at every output site" will fail first; at that point, masking should be enforced centrally at the shared logging / serialization egress rather than per call site.

### 3.3 Behavioral Defense: BotGuard + Allowlist + Rate Limiting + Daily Quota

**Decision.** Layered from lowest to highest cost:

1. `ALLOWED_USER_IDS` default-deny.
2. Per-user minimum request interval (`MIN_REQUEST_INTERVAL_SEC = 2.0`) and maximum text length (`MAX_TEXT_LEN = 4000`).
3. `BotGuard`:
   - **Role and Boundary (Important)**: Web `BotGuard` **only blocks low-tier crawlers and low-cost, undisguised automation scripts—it is never authentication**. Any attacker who spoofs browser `User-Agent` / headers and implements SHA-256 PoW can still obtain a short-lived token. Therefore, external deployments **must** enable `WEB_API_TOKEN` (or full login authentication), and public internet-facing services should also place **Cloudflare Turnstile / WAF** at the edge.
   - **Hardening Measures (Issue #146)**: All `/api/bot/challenge` challenges enforce non-automated UA checks, HMAC-SHA256 challenge signatures, and SHA-256 PoW. **Plain-text arithmetic challenges no longer issue privileged `human` tokens that bypass scoring** (a unified 300-second short-lived `browser` token is issued instead, and violation counts / burst history are never reset). After obtaining a token, every request remains fully subject to behavioral risk scoring (burst, duplicate messages, robotic cadence, missing browser headers) and **per-token usage rate limits** (60 req/min, 20 write req/min); the `/api/bot/challenge*` endpoints themselves are also protected by an independent IP rate limit (12 req/min, returning `429` when exceeded).
   - Telegram `BotGuard`: weighted scoring across burst (5 requests / 12 s), duplicate messages (3 times / 30 s), robotic cadence, multiple URLs, and similar signals; score ≥ 50 requires human verification, score ≥ 80 triggers quarantine, with escalating penalties for repeat offenders.
4. Daily request quota (`DAILY_REQUEST_LIMIT`, default 50), persisted in Redis.
5. Bounded worker queue (`BOT_QUEUE_MAXSIZE`), with a Redis lease-based semaphore limiting concurrency.

**Why not alternatives.**

| Alternative | Reason Not Adopted |
| --- | --- |
| Allowlist only | Sufficient for a private bot, but provides no second layer if an allowlisted account is compromised or scripted. |
| Gateway WAF / cloud rate limiting | Requires extra infrastructure, conflicting with the single-machine self-hosted premise; for **public-facing deployments**, adding Cloudflare Turnstile or a WAF at the reverse proxy / edge is recommended. |
| Built-in mandatory external CAPTCHA service | Introduces third-party dependencies and privacy concerns; single-machine / private deployments rely on local PoW + behavioral scoring + `WEB_API_TOKEN`, while public services should pair with Cloudflare Turnstile. |
| Machine-learning behavioral model | No training data, non-interpretable, and hard to test; heuristic weighted scoring can be unit-tested rule by rule. |

**Failure modes.**

- **Web BotGuard cannot stop targeted custom scripts.** A script that deliberately spoofs browser UA / headers and solves PoW can still acquire a 300-second token (while still bound by behavioral scoring and per-token rate limits, it must never be treated as access control or authentication). Public internet services must rely on `WEB_API_TOKEN` + edge Turnstile / WAF.
- **In-memory, per-process state.** `BotGuard` uses a bounded LRU (`max_tracked_users` default 1000; Web `MAX_TRACKED_IPS` / `MAX_TRACKED_TOKENS` default 2000), which resets on restart and is **not shared** across processes or machines—an attacker can spread traffic across instances.
- Similarly, the lightweight `_last_request` rate limiter is an in-process dictionary.
- Thresholds are hand-tuned heuristics; an attacker who slows down and varies content stays below them, while overly tight thresholds may catch legitimate rapid-fire human messaging.
- **Daily quota fails open when Redis is unavailable** (consistent across code comments and runtime behavior): this is an availability-first trade-off—when Redis goes down, the bot stays usable at the cost of temporarily unenforced quotas. The lease semaphore falls back to a local semaphore when Redis fails.
- Quotas are tied to Telegram User IDs; if an allowlisted account is compromised, the quota only caps damage—it is not identity verification.

**Scale ceiling.** The scorer itself maintains O(1) per-user state and handles hundreds of active users on a single machine with ease. **The failure points are "multiple instances" and "sustained attacks"**: once scaled horizontally, in-memory state ceases to be global truth and signals must move to Redis (or the gateway); flooding with many distinct IDs beyond `max_tracked_users` will evict true repeat offenders from the LRU.

**Verification.** `tests/test_bot_guard.py`, `tests/test_handlers.py`, `tests/test_redis_client.py`, `tests/test_worker.py`; during complexity refactoring, "golden samples" were compared byte-for-byte against the prior behavior and actually caught a real regression.

### 3.4 Supply Chain: No Install Scripts + Hash Locking + Malicious Version Scanning + Signature Auditing

**Background.** The March 2026 axios incident (maintainer account compromised, versions 1.14.1 / 0.30.4 published, delivering a remote access trojan via `plain-crypto-js`'s `postinstall` script) is a textbook "execute-on-install" attack. Incident details follow the Singapore CSA advisory; the exact day was not independently verified, so only the month is cited. This project was verified **unaffected**.

**Decision.** Four complementary controls blocking different stages:

| Control | What It Blocks | Implementation |
| --- | --- | --- |
| `npm ci --ignore-scripts` (followed by manual `npm rebuild esbuild`) | Malicious scripts executed during installation | Startup scripts, CI, setup scripts |
| Python dependency hash locking | Replaced / tampered packages sharing the same version number | `requirements.lock` (`uv pip compile --generate-hashes`), installed via `pip install --require-hashes`; CI regenerates and checks `git diff --exit-code` |
| Known malicious version scanning | Publicly disclosed malicious versions getting locked into lockfiles | `scripts/check-malicious-packages.mjs` scans npm / bun / both Python lockfiles |
| `npm audit signatures` | Forged or provenance-less packages on the registry | CI step |

**Why not alternatives.**

| Alternative | Reason Not Adopted |
| --- | --- |
| Relying solely on Dependabot / `npm audit` | They report known vulnerabilities **after the fact**; a malicious version will still be installed during the disclosure window. |
| Internal vendor mirror / private registry | Excessive operational overhead for a personal project. |
| Pinning versions without hashes | A version number is not a commitment to content; a hash is. |
| Auditing all dependency source code manually | Does not scale. |

**Failure modes (honest list).**

- **Hash locking cannot distinguish "good" from "bad."** If a malicious version published by a compromised maintainer is locked **at the moment you update the lockfile**, it will be faithfully pinned thereafter. Locking prevents post-lock substitution, not locking something that was already bad.
- **The malicious-package blocklist is reactive**: it only contains publicly disclosed versions, cannot see zero-day attacks, and requires human maintenance.
- **`npm audit signatures` verifies registry signatures and provenance, not maintainer intent**—a version published from a stolen account still carries a valid signature. This step passes in GitHub CI, but cannot run in local sandboxes whose proxy blocks the key endpoint.
- `--ignore-scripts` can break packages that genuinely need `postinstall` (currently only `esbuild` needs a manual rebuild); adding such a dependency will be the first failure point.
- Dependabot pip PRs only update `requirements.txt`, turning the "lock matches requirements" check red—this is intentional (requiring a human to regenerate the lockfile), though it adds update friction.
- `bun.lock` has been formally removed (PR #137 / Issue #129); the entire project now standardizes on `package-lock.json` and `telegram-voice-bot/requirements*.lock` as the sole lockfile sources.
- The release bundles corresponding to `start-win11.ps1` and `start-linux.sh` now undergo automated syntax checks and Smoke Tests on real GitHub `windows-latest` and `ubuntu-latest` runners on every tagged release (`.github/workflows/release.yml`); however, `DeveloperSetting/setup-dev-linux.sh` and `setup-dev-mac.sh` have not yet been verified on independent bare-metal / live machines.

**Scale ceiling.** With a small number of direct dependencies, manual review of lockfile diffs remains feasible. As dependency count and update frequency climb, **manual review breaks down first**, requiring automated update gates (such as a cooldown window allowing upgrades only N days after release) and richer malicious-package intelligence feeds (live OSV / GHSA lookups).

**Verification.** Installing with tampered hashes fails (verified after replacing all hashes); stale lockfiles fail CI; the scanner exits with code 2 when any lockfile is missing or parses to empty (counted per file so one file's entries never mask another), preventing "nothing scanned = pass"; `tests/unit/malicious-scan.test.ts` guards this behavior.

## 4. Why These Layers and Not Others

The core trade-off in one sentence: **under a single-machine, self-hosted, single-operator premise, prefer deterministic, testable, zero-infrastructure controls, and state their ceilings honestly.**

- Different layers stop different adversaries at **different stages**: the backend security gate (`server/securityGate.ts`) blocks insecure startup configurations; multi-layer rate limiting (`express-rate-limit` global / protected API dual limiters, admin endpoint `createAdminRateLimiter` at 10 req/min, post-BotGuard `800ms` same-path `POST` cooldown lock `server/postDebounce.ts`, and `promptGuard.ts` `checkRateLimit` at 20 req/min) plus BotGuard behavioral defense stop A; parameter type defense (`server/voiceInputGuard.ts`) stops malformed input; injection filtering stops A / B; masking stops leaks "after earlier layers have failed"; supply-chain controls stop C. No single layer is a silver bullet.
- Where **fail-closed** is preferred: refusing startup / returning HTTP 403 when the security gate fails, refusing to start when the rule file is broken, refusing to proceed when lockfiles are missing, and default-deny allowlists.
- There is only one deliberate **fail-open** choice, and it has a clear rationale: daily quotas are not enforced when Redis is down in order to preserve availability (risk: short-term quota overrun, bounded by the worker queue and per-user rate limiting).
- What was *not* chosen is equally a decision: skipping an LLM classifier, Vault, WAF, and built-in external CAPTCHA is because their operational and failure surfaces outweigh their benefits at this scale.

## 5. Failure Mode Summary

| Layer | Most Likely Failure | Symptom / Detection | Mitigation |
| --- | --- | --- | --- |
| Injection filter | Paraphrase / language-switch bypass | Hard to detect | Least privilege + output masking; continue adding rules |
| Injection filter | False positive on normal message | User report | `allow` cases in rule file |
| Masking | New output site missed | Caught in code review | PR checklist; move to shared egress at scale |
| BotGuard | Multi-instance / restart state loss | Attackers go unrecognized across instances | Single-instance deployment; move to Redis at scale |
| Daily quota | Redis outage fail-open | Redis health logs | Queue cap, per-user rate limit |
| Supply chain | Zero-day malicious version locked in | None (discovered after the fact) | Cooldown window; manual lock diff review |
| Supply chain | Package requiring `postinstall` breaks | Install failure | Explicitly add to `rebuild` list |

## 6. Known Gaps and Resolution Status (Aligned with [Security Development Guidelines §5](./SECURITY_DEVELOPMENT_GUIDELINES.en.md))

1. Web identity: determined server-side when `WEB_API_TOKEN` is configured (single-operator binding); **not multi-user authentication**—tokenless local mode still trusts client-supplied `userId`.
2. `getClientIp`: fixed; does not trust `X-Forwarded-For` by default; requires `TRUST_PROXY=1`, uses the rightmost entry, and supports single-layer proxies only.
3. Telegram injection hit: fixed; no longer calls the model, writes to memory, or consumes quota (refunds quota).
4. Telegram Bot Token output / log masking and Redis URL password masking: completed in `v2.2.0` (`promptGuard.ts`, `observability.ts`).
5. Backend fail-closed security gate and CodeQL alerts: landed in `v2.1.0`–`v2.2.0` (`server/securityGate.ts`, `server/voiceInputGuard.ts`, `express-rate-limit`, strict GitHub domain validation).
6. Codacy: several historical alerts are false positives and are listed individually in Guidelines §5.3; PRs #99–#102 all maintained 0 new issues.

## 7. Scale Boundaries: Which Controls Fail First

Single-machine performance benchmarks are recorded in [`LOAD_TEST_REPORT.md`](../LOAD_TEST_REPORT.md) (measured with Locust 2.47.0). Assuming growth from "single machine, single operator" to multi-instance / multi-tenant, the failure order below is an architectural inference based on the underlying mechanisms (multi-host load testing has not been performed):

1. **Multi-instance / horizontal scaling** → In-memory state in BotGuard and lightweight rate limiting ceases to be global truth and fails first. Requires shared state (Redis) or gateway-level rate limiting.
2. **Multi-user / public service** → Client-supplied `userId` becomes unacceptable and real authentication is required; multi-hop proxies need finer trusted-hop configuration than `TRUST_PROXY=1`.
3. **More developers / more output sites** → Per-site masking discipline breaks down; masking must be enforced at a shared egress point.
4. **More dependencies / higher update frequency** → Manual lockfile review and static blocklists break down; automated update gates and real-time threat intelligence are needed.
5. **More determined attackers** → Regex injection filtering breaks down; investment must shift to model permissions and data isolation rather than adding more regex rules.

## 8. How to Verify the Claims in This Document

| Claim | Verification Location |
| --- | --- |
| Python / Node injection rule parity and secret masking | `npm run test:guard`, `tests/unit/prompt-guard.corpus.test.ts`, `tests/unit/observability.test.ts` |
| Backend fail-closed security gate | `tests/unit/security-gate.test.ts`, `telegram-voice-bot/tests/test_main.py`, `.github/workflows/release.yml` |
| Parameter tampering type defense and domain validation | `tests/unit/codeql-hardening.test.ts`, CodeQL `Analyze (javascript-typescript)` |
| BotGuard scoring, AES-256-GCM tokens, HTTP 429 rate limits, and quarantine | `telegram-voice-bot/tests/test_bot_guard.py`, `tests/unit/bot-guard.test.ts` |
| Pluggable Web LLM (OpenAI / zero-key Ollama) and `LLM_API_BASE` SSRF guard | `tests/unit/llm-provider.test.ts`, `tests/unit/security-gate.test.ts` |
| Quotas, Redis read-only health, fallback, and leases | `telegram-voice-bot/tests/test_redis_client.py`, `telegram-voice-bot/tests/test_worker.py` |
| Lockfile freshness, hash enforcement, malicious version scanning | `.github/workflows/ci.yml`, `scripts/check-malicious-packages.mjs`, `tests/unit/malicious-scan.test.ts` |
| Real-machine verification of Linux / Windows release packages | `.github/workflows/release.yml` (`verify-windows` and extracted Linux Smoke Test) |

**Not proven by automation**: whether every newly added output site is wired through masking (relies on review), live-machine verification of `DeveloperSetting/setup-dev-linux.sh` and `setup-dev-mac.sh`, and multi-host horizontal scaling load tests.

## 9. Formal OpenSpec Change Specs & Architecture Decision Records (ADRs)

Every major change's motivation, explicit trade-offs (including rejected alternatives, failure modes, and 1C/1G memory impact) is archived under `openspec/changes/` per `openspec/config.yaml`:

- **`v2-3-1-pluggable-llm-and-security-hardening`** (PRs `#131`–`#160`): [Proposal](../openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/proposal.en.md) · [Design & ADR-01–05](../openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/design.en.md) · [Tasks](../openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/tasks.en.md) (covers pluggable Web LLM + SSRF guard, `GEMINI_API_KEY` scope separation, BotGuard `human` bypass removal & HTTP 429 limits, `AQ.` key compatibility, PII hygiene, and bilingual release governance)
- **`align-issues-22-25-26`** (Issues `#22`, `#25`, `#26`): [Proposal](../openspec/changes/align-issues-22-25-26/proposal.en.md) · [Design & ADR-01–04](../openspec/changes/align-issues-22-25-26/design.en.md) · [Tasks](../openspec/changes/align-issues-22-25-26/tasks.en.md)
