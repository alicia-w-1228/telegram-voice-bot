# telegram-voice-bot

> 🌐 **語言**：[English](./README.md) | **繁體中文**

一款低資源消耗的 Telegram 語音機器人，支援文字對話、遠端語音轉文字（STT）轉錄、TTS 語音回覆，以及透過 Redis 實作的每日配額控管。

## 功能特色

- **文字對話** — 透過 OpenAI 相容的 LLM 端點回覆訊息
- **語音訊息** — 下載至磁碟暫存目錄並直接串流傳送至可設定的 Whisper 相容 STT 端點；LLM 回覆內容透過非同步 TTS 引擎合成（可藉由 `TTS_VOICE` 選擇語音）並以 MP3 音檔回傳
- **保留短句朗讀** — 如「好。」等極短回覆不會被 TTS 略過
- **每日配額** — 採用具 TTL 的 Redis Lua 原子計數器、故障開放（fail-open），並使用 `Asia/Taipei` 時區
- **單一 Worker 與有界佇列** — `BOT_WORKERS=1`、`CONCURRENT_UPDATES=1`、`BOT_QUEUE_MAXSIZE=10`，在低記憶體主機上維持可預測的記憶體用量與負載卸載（load shedding）
- **語音檔案大小上限** — `MAX_VOICE_BYTES` 在 Tier-1（1C/1G）預設為 5 MB、Tier-2 預設為 10 MB，下載至磁碟暫存目錄（不使用 `BytesIO`）
- **TTS 併發與逾時防護** — 限制同時進行的 TTS 請求數（依硬體等級自適應），並設有單句逾時（`TTS_TIMEOUT_SEC`）與優雅降級為純文字回覆的機制
- **ffmpeg 拼接強化** — 單執行緒（`-threads 1`）無損串流複製（`-c copy`），失敗時自動回退至 `libmp3lame -q:a 4`，透過 `Semaphore` 序列化執行，並設有硬性逾時（`FFMPEG_TIMEOUT_SEC`）於卡死時強制終止子行程
- **重試／退避機制** — 針對 LLM 與語音轉錄的 429/5xx 回應進行退避重試，並遵守 `Retry-After` 標頭
- **通用使用者錯誤訊息與日誌遮罩** — 絕不向使用者洩漏內部錯誤細節，且啟動／輪詢錯誤（例如 `InvalidToken`）絕不會將原始機密印出至 `stderr`

## 系統需求

