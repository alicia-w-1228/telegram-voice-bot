# Security & Scalability Review

> **Repository:** `alicia-w-1228/telegram-voice-bot`  
> **Review date:** 2026-12-31  
> **Branch reviewed:** `main`  
> **Review method:** Static source/configuration review and assessment of repository documentation and open Issues.  
> **Verification boundary:** This is not a fresh end-to-end test run, penetration test, multi-host deployment test, or Redis fault-injection exercise. Findings distinguish source-confirmed behavior from properties requiring runtime validation.

## 1. Executive summary

The project has a substantial security and resource-control foundation: default-deny Telegram allowlisting, backend security gates, API token enforcement, request throttling, bounded worker queues, disk-backed audio handling, Redis quotas and lease semaphores, single-use WebSocket tickets, secret redaction, dependency pinning and CI security checks.

The central risk is the boundary between process-local safeguards and distributed guarantees. BotGuard/rate-limit state is held in process memory; Redis is configured with an eviction policy that may remove quota/lease keys; Redis failures intentionally weaken quota and distributed concurrency enforcement; and a lease-renewal failure does not currently cancel the protected operation. A local file lock also does not provide cross-host singleton ownership.

**Bottom line:** The design is credible for a constrained single-host deployment with explicit operational assumptions. Horizontal scaling and public/cost-sensitive deployment require the P1 work below to be implemented and tested. The README's “up to 16-bot fleet” description should not be interpreted as demonstrated multi-host capacity.

### Assessment snapshot

| Area | Assessment | Reason |
|---|---|---|
| Application security baseline | Good foundation | Multiple layers of access control, validation, redaction and supply-chain controls exist. |
| Abuse prevention | Needs distributed consistency | BotGuard and lightweight rate-limit state are process-local and bounded by LRU. |
| Redis coordination | High-priority hardening | `allkeys-lru` can evict coordination keys; lease renewal failure does not revoke work. |
| WebSocket resource safety | Needs proof under slow peers | Backpressure limits exist; bidirectional bounded buffering and cleanup need deterministic tests. |
| Telegram state consistency | Needs concurrency proof | Issue #166 tracks ordering and atomicity investigation. |
| Single-host resource control | Good design direction | Bounded queues, adaptive profiles, disk-backed audio and FFmpeg limits. |
| Horizontal scalability | Not demonstrated | Documented limitations and no multi-host load test evidence. |

## 2. Scope and evidence standard

Reviewed source/configuration and documentation:
- `guard/state.ts`
- `server/live/geminiLiveProxy.ts`
- `telegram-voice-bot/main.py`
- `telegram-voice-bot/bot/redis_client.py`
- `docker-compose.yml`
- `docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md`
- `LOAD_TEST_REPORT.md`
- Open Issues #166, #167 and #168

Evidence labels:
- **Confirmed in source/config:** directly visible in the reviewed implementation/configuration.
- **Documented limitation:** explicitly acknowledged in project documentation.
- **Needs runtime validation:** cannot be proven from static inspection alone.
- **Not established:** available evidence is insufficient to claim the behavior is present or absent.

This report is an engineering review, not a formal certification or guarantee that every line of the repository has been audited.

## 3. Priority findings

### SEC-01 — Redis coordination keys are eligible for eviction

**Severity: High (P1) — Source/config confirmed**

Compose starts Redis with `--maxmemory 128mb` and `--maxmemory-policy allkeys-lru`. The application stores daily quota counters and distributed semaphore leases in Redis. Under memory pressure, Redis may evict any key, including active coordination keys.

**Impact**
- A removed lease key can make active permits disappear from the global count, allowing excess work.
- A removed quota key can reset a user's usage before its intended window ends.
- The service can remain available while global safety assumptions silently weaken.

**Remediation**
1. Do not use unrestricted `allkeys-*` eviction for correctness-critical coordination state.
2. Prefer a dedicated coordination Redis with `noeviction` and sufficient memory headroom, or isolate cache data from lease/quota data.
3. Define behavior when Redis reaches maxmemory; alert on evictions, rejected writes and memory pressure.
4. Add integration tests that induce memory pressure and verify quota/lease behavior.

