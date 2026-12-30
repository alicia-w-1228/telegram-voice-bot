# Tasks: 不使用 LLM 模型之音檔逐字稿轉錄系統（待確認後啟動）

> 🌐 **語言**：[English](./tasks.en.md) | **繁體中文**

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`（**所有任務維持未勾選狀態，待您審閱確認 ADR-01～04 後再進入實作**）

---

## Phase 1: 後端可抽換非 LLM STT 引擎、安全護欄與 API（核心必做）
- [ ] **1.1** 建立 `server/sttProvider.ts`：實作統一 `STTProvider` 介面、`STT_MODEL_PATH` 防路徑遍歷與白名單副檔名檢查（`.bin`/`.gguf`/`.onnx`）、`STT_API_BASE` 防 SSRF 驗證、硬體分級防 OOM 檢查，以及 3 個非 LLM 後端（`whisper_cpp`、`faster_whisper` 橋接、`http_whisper`）。
- [ ] **1.2** 建立音檔正規化與切片模組（`server/audioTranscribe.ts`）：實作零拷貝落盤（`0600` 臨時目錄）、魔術位元組檢查、`ffprobe` 防解壓炸彈時長閘門、`ffmpeg -threads 1 -vn -sn -dn` 16 kHz mono WAV 轉換與長音檔 `180s` 切片累加時間軸，以及確定性 `json`/`txt`/`srt` 格式器。
- [ ] **1.3** 更新 `server/securityGate.ts` 與 `scripts/doctor.mjs`：解耦核心安全不變量與功能憑證就緒度，讓零 LLM 金鑰的純逐字稿主機可安全通過啟動驗證並啟用 `/api/bot/transcribe`。
- [ ] **1.4** 於 `server.ts` 新增 `POST /api/bot/transcribe`（有界 `sttSemaphore`、嚴禁指定 LLM 引擎、回傳 `usedLlm: false`）與零機密探測端點 `GET /api/bot/stt/probe`。
- [ ] **1.5** 撰寫完整單元與安全測試 `tests/unit/stt-provider.test.ts` 與擴充 `tests/unit/security-gate.test.ts`（覆蓋零 LLM 呼叫斷言、`whisper_cpp` mock、SSRF 阻擋、路徑遍歷阻擋、音訊炸彈攔截、長音檔時間戳偏移與 SRT 格式化）。

## Phase 2: Web 前端「音檔轉逐字稿（無 LLM）」介面
- [ ] **2.1** 新增 `src/components/AudioTranscribePanel.tsx` 並接入 `App.tsx`：提供拖曳上傳音檔（前端格式／大小預檢）、語言選擇（`auto`/`zh`/`en`/`ja`/`ko`）、非 LLM 引擎就緒燈號（串接 `/api/bot/stt/probe`）、時間軸分段檢視、一鍵複製、與下載 `.txt` / `.srt` 按鈕。
- [ ] **2.2** 補齊選用 Python 套件清單 `telegram-voice-bot/requirements-stt.txt`（將 `faster-whisper` 維持選用安裝，不增加 1C/1G 預設封裝負擔）與對應 `bridge_lib/stt.py`。

## Phase 3: 選用整合（視您對 ADR-04 拍板決定是否納入本次）
- [ ] **3.1**（選用）更新 `server.ts:transcribeVoiceAudio()`：當非 LLM `STT_PROVIDER` 就緒時，讓 `Web Bot` 麥克風錄音（`/api/bot/voice*`）也能直接改走非 LLM STT，徹底解除 Web 語音對 `GEMINI_API_KEY` 的依賴。
- [ ] **3.2**（選用）更新 `telegram-voice-bot/bot/handlers.py` 與 `bot/whisper.py`：支援 `/transcribe` 純逐字稿模式（不呼叫 LLM 與 TTS）。

## Phase 4: 雙語文件同步、CI 與預發行驗證包
- [ ] **4.1** 同步更新 `.env.example`、`README.md`、`README.zh-TW.md`、`docs/release/INSTALL-{LINUX,WINDOWS}.{md,en.md}` 與 `docs/USER_GUIDE_VISUAL.{md,en.md}`（含非 LLM 引擎模型下載指引與 SHA-256 驗證說明）。
- [ ] **4.2** 通過完整 Node（`lint`、`test:guard`、`test:unit`、`build`）與 Python（`pytest`、`ruff`、`mypy`）CI、CodeQL 與 0 斷鏈檢查後合併 PR 並打包最新預發行測試分支。
