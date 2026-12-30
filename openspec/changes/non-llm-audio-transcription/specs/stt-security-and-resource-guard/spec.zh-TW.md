# Capability: stt-security-and-resource-guard（零 LLM 安全閘門與音檔資源護欄）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

確保零 LLM 音檔轉逐字稿完全承襲本專案的縱深防禦安全基線——解耦 `SecurityGate` 讓純轉錄主機在零 LLM 金鑰下仍可安全啟動，同時嚴防 SSRF、路徑遍歷、音訊解壓炸彈與併發 OOM。

## ADDED Requirements

### Requirement: 零 LLM 純轉錄模式之 SecurityGate 解耦
`server/securityGate.ts` 應區分永遠強制之**核心安全不變量**（`.env 0600`、未被 Git 追蹤、合法 `ALLOWED_USER_IDS`、遠端高強度 `WEB_API_TOKEN`、防 SSRF URL、非本機 `BotGuard`）與**功能級憑證就緒度**，使設定好非 LLM `STTProvider` 的主機在不設任何 LLM 金鑰下仍能放行 `/api/bot/transcribe`。

#### Scenario: 無 LLM 金鑰的純逐字稿主機放行 /api/bot/transcribe 並鎖定 /api/bot/chat
- **GIVEN** 環境設定 `STT_PROVIDER=http_whisper`、`STT_API_BASE=http://127.0.0.1:8080/v1`、`ALLOWED_USER_IDS=10001`、`.env` 權限 `0600`，且未設任何 LLM 金鑰
- **WHEN** 執行 `evaluateSecurityGate()` 且用戶端呼叫 `POST /api/bot/transcribe`
- **THEN** 核心啟動檢查應通過且 `/api/bot/transcribe` 應允許執行
- **AND** `/api/bot/chat` 與 `/api/bot/live-ticket` 仍應因缺 LLM／Gemini 金鑰而回傳 `HTTP 403`

### Requirement: 音檔魔術位元組、防音訊炸彈與有界併發護欄
`POST /api/bot/transcribe` 應先檢驗音檔魔術位元組、於解碼前以 `ffprobe` 確認真實時長、剝除影音非音軌資料（`-vn -sn -dn`），並以有界併發信號量（`sttSemaphore`）防範 DoS 與 OOM。

#### Scenario: 壓縮靜音炸彈在解碼前即被攔截並刪除暫存檔
- **GIVEN** 一份僅 200 KB 但 `ffprobe` 顯示真實時長達 `36000 秒`（10 小時）的 `.ogg` 檔（超過 Tier-1 上限 `600 秒`）
- **WHEN** 上傳至 `POST /api/bot/transcribe`
- **THEN** 伺服器應在啟動 `ffmpeg` 轉檔或 ASR 推論前即回傳 `HTTP 413`（或 `HTTP 422`）
- **AND** 立即刪除磁碟暫存檔

#### Scenario: 偽裝為 audio/mpeg 的非音檔內容被安全拒絕
- **GIVEN** 用戶端將 HTML／腳本內容偽裝成 `Content-Type: audio/mpeg` 上傳
- **WHEN** 魔術位元組與 `ffprobe` 音軌檢查執行
- **THEN** 伺服器應回傳 `HTTP 415` 或 `HTTP 422`，且不呼叫任何 ASR 引擎

### Requirement: 模型路徑防遍歷與端點防 SSRF
`STT_MODEL_PATH` 應拒絕 `..` 路徑遍歷、逃逸允許目錄之符號連結與非白名單副檔名（僅限 `.bin`、`.gguf`、`.onnx`）；`STT_API_BASE` 應套用與 `LLM_API_BASE` 相同的嚴格 SSRF 防護。

#### Scenario: STT_MODEL_PATH 路徑遍歷或 STT_API_BASE 指向 SSRF 目標於啟動期直接失敗
- **GIVEN** 設定 `STT_MODEL_PATH=../../etc/passwd` 或 `STT_API_BASE=http://169.254.169.254/latest/meta-data`
- **WHEN** 啟動期執行 `evaluateSecurityGate()`
- **THEN** `startupPassed` 應為 `false` 並回報違規代碼 `stt_model_path_invalid` 或 `stt_api_base_invalid`
- **AND** 不得觸發任何子行程或外部 HTTP 網路請求