**Acceptance**
- Production eviction policy and memory budget are explicit and monitored.
- Active coordination state cannot silently disappear under the supported configuration.
- Memory-pressure behavior is tested and documented.

### SEC-02 — Lease renewal failure does not revoke the protected operation

**Severity: High (P1) — Source behavior confirmed; consequence requires runtime validation**

In `telegram-voice-bot/bot/redis_client.py`, the renewal loop logs a missing lease and returns; transient renewal exceptions are logged and retried. The watchdog does not itself cancel the protected task or propagate a lease-lost error into it. The per-process local semaphore remains useful, but it cannot enforce the global limit across processes.

**Impact**
- A worker may continue after its distributed permit has expired or ownership is uncertain.
- Another worker may acquire the same capacity while the original operation is still running.
- Lease ownership alone cannot prevent stale downstream side effects.

**Remediation**
1. Propagate lease state to the protected operation; stop/cancel work on confirmed ownership loss where safe.
2. Distinguish transient Redis errors from confirmed lease loss and define a bounded grace policy.
3. Use unique owner tokens and compare-and-update scripts for acquire/renew/release.
4. Use fencing tokens or downstream version checks for side effects that cannot be cancelled.
5. Emit metrics for renewal failure, lease loss, expiry, fallback and degraded operations.

**Acceptance**
- A stale owner cannot commit protected side effects without a valid fencing/ownership check.
- Multi-process tests cover renewal timeout, lease expiry and ownership races.
- Local fallback is never reported as cluster-wide enforcement.

### SEC-03 — Redis outage intentionally fails open for quotas and distributed semaphores

**Severity: High for public/cost-sensitive service; Medium for private deployment — Source confirmed**

`check_daily_quota()` returns `True` when Redis is unavailable or the circuit breaker prevents a Redis call. Distributed semaphore acquisition falls back to a local `asyncio.Semaphore`. This preserves per-process resource protection but does not preserve a cluster-wide limit.

**Impact**
- Daily usage and provider-cost caps can be bypassed during Redis outages.
- Aggregate fallback concurrency can scale with the number of application instances.
- An infrastructure outage can become a cost-amplification event.

**Remediation**
- Define separate failure policies for availability, cost quotas and resource concurrency.
- For public/paid usage, fail closed or use a durable quota authority when quota storage is unavailable.
- If local fallback remains, cap it conservatively and expose an explicit degraded-mode metric/alert.
- Distinguish “Redis healthy” from “service continuing in fallback mode” in health/readiness reporting.

**Acceptance**
- Operators can distinguish healthy Redis from degraded local fallback.
- Outage tests demonstrate a bounded spend and concurrency envelope.
- User-facing behavior and alerts match the documented policy.

### SEC-04 — BotGuard and lightweight rate-limit state are process-local

**Severity: Medium; P1 before horizontal/public scaling — Source and design document confirmed**

`guard/state.ts` holds IP behavior, token usage, active challenges, recent events and counters in process memory. IP/token maps use bounded LRU eviction. The security design document also identifies the lightweight request limiter as an in-process dictionary.

**Impact**
- Requests spread across replicas do not share one abuse score or rate-limit counter.
- Process restart clears behavioral history and active challenges.
- High-cardinality traffic can evict older entries and remove repeat-offender history.
- Per-process counters are not globally authoritative telemetry.

**Remediation**
1. Keep local LRU as a fast cache, but enforce global limits at a trusted edge or shared store.
2. Use atomic Redis operations/Lua for shared counters with TTL and cardinality bounds.
3. Derive client identity only from a correctly configured trusted proxy chain.
4. Independently rate-limit challenge issuance, ticket issuance, expensive model routes and WebSocket upgrades.
5. Keep BotGuard classified as behavioral friction, never authentication/authorization.

**Acceptance**
- Two independent instances enforce the same global limit in integration tests.
- Restarting one replica does not reset global abuse state.
- High-cardinality traffic cannot create unbounded shared-store growth.

### SEC-05 — Local file lock is not a distributed singleton guarantee

**Severity: Medium; High if multiple hosts use the same bot identity — Source confirmed**

`telegram-voice-bot/main.py` uses POSIX `fcntl.flock` or Windows `msvcrt.locking` on `bot.lock`. This protects processes that contend on the same lock file with compatible filesystem-lock semantics. It does not coordinate independent hosts or containers with separate filesystems.

