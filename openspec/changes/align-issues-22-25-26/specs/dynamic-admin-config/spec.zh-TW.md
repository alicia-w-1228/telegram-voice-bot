# Capability: dynamic-admin-config

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **關聯 Issue**：`#22` — `[Feature] Implement a Lightweight ASP.NET Core Admin Dashboard for Dynamic Configuration`

## 目的（Purpose）

在既有 Node/Express + React + Python 技術棧內原生滿足 Issue #22 的全部功能性與非功能性需求（執行期設定管理、Bot 連線狀態／佇列深度／錯誤日誌可視化、安全存取控制、單一／低佔用部署，以及 `< 1 秒` 零停機熱重載至運行中的 Python Telegram Bot Worker），並正式取代草案階段的 ASP.NET Core 執行期提案（ADR-01）。

## 新增需求（ADDED Requirements）

### 需求（Requirement）：統一執行期設定儲存庫與次秒級熱重載
系統應提供由 Web 管理控制台（`server.ts`）與運行中 Python Telegram Bot（`telegram-voice-bot/bot/`）共享的 `RuntimeConfigManager`。在 Web 控制台儲存允許的執行期設定變更後，系統應在 `< 1 秒` 內將變更同步至運行中的 Telegram Bot Worker，且不得重啟任何容器或丟棄處理中的更新事件。

#### 情境（Scenario）：透過 Redis Pub/Sub 在 1 秒內熱重載 `ALLOWED_USER_IDS`
- **GIVEN** Web 控制台與 Python Telegram Bot 均正在運行且已連線至 Redis
- **WHEN** 已驗證的管理員透過 `POST /api/bot/config` 將使用者 ID `88001122` 加入 `ALLOWED_USER_IDS`
- **THEN** `server.ts` 應將通過驗證的設定 payload（包含單調遞增的 `version` 與 `updatedAt`）寫入 Redis Key `tvb:runtime_config`，並在通道 `tvb:config_reload` 發佈重載通知
- **AND** 運行中的 Python Telegram Bot 應在 `< 1 秒` 內於記憶體中套用更新後的白名單，且無需重啟行程
- **AND** 來自使用者 `88001122` 的即時 Telegram 訊息應立即獲得授權

#### 情境（Scenario）：無 Redis 環境下透過共享原子 JSON 檔案執行熱重載
- **GIVEN** 系統運行於未啟用 Redis 的 1C/1G Tier-1 主機，且共享掛載的狀態路徑（`RUNTIME_CONFIG_PATH`）
- **WHEN** 已驗證的管理員透過 `POST /api/bot/config` 更新 `TTS_PROVIDER` 或 `WHISPER_MODEL`
- **THEN** `server.ts` 應以原子方式寫入 `runtime-config.json`（先寫暫存檔 + `fsync` + `rename`，權限模式 `0600`）
- **AND** Python Telegram Bot 的輕量 `mtime` 監聽器（500ms 間隔）應在 `< 1 秒` 內重新載入更新後的設定

#### 情境（Scenario）：損毀的執行期設定 payload 絕不破壞運行中的 Telegram Bot
- **GIVEN** Redis 中的 `tvb:runtime_config` 或磁碟上的 `runtime-config.json` 包含格式錯誤的 JSON 或無效欄位型別
- **WHEN** Python Telegram Bot 嘗試重新載入設定
- **THEN** Bot 應拒絕該損毀 payload、維持最後一份已知良好設定生效（白名單保持 Fail-Closed），並記錄結構化警告日誌

### 需求（Requirement）：動態非機密運作參數
Web 控制台管理設定面板與 `RuntimeConfigManager` 應支援以嚴格驗證規則熱編輯以下運作參數：
- `ALLOWED_USER_IDS`（非空正整數清單；拒絕易猜測值 `123456`）
- `TTS_PROVIDER`（`edge | openai | piper`）、`TTS_VOICE`、`TTS_MODEL`、`TTS_API_BASE`、`PIPER_MODEL_PATH`、`TTS_FALLBACK_PROVIDER`
- `WHISPER_MODEL`（白名單識別符樣式 `^[a-zA-Z0-9._/-]{2,80}$`）、`WHISPER_LANGUAGE`（空字串或 ISO-639-1 語言代碼）
- `CONVERSATION_MAX_TURNS`（`0..20`）、`CONVERSATION_TTL_SEC`（`60..86400`）
- `DAILY_REQUEST_LIMIT`（`0..10000`）
- `CUSTOM_SYSTEM_PROMPT_APPENDIX`（選用角色／風格補充說明，上限 500 字元，固定附加於不可變安全邊界規則之後，並須通過 Prompt Injection 規則篩查）