- Python 3.11+（在精簡版 Debian/Ubuntu 主機上，請先安裝 `python3-venv`）
- `ffmpeg` 與 `ffprobe`（建議 ≥ 5）
- Redis（選用；僅用於每日配額計算）
- 向 [@BotFather](https://t.me/botfather) 申請的 Telegram Bot Token

## 安裝方式

```bash
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
python3 -m venv .venv
source .venv/bin/activate
pip install --require-hashes -r requirements.lock
```

複製 `.env.example` 為 `.env` 並填入您的設定值：

```bash
cp .env.example .env
chmod 600 .env
```

編輯 `.env`，至少需填入以下項目：

- `TELEGRAM_BOT_TOKEN` — 來自 @BotFather（必填；未設定時 bot 會直接結束）
- `ALLOWED_USER_IDS` — 以逗號分隔的 Telegram 使用者 ID（留空＝拒絕所有人）
- `ZEN_API_KEY` — LLM API 金鑰（必填；未設定時 bot 會直接結束）
- `WHISPER_API_KEY` — STT API 金鑰（或設定自架的 `WHISPER_URL`）；若兩者皆未設定，文字對話可正常運作，但語音轉錄會失敗

Redis 在執行期為選用項目：若無法連線，系統僅會跳過配額強制檢查（fail-open）。

啟動前先驗證設定與本機相依工具：

```bash
./start.sh --check
```

啟動執行：

```bash
./start.sh
```

## 設定說明

| 變數 | 預設值 | 說明 |
|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | （必填） | Telegram Bot Token |
| `ALLOWED_USER_IDS` | （空） | 以逗號分隔的允許使用者 ID；留空＝拒絕所有人 |
| `TTS_VOICE` | （見 `bot/config.py`） | TTS 語音 ID |
| `ZEN_API_BASE` | （見 `bot/config.py`） | LLM API 基底 URL（會自動正規化尾端斜線） |
| `ZEN_MODEL` | （見 `bot/config.py`） | LLM 模型名稱 |
| `ZEN_API_KEY` | （必填） | LLM API 金鑰 |
| `WHISPER_API_BASE` | （見 `bot/config.py`） | STT API 基底 URL |
| `WHISPER_API_KEY` | （必填） | STT API 金鑰 |
| `WHISPER_MODEL` | （見 `bot/config.py`） | STT 模型 |
| `WHISPER_LANGUAGE` | （見 `bot/config.py`） | 轉錄語言提示 |
| `WHISPER_URL` | （空） | 自架 STT URL（會覆蓋遠端端點） |
| `REDIS_URL` | `redis://127.0.0.1:6379/0` | 用於每日配額的 Redis 連線位址 |
| `DAILY_REQUEST_LIMIT` | `50` | 每位使用者每日請求上限 |
| `TIMEZONE` | `Asia/Taipei` | 每日配額重置時區 |
| `MAX_VOICE_BYTES` | `5242880`（Tier-1）／`10485760`（Tier-2） | 依等級自適應的語音訊息大小上限（1C/1G 為 5 MB，Tier-2 為 10 MB） |
| `TMP_DIR` | （見 `bot/config.py`） | 語音／TTS 檔案的暫存目錄 |
| `STATE_DIR` | （見 `bot/config.py`） | `bot.lock` 所在目錄（啟用 `ProtectHome=true` 時覆寫此項） |
| `BOT_WORKERS` | （見 `bot/config.py`） | Worker 執行緒池大小（低記憶體主機請維持 1） |
| `CONCURRENT_UPDATES` | （見 `bot/config.py`） | PTB 併發更新數（低記憶體主機請維持 1） |
| `BOT_QUEUE_MAXSIZE` | （見 `bot/config.py`） | 觸發負載卸載前的最大排隊任務數 |
| `TTS_TIMEOUT_SEC` | （見 `bot/config.py`） | 單句 TTS 逾時秒數 |
| `FFMPEG_TIMEOUT_SEC` | （見 `bot/config.py`） | `ffmpeg` 拼接逾時秒數 |

## 系統架構

```
main.py
  ├── --check    → 啟動前預檢（環境變數、.env 0600、禁用 ID 123456、目錄、ffmpeg）
  ├── post_init  → 清理殘留的 TMP_DIR 檔案 + 啟動 WorkerPool + ObservabilityServer
  ├── post_stop  → 排空 WorkerPool（15s）+ 關閉用戶端 + 釋放鎖檔
  └── run_polling (concurrent_updates=1，安全攔截 InvalidToken/TelegramError)

bot/handlers.py
  ├── start          — /start 指令處理函式
  ├── handle_text    — 文字訊息 → 有界 WorkerPool（QueueFull 時負載卸載）
  └── handle_voice   — 語音 → 磁碟暫存檔 → 串流 Whisper STT → WorkerPool

bot/worker.py
  ├── Phase 1: LLM 串流（SSE）→ 節流更新部分文字（1.0s）+ TTS 排隊合成
  ├── Phase 2: 串流失敗時回退至非串流 chat()
  └── Phase 3/4: 具逾時保護的 TTS + 單執行緒 ffmpeg 拼接 + 送出最終文字

bot/opencode_client.py
  ├── chat()         — 具重試機制的非串流 LLM 呼叫
  ├── chat_stream()  — SSE 串流，向上傳遞傳輸錯誤
  └── tts()          — 非同步 TTS 合成

bot/whisper.py
  └── transcribe()   — 支援檔案串流與重試的 Whisper 相容 STT

bot/redis_client.py
  ├── check_daily_quota() / refund_daily_quota() — Lua 先檢查後 INCR + EXPIRE，fail-open
  ├── check_redis_health()                       — 唯讀 PING 健康檢查（不異動配額）
  └── DistributedLeaseSemaphore                  — 使用 Redis 伺服器 TIME 與看門狗的 ZSET 租約

bot/retry.py
  └── request_with_retry() — 429/5xx 等量抖動退避（equal-jitter backoff），支援 Retry-After
```

## 安全性

- `.env` 絕不提交至版本控制；`main.py` 啟動時強制檢查 POSIX 權限 `0600` 及禁用的易猜測 ID `123456`
- API 金鑰透過 `TokenRedactingFormatter` / `JsonTokenRedactingFormatter` 在日誌中遮蔽，且啟動時的 `InvalidToken` 錯誤會在 Python 印出未遮蔽的 traceback 前被攔截
- 白名單預設為全部拒絕（deny-all）
- 語音檔案限制上限為 5 MB（Tier-1 1C/1G）或 10 MB（Tier-2）以防止濫用
- Observability HTTP 伺服器強制套用 `Semaphore(32)`、16 KB 單行讀取上限、2.0 秒完整標頭截止時間（防範 Slowloris 攻擊）以及 `X-Content-Type-Options: nosniff`
- Redis 配額失敗時採故障開放（fail-open；機器人維持運作，但中斷期間不強制執行配額）

## 開發指南

```bash
# 安裝開發工具（pytest、ruff、mypy）
source .venv/bin/activate
pip install --require-hashes -r requirements-dev.lock

# 執行測試
pytest

# 程式碼風格檢查
ruff check .

# 格式檢查
ruff format --check .

# 型別檢查
mypy bot/ main.py --ignore-missing-imports
```

## 執行期驗證狀態

已於 Linux 環境驗證（Python 3.11 與 3.12、已安裝 `ffmpeg`/`ffprobe`，並停止 Redis 以驗證 fail-open 行為）：

- **目前測試基準（`v2.2.0`）**：`pytest` **394 項通過（89% 覆蓋率）**，`ruff check`、`ruff format --check`、`mypy`、`bandit`（0 個問題）與 `lizard`（CCN <= 10）在 CI 中全數通過。
- **初期測試基準（歷史紀錄）**：`pytest` 115 項通過（70% 覆蓋率）；實機煙霧測試確認 Redis fail-open、非同步 TTS 合成與 `ffmpeg` MP3 拼接正常運作。
- **已發現並修復的執行期缺陷**：
  - `main.py`：未處理的 `InvalidToken` 曾透過 Python traceback 將原始 `TELEGRAM_BOT_TOKEN` 印至 `stderr` 並繞過鎖檔釋放；現已安全攔截、乾淨記錄日誌並確保必定釋放鎖檔。
  - `main.py` / `bot/config.py`：import 階段對 `BOT_WORKERS` / `CONCURRENT_UPDATES` 進行 `int()` 解析，以及在 import 階段透過 `Path.home()` 建立目錄，可能在環境變數留空或 systemd 啟用 `ProtectHome=true` 時崩潰；現改用 `get_positive_int` 解析、可透過 `STATE_DIR` 設定、於啟動時延遲建立，並由 `--check` 進行驗證。
  - `bot/handlers.py`：語音檔案原本在轉錄前會整份讀入記憶體（RAM）；現改為依檔案路徑直接串流送入 `transcribe()`。
  - `bot/worker.py`：新增有界佇列（`BOT_QUEUE_MAXSIZE`）與 `QueueFull` 負載卸載、單句 TTS 逾時（`TTS_TIMEOUT_SEC`）、`ffmpeg -threads 1` + 逾時強制終止（`FFMPEG_TIMEOUT_SEC`）+ `Semaphore(1)`、`1.0s` 訊息編輯節流，以及優雅停機排空（`15s`）。
  - `bot/opencode_client.py`：正規化 `ZEN_API_BASE` 的尾端斜線，並改為動態組建請求標頭。

## 部署指南

針對 1 vCPU / 1.4 GiB 正式環境主機：

- 以系統級 `systemd` 單元（`/etc/systemd/system/telegram-voice-bot.service`）搭配專用的不可登入系統使用者執行，並設定 `Restart=on-failure`、`TimeoutStopSec=20`、`MemoryHigh=256M` 與 `MemoryMax=384M`。
- 啟用 `ProtectHome=true` 時，將 `STATE_DIR` 與 `TMP_DIR` 設為可寫入的服務路徑（例如 `/var/lib/telegram-voice-bot` 與 `/tmp/telegram-voice-bot`）。
- 將日誌輸出至 `stdout`/`stderr`，並透過 `systemd-journald`（`Storage=persistent`、`SystemMaxUse=100M`）管理保留策略，而非使用 `logrotate`。
- 將 Redis 設定為 `maxmemory 64mb`、`maxmemory-policy allkeys-lru`，並停用 RDB/AOF 持久化（`save ""`、`appendonly no`）以消除 `fork()` copy-on-write 記憶體尖峰（取捨：Redis 重啟時每日配額計數器會重置）。

## 授權條款

MIT
