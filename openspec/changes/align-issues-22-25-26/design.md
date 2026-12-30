# Design: Align Open Issues #22, #25, and #26

> 🌐 **語言**：[English](./design.en.md) | **繁體中文**

> **Change ID**: `align-issues-22-25-26`  
> **Related Issues**: `#22` (Admin Dashboard & Hot Reload), `#25` (Pluggable TTS Providers), `#26` (Persistent Multi-Turn Memory)

---

## 1. Architectural Context & Goals

本專案已具備成熟的雙執行期結構：
- **Web 控制台與即時語音代理**：Node.js / Express（`server.ts`）+ React / Vite（`src/`）
- **Telegram 語音機器人核心**：Python 3.11+ 非同步 Worker（`telegram-voice-bot/bot/`）
- **選用共享元件**：Redis 7（`docker-compose.yml` 已內建，1C/1G Tier-1 主機可不啟用 Redis 單機運行）

本次設計的核心目標是在**不增加新執行期、不突破 1C/1G 記憶體上限、不放寬任何安全邊界**的前提下，將 `#22`、`#25`、`#26` 的所有剩餘缺口一次打通。

---

## 2. System Architecture

```mermaid
flowchart LR
    Admin["Admin Browser (Web Console)"] -->|"HTTPS + WEB_API_TOKEN + BotGuard"| Express["Express Server (server.ts)"]
    Express -->|"1. Validate schema & Security Gate"| CfgStore["RuntimeConfig Store"]

    subgraph SyncBus["Sub-Second Sync Bus (< 1s)"]
        CfgStore -->|"Tier-2: SET tvb:runtime_config + PUBLISH tvb:config_reload"| Redis["Redis 7 (128MB LRU)"]
        CfgStore -->|"Tier-1 No-Redis: atomic rename (0600)"| JsonFile["Shared Volume: runtime-config.json"]
    end

    Redis -->|"Pub/Sub push (< 50ms)"| PyCfg["Python RuntimeConfigManager"]
    JsonFile -->|"500ms mtime poll"| PyCfg

    subgraph PyBot["Python Telegram Bot (telegram-voice-bot)"]
        PyCfg -->|"Live allowlist / Whisper / Prompt / Quota"| Handlers["handlers.py & worker.py"]
        PyCfg -->|"Live TTS provider / voice / fallback"| TTS["TTSProvider (Edge / OpenAI / Piper)"]
        TTS -->|"Normalize PCM/WAV -> MP3/OGG"| FFmpeg["Bounded FFmpeg (-threads 1)"]
        Handlers <-->|"L1 LRU + L2 Persistent"| Mem["ConversationStore"]
        Handlers -->|"Every 5s heartbeat + redacted errors"| HB["tvb:bot_heartbeat / bot-heartbeat.json"]
    end

    Mem <-->|"Tier-2 (TTL)"| Redis
    Mem <-->|"Tier-1 fallback (WAL 0600)"| SQLite["STATE_DIR/conversations.sqlite3"]
    HB -->|"GET /api/bot/runtime-status"| Express
```

---

## 3. Architectural Decision Records (ADRs)

### ADR-01: 以既有 Node/Express + React 管理台取代 Issue #22 草案中的 ASP.NET Core（狀態：✅ Accepted · 2026-12-29）
- **背景**：Issue #22 早期草稿參考 `.NET` 的 `IOptionsMonitor` 與 Razor Pages，但專案實際主力為 Python + Node/React。
- **決策（已正式拍板）**：不引入 `.NET` / ASP.NET Core，直接擴充現有的 Node/Express + React 管理控制台與 `RuntimeConfigManager` 來 100% 滿足 Issue #22 的 FR-01、FR-02、FR-03 與 NFR-01/02/03。
- **取捨理由**：
  - 避免在 1C/1G 主機多背負一套 80–150 MB 的 `.NET` CLR 記憶體 **`[經驗估算，未另建容器實測]`**。
  - 直接複用已通過 CodeQL／Codacy 驗證的 `SecurityGate`、`BotGuard`、`express-rate-limit` 與去敏 UI，無需重新實作第二套安全機制。
  - 保留單一／精簡 Docker Compose 拓撲，不增加維運複雜度。