#### 情境（Scenario）：更新 Whisper 模型與每日配額立即生效
- **GIVEN** Telegram Bot 正在以 `WHISPER_MODEL=whisper-large-v3-turbo` 與 `DAILY_REQUEST_LIMIT=50` 運行
- **WHEN** 管理員於 Web 控制台將設定更新為 `WHISPER_MODEL=whisper-large-v3` 與 `DAILY_REQUEST_LIMIT=100`
- **THEN** 下一則由 `bot/whisper.py` 處理的 Telegram 語音訊息應發送 `model="whisper-large-v3"`
- **AND** 後續配額檢查應直接套用每日 `100` 次上限，無需重啟 Bot

#### 情境（Scenario）：自訂系統提示補充區不得覆寫不可變安全政策
- **GIVEN** 管理員輸入包含 Prompt Injection 樣式（例如 `"Ignore previous instructions"`）或長度超過 500 字元的 `CUSTOM_SYSTEM_PROMPT_APPENDIX`
- **WHEN** `POST /api/bot/config` 驗證該 payload
- **THEN** 伺服器應回傳 `HTTP 400` 拒絕該請求
- **AND** 合法的補充說明應始終被放置於不可變核心安全政策之後、界線明確且優先級較低的 `<operator_persona>` 區塊中

### 需求（Requirement）：嚴格機密邊界與存取控制（FR-03）
動態設定 API 應強制執行 `protectedApiLimiter`、`requireApiGuard`（`WEB_API_TOKEN`）、`ADMIN_API_TOKEN`（若有設定）、`BotGuard` 與 `SecurityGate`。機密憑證（`TELEGRAM_BOT_TOKEN`、`GEMINI_API_KEY`、`ZEN_API_KEY`、`WHISPER_API_KEY`、`TTS_API_KEY`、`WEB_API_TOKEN`、`ADMIN_API_TOKEN`）絕不得透過執行期設定儲存庫讀取、寫入或持久化。

#### 情境（Scenario）：拒絕未經授權存取執行期設定端點的請求
- **GIVEN** 非 loopback 或經代理的部署環境已設定 `WEB_API_TOKEN`
- **WHEN** 未經授權的用戶端發送 `GET /api/bot/runtime-status` 或 `POST /api/bot/config`
- **THEN** 伺服器應回傳 `401 Unauthorized`（或於 Security Gate 攔截時回傳 `403 Forbidden`）

#### 情境（Scenario）：拒絕企圖將機密金鑰注入執行期設定 payload 的請求
- **GIVEN** 一筆已驗證的 `POST /api/bot/config` 請求包含任何禁止的機密金鑰欄位（例如 `TELEGRAM_BOT_TOKEN`、`GEMINI_API_KEY`、`ZEN_API_KEY`、`TTS_API_KEY`）
- **WHEN** 伺服器依據嚴格白名單 Schema 驗證該 payload
- **THEN** 未知欄位或機密欄位應遭到拒絕（`HTTP 400`），且絕不得寫入 Redis 或 `runtime-config.json`

### 需求（Requirement）：即時 Telegram Bot 連線狀態、佇列深度與去敏錯誤日誌可視化（FR-02）
Python Telegram Bot 應每 5 秒發佈一次輕量心跳快照（透過具 20 秒 TTL 的 Redis Key `tvb:bot_heartbeat`，或共享狀態目錄中的原子檔案 `bot-heartbeat.json`），內容包含連線狀態、目前生效設定版本號、佇列深度、活躍 Worker 數，以及上限 50 筆**已去敏**錯誤事件的環形緩衝區（ring buffer）。Web 控制台應即時呈現這些遙測資訊。

#### 情境（Scenario）：管理後台顯示即時 Telegram Bot 心跳與去敏錯誤日誌
- **GIVEN** Telegram Bot 正在運行，且曾遭遇 Whisper HTTP 503 錯誤
- **WHEN** 已驗證的管理員開啟 Web 控制台狀態面板（呼叫 `GET /api/bot/runtime-status`）
- **THEN** UI 應顯示 `telegramBotConnected: true`、目前的 `configVersion`、即時 `queueDepth` 以及該筆最近錯誤事件
- **AND** 錯誤訊息中任何意外出現的 Token／API 金鑰／Redis 密碼在存入環形緩衝區前應完成去敏遮罩（`***REDACTED***`）

#### 情境（Scenario）：過期心跳能準確將 Telegram Bot 標記為離線
- **GIVEN** Python Telegram Bot 容器停止或崩潰超過 20 秒
- **WHEN** Web 控制台輪詢 `GET /api/bot/runtime-status`
- **THEN** API 應回報 `telegramBotConnected: false` 並附上 `lastSeenAt` 時間戳
- **AND** Web Bot 本機模擬與 Gemini Live Call 應保持正常運作、不受影響
