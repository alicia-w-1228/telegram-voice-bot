# Capability: pluggable-web-llm（可抽換 Web LLM 與防 SSRF 閘門）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **相關 PR**：`#160`（`c42a463`）— 解除 Web Bot 對 Google Gemini 的鎖定並加入防 SSRF 保護

## Purpose

讓 Web Bot 文字對話與免費／地端語音回覆（Edge-TTS／Piper）可自由運行於任何 OpenAI 相容 API（OpenAI、Groq、OpenRouter、DeepSeek）或免金鑰地端 Ollama / vLLM，不再強迫使用者申請 Google AI Studio 金鑰，並將 `GEMINI_API_KEY` 清楚限定於 Gemini Live Voice 與 Web Gemini STT。

## ADDED Requirements

### Requirement: 免綁定 Google 之可抽換 Web LLM 選擇
後端（`server/llmProvider.ts`、`server.ts`、`server/securityGate.ts`、`scripts/doctor.mjs` 與啟動腳本）應支援 `LLM_PROVIDER=auto|openai|gemini`、`LLM_API_BASE`、`LLM_API_KEY` 與 `LLM_MODEL`，使維運者不需設定 `GEMINI_API_KEY` 即可執行 Web Bot 對話。

#### Scenario: 免金鑰地端 Ollama 不設 GEMINI_API_KEY 仍可通過 Security Gate 與 doctor
- **GIVEN** 環境設定 `LLM_PROVIDER=openai`、`LLM_API_BASE=http://127.0.0.1:11434/v1`、`LLM_MODEL=llama3.2`、`ALLOWED_USER_IDS=10001`，且未設定 `GEMINI_API_KEY`
- **WHEN** 執行 `evaluateSecurityGate()`、`inspectWebLlmConfig()` 與 `node scripts/doctor.mjs`
- **THEN** `evaluateSecurityGate()` 應回傳 `startupPassed: true`、`passed: true` 且違規數為 0
- **AND** `inspectWebLlmConfig()` 應回傳 `provider: "openai"`、`state: "ready"`、`isLoopbackBase: true` 與 `liveVoiceAvailable: false`
- **AND** `node scripts/doctor.mjs` 應以退出碼 `0` 完成，並僅輸出非阻斷提醒說明唯有即時通話 Live 需要 `GEMINI_API_KEY`

#### Scenario: 混合模式同時啟用 OpenAI 相容文字對話與 Gemini Live Voice
- **GIVEN** 設定 `LLM_PROVIDER=auto`、`LLM_API_BASE=https://api.openai.com/v1`、有效 `LLM_API_KEY` 與有效 `GEMINI_API_KEY`
- **WHEN** `inspectWebLlmConfig()` 解析啟用中的供應商
- **THEN** 應回傳 `provider: "openai"`、`state: "ready"` 與 `liveVoiceAvailable: true`
- **AND** `/api/bot/chat` 應分派至 `callOpenAiCompatibleChat()`，且 `/api/bot/live-ticket` 保持可用

#### Scenario: 遠端 OpenAI 相容端點缺少金鑰時明確拒絕
- **GIVEN** 設定 `LLM_PROVIDER=openai`、`LLM_API_BASE=https://api.openai.com/v1` 但 `LLM_API_KEY` 為空
- **WHEN** 執行 `inspectWebLlmConfig()`
- **THEN** 應回傳 `state: "missing"` 且回應中不得包含任何金鑰明文

### Requirement: LLM_API_BASE 嚴格防 SSRF 驗證
啟動期驗證（`server/securityGate.ts`）與執行期呼叫（`callOpenAiCompatibleChat`）皆應對 `LLM_API_BASE` 執行嚴格 SSRF 防護：遠端主機必須使用 `https://`，`http://` 僅允許本機 loopback（`127.0.0.1`、`localhost`、`::1`），且必須封鎖雲端 metadata、連結本機網段、URL 內嵌帳密與非 HTTP 協定。

#### Scenario: 雲端 metadata 位址在啟動期失敗並阻斷外連請求
- **GIVEN** 設定 `LLM_PROVIDER=openai` 與 `LLM_API_BASE=http://169.254.169.254/latest/meta-data`
- **WHEN** 呼叫 `evaluateSecurityGate()` 與 `callOpenAiCompatibleChat()`
- **THEN** `evaluateSecurityGate()` 應回傳 `startupPassed: false` 與違規代碼 `llm_api_base_invalid`
- **AND** `callOpenAiCompatibleChat()` 應在呼叫 `fetch` 前直接拒絕

#### Scenario: 遠端明文 HTTP、URL 帳密與 file 協定一律拒絕
- **GIVEN** `LLM_API_BASE` 設為 `http://remote.example.com/v1`、`https://user:pass@api.openai.com/v1` 或 `file:///etc/passwd`
- **WHEN** `validateLlmApiBaseUrl()` 驗證該 URL
- **THEN** 應回傳 `ok: false` 與明確但不含機密的錯誤原因

### Requirement: Gemini 專有功能缺金鑰時提供明確引導
在未設定 `GEMINI_API_KEY` 的情況下，僅屬 Gemini 專有之端點（`/api/bot/voice*` 的 `transcribeVoiceAudio` 與 `/api/bot/live-ticket`）應優雅失敗，並清楚說明僅該功能需 Google 金鑰、文字對話＋Edge-TTS 照常可用。

#### Scenario: 未設 GEMINI_API_KEY 時呼叫 Web 錄音轉文字回傳可操作說明
- **GIVEN** Web Bot 使用地端 Ollama 且未設定 `GEMINI_API_KEY`
- **WHEN** 請求觸發 `transcribeVoiceAudio()`
- **THEN** 應拋出明確錯誤訊息，說明伺服器端 Web STT 需 `GEMINI_API_KEY`，但文字對話＋免費 Edge-TTS 不需 Google 金鑰即可使用