**Impact**
- Two hosts may poll using the same Telegram bot token.
- Container replicas may each acquire their own local lock.
- Network filesystem lock behavior must not be assumed without verification.

**Remediation**
- Use a distributed leader lease with owner token, TTL, renewal and fencing/ownership validation when only one poller is allowed.
- Otherwise enforce singleton deployment operationally and document the limitation.
- Retain local file locking as a same-host guard, not cluster coordination.

**Acceptance**
- A two-host/two-container test proves only one poller owns a given bot token.
- Leader loss/partition tests do not permit concurrent active leaders.

### SEC-06 — WebSocket backpressure must be proven in both directions

**Severity: High if unbounded buffering is reproducible; tracked in #168 — Runtime validation required**

`server/live/geminiLiveProxy.ts` defines a maximum audio chunk size and a client backpressure threshold. These are positive controls, but the actual guarantee must cover the upstream socket's buffered bytes and any intermediate queues in both directions.

**Impact**
- A slow Gemini upstream or browser may accumulate queued audio and memory.
- Long-lived sessions may consume more memory than session-count limits imply.
- Control/close messages may be delayed behind audio data.

**Remediation**
- Verify the actual WebSocket library's `bufferedAmount` semantics and send path.
- Bound any queue by both bytes and message count.
- Define overload behavior while preserving accepted audio ordering.
- On every termination path, stop producers, clear queues, detach listeners/timers and release session state.
- Export buffered-byte, queue-depth, backpressure and overload-close metrics.

**Acceptance**
- Slow fake upstream/downstream tests show bounded memory and deterministic overload handling.
- Accepted audio frames preserve order.
- Disconnect during backpressure releases all resources.

### SEC-07 — Per-chat ordering and conversation writes need deterministic guarantees

**Severity: Medium to High depending on persistence path — Tracked in #166; race requires confirmation**

Issue #166 asks for an end-to-end trace from update receipt through worker scheduling, conversation reads/writes and response delivery. The issue description is not proof that a race exists; the path needs deterministic tests.

**Impact if confirmed**
- A later message may be processed before an earlier message in one chat.
- Concurrent read-modify-write operations may lose turns or overwrite newer state.
- Retries or duplicate Telegram updates may append the same message twice.

**Remediation**
- Serialize work per chat while preserving parallelism across chats.
- Use atomic persistence operations/transactions or optimistic version checks.
- Record update/message identifiers for idempotency.
- Define cancellation, retry and crash-recovery semantics.

**Acceptance**
- Interleaved same-chat messages follow the defined order.
- Different chats remain concurrent.
- Concurrent writers do not lose updates; duplicate updates are idempotent.

## 4. Additional security review

### Authentication and authorization

Positive controls include default-deny Telegram allowlisting, backend security gates, `WEB_API_TOKEN` enforcement for non-loopback/proxied deployments, short-lived single-use WebSocket tickets, IP binding and Origin checks.

Operational requirements:
- Treat `WEB_API_TOKEN` as a shared operator credential, not multi-user identity.
- Do not treat PoW, browser fingerprints, User-Agent checks or a WebSocket ticket as user authentication.
- If the console becomes multi-user, add real identities, role-based authorization, session revocation and audit trails.
- Verify every administrative/configuration API enforces backend authorization independently of UI visibility.

### Redis network security

**Confirmed in Compose:** Redis has no published host port and is addressed through the Compose network using `redis://redis:6379/0`. The internal service URL shown in Compose has no ACL credentials or TLS. This reduces direct host exposure but does not provide service authentication or encryption between containers.

Recommended baseline:
- Add Redis ACL authentication and inject credentials through secrets.
- Restrict Redis network reachability to services that require it.
- Use TLS when Redis traffic crosses an untrusted network or host boundary.
- Verify firewall/security-group rules independently of Compose.

### Secrets, logs and configuration

The project documents secret redaction, environment-file permission checks, secret-free browser configuration and server-side API keys. Continue to verify:
- No secret appears in exception text, traces, metrics labels, crash dumps, CI logs or support bundles.
- User IDs, chat IDs, audio transcripts and prompts are not high-cardinality metric labels.
- Secret rotation and revocation procedures are documented and tested.
- Production env files and backups have restrictive permissions and retention.

