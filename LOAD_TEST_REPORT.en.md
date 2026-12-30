# System Load Test & Bottleneck Analysis Report

> 🌐 **Language**: **English** | [繁體中文](./LOAD_TEST_REPORT.md)

> **2026-12-29 Status Update Note**: This report preserves the original Locust 2.47.0 load-test baseline measurements. Both major bottlenecks uncovered in the report — the uncached subprocess spawn storm on `GET /ready` and full `ffmpeg` re-encoding — have been fixed and deployed in subsequent releases (`/ready` now uses 10s positive / 2s negative single-flight caching, and `bot/worker.py` now uses lossless `-c copy` stream concatenation with a re-encoding fallback).

This report uses **Locust 2.47.0** to run multi-scenario load tests against the `telegram-voice-bot` core pipeline (real `WorkerPool`, real `ffmpeg` audio concatenation, real `redis_client` quota checks, and Prometheus metrics collection) as well as live **Express Web Voice Bot** HTTP endpoints, accurately quantifying throughput, latency distribution, queue depth evolution, and bottleneck sources under text-only, voice-only, and mixed workloads.

---

## 1. Test Environment & Load Test Architecture

### 1.1 Hardware & Runtime Environment (Measured Specs)

| Item | Specification / Version |
| :--- | :--- |
| CPU | 2 vCPU (`x86_64`) |
| Memory | 4,096 MB RAM |
| OS / Sandbox | Linux 4.19 (gVisor container) |
| Python Runtime | Python 3.11.2 (`/opt/bot-venv`) |
| Node.js Runtime | Node.js v22.23.2 (Express 4 + Vite 8) |
| Audio Tool | `ffmpeg 4.4.2` (`libmp3lame`) |
| Load Test Tool | Locust 2.47.0 (headless CSV stats) + `psutil` resource sampling (every 0.5s) |

### 1.2 Load Test Architecture & Calibration Design

To avoid hammering external Gemini / Edge-TTS free tiers with 12–20 concurrent users — which would immediately trigger third-party HTTP 429 rate limits and mask internal system bottlenecks — testing is split into two complementary validation layers:

1. **Core Pipeline Load Testing (`telegram-voice-bot/loadtest/benchmark_server.py` + `locustfile.py`)**:
   - Mounts the real `bot.worker.WorkerPool`, real `bot.worker._concat_mp3` (invoking real `ffmpeg -threads 1 -c:a libmp3lame -q:a 4` to concatenate 3 real 0.6s MP3 clips), real `bot.redis_client.check_daily_quota` (triggering Fail-Open circuit breaking when Redis is absent), and real `bot.observability.metrics`.
   - Calibrates external network calls to controlled constants to isolate internal queueing and concurrency bottlenecks: `LLM = 120 ms` (streamed across 3 sentences), `STT = 100 ms`, `TTS = 150 ms / sentence`.
   - Each virtual user (Locust `BotLoadUser`) uses `wait_time = between(0.05, 0.15)` seconds between requests.
2. **Live Express Endpoints & Upstream Latency Calibration (`http://127.0.0.1:3000`)**:
   - Uses Locust to run 20-user concurrent HTTP load tests against live `/health`, `/ready`, and `/metrics`.
   - Measures single end-to-end `POST /api/bot/chat` latency with real Gemini LLM + Edge-TTS, plus standalone microbenchmarks comparing `python3 bot_bridge.py status` and `ffmpeg` re-encoding vs `-c copy`.

### 1.3 Reproducible Execution Commands

```bash
# Full automated load test suite (runs S1 / S2 / S3 / S2b / S3b / S4 sequentially)
python telegram-voice-bot/loadtest/run_suite.py

# Or manually launch the benchmark server and run individual Locust scenarios
python telegram-voice-bot/loadtest/benchmark_server.py --port 8787 --workers 1 --queue-size 10
SCENARIO=text  locust -f telegram-voice-bot/loadtest/locustfile.py --headless -u 10 -r 5 -t 12s --host http://127.0.0.1:8787
SCENARIO=voice locust -f telegram-voice-bot/loadtest/locustfile.py --headless -u 10 -r 5 -t 12s --host http://127.0.0.1:8787
SCENARIO=mixed locust -f telegram-voice-bot/loadtest/locustfile.py --headless -u 12 -r 4 -t 15s --host http://127.0.0.1:8787
```