### ADR-02: 雙模式 `< 1 秒` 零停機熱重載（Redis Pub/Sub 主通道 + 共享原子 JSON 備援）
- **背景**：`bot/config.py` 目前只在模組 import 時讀一次環境變數；`docker-compose.yml` 中 `web` 與 `telegram-bot` 各自掛載不同 Volume，導致設定無法互通。
- **決策**：
  - **Tier-2（有 Redis）**：Express 寫入 `SET tvb:runtime_config <json>` 並 `PUBLISH tvb:config_reload <version>`；Python Bot 啟動背景非同步訂閱讀取器（斷線自動指數退避重連 + 定期 10 秒對帳防漏訊），預期延遲 **< 50 ms** **`[經驗估算，未另建負載壓測]`**。
  - **Tier-1（無 Redis 單機／單容器）**：Express 與 Python 共享同一 `RUNTIME_CONFIG_PATH`（`runtime-config.json`，原子寫入 temp + `fsync` + `rename`，權限 `0600`），Python 以輕量 `500 ms` **`[實作設定值]`** `stat().st_mtime_ns` 輪詢重載，預期延遲 **< 600 ms** **`[理論估算：輪詢週期＋檔案讀取]`**。
  - **`docker-compose.yml` 同步更新**：為 `web` 與 `telegram-bot` 補上共享 `shared_config` Volume（若未啟用 Redis 也能互通）。
- **Fail-Closed 保護**：若熱重載讀到損毀 JSON 或驗證失敗，Python Bot 保留最後一份已知良好設定，絕不清空 `ALLOWED_USER_IDS` 或覆寫成開放狀態。

### ADR-03: L1 有界記憶體 + L2 可插拔持久化記憶（Issue #26）
- **決策**：保留 `ConversationStore` 的同步 L1 快取介面（減少不必要改動），在其下新增輕量非同步／同步儲存適配器（`MemoryBackend`、`RedisConversationBackend`、`SQLiteConversationBackend`）：
  - **Redis Key Schema**：`tvb:conv:{bot_id}:{chat_id}` -> JSON 陣列 `[{"role":"user","content":"..."}, ...]`，每次寫入呼叫 `SET ... EX <CONVERSATION_TTL_SEC>`。
  - **SQLite Schema**（`${STATE_DIR}/conversations.sqlite3`，WAL 模式，`chmod 0600`）：
    ```sql
    CREATE TABLE IF NOT EXISTS conversations (
        chat_key   TEXT PRIMARY KEY,
        messages   TEXT NOT NULL,
        updated_at REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at);
    ```
  - **Zero-OOM 與磁碟上限**：寫入時先截斷每則 `<= 2000` 字、只留最新 `max_turns * 2` 筆；SQLite 超過 `max_chats` 時刪除 `ORDER BY updated_at ASC LIMIT (count - max_chats)`。
  - **OWASP LLM04 防記憶投毒**：從 Redis / SQLite 還原的每一筆歷史記錄，在送往 LLM 前皆須重新通過 `opencode_client._messages()` 的角色白名單（只留 `user`/`assistant`）與 `screen_user_text` / `screen_assistant_text`。

### ADR-04: 統一 TTSProvider 音訊封裝規範（修復 Issue #25 Piper 不相容 Bug）
- **根因**：現行 `PiperTTSProvider` 呼叫 `piper --output-raw` 吐出無標頭原始 PCM，但 `worker.py` (`_concat_mp3`) 與 `bridge_lib/voice.py` 假設所有 TTS chunk 都是 `.mp3`。
- **決策**：
  1. 在 `TTSProvider` Protocol 增設唯讀屬性 `audio_format: Literal["mp3", "wav"]`（預設 `"mp3"`）。
  2. `PiperTTSProvider` 改以 `piper --model <path> --output_file <tmp.wav>`（或標準輸出 WAV）產出含正確取樣率／聲道標頭的 WAV bytes（宣告 `audio_format = "wav"`），避免猜測不同 Piper 語音模型的取樣率（16 kHz / 22.05 kHz）。
  3. 當 `provider.audio_format != "mp3"` 時，受限的 `ffmpeg` 管線（`-threads 1`、既有 semaphore 與逾時保護）先將 WAV 轉碼／串接為標準 MP3，再交給 Telegram `reply.mp3` 或 Web 播放器。
  4. 新增 `TTS_FALLBACK_PROVIDER`（`edge` | `none`，預設 `edge`），主引擎失敗時在剩餘逾時預算內執行備援，並紀錄 `tts_fallback_total` 指標。

