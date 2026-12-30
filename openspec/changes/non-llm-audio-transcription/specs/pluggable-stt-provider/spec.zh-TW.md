# Capability: pluggable-stt-provider（可抽換非 LLM 語音辨識引擎）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

定義統一且可抽換的非 LLM `STTProvider` 介面，支援 `whisper_cpp`、`faster_whisper` 與 `http_whisper`，並提供零機密就緒探測端點（`GET /api/bot/stt/probe`）與依硬體分級的防 OOM 檢核。

## ADDED Requirements

### Requirement: 可抽換非 LLM STT 後端（`whisper_cpp`、`faster_whisper`、`http_whisper`）
伺服器（`server/sttProvider.ts`）應實作統一 `STTProvider` 介面，支援 `STT_PROVIDER=auto|whisper_cpp|faster_whisper|http_whisper`，於 `auto` 模式自動選擇就緒引擎，且所有子行程一律採非 Shell 參數陣列執行。

#### Scenario: `whisper_cpp` 以 `-t 1` 呼叫本機 `whisper-cli` 並解析時間軸
- **GIVEN** 設定 `STT_PROVIDER=whisper_cpp`、合法 `WHISPER_CPP_BIN` 與合法標準化 `STT_MODEL_PATH`（`.bin` / `.gguf`）
- **WHEN** 於 Tier-1 主機執行 `transcribeWavFile()`
- **THEN** 供應商應以 `execFile` 參數陣列（嚴禁 `shell: true`）加上 `-t 1` 與語言參數執行 `WHISPER_CPP_BIN`
- **AND** 回傳正規化結果 `{ transcript, segments, language, engine: "whisper_cpp" }`

#### Scenario: `http_whisper` 經防 SSRF 驗證後上傳 multipart 音檔至 `/v1/audio/transcriptions`
- **GIVEN** 設定 `STT_PROVIDER=http_whisper` 與 `STT_API_BASE=http://127.0.0.1:8080/v1`（本機自架 `whisper.cpp --server`）且無 `STT_API_KEY`
- **WHEN** 執行 `transcribeWavFile()`
- **THEN** 供應商應先通過防 SSRF URL 檢查，再以 multipart form-data 上傳 WAV 至 `http://127.0.0.1:8080/v1/audio/transcriptions`，並解析 `text` 與 `segments`

#### Scenario: Tier-1（1C/1G）主機阻擋載入過大 `faster_whisper` 模型防 OOM
- **GIVEN** 主機有效記憶體 `<= 1 GB`（Tier-1）且設為 `STT_PROVIDER=faster_whisper`、`STT_MODEL=large-v3`
- **WHEN** `inspectSttConfig()` 或 `transcribeWavFile()` 檢查就緒狀態
- **THEN** 系統應主動拒絕於 Tier-1 載入 `large-v3`，並回傳建議改用 `whisper_cpp`（`tiny`/`base` Q5_1）或 `http_whisper` 的明確提示

### Requirement: 零機密 STT 就緒探測端點（`GET /api/bot/stt/probe`）
伺服器應提供受保護端點 `GET /api/bot/stt/probe`，回報各非 LLM 引擎的可用性、目前啟用引擎與缺件原因，絕不回傳金鑰或完整敏感主機路徑。

#### Scenario: 探測端點回報各引擎狀態且零金鑰外洩
- **GIVEN** 已授權用戶端於設定了 `http_whisper` 的 `STT_API_KEY`、且未安裝 `whisper-cli` 的主機上呼叫 `GET /api/bot/stt/probe`
- **WHEN** 探測執行完畢
- **THEN** 應回傳 `HTTP 200` 與 `whisper_cpp`、`faster_whisper`、`http_whisper` 之結構化就緒旗標
- **AND** 回應 JSON 不得包含 `STT_API_KEY` 或原始敏感主機路徑