---

## 2. Load Test Scenarios & Measured Data

### 2.1 Overview of Three Core Scenarios (Default Config: `BOT_WORKERS=1, BOT_QUEUE_MAXSIZE=10`)

| Scenario | Concurrency / Duration | Total Reqs | Failures (429 QueueFull) | Total QPS (Effective Success QPS) | Avg Latency | P50 Latency | P95 Latency | P99 Latency | Max Latency | Peak `queue_depth` | Peak CPU / RSS |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **S1 Text Only** | 10u / 12s | 87 | 0 (0.0%) | **7.95** (7.95) | 1,043.2 ms | 1,100 ms | 1,200 ms | 1,200 ms | 1,210.6 ms | 9 (avg 7.00) | 15.9% / 68.4 MB |
| **S2 Voice Only** | 10u / 12s | 21 | 0 (0.0%) | **1.98** (1.98) | 3,732.4 ms | 4,600 ms | 4,900 ms | 5,000 ms | 4,985.8 ms | 9 (avg 7.64) | 9.9% / 71.4 MB |
| **S3 Mixed 60% Text / 40% Voice** | 12u / 15s | 188 | **154 (81.9%)** | 13.42 (**only 2.43**) | 628.7 ms\* | 7 ms\* | **3,800 ms** | **4,000 ms** | 4,290.8 ms | **10 (saturated, avg 9.52)** | 37.8% / 74.5 MB |

> \* **Note on Interpreting S3 Latency**: Because 12 concurrent users in S3 exceed the capacity of `1 worker + 10 queue = 11`, **81.9% of requests are fast-rejected with `HTTP 429 QueueFull` at enqueue time (~7–8 ms)**, pulling down the apparent Avg/P50. **Among requests that actually succeeded (only 34 total: 17 text + 17 voice), P95 reached 3,500–3,800 ms and P99 reached 3,900–4,300 ms.**

#### Scenario 1: Text-Only Requests (`S1_text_only_w1_q10`)
- **Throughput**: **7.95 req/s**. With 1 worker and 120 ms LLM latency, the theoretical ceiling is `1000 / 120 = 8.33 req/s`; measured throughput reached **95.4%** of the theoretical limit.
- **Latency Breakdown**: Each request takes only ~120 ms to process, but 10 concurrent users on 1 worker form 1 active + 8–9 queued requests (average `queue_depth = 7.0`). By Little's Law, `W = L / λ ≈ 8.5 / 7.95 ≈ 1.07s`, precisely matching the measured P50 of **1,100 ms** and P95 of **1,200 ms**.
- **Resources & Redis**: Peak CPU was only **15.9%**, RSS **68.42 MB**; `redis_failures_total = 4` (initial concurrent hits immediately tripped the 30-second Fail-Open circuit breaker, with zero overhead afterward).

#### Scenario 2: Voice-Only Requests (`S2_voice_only_w1_q10`)
- **Throughput**: **1.98 req/s** (only **24.9%** of text-only throughput — a **4.0×** drop). Per-request end-to-end work time is roughly `STT 100ms + LLM 120ms (overlapped in pipeline with 3 TTS sentences @ 150ms) + real ffmpeg re-encoding ~110–150ms ≈ 500 ms`.
- **Latency**: Avg **3,732.4 ms** | P50 **4,600 ms** | P95 **4,900 ms** | P99 **5,000 ms** | Max **4,985.8 ms**.
- **TTS Queueing & Wait Time (`tts_wait_seconds`)**:
  - 69 total TTS calls: Avg **151.47 ms** | P50 **175.0 ms** | P95 **242.5 ms**.
  - At `BOT_WORKERS=1`, a single worker dispatches at most 3 concurrent TTS sentences, which equals `TTS_CONCURRENCY=3`, so **no TTS semaphore contention occurs at this stage** (`avg 151.47ms ≈ 150ms` baseline).
