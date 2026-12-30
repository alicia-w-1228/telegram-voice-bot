# Capability: pluggable-tts-provider

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **關聯 Issue**：`#25` — `[feature]未來可預留 OpenAI TTS 或本機 Piper 的切換介面`

## 目的（Purpose）

透過修復 Piper 音訊封裝不相容問題、開放安全的執行期供應商設定與可用性探測，以及新增可選的備援降級機制，使可插拔 TTS 抽象層（`edge`、`openai`、`piper`）在 Python Telegram Bot 與 Web 語音控制台兩端達到端對端生產就緒（production-ready）水準。

## 新增需求（ADDED Requirements）

### 需求（Requirement）：所有 TTS 供應商之標準化音訊輸出格式
每一項 `TTSProvider` 實作（`EdgeTTSProvider`、`OpenAITTSProvider`、`PiperTTSProvider`）應宣告其輸出封裝格式（`mp3`、`wav` 或 `pcm_s16le`），且音訊管線應在串接或傳送前，將非 MP3 輸出（特別是本機 Piper 合成結果）正規化為有效且可播放的音訊封裝格式。

#### 情境（Scenario）：本機 Piper 合成產出有效且可播放的 MP3/OGG 音訊
- **GIVEN** `TTS_PROVIDER=piper` 且已設定合法的 `PIPER_BIN` 與 `PIPER_MODEL_PATH`
- **WHEN** 執行 `PiperTTSProvider.synthesize("你好，這是測試語音")`
- **THEN** Piper 應輸出有效音訊（具備 RIFF 標頭的 WAV，或經由 `ffmpeg -threads 1` 轉碼之明確取樣率 PCM）
- **AND** 下游 `worker.py` 與 `bridge_lib/voice.py` 管線應成功串接並輸出有效可播放的 `reply.mp3`（非零位元組且具合法 MP3 標頭），且不得發生 `ffmpeg` demuxer 失敗

#### 情境（Scenario）：Piper 模型路徑拒絕路徑遍歷與不存在檔案
- **GIVEN** `PIPER_MODEL_PATH` 指向不存在的檔案、目錄，或包含超出允許模型目錄之 `..` 路徑遍歷
- **WHEN** 實例化或探測 `PiperTTSProvider`
- **THEN** 供應商應在啟動任何子行程前拒絕該路徑，並回傳清楚且不含機密資訊的驗證錯誤

### 需求（Requirement）：安全的執行期 TTS 供應商設定與可用性探測
系統應允許在執行期間動態切換非機密 TTS 供應商設定（`TTS_PROVIDER`、`TTS_VOICE`、`TTS_MODEL`、`TTS_API_BASE`、`PIPER_MODEL_PATH`、`TTS_FALLBACK_PROVIDER`），不得繼續讀取過期的啟動期常數；同時應提供受保護的可用性探測端點 `GET /api/bot/tts/probe`，回報各後端可用狀態且不得暴露任何機密資訊。

#### 情境（Scenario）：探測端點回報各供應商就緒狀態且零金鑰外洩
- **GIVEN** 已驗證的管理員呼叫 `GET /api/bot/tts/probe`
- **WHEN** `TTS_API_KEY` 為空且主機未安裝 `piper` 執行檔
- **THEN** 回應應回傳 `200 OK` 及結構化就緒旗標：
  - `edge`：`{ available: true }`
  - `openai`：`{ available: false, reason: "missing_tts_api_key" }`
  - `piper`：`{ available: false, reason: "piper_binary_not_found" }`
- **AND** 回應主體不得包含 `TTS_API_KEY` 或任何環境變數機密值

#### 情境（Scenario）：切換至尚未設定金鑰的 OpenAI TTS 時遭到拒絕並提供修復提示
- **GIVEN** `.env` 中尚未設定 `TTS_API_KEY`
- **WHEN** 管理員嘗試透過 `POST /api/bot/config` 儲存 `TTS_PROVIDER=openai`
- **THEN** 伺服器應回傳 `HTTP 400` 拒絕該變更，並提供具可操作性的修復說明，提示須先於 `.env` 設定 `TTS_API_KEY`

#### 情境（Scenario）：對 OpenAI TTS API 基底網址執行防 SSRF 驗證
- **GIVEN** 管理員於執行期設定中提供 `TTS_API_BASE`
- **WHEN** 該 URL 使用非 HTTP(S) 協定（例如 `file://`、`gopher://`）或指向 link-local 雲端中繼資料 IP（`169.254.169.254`、`[fe80::]`）
- **THEN** 設定驗證器應回傳 `HTTP 400` 拒絕該更新

### 需求（Requirement）：可選供應商備援降級鏈與各供應商指標
系統應支援 `TTS_FALLBACK_PROVIDER`（`edge` 或 `none`，預設 `edge`）。當非預設的主 TTS 供應商（`openai` 或 `piper`）失敗或逾時，管線應於降級為純文字回覆前，在剩餘逾時預算內選擇性嘗試已設定的備援供應商，並發送依供應商區分的 Prometheus 計數器指標。

#### 情境（Scenario）：OpenAI TTS 逾時時自動降級至 Edge-TTS
- **GIVEN** `TTS_PROVIDER=openai` 且 `TTS_FALLBACK_PROVIDER=edge`
- **WHEN** `OpenAITTSProvider.synthesize` 拋出逾時或 HTTP 5xx 錯誤
- **THEN** 管線應呼叫 `EdgeTTSProvider.synthesize` 作為備援
- **AND** 使用者仍應收到語音回覆，並記錄從 `openai` 降級至 `edge` 的診斷日誌
- **AND** Prometheus 指標 `tts_fallback_total{from="openai",to="edge"}` 應遞增 1

#### 情境（Scenario）：停用備援時乾淨降級為純文字回覆
- **GIVEN** `TTS_PROVIDER=piper` 且 `TTS_FALLBACK_PROVIDER=none`
- **WHEN** `PiperTTSProvider.synthesize` 失敗
- **THEN** Bot 不得呼叫 `EdgeTTSProvider`
- **AND** 使用者仍應收到完整文字回覆，且不得導致 Worker 崩潰