### Prompt injection and model-provider boundaries

Normalization, rule-based screening and delimiters can reduce common prompt-injection patterns, but cannot prove arbitrary model output is safe. Treat model input as untrusted and enforce authorization outside the model. Prompt filtering must not replace server-side allowlists, route authorization, output validation or least-privilege tool design.

### Supply chain

The repository documents pinned dependencies, Python hash checking, npm install-script restrictions, malicious-package scanning, SBOM generation and CI checks. These reduce substitution and known-malicious-package risks, but do not prove a dependency is benign or protect against every compromised maintainer/release. Preserve lockfile review, provenance verification, update controls and release artifact verification.

## 5. Scalability assessment

### Existing strengths
- Bounded worker queues and explicit worker/concurrency configuration.
- Adaptive resource profiles based on CPU/RAM/cgroup limits.
- Disk-backed audio handling and voice-size limits.
- FFmpeg thread limits and stream-copy concatenation where compatible.
- Redis Lua quota/semaphore operations.
- Bounded WebSocket session/ticket counts and idle timeout.
- Prometheus metrics, readiness/liveness endpoints and structured logs.

These are sound building blocks for a resource-constrained single host.

### Scaling boundaries

| Growth dimension | Likely first constraint | Work required |
|---|---|---|
| More replicas | Process-local BotGuard/rate limit | Shared global abuse/rate-limit state |
| More bot pollers/hosts | Local `bot.lock` | Distributed singleton ownership |
| More expensive jobs | Redis lease safety/fail-open fallback | Lease-loss cancellation, eviction policy, fault tests |
| More Live sessions | WebSocket buffering/provider limits | Bidirectional flow control and slow-peer tests |
| More messages per chat | Ordering and state consistency | Per-chat serialization and atomic/idempotent writes |
| More tenants | Shared operator token/client identity assumptions | Authentication, tenant isolation, per-tenant quotas |
| More overall traffic | Provider quotas, queue wait, tail latency | Capacity model and realistic saturation tests |

### Capacity claims

The README describes an adaptive fleet up to 16 bots. The load-test report records a 2-vCPU/4-GB environment and controlled external-service latency for internal pipeline tests. The report does not establish multi-host horizontal capacity. Treat benchmark results as valid only for their measured scenarios and environment. Do not infer 16-bot, 1-vCPU/1-GB, or multi-host capacity from the headline alone. Re-run against the current commit and production-like Redis/provider settings before publishing revised capacity numbers.

## 6. Existing open Issues — avoid duplication

