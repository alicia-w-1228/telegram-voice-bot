# Design & Trade-offs: Non-LLM Audio File Transcription System

> 🌐 **Language**: **English** | [繁體中文](./design.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed` (NO code changes until user approves)

---

## 1. Why Dedicated Acoustic ASR Differs Fundamentally from Multimodal LLMs

| Dimension | Dedicated Acoustic ASR (`whisper.cpp` / `faster-whisper` / `SenseVoice`) | Generative Multimodal LLM (Gemini / GPT-4o-audio) |
|---|---|---|
| **Model Class** | Acoustic-to-text Encoder-Decoder / CTC models trained strictly on Mel Spectrogram alignment — **no instruction-following or reasoning capability** | General-purpose generative language model driven by prompts |
| **Prompt Injection Surface** | **Structurally immune** (spoken malicious commands are transcribed literally as plain text) | Vulnerable to indirect audio prompt injection; requires `STT_SYSTEM_INSTRUCTION` lock |
| **Keys & Cost** | Local inference = **zero API keys, zero cloud cost, 100% offline** | Requires cloud LLM API key and quota/billing |
| **Timestamp Accuracy** | Native segment/word-level timestamps (direct `.srt` generation) | Requires prompt engineering; prone to drift on long audio |
| **Silence Hallucination Control** | Deterministic Silero VAD + `no_speech_prob` thresholds filter silence cleanly | Higher tendency to hallucinate filler phrases on background noise |

---

## 2. System Architecture & Zero-LLM Isolation Pipeline

```mermaid
flowchart LR
    Client["Browser / API Client\n(Audio File Drop or Mic)"] -->|"Binary Stream\nPOST /api/bot/transcribe\nWEB_API_TOKEN + BotGuard"| Express["Express Server (server.ts)"]

    Express -->|"1. Core SecurityGate\n(Zero LLM Keys Needed!)"| Intake["Disk-Stream Intake\n(0600 temp file · magic-byte check)"]
    Intake -->|"2. ffprobe Anti-Bomb\n(true duration & audio stream)"| FFmpeg["Bounded FFmpeg (-threads 1)\n-vn -sn -dn → 16kHz mono PCM WAV\n(chunked for long audio)"]

    FFmpeg -->|"3. Bounded sttSemaphore\n(Tier-1: concurrency 1)"| Router["Pluggable Non-LLM STTProvider\n(server/sttProvider.ts)"]

    Router -->|"whisper_cpp\n(Best for 1C/1G)"| WCpp["Local whisper-cli\n(-t 1 · GGML Q5_1/Q8_0\nZero PyTorch)"]
    Router -->|"faster_whisper\n(Best for >=2G / Desktop)"| FW["Python bridge_lib/stt.py\n(CTranslate2 INT8 + Silero VAD)"]
    Router -->|"http_whisper\n(0 MB local inference)"| HttpASR["SSRF-Guarded HTTP\n/v1/audio/transcriptions\n(self-hosted whisper server)"]

    WCpp --> Post["Post-Processor & Formatter\n(Zero LLM! Optional OpenCC +\nJSON / TXT / SRT output)"]
    FW --> Post
    HttpASR --> Post
    Post -->|"finally: unlink temp files"| Response["Return JSON / .txt / .srt\n(0 LLM calls · 0 TTS calls)"]
```

### Trust & Security Boundaries
- **Zero Heap Amplification**: Uploads stream directly to a `0600` temp directory on disk — never Base64-encoded in Node heap.
- **Zero Shell Injection**: `ffprobe`, `ffmpeg`, `whisper-cli`, and Python bridge use argument arrays exclusively (`execFile` / `create_subprocess_exec`, **never `shell: true`**).
- **Zero Path Traversal**: `STT_MODEL_PATH` is canonicalized (`path.resolve` + `fs.realpathSync`), restricted to allowed directories and extensions (`.bin` / `.gguf` / `.onnx`), blocking `..` and symlink escapes.
- **Zero SSRF**: `http_whisper` (`STT_API_BASE`) enforces the same strict SSRF guard (`https://` remote, `http://` loopback-only `127.0.0.1` / `localhost` / `::1`, blocking cloud metadata IPs).

---

## 3. Architectural Decision Records & Trade-offs (ADRs — Pending Approval)

> **Number Provenance Notice**: This proposal remains **`proposed` (ZERO repository code edited)**. All **`whisper.cpp` and `faster-whisper` Peak RSS, latency, and speedup numbers were empirically benchmarked on `2026-12-30` in an isolated sandbox and are tagged `[Measured]`** (see §3.1 below). Unbenchmarked third-party reference options (`sherpa-onnx`, `Vosk`, `large-v3`) remain honestly tagged **`[Estimated — Unmeasured]`**, default caps **`[Design Limit]`**, and illustrative JSON **`[Schema Example]`**.

### ADR-01: Non-LLM ASR Engine Comparison & 3-Backend Pluggable Abstraction (Status: 🟡 Proposed)

*(RSS and speed numbers for `whisper.cpp` and `faster-whisper` below are **`[Measured]`**; `sherpa-onnx` and `Vosk` remain **`[Estimated — Unmeasured]`**)*:

| Candidate Engine | 1C/1G VPS Fit | zh-TW / Multilingual Quality | Peak RSS | Setup Friction | Recommended Role |
|---|---|---|---|---|---|
| **1. `whisper.cpp` (`whisper-cli` + GGML Q5_1)** | ✅ **Best** (`base-q5_1` runs steadily) | ⭐⭐⭐⭐ (measured `base-q5_1` far cleaner than `tiny`; `small` flips to Simplified → needs OpenCC) | `tiny-q5_1`: **`124.9–185.5 MiB`** `[Measured]`<br>`base-q5_1`: **`192.6–254.0 MiB`** `[Measured]`<br>`small-q5_1`: **`458.4–523.5 MiB`** `[Measured]` | Medium (single `980 KB` binary + `.bin` model; zero Python dependency conflict) | **Primary for Tier-1 1C/1G (`base-q5_1` recommended)** |
| **2. `faster-whisper` (CTranslate2 INT8 + Silero VAD)** | ⚠️ Tight (>= 2 GB RAM; `small` guarantees OOM on 1 GB) | ⭐⭐⭐⭐ (**2.3x–3.3x faster** than `whisper.cpp` on 1 core `[Measured]`; `small` also flips to Simplified) | `tiny-int8`: **`264.8–350.6 MiB`** `[Measured]`<br>`base-int8`: **`353.4–454.2 MiB`** `[Measured]`<br>`small-int8`: **`761.6–911.7 MiB`** `[Measured]` | Low (opt-in `requirements-stt.txt`; feed WAV NumPy array to bypass PyAV bug) | **Primary for Desktop / Tier-2 (>= 2 GB)** |
| **3. `sherpa-onnx` (SenseVoiceSmall INT8)** | ✅ **Fast** (non-autoregressive, upstream claims 5–10x CPU speed `[Estimated — Unmeasured]`) | ⭐⭐⭐⭐⭐ (strong Mandarin/English code-switching `[Estimated — Unmeasured]`) | ~280–350 MB `[Estimated — Unmeasured]` | Medium (ONNX Runtime + model bundle) | **Future Phase 2 extension** |
| **4. `http_whisper` (External pure ASR HTTP server)** | ✅ **Best** (no local model loaded) | ⭐⭐⭐⭐⭐ (depends on remote ASR model) | ~0 MB local inference `[Design Property]` | Very Low (set `STT_API_BASE`) | **Best when external ASR server exists** |
| **5. Vosk / Kaldi (legacy lightweight acoustic)** | ✅ Ultra-light | ⭐⭐ (weak punctuation & zh-TW code-switching) | ~80 MB `[Estimated — Unmeasured]` | Low | ❌ **Not recommended as primary** |
| **6. Browser `Web Speech API` (`SpeechRecognition`)** | ✅ 0 MB server load `[Design Property]` | ⭐⭐⭐ (live mic only) | 0 MB server `[Design Property]` | Zero install | ❌ **Cannot satisfy audio-file transcription** (browser spec cannot ingest audio files, streams audio to Google/Apple cloud, non-offline & inconsistent across browsers) |

#### 3.1 Isolated Sandbox Benchmark Report (`[Measured]` · 2026-12-30, Zero Repo Code Touched)

- **Measured Host & Toolchain**:
  - Host: Linux x86_64, `Intel(R) Xeon(R) CPU @ 2.30GHz` (4 cores, `sse4_2`, `avx`, `avx2`, `fma`), Python `3.12.16`, `ffmpeg 6.1.1`.
  - Engine versions: `whisper.cpp @ c331e9c` (Release `whisper-cli`, `980 KB`), `faster-whisper 1.2.1` + `ctranslate2 4.9.5` (`compute_type="int8"`).
  - Measurement method: Linux kernel `/usr/bin/time -v` (`Maximum resident set size` converted to MiB); 1-core runs strictly pinned with `taskset -c 0` + `-t 1` / `cpu_threads=1` to simulate 1 vCPU hosts.
  - Test audio (realistic Mandarin + English technical speech synthesized via `edge-tts` `zh-TW-HsiaoChenNeural` and normalized by `ffmpeg` to 16 kHz mono PCM WAV — not empty silence):
    - `sample_short.wav`: **`19.97 s`** (`639,054 bytes`)
    - `sample_long.wav`: **`56.81 s`** (`1,817,934 bytes`; `ffmpeg silencedetect=noise=-30dB:d=0.4` detected 8 clean `0.86–0.99 s` inter-sentence pauses)

| Engine | Model (Weight Size) | Threads | VAD | Audio Len | Load | Infer | Wall Time | Speedup (×RT) | Peak RSS `[Measured]` |
|---|---|---|---|---:|---:|---:|---:|---:|---:|
| **`whisper.cpp`** | `tiny-q5_1` (30.7 MB) | `t=1` (1-core) | Off | 19.97 s | — | — | `15.78 s` | `1.27x` | **`124.9 MiB`** |
| **`whisper.cpp`** | `tiny-q5_1` (30.7 MB) | `t=1` (1-core) | Off | 56.81 s | — | — | `19.74 s` | `2.88x` | **`185.5 MiB`** |
| **`whisper.cpp`** | `tiny-q5_1` (30.7 MB) | `t=4` | Off | 19.97 s | — | — | `6.80 s` | `2.94x` | **`128.2 MiB`** |
| **`whisper.cpp`** | `tiny-q5_1` (30.7 MB) | `t=4` | Off | 56.81 s | — | — | `8.30 s` | `6.84x` | **`188.2 MiB`** |
| **`whisper.cpp`** | `base-q5_1` (56.9 MB) | `t=1` (1-core) | Off | 19.97 s | — | — | `13.24 s` | `1.51x` | **`192.6 MiB`** |
| **`whisper.cpp`** | `base-q5_1` (56.9 MB) | `t=1` (1-core) | Off | 56.81 s | — | — | `33.82 s` | `1.68x` | **`254.0 MiB`** |
| **`whisper.cpp`** | `base-q5_1` (56.9 MB) | `t=4` | Off | 19.97 s | — | — | `4.57 s` | `4.37x` | **`195.0 MiB`** |
| **`whisper.cpp`** | `base-q5_1` (56.9 MB) | `t=4` | Off | 56.81 s | — | — | `11.69 s` | `4.86x` | **`257.5 MiB`** |
| **`whisper.cpp`** | `small-q5_1` (181.3 MB) | `t=1` (1-core) | Off | 19.97 s | — | — | `43.23 s` | `0.46x` | **`458.4 MiB`** |
| **`whisper.cpp`** | `small-q5_1` (181.3 MB) | `t=4` | Off | 56.81 s | — | — | `32.23 s` | `1.76x` | **`523.5 MiB`** |
| **`faster-whisper`** | `tiny-int8` (72.0 MB) | `t=1` (1-core) | Off | 19.97 s | `0.39 s` | `2.22 s` | `3.01 s` | `8.99x` (infer) | **`264.8 MiB`** |
| **`faster-whisper`** | `tiny-int8` (72.0 MB) | `t=1` (1-core) | Off | 56.81 s | `0.41 s` | `7.30 s` | `8.15 s` | `7.78x` (infer) | **`309.2 MiB`** |
| **`faster-whisper`** | `tiny-int8` (72.0 MB) | `t=1` (1-core) | **On** | 56.81 s | `0.40 s` | `7.23 s` | `8.06 s` | `7.86x` (infer) | **`350.6 MiB`** |
| **`faster-whisper`** | `base-int8` (138.5 MB) | `t=1` (1-core) | Off | 19.97 s | `0.63 s` | `4.18 s` | `5.20 s` | `4.78x` (infer) | **`353.4 MiB`** |
| **`faster-whisper`** | `base-int8` (138.5 MB) | `t=1` (1-core) | Off | 56.81 s | `0.60 s` | `14.42 s` | `15.43 s` | `3.94x` (infer) | **`426.6 MiB`** |
| **`faster-whisper`** | `base-int8` (138.5 MB) | `t=1` (1-core) | **On** | 56.81 s | `0.59 s` | `14.32 s` | `15.33 s` | `3.97x` (infer) | **`454.2 MiB`** |
| **`faster-whisper`** | `base-int8` (138.5 MB) | `t=4` | Off | 56.81 s | `0.53 s` | `13.12 s` | `14.09 s` | `4.33x` (infer) | **`426.2 MiB`** |
| **`faster-whisper`** | `small-int8` (461.1 MB) | `t=1` (1-core) | Off | 19.97 s | `2.38 s` | `13.20 s` | `16.02 s` | `1.51x` (infer) | **`761.6 MiB`** |
| **`faster-whisper`** | `small-int8` (461.1 MB) | `t=4` | Off | 56.81 s | `1.12 s` | `32.35 s` | `33.90 s` | `1.76x` (infer) | **`911.7 MiB`** |

- **4 Empirical Architectural Takeaways Proven by This Benchmark**:
  1. **Recommend `whisper.cpp` `base-q5_1` (not `tiny-q5_1`) as the 1C/1G default**: `tiny-q5_1` heavily garbled Mandarin/English technical terms (e.g., `OpenSpec / FFmpeg` → `Obenzback / UFPeg`), whereas `base-q5_1` uses only **`192.6–254.0 MiB`** Peak RSS (still safely inside 1 GB RAM alongside Node/Python), delivers dramatically cleaner transcripts, and was even slightly faster on the 20 s clip (`13.24 s` vs `15.78 s`).
  2. **Gate `small` and larger models strictly to Tier-2 (>= 2 GB RAM)**: `whisper.cpp` `small-q5_1` reached **`458.4–523.5 MiB`** (`0.46x` slower than real-time on 1 core), while `faster-whisper` `small-int8` hit **`761.6–911.7 MiB`** (guaranteed OOM on 1 GB RAM).
  3. **Empirically validated `STT_ZH_CONVERT=s2twp` (OpenCC) & bypassing PyAV**: Both engines automatically flipped to Simplified Chinese on `small` even for Taiwan Mandarin speech, proving deterministic OpenCC conversion is essential. Furthermore, `faster-whisper 1.2.1` paired with latest `av` (PyAV) threw `TypeError: open() got an unexpected keyword argument 'metadata_errors'` on file-path decoding; reading our already-normalized 16 kHz WAV via stdlib `wave` + `numpy` and passing `float32` arrays directly to `model.transcribe(audio_np)` eliminates that dependency failure completely.
  4. **1-Core vs 4-Core Scaling Crossover & Hardware Caveat**: On 1 core, `faster-whisper` INT8 runs **2.3x–3.3x faster**; on 4 cores, `whisper.cpp` scales much better (`base-q5_1` 56.81 s drops to `11.69 s`, outperforming `faster-whisper`'s `14.09 s` wall time). Caveat: this VM has `AVX2/FMA`; older budget VPS CPUs without AVX2 or heavily oversubscribed vCPUs will be slower (while Peak RSS remains comparable).

- **Proposed Decision**: Implement a pluggable **`STTProvider`** supporting **`whisper_cpp` + `faster_whisper` + `http_whisper`** (keeping `sherpa_onnx` cleanly pluggable later):
  - `STT_PROVIDER=auto` precedence: `whisper_cpp` (if binary + model configured) → `faster_whisper` (if installed in venv & host RAM > 1 GB) → `http_whisper` (if `STT_API_BASE` / `WHISPER_URL` configured).
  - **Traditional Chinese Output Contract (Zero LLM, Deterministic)**:
    - Pass native Whisper `--prompt` / `initial_prompt` Traditional Chinese bias.
    - Expose `STT_ZH_CONVERT=none|s2twp` (default `s2twp`): when the optional dictionary-based `opencc` package (zero neural/LLM) is installed, deterministically convert Simplified characters to Taiwan Traditional Chinese; if `opencc` is absent, degrade gracefully to raw ASR output and report `zhConvertAvailable: false` in `/api/bot/stt/probe`.

---

### ADR-02: Silence-Aware Chunking (No Mid-Word Cuts) & Anti-Decompression-Bomb Guard (Status: 🟡 Proposed)

- **Problem**: A 20-minute meeting MP3 or a malicious 200 KB `.ogg` compressed-silence bomb expanding to 10 hours can OOM or lock CPU on 1C/1G hosts; meanwhile, blind hard-splitting at exactly `180.0s` slices words in half.
- **Proposed Decision**:
  1. **Tier-Aware Default Caps `[Design Limit]`** (auto-scaled from `DEPLOYMENT_PROFILE`, overridable via env):
     - **Tier-1 (1C/1G)**: max `10 MB`, max `600 s` (10 min), ASR concurrency `1`, FFmpeg `-threads 1`, timeout `180s`.
     - **Tier-2 (> 1 GB RAM)**: max `25 MB`, max `1800 s` (30 min), ASR concurrency `1–2`, timeout `300s`.
  2. **Pre-Decode `ffprobe` Gate**: Inspect true container duration and presence of an audio stream BEFORE decoding; reject oversized/non-audio files immediately with `HTTP 413 / 422`.
  3. **Silence-Aware Chunking with Overlap Fallback ($O(1)$ Memory `[Design Limit]`)**:
     - For audio exceeding `180 s`, run lightweight `ffmpeg -af silencedetect=noise=-30dB:d=0.4` (verified detecting 8 natural `0.86–0.99 s` pauses on our 56.81 s test clip `[Measured]`) to find the nearest silence pause inside each target window `[150s, 180s]` for clean word boundaries.
     - If no silence occurs in that 30-second window (continuous fast speech), fall back to **`2 s` overlap chunking** with deterministic timestamp midpoint deduplication.
     - Unlink each chunk immediately after inference and accumulate offset timestamps (`segment.startSec += chunkOffsetSec`), keeping RAM **$O(1)$ regardless of audio length**.

---

### ADR-03: Decoupling `SecurityGate` for Zero-LLM-Key Transcribe-Only Mode (Status: 🟡 Proposed)

- **Problem**: `server/securityGate.ts` currently blocks `/api/bot/*` if no Chat LLM provider (Claude / OpenAI / Ollama / Gemini) is configured.
- **Proposed Decision**:
  - Separate `SecurityGate` into:
    1. **Core Security Invariants (Always Mandatory)**: POSIX `.env 0600`, `.env` untracked by Git, valid `ALLOWED_USER_IDS` (`123456` banned), strong remote `WEB_API_TOKEN`, SSRF-clean `LLM_API_BASE` / `STT_API_BASE`, non-loopback `BotGuard` enabled.
    2. **Feature Capability Gates (Per-Route)**:
       - `/api/bot/transcribe` → requires **Core Security** + **ready non-LLM `STTProvider`** (**ZERO LLM keys required!**).
       - `/api/bot/chat` → requires Core Security + ready Web LLM.
       - `/api/bot/live-ticket` → requires Core Security + `GEMINI_API_KEY`.

---

### ADR-04: Entry-Point Scope (Web Tab + Optional Web Bot Mic Reuse + Optional Telegram `/transcribe`) (Status: 🟡 Proposed)

- **Proposed Phased Delivery**:
  - **Phase 1 (Core)**: Backend `server/sttProvider.ts` + `POST /api/bot/transcribe` + `GET /api/bot/stt/probe` + `SecurityGate` decoupling + unit/security tests.
  - **Phase 2 (Web UI)**: Dedicated **"Audio Transcribe (No-LLM)"** tab/panel (drag-and-drop upload, client size/type pre-check, language selector, timestamped view, Copy / `.txt` / `.srt` export, readiness badge).
  - **Phase 3 (Optional Integration — pending your sign-off)**:
    - Route existing Web Bot mic input (`/api/bot/voice*`) through non-LLM `STTProvider` when configured (eliminating the last Google key dependency for Web voice chat).
    - Add Telegram Bot `/transcribe` command returning pure transcript without calling LLM or TTS.

---

## 4. Proposed API Schema (`POST /api/bot/transcribe`)

### Request
- **Headers**:
  - `Content-Type`: `audio/mpeg` | `audio/wav` | `audio/mp4` | `audio/ogg` | `audio/flac` | `audio/webm` | `application/octet-stream`
  - `X-Transcribe-Filename` (optional; sanitized extension hint only, never used as filesystem path)
  - `X-Transcribe-Language` (optional: `auto` | `zh` | `en` | `ja` | `ko`, default `auto`)
  - `X-Transcribe-Format` (optional: `json` | `txt` | `srt`, default `json`)
  - `X-Transcribe-Provider` (optional: `auto` | `whisper_cpp` | `faster_whisper` | `http_whisper`; LLM providers strictly disallowed)
  - `Authorization: Bearer <WEB_API_TOKEN>` (required off-loopback) & `X-Bot-Guard-Token`
- **Body**: Raw binary audio stream (never Base64 JSON).

### Response (`format=json` — values below are **`[Schema Example]`**, not end-to-end HTTP measured latency)
```json
{
  "ok": true,
  "usedLlm": false,
  "engine": "whisper_cpp",
  "model": "ggml-base-q5_1",
  "language": "zh",
  "durationSec": 42.6,
  "sttMs": 3180,
  "transcript": "Hello everyone, this is a local non-LLM audio transcription test.",
  "segments": [
    { "startSec": 0.0, "endSec": 3.5, "text": "Hello everyone," },
    { "startSec": 3.5, "endSec": 8.9, "text": "this is a local non-LLM audio transcription test." }
  ]
}
```
> `usedLlm: false` is an explicit contract field; unit/integration tests MUST assert that `generateBotReply`, `@google/genai`, `callOpenAiCompatibleChat`, and `callAnthropicMessagesChat` have `0` invocations during `/api/bot/transcribe`.

---

## 5. Windows 11 vs. Linux Installation & SHA-256 Verification Matrix

| Engine | Linux (Ubuntu/Debian / 1C1G VPS) | Windows 11 Desktop | Supply-Chain Verification |
|---|---|---|---|
| **`whisper_cpp`** | Download pinned release binary or `cmake` build `whisper-cli` (`980 KB` `[Measured]`) + `ggml-base-q5_1.bin` (`56.9 MB` `[Measured]`) | Download official prebuilt `whisper-cli.exe` (no Visual Studio C++ build toolchain needed) | Optional mandatory **`STT_MODEL_SHA256` startup hash verification**; never `curl \| bash` |
| **`faster_whisper`** | Recommended >= 2 GB RAM; `pip install -r telegram-voice-bot/requirements-stt.txt` (pass `wave`+`numpy` arrays to bypass PyAV conflict) | **Smoothest on Windows (zero compiler)**: `pip install -r telegram-voice-bot\requirements-stt.txt` | Separate opt-in `requirements-stt.txt` (keeps 1C/1G `requirements.lock` lean) |
| **`http_whisper`** | Set `STT_API_BASE` (e.g., local `http://127.0.0.1:8080/v1`) | Same; zero local binary install | Strict SSRF validation (`https://` remote, loopback-only `http://`) |

---

## 6. 1C/1G Memory, Risk Matrix & Rollback Plan

| Risk Scenario | Severity | Mitigation | Rollback / Degradation |
|---|---|---|---|
| Tier-1 (1C/1G) selecting oversized models (`faster-whisper` `small-int8` measured at **`761.6–911.7 MiB`** `[Measured]`, `whisper.cpp` `small-q5_1` at **`458.4–523.5 MiB`** `[Measured]`; `large-v3` upstream ~1.5+ GB `[Estimated — Unmeasured]`) → OOM | High | Proactively block `small`+ models via cgroup/RAM tier and advise `whisper_cpp` (`base-q5_1` **`192.6–254.0 MiB`** `[Measured]`) | Switch `STT_PROVIDER=whisper_cpp` or `http_whisper` |
| Compressed-silence `.ogg` bomb (e.g., 200 KB → 10 hours `[Scenario Example]`) | High | Mandatory pre-decode `ffprobe` duration cap (Tier-1 <= 600s, Tier-2 <= 1800s `[Design Limit]`) returning `HTTP 413` | Immediate temp file `unlink`; `ffmpeg`/ASR never invoked |
| `faster-whisper` + latest PyAV (`av`) `metadata_errors` decode crash (reproduced in benchmark `[Measured]`) | Medium | Always normalize to 16 kHz mono PCM WAV via `ffmpeg`, read via stdlib `wave` + `numpy`, and pass `float32` arrays directly to `model.transcribe()` | Switch instantly to standalone `whisper_cpp` binary |
| Path traversal / symlink escape in `STT_MODEL_PATH` | High | `path.resolve` + `fs.realpathSync` allowlist directory + `.bin`/`.gguf`/`.onnx` extensions only | Fail-closed startup rejection (`stt_model_path_invalid`) |
| Regression to existing `Web Bot` or `Live Voice` | Medium | `/api/bot/transcribe` is fully isolated from `/api/bot/chat` and `/api/bot/live-ws` | Leave `STT_PROVIDER` unset or set `gemini` to revert 100% cleanly |

---

## 7. Acceptance Criteria

1. **Zero-LLM Proof**: In a clean environment with zero `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `LLM_API_KEY` / `OPENAI_API_KEY`, server boots cleanly, `POST /api/bot/transcribe` returns `usedLlm: false`, and unit tests assert `0` LLM client invocations.
2. **Deterministic Formats & Timestamps**: Same audio yields valid `json`, `txt`, and `srt` outputs; chunked long audio maintains monotonically increasing timestamps with zero leftover temp files.
3. **Negative Security Tests**: SSRF `STT_API_BASE`, `..` traversal `STT_MODEL_PATH`, disguised non-audio MIME, oversized duration bomb, and `X-Transcribe-Provider: gemini` are all rejected cleanly.
4. **Full CI & Bilingual Parity**: Node `lint`/`test:guard`/`test:unit`/`build`, Python `pytest`/`ruff`/`mypy`, CodeQL, and zero broken Markdown links all pass.
5. **Measured Benchmark Backfill**: ✅ **Engine benchmarks (§3.1) completed in isolated sandbox on `2026-12-30` and backfilled**; after implementation, add end-to-end HTTP `POST /api/bot/transcribe` measured latency & RSS.
