# Tasks: Non-LLM Audio File Transcription System (Pending Operator Approval)

> 🌐 **Language**: **English** | [繁體中文](./tasks.md)

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed` (**All tasks remain unchecked until you review and approve ADR-01 through ADR-04**)

---

## Phase 1: Backend Pluggable Non-LLM STT Engine, Security Guards & API (Core)
- [ ] **1.1** Create `server/sttProvider.ts`: unified `STTProvider` contract, `STT_MODEL_PATH` path-traversal & allowlisted extension checks (`.bin`/`.gguf`/`.onnx`), `STT_API_BASE` SSRF guard, hardware-tier OOM check, and 3 non-LLM backends (`whisper_cpp`, `faster_whisper` bridge, `http_whisper`).
- [ ] **1.2** Create `server/audioTranscribe.ts`: zero-copy disk intake (`0600` temp dir), magic-byte sniff, `ffprobe` anti-bomb duration gate, bounded `ffmpeg -threads 1 -vn -sn -dn` 16 kHz mono WAV conversion + `180s` chunking with cumulative timestamp offsets, and deterministic `json`/`txt`/`srt` formatters.
- [ ] **1.3** Update `server/securityGate.ts` and `scripts/doctor.mjs`: decouple core security invariants from per-feature credentials so zero-LLM-key transcribe-only hosts start cleanly and allow `/api/bot/transcribe`.
- [ ] **1.4** Mount `POST /api/bot/transcribe` (bounded `sttSemaphore`, rejects LLM provider names, emits `usedLlm: false`) and zero-secret readiness probe `GET /api/bot/stt/probe` in `server.ts`.
- [ ] **1.5** Add unit & security tests in `tests/unit/stt-provider.test.ts` and expand `tests/unit/security-gate.test.ts` (zero-LLM-call assertions, `whisper_cpp` mock, SSRF block, path traversal block, audio-bomb rejection, chunk timestamp stitching, and SRT formatting).

## Phase 2: Web UI "Audio Transcribe (No-LLM)" Tab
- [ ] **2.1** Create `src/components/AudioTranscribePanel.tsx` and wire into `App.tsx`: drag-and-drop file upload (client type/size pre-check), language selector (`auto`/`zh`/`en`/`ja`/`ko`), non-LLM engine readiness badges (`/api/bot/stt/probe`), timestamped transcript viewer, one-click copy, and `.txt`/`.srt` download.
- [ ] **2.2** Add optional `telegram-voice-bot/requirements-stt.txt` (keeping `faster-whisper` opt-in so Tier-1 1C/1G installs stay lean) and `bridge_lib/stt.py`.

## Phase 3: Optional Integration (Pending Your Sign-Off on ADR-04)
- [ ] **3.1** (Optional) Update `server.ts:transcribeVoiceAudio()` so Web Bot mic uploads (`/api/bot/voice*`) can use the configured non-LLM `STTProvider`, removing the last `GEMINI_API_KEY` dependency from Web voice chat.
- [ ] **3.2** (Optional) Update `telegram-voice-bot/bot/handlers.py` and `bot/whisper.py` to support a transcribe-only `/transcribe` command (zero LLM / zero TTS).

## Phase 4: Bilingual Docs, CI & Preview Bundle
- [ ] **4.1** Update `.env.example`, `README.md`, `README.zh-TW.md`, `docs/release/INSTALL-{LINUX,WINDOWS}.{md,en.md}`, and `docs/USER_GUIDE_VISUAL.{md,en.md}` (including non-LLM model download & SHA-256 verification steps).
- [ ] **4.2** Pass full Node (`lint`, `test:guard`, `test:unit`, `build`), Python (`pytest`, `ruff`, `mypy`), CodeQL, and zero-broken-link checks, merge PR, and publish the next incremented preview verification branch.
