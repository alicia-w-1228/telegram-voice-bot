# Capability: non-llm-audio-transcription（零 LLM 音檔逐字稿轉錄）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`

## Purpose

提供獨立、零 LLM 的音檔逐字稿 API（`POST /api/bot/transcribe`）與 Web 介面分頁，僅透過專用聲學 ASR 模型將上傳音檔轉為原文逐字稿（支援 `json`、純文字 `.txt` 與含時間軸的 `.srt` 字幕檔）。

## ADDED Requirements

### Requirement: 嚴格零 LLM 轉錄管線
`POST /api/bot/transcribe` 應僅透過已設定之非 LLM `STTProvider` 轉錄支援的音檔格式（`.mp3`、`.wav`、`.m4a`、`.ogg`、`.opus`、`.flac`、`.webm`），且**絕不得呼叫任何生成式對話 LLM（`@google/genai`、OpenAI `/chat/completions` 或 Ollama 對話）或 TTS 引擎**。

#### Scenario: 上傳 MP3 在零 LLM 金鑰下產出原文 JSON 逐字稿
- **GIVEN** 已設定有效非 LLM `STTProvider`（如 `whisper_cpp`），且未設定任何 LLM 金鑰（`GEMINI_API_KEY`、`LLM_API_KEY`、`OPENAI_API_KEY` 皆空）
- **WHEN** 已授權用戶端以二進位串流上傳 30 秒 MP3 至 `POST /api/bot/transcribe` 並帶 `X-Transcribe-Format: json`
- **THEN** 伺服器應回傳 `HTTP 200` 與 `{ ok: true, usedLlm: false, engine, model, durationSec, sttMs, transcript, segments }`
- **AND** 任何 LLM 或 TTS client 的呼叫次數皆必須為 `0`
- **AND** 轉檔與轉錄過程產生的暫存檔在回應前皆須刪除完畢

#### Scenario: 拒絕透過 /api/bot/transcribe 指定生成式 LLM
- **GIVEN** 用戶端呼叫 `POST /api/bot/transcribe` 並傳入 `X-Transcribe-Provider: gemini` 或 `openai-chat`
- **WHEN** 請求驗證器檢查指定的供應商
- **THEN** 伺服器應以 `HTTP 400` 拒絕，並明示 `/api/bot/transcribe` 僅允許專用非 LLM ASR 供應商

### Requirement: 多種確定性輸出格式（JSON、TXT、SRT）
轉錄端點應支援 `json`（預設）、`txt`（`text/plain; charset=utf-8`）與 `srt`（`application/x-subrip; charset=utf-8`），並直接以 ASR 分段時間戳確定性格式化，不經 LLM 改寫。

#### Scenario: 要求 SRT 輸出時產生合法 SubRip 時間軸字幕
- **GIVEN** ASR 產出分段 `[{ startSec: 0.0, endSec: 2.5, text: "大家好" }, { startSec: 2.5, endSec: 5.125, text: "第二句測試" }]`
- **WHEN** 用戶端帶入 `X-Transcribe-Format: srt`
- **THEN** 伺服器應回傳 `HTTP 200` 與 `Content-Type: application/x-subrip; charset=utf-8`
- **AND** 回應內容應包含合法的 1-indexed SRT 區塊（`00:00:00,000 --> 00:00:02,500` 與 `00:00:02,500 --> 00:00:05,125`）

### Requirement: 長音檔 O(1) 記憶體切片與時間軸偏移累加
超過單片門檻（預設 `180 秒`）的音檔應由受限 `ffmpeg -threads 1` 切分為循序磁碟 WAV 切片，逐片推論並累加時間偏移量，每完成一片即刻刪除該切片暫存檔。

#### Scenario: 8 分鐘音檔自動切片且時間戳單調遞增無殘留檔
- **GIVEN** 於 Tier-1 主機（`maxDurationSec = 600`、`chunkSec = 180`）上傳 8 分鐘（480 秒）MP3
- **WHEN** 轉錄管線執行切片與推論
- **THEN** FFmpeg 應依序產生 3 片（`0–180s`、`180–360s`、`360–480s`）
- **AND** 回傳的分段時間戳在跨片處應保持單調遞增（第 2 片起點 >= `180.0`，第 3 片起點 >= `360.0`）
- **AND** 完成或發生錯誤後磁碟不得殘留任何切片暫存檔