- **Resources**: Peak CPU only **9.9%**, RSS **71.43 MB**, `ffmpeg_queue_max = 1`.

#### Scenario 3: Mixed Workload — 60% Text + 40% Voice (`S3_mixed_60t_40v_w1_q10`)
- **Per-Endpoint Breakdown**:
  - `POST /simulate/text`: 107 requests, **90 rejected with 429 (84.1% failure rate)**, only 17 succeeded; successful text requests suffered Head-of-Line Blocking behind voice tasks, pushing P95 to **3,500 ms** and P99 to **3,900 ms** (**3.25×** worse than text-only).
  - `POST /simulate/voice`: 81 requests, **64 rejected with 429 (79.0% failure rate)**, only 17 succeeded; P95 **3,800 ms**, P99 **4,300 ms**.
- **Time-Series Progression of `queue_depth` and `ffmpeg_queue_length` (sampled every 0.5s)**:

```text
t (s)  | queue_depth (max=10)       | ffmpeg_q | Status Notes
-------+----------------------------+----------+-----------------------------
 0.0   |                            | 0        | Load test started
 0.5   | ███████ (7)                | 0        | 4 users entered, queue climbs rapidly
 1.0   | ██████████ (10)            | 0        | Hit max capacity in just 1.0s (QueueFull begins)
 1.5   | █████████ (9)              | 0        | Single worker drains 1 item, immediately refilled
 2.0   | ██████████ (10)            | 0        | Sustained saturation, /ready returns 503
 3.0   | ██████████ (10)            | 0        | Sustained saturation
 4.0   | ██████████ (10)            | 0        | Sustained saturation
 5.0   | ██████████ (10)            | 1        | ffmpeg running + queue pinned at 10
 6.5   | ██████████ (10)            | 1        | Sustained saturation, 429 rejection storm
 8.1   | ██████████ (10)            | 0        | Sustained saturation
10.1   | ██████████ (10)            | 0        | Sustained saturation
11.1   | ██████████ (10)            | 1        | Sustained saturation
13.1   | ██████████ (10)            | 0        | Sustained saturation
14.6   | █████████ (9)              | 0        | Still on saturation edge near end of run
15.1   | ██████████ (10)            | 1        | Cumulative 159 QueueFull rejections
```

---

### 2.2 Bottleneck Isolation Control Experiment: `BOT_WORKERS=1, Q=10` vs `BOT_WORKERS=3, Q=30`

To confirm whether the single worker was the primary bottleneck — and observe where the next bottleneck surfaces once the single-worker cap is lifted — we raised `BOT_WORKERS` to **3** and `BOT_QUEUE_MAXSIZE` to **30**, then re-ran the identical concurrency voice-only (`S2b`) and mixed (`S3b`) workloads:

| Metric | S2 Voice Only (`W=1, Q=10`) | S2b Voice Only (`W=3, Q=30`) | Change | S3 Mixed (`W=1, Q=10`) | S3b Mixed (`W=3, Q=30`) | Change |
| :--- | ---: | ---: | :--- | ---: | ---: | :--- |
| Effective Success QPS | 1.98 req/s | **5.89 req/s** | **+197.5% (2.97×)** | 2.43 req/s | **9.70 req/s** | **+299.2% (4.0×)** |
| Failure Rate (429) | 0.0% | 0.0% | Flat | **81.9%** (154/188) | **0.0%** (0/136) | **Eliminated** |
| Overall P50 Latency | 4,600 ms | **1,500 ms** | **-67.4%** | — (skewed by 429) | **1,000 ms** (Text 870 / Voice 1,400) | Back under control |
| Overall P95 Latency | 4,900 ms | **1,600 ms** | **-67.3%** | 3,800 ms | **1,600 ms** (Text 1,300 / Voice 1,700) | **-57.9%** |
| `queue_depth` Peak / Avg | 9 / 7.64 | **7 / 5.60** | Below ceiling | **10 / 9.52** (pinned) | **9 / 6.68** | Saturation resolved |
| `tts_wait_seconds` Avg / P95 | 151.5 / 242.5 ms | **161.3 / 248.8 ms** | Slight climb starts | 152.3 / 242.5 ms | **178.4 / 334.2 ms** | **P95 +37.8% (TTS queueing appears)** |
| `ffmpeg_queue_length` Peak | 1 | 1 | — | 1 | **2** (`t=4.5s`) | **ffmpeg lock queueing appears** |
| Peak CPU / RSS | 9.9% / 71.4 MB | 19.9% / 71.1 MB | Far below saturation | 37.8% / 74.5 MB | 25.9% / 77.2 MB | Far below saturation |