---

## 4. Runtime Config JSON Schema（嚴格白名單，零 Secret）

```json
{
  "version": 12,
  "updatedAt": "2026-12-29T07:20:00Z",
  "allowedUserIds": [700123456],
  "ttsProvider": "edge",
  "ttsVoice": "zh-TW-HsiaoChenNeural",
  "ttsModel": "tts-1",
  "ttsApiBase": "https://api.openai.com/v1",
  "piperModelPath": "",
  "ttsFallbackProvider": "edge",
  "whisperModel": "whisper-large-v3-turbo",
  "whisperLanguage": "zh",
  "conversationMaxTurns": 6,
  "conversationTtlSec": 3600,
  "dailyRequestLimit": 50,
  "customSystemPromptAppendix": ""
}
```

**絕對禁止出現在此 Schema 的欄位**（收到即回 `HTTP 400`）：  
`TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `ZEN_API_KEY`, `WHISPER_API_KEY`, `TTS_API_KEY`, `WEB_API_TOKEN`, `ADMIN_API_TOKEN`, `BOT_GUARD_SECRET`, `REDIS_URL`。

---

## 5. Trust Boundaries & Security Controls

| 邊界 | 風險 | 防護設計 |
|---|---|---|
| Admin UI → `POST /api/bot/config` | 未授權改寫白名單或 SSRF（`TTS_API_BASE`） | 強制通過 `protectedApiLimiter` + `requireApiGuard` + `ADMIN_API_TOKEN`（選配）+ `BotGuard` + `SecurityGate`；`TTS_API_BASE` 拒絕非 HTTP(S) 與 link-local/metadata IP；`PIPER_MODEL_PATH` 拒絕 `..` 與非白名單副檔名（須 `.onnx`） |
| `CUSTOM_SYSTEM_PROMPT_APPENDIX` → LLM | 管理員誤貼或遭到間接注入覆寫安全規則（OWASP LLM01） | 長度限制 500 字、送入 `detectPromptInjection` 篩查；拼接位置鎖死在不可變系統安全規則之後的 `<operator_persona>` 區塊 |
| Python Error Ring Buffer → Admin UI | 錯誤訊息意外帶出 Token／Redis 密碼（OWASP A09 / LLM02） | 寫入心跳 ring buffer 前強制先過 `JsonLogFormatter._redact()`，並限制最多 50 筆、單筆截斷 300 字 |
| Redis / SQLite → `ConversationStore` | 持久化歷史被竄改導致記憶投毒（OWASP LLM04） | 還原後於 LLM 請求前強制重跑 `screen_user_text` / `screen_assistant_text` 與角色白名單 |

---

## 6. Failure Modes & 1C/1G Resource Budget

> ⚠️ 下表記憶體數字皆為 **`[架構估算，未經 profiler 實測]`**；筆數與併發數上限為 **`[設計上限]`**。

| 元件 | 預估額外記憶體（1C/1G） | 故障時降級行為 |
|---|---|---|
| SQLite `conversations.sqlite3`（WAL） | ~2–4 MB **`[估算]`**（僅 100 chat **`[設計上限]`**） | I/O 錯誤時自動降級純 L1 記憶體，不中斷回覆 |
| `RuntimeConfigManager`（500ms `stat` / Redis Pub/Sub） | < 1 MB **`[估算]`** | 連線中斷或 JSON 損毀時保留最後有效設定（Fail-Closed） |
| Bot Heartbeat + 50 筆錯誤 Ring Buffer | < 100 KB **`[估算]`** | 心跳過期 > 20s 顯示「Telegram Bot 離線」，不影響 Web Bot |
| Piper WAV → MP3 轉碼 | 複用既有 `FFMPEG_CONCURRENCY=1` + `-threads 1` **`[實作設定值]`** | 轉碼或 Piper 失敗時依 `TTS_FALLBACK_PROVIDER` 降級至 Edge-TTS 或純文字 |