- [#166 — Serialize per-chat message processing and make conversation state updates atomic](https://github.com/alicia-w-1228/telegram-voice-bot/issues/166)  
  Ordering, concurrent state mutation, duplicate updates, cancellation and retries.
- [#167 — Make Redis leases safe under renewal failure, expiry, and eviction](https://github.com/alicia-w-1228/telegram-voice-bot/issues/167)  
  Lease ownership, renewal failure, expiry, Redis eviction, fail-open behavior and fencing.
- [#168 — Bound client-to-Gemini WebSocket buffering and enforce backpressure](https://github.com/alicia-w-1228/telegram-voice-bot/issues/168)  
  Bidirectional buffering, overload policy and lifecycle cleanup.

### Additional follow-up work not fully covered by those issues
1. Redis deployment hardening: replace `allkeys-lru` for coordination state, add ACL authentication, network restrictions and memory/eviction alerts.
2. Distributed BotGuard/rate limiting: shared counters or trusted edge enforcement with TTL/cardinality controls.
3. Distributed Telegram poller singleton: do not treat local file locking as cross-host coordination.
4. Explicit degraded-mode observability and quota fail-closed policy for public/cost-sensitive deployments.
5. Horizontal scaling test plan distinguishing single-process, multi-process same-host and multi-host results.

## 7. Prioritized remediation roadmap

### P0 — Before public or cost-sensitive production
- [ ] Decide/document fail-open vs fail-closed behavior for daily quota and expensive provider calls.
- [ ] Remove correctness-critical Redis keys from unrestricted `allkeys-lru` eviction.
- [ ] Ensure Redis is not publicly reachable; add ACL credentials and secret injection.
- [ ] Verify all admin/configuration APIs enforce backend authorization.
- [ ] Verify secrets and personal data are absent from logs, traces, metrics labels and artifacts.

### P1 — Before horizontal scaling
- [ ] Resolve #167: lease loss, renewal failure, fencing and Redis eviction behavior.
- [ ] Resolve #166: per-chat ordering, atomic writes and idempotency.
- [ ] Resolve #168: bounded bidirectional WebSocket flow control.
- [ ] Add distributed BotGuard/rate-limit state or equivalent trusted-edge enforcement.
- [ ] Add distributed singleton ownership for a Telegram bot token if multiple hosts may run.
- [ ] Expose a clear degraded-mode signal when Redis coordination is unavailable.

### P2 — Reliability and operations
- [ ] Add multi-process and multi-host load tests.
- [ ] Add fault-injection tests for Redis timeout, restart, failover, memory pressure and network partition.
- [ ] Add slow-client/slow-upstream WebSocket tests and long-duration soak tests.
- [ ] Define SLOs for success rate, queue wait, voice latency, provider failure, Redis degradation and memory.
- [ ] Add runbooks for secret rotation, Redis recovery, bot-token failover, queue saturation and provider throttling.

## 8. Required verification matrix

| Test | Method | Pass condition |
|---|---|---|
| Redis eviction | Constrain Redis memory and trigger eviction pressure | No silent loss of active coordination state; policy is explicit |
| Redis outage | Disconnect Redis during quota checks and lease renewal | Explicit degraded state; bounded spend/concurrency |
| Lease ownership | Two independent processes acquire/renew/release one resource | Stale owner cannot continue protected side effects |
| Same-chat ordering | Inject interleaved updates for one chat | State/response order matches contract |
| Cross-chat parallelism | Run updates for separate chats | Different chats execute concurrently |
| Duplicate update | Replay Telegram update ID | No duplicate turn or repeated side effect |
| WebSocket slow upstream | Fake upstream reads slowly/stalls | Buffered bytes and memory remain bounded |
| WebSocket slow browser | Fake downstream reads slowly/disconnects | Reverse buffer bounded; resources released |
| Multi-instance abuse | Send traffic across multiple app instances | Global rate/abuse policy remains consistent |
| Poller singleton | Start two hosts with the same bot token | Only one owner polls/acts |
| Soak test | Sustained mixed text/voice/live traffic | No unbounded queue, memory growth, descriptor leak or latency collapse |

## 9. Conclusion

The project demonstrates meaningful engineering effort in resource-aware design and defense-in-depth. Its strongest characteristics are bounded work admission, adaptive resource profiles, server-side credential handling, and a documented security/supply-chain baseline.

The largest remaining risk is the gap between **single-process protections** and **distributed guarantees**. Redis is a best-effort coordination dependency under failure, and its configured eviction policy can remove state treated as coordination truth. The local file lock and in-memory behavioral controls do not become distributed merely because the application can run multiple bot instances.

The next milestone should be proving safety invariants under two or more independent processes, Redis failure/eviction, slow WebSocket peers, and concurrent same-chat updates. Once those tests pass, the project can make stronger and more defensible scalability claims.

## Appendix A — Source locations

- [BotGuard state](../guard/state.ts)
- [Gemini Live WebSocket proxy](../server/live/geminiLiveProxy.ts)
- [Telegram bot process lock and startup](../telegram-voice-bot/main.py)
- [Redis quota and lease implementation](../telegram-voice-bot/bot/redis_client.py)
- [Docker Compose deployment](../docker-compose.yml)
- [Security design and trade-offs](./SECURITY_DESIGN_AND_TRADEOFFS.en.md)
- [Load-test report](../LOAD_TEST_REPORT.md)

## Appendix B — Limitations

This report does not represent:
- a fresh execution of the complete project test suite;
- a live penetration test or exploit demonstration;
- verification of production Redis ACL, firewall, TLS, memory, eviction or failover settings;
- multi-host deployment or horizontal load testing;
- verification of external Telegram/Gemini/LLM/STT/TTS provider limits;
- a line-by-line audit of every repository file.

Update this report after remediation and acceptance tests have passed.