**`queue_depth` Trend in S3b Mixed Workload (`W=3, Q=30`)**:
- From `t=0.5s~2.5s`, queue depth remained steady at `q=0~3`; from `t=3.0s~15.1s`, it oscillated smoothly between **`q=6~9`** (well below the cap of 30, with **0 rejections**).
- However, **`ffmpeg_queue_length = 2`** appeared at `t=4.5s`, and **`tts_wait_p95` jumped from 242.5 ms to 334.2 ms** — clearly exposing the two secondary bottlenecks that take over once workers are scaled up.

---

### 2.3 Live Express HTTP Endpoint Load Test (`S4_express_http_probes`) & Real Upstream Latency Calibration

#### A. Live Express Probe Load Test (`http://127.0.0.1:3000`, 20 users, 10s)

| Endpoint | Requests | Failures | QPS | Avg Latency | P50 Latency | P95 Latency | P99 Latency | Max Latency |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /health` | 45 | 0 | 5.26 | 52.9 ms | 17.0 ms | 200.0 ms | 220.0 ms | 218.3 ms |
| `GET /metrics` | 46 | 0 | 5.38 | 46.9 ms | 11.0 ms | 220.0 ms | 310.0 ms | 313.2 ms |
| **`GET /ready`** | **2** | 0 | **0.23** | **7,527.0 ms** | **7,800.0 ms** | **7,800.0 ms** | **7,800.0 ms** | **7,806.8 ms** |

> **Idle Single-Request Comparison**: `/health` 11.8 ms, `/metrics` 1.9 ms, `/ready` **898.6 ms** (running `python3 bot_bridge.py status` standalone averaged **126.3 ms** across 3 runs). Under 20 concurrent users, `GET /ready` executed an uncached `spawn(python3 bot_bridge.py status)` on every request (`server.ts:819`), causing a Python subprocess spawn storm that drove latency up to **7.8 seconds** and simultaneously degraded P95 latency on `/health` and `/metrics` from <2 ms to 200–220 ms.

#### B. Live Real Upstream API Latency (Single `POST /api/bot/chat`)

| Real Request Type | HTTP Status | End-to-End Duration | Notes |
| :--- | :---: | ---: | :--- |
| Text Only (Gemini API cold-start first turn) | 200 | **13,960.7 ms** | Dominated by external LLM inference & cold connection latency |
| Voice Reply (Gemini + Edge-TTS 2 sentences) | 200 | **4,021.3 ms** | Successfully produced a 72,501-byte MP3 audio file |

#### C. `ffmpeg` Concatenation Microbenchmark (Current `libmp3lame -q:a 4` Re-encoding vs `-c copy` Stream Copy)

Code in `telegram-voice-bot/bot/worker.py:216-236` currently uses `-c:a libmp3lame -q:a 4` to fully decode and re-encode all TTS segments. Measured across three common reply durations (each concatenating 3 segments, averaged over 4 runs in an idle container):

| Audio Spec (3-Segment Concatenation) | Current `libmp3lame -q:a 4` Avg | With `-c copy` Avg | Speedup |
| :--- | ---: | ---: | ---: |
| 3 × 0.6s (1.8s total) | 107.2 ms | 89.0 ms | **1.20×** |
| 3 × 3.0s (9.0s total) | 133.7 ms | 85.7 ms | **1.56×** |
| 3 × 10.0s (30.0s total) | **229.8 ms** | **99.3 ms** | **2.31×** |

`-c copy` is virtually unaffected by audio duration (steady at ~90 ms process startup overhead), whereas current `libmp3lame` re-encoding time scales linearly with audio length and consumes extra single-core CPU.

---

## 3. Bottleneck Diagnosis Summary (Item-by-Item)

| Candidate Bottleneck | Verdict | Empirical Evidence & Root-Cause Analysis |
| :--- | :---: | :--- |
| **1. `BOT_WORKERS=1` & Single FIFO Queue (`BOT_QUEUE_MAXSIZE=10`)** | **🔴 Primary Core Bottleneck (P0)** | Defaulted to `BOT_WORKERS=1` to protect 1 vCPU hosts (`bot/config.py:84`). Voice-only QPS is capped at **1.98 req/s**; under 12 concurrent mixed users, **the queue fills in 1 second and 81.9% of requests are rejected with 429**, while fast text requests suffer Head-of-Line (HoL) Blocking behind slow voice tasks. Scaling workers to 3 increased voice-only QPS by **2.97×**, mixed effective QPS by **4.0×**, and dropped failures to zero. |
| **2. Express `/ready` & Web Bridge Per-Request `spawn(python3)`** | **🔴 Web Layer Core Bottleneck (P0)** | `server.ts:819` spawns a brand-new `python3` subprocess on every `GET /ready` request (126–899 ms idle, surging to **7,806.8 ms** under 20 concurrent users), dragging down P95 latency on co-hosted `/health` and `/metrics`. Frequent multi-node probes from K8s/Cloud Run can easily trigger false-unhealthy restarts. |
| **3. External LLM / TTS API Latency & Global `TTS_CONCURRENCY=3` Lock** | **🟠 Post-Scaling Secondary Bottleneck (P1)** | A single real Gemini + Edge-TTS call takes **4.0s–13.9s** — a textbook I/O-bound workload. When `BOT_WORKERS` increases to 3 (up to 3×3=9 sentences in flight), all workers share one `asyncio.Semaphore(3)` (`bot/worker.py:312`), pushing `tts_wait_p95` from **242.5 ms to 334.2 ms (+37.8%)**. Against free-tier Edge-TTS / Groq Whisper, higher concurrency will also hit upstream 429 rate limits directly. |
| **4. Global Single `ffmpeg` Lock (`_ffmpeg_semaphore=1`) + Full Re-encoding** | **🟠 Post-Scaling Secondary Bottleneck (P1)** | `bot/worker.py:313` restricts the entire process to 1 concurrent `ffmpeg` instance, and lines `:227-230` force `libmp3lame -q:a 4` re-encoding. Under `W=3` mixed load, `ffmpeg_queue_max = 2` was already observed; for 30s voice replies, re-encoding is **2.31×** slower than `-c copy`, prolonging lock hold times. |
| **5. CPU Compute** | **🟢 Not a Bottleneck** | Across all scenarios (including real `ffmpeg` re-encoding and 12-user mixed load), Peak CPU stayed within **9.9%–37.8%** (on 2 vCPU), leaving ample headroom. |
| **6. Memory (RAM)** | **🟢 Not a Bottleneck** | Peak RSS remained stable at **68.4–77.2 MB**, with no signs of memory leaks. |
| **7. Redis Quota Check** | **🟢 Not a Bottleneck (minor cold-burst jitter)** | Implements a 30-second Fail-Open circuit breaker (`bot/redis_client.py:28`) with zero latency once degraded. The only minor drawback is that multiple concurrent coroutines hit failure simultaneously at cold start or cooldown expiry (measured `redis_failures_total = 1~5`); recommended to coalesce into a single probe via a single-flight lock. |

---

## 4. Prioritized Optimization Recommendations

### P0 (Immediate Impact: 3×–4× Throughput Gain, Eliminates 429s & Probe Timeouts)

1. **Increase Worker Concurrency & Queue Depth (Match I/O-Bound Workload)**:
   - On 2 vCPU / 4 GB hosts, because >95% of LLM/STT/TTS time is spent waiting on network I/O (CPU utilization <26%), adjust default environment variables to:
     ```env
     BOT_WORKERS=4
     CONCURRENT_UPDATES=4
     BOT_QUEUE_MAXSIZE=32
     ```
   - **Expected Gain**: **3×–4×** higher effective mixed-workload QPS; eliminates 429 rejection storms under light traffic bursts.
2. **Add 10–15s TTL Result Caching & Single-Flight Deduplication to Express `GET /ready`**:
   - Update the `server.ts` `/ready` endpoint to cache `runPythonBridge('status')` results (e.g., TTL = 10s) and deduplicate concurrent calls via a shared Promise so multiple `python3` subprocesses are never spawned simultaneously.
   - **Expected Gain**: Cuts `GET /ready` P95 latency under 20 concurrent users from **7,800 ms to <15 ms** (**-99.8%**), eliminating tail-latency interference on `/health` and `/metrics`.

### P1 (Architectural Unblocking: Resolves Post-Scaling Secondary Bottlenecks)

3. **Separate Text & Voice Queues (Dual Queue / Priority Scheduling)**:
   - Split `WorkerPool` into a fast Text Queue and heavy Voice Queue, or adopt `asyncio.PriorityQueue` so text requests are scheduled ahead of voice tasks.
   - **Expected Gain**: Completely eliminates Head-of-Line Blocking of text requests by voice jobs under mixed workloads (keeping text P95 steady at pure-LLM latency levels).
4. **Switch `ffmpeg` Concatenation to Lossless Stream Copy (`-c copy`) & Scale Concurrency by CPU Cores**:
   - In `bot/worker.py:_concat_mp3`, MP3 segments produced by the same TTS provider share identical encoding parameters; prefer `-c copy` (falling back to `libmp3lame` on failure), or even concatenate pure MP3 frames in memory without forking when there are no ID3 header conflicts.
   - Make `_ffmpeg_semaphore` configurable via `FFMPEG_CONCURRENCY = max(1, os.cpu_count() // 2)` (2 on 2 vCPU hosts).
   - **Expected Gain**: Cuts 30s voice concatenation duration by **57% (2.31× speedup)** and eliminates `ffmpeg_queue_length >= 2` lock queueing.
5. **Make `TTS_CONCURRENCY` Configurable & Differentiate Provider Rate-Limiting Strategies**:
   - Replace the hardcoded `TTS_CONCURRENCY = 3` at `bot/worker.py:37` with an environment variable (default `max(3, BOT_WORKERS * 2)`), and add Token Bucket rate control plus a short-phrase LRU cache for Edge-TTS / OpenAI TTS (avoiding repeated TTS calls for common prompts and greetings).
   - **Expected Gain**: Lowers `tts_wait_p95` under multi-worker load while preventing upstream 429 rate limiting.

### P2 (Long-Term Stability & Advanced Performance)

6. **Make the Express Web Bridge Persistent (Unix Socket / Local HTTP Daemon)**:
   - Currently each Web text/voice request may also invoke `bot_bridge.py`. Moving to a persistent internal Python FastAPI/asyncio service over Keep-Alive HTTP eliminates ~126 ms of Python cold-start and import overhead per request.
7. **Lock Redis Circuit-Breaker Recovery Probes (Single-Flight Cooldown Probe)**:
   - In `bot/redis_client.py`, allow only 1 coroutine to probe Redis health when the cooldown window expires while other concurrent requests continue failing open until the probe finishes, preventing 1–5 concurrent timeout spikes (`socket_connect_timeout=1.0s`) every 30 seconds.
8. **Recommended Monitoring Alert Thresholds (Using Existing Prometheus Metrics)**:
   - `queue_depth / BOT_QUEUE_MAXSIZE > 0.8` for 15s → trigger scale-out or degradation alert (corresponds to `/ready` approaching 503).
   - `histogram_quantile(0.95, rate(tts_wait_seconds_bucket[5m])) > 2.0` → inspect TTS concurrency or upstream throttling.
   - `ffmpeg_queue_length >= 2` for 10s → check for overly long audio clips or raise `FFMPEG_CONCURRENCY`.
   - `increase(redis_failures_total[5m]) > 0` → inspect Redis connectivity.

---

## 5. Bottleneck Remediation & Before-vs-After Verification

Six core fixes were implemented and verified against all 156 unit tests (`pytest`), `mypy`, `ruff`, and strict TypeScript checks, followed by re-running the exact same Locust concurrency configurations for empirical verification:

### Implemented Changes
1. **`bot/config.py` & `.env.example`**: Raised I/O-bound concurrency defaults (`BOT_WORKERS=4`, `CONCURRENT_UPDATES=4`, `BOT_QUEUE_MAXSIZE=32`), and added configurable `TTS_CONCURRENCY` (default `8`) and `FFMPEG_CONCURRENCY` (default `2` based on CPU cores).
2. **`bot/worker.py` (`PriorityQueue`)**: Upgraded the single FIFO queue to `asyncio.PriorityQueue`, scheduling fast text jobs (`priority=0`) ahead of voice jobs (`priority=1`) while maintaining strict FIFO within the same priority, completely eliminating Head-of-Line (HoL) Blocking under mixed workloads.
3. **`bot/worker.py` (`_concat_mp3`)**: Switched to lossless stream copy `-c copy` by default, falling back automatically to `libmp3lame -q:a 4` only on error or empty output, paired with the `FFMPEG_CONCURRENCY` semaphore.
4. **`bot/redis_client.py`**: Added a Single-Flight lock (`_probing`) for cold-start and 30-second cooldown recovery probes to prevent concurrent coroutine failure bursts.
5. **`server.ts` (`GET /ready`)**: Added **10-second TTL caching (2s on failure) + Single-Flight Promise deduplication**, eliminating the `python3` subprocess spawn storm under concurrent readiness probes.

### Before vs. After Measured Comparison (100% Measured)

| Test Scenario & Key Metric | Before (Baseline `W=1, Q=10`) | After (New Default `W=4, Q=32`) | Measured Improvement |
| :--- | ---: | ---: | :--- |
| **S1 Text-Only QPS** (10u) | 7.95 req/s | **29.47 req/s** | **+270.7% (3.71×)** |
| **S1 Text-Only P50 / P95** | 1,100 / 1,200 ms | **210 / 290 ms** | **P50 -80.9% / P95 -75.8%** |
| **S2 Voice-Only QPS** (10u) | 1.98 req/s | **6.82 req/s** | **+244.4% (3.44×)** |
| **S2 Voice-Only P50 / P95** | 4,600 / 4,900 ms | **1,200 / 1,500 ms** | **P50 -73.9% / P95 -69.4%** |
| **S3 Mixed Effective QPS** (12u) | 2.43 req/s | **12.77 req/s** | **+425.5% (5.26×)** |
| **S3 Mixed 429 Failure Rate** | 81.9% (154/188) | **0.0% (0/137)** | **Completely eliminated** |
| **S3 Mixed Text P95** (HoL eliminated) | 3,500 ms (W=3 FIFO: 1,300 ms) | **550 ms** (P50 220 ms) | **-84.3% (-57.7% vs FIFO)** |
| **S3 Mixed `tts_wait_p95`** | 334.2 ms (W=3, TTS=3) | **245.0 ms** (TTS=8) | **-26.7% (TTS queueing eliminated)** |
| **S3 Mixed `queue_depth` Peak/Avg** | 10 / 9.52 (pinned) | **8 / 4.42** (cap 32) | **Saturation fully resolved** |
| **Redis Cold-Start Concurrent Failures** | 2–5 concurrent hits | **Fixed at 1** | **Exact Single-Flight coalescing** |
| **S4 Express Total QPS** (20u) | 10.87 req/s (93 reqs) | **176.05 req/s** (1,586 reqs) | **+1,520% (16.2×)** |
| **S4 `GET /ready` P50 / P95** | 7,800 / 7,800 ms (0.23 rps) | **4.0 / 18.0 ms** (25.75 rps) | **P95 -99.77% (QPS 112×)** |
| **S4 `GET /health` P95** | 200.0 ms | **11.0 ms** | **-94.5%** |
| **S4 `GET /metrics` P95** | 220.0 ms | **12.0 ms** | **-94.5%** |
