<div align="center">

<img src="docs/assets/hero-banner.jpg" alt="Telegram Voice Bot — 低資源自適應 AI 語音助手" width="100%" />

# Telegram & Web AI 語音助手

**生產級安全加固、資源自適應的 Telegram 與瀏覽器 AI 語音助手 — 在 1 vCPU / 1 GB RAM 小型 VPS 上穩定運行，並可自動擴展至 16 個機器人的高併發艦隊。**

[English README](README.md) · **繁體中文完整說明** · [Telegram Bot 技術文件](telegram-voice-bot/README.zh-TW.md) · [部署前安全檢查清單](docs/SECURITY_CHECKLIST.zh-TW.md) · [安全設計與取捨](docs/安全設計與取捨.md)

[![CI](https://github.com/alicia-w-1228/telegram-voice-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/alicia-w-1228/telegram-voice-bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/alicia-w-1228/telegram-voice-bot?style=flat&color=10b981)](https://github.com/alicia-w-1228/telegram-voice-bot/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](telegram-voice-bot/README.md)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](package.json)
[![Docker Ready](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

</div>

---

## 為什麼選擇這個專案？

多數開源 Telegram 語音機器人是脆弱的單檔腳本：在 1 GB RAM 環境下容易 OOM 當機、把整份錄音檔直接讀進記憶體、錯誤堆疊可能洩漏 API 金鑰，或在多人併發時直接癱瘓。

**Telegram & Web AI 語音助手**從底層依照 **系統級穩定度、縱深防禦安全、以及零 OOM 紀律** 打造：

| 能力項目 | 一般玩具型語音機器人 | 本專案 |
|---|---|---|
| **1 vCPU / 1 GB RAM VPS** | FFmpeg 或音訊尖峰直接 OOM 崩潰 | 自動偵測 Linux `cgroup` v1/v2 與 `/proc/meminfo` → 鎖定 `-threads 1`、有界佇列與磁碟串流音訊 |
| **彈性擴展** | 多機器人需要手動重寫 | 依有效記憶體從 **1C/1G 單機**自動擴展至 **16 機器人艦隊**（WFQ 加權公平佇列 + Redis Lua 信號量） |
| **語音回覆延遲** | 等完整 LLM 回覆後才逐句合成 | **SSE 串流輸出** → 增量 $O(n)$ 斷句 → **並行 TTS 合成** → 無損 `-c copy` FFmpeg 串接（失敗自動回退轉碼） |
| **即時雙向語音通話** | 僅支援按住錄音再送出 | 內建 **Gemini Live API（`gemini-live-1`，支援免費額度）** 全雙工 WebSocket — 16 kHz AudioWorklet PCM ↑ / 24 kHz PCM ↓，支援**隨時打斷（Barge-in）**與即時雙語字幕 |
| **瀏覽器控制台** | 無（僅限 Telegram） | 內建 **Web Voice 控制台**與 **即時通話 Live** 分頁，含零拷貝二進位音訊串流、即時錄音診斷與 Prometheus 儀表板 |
| **AI 與 API 安全** | 原文直接送進模型 | Python / TS 共用 **Prompt Injection 防護**（NFKC 正規化 + 不可信標籤隔離 + 輸出金鑰遮罩）+ **AES-256-GCM BotGuard** PoW + 單次 WebSocket 通行證 |
| **可觀測性** | 只靠 `print()` 除錯 | 原生 **Prometheus `/metrics`**、**W3C TraceContext**、遞迴脫敏結構化 JSON 日誌、`/health` 與 `/ready` |
| **供應鏈安全** | 未鎖定版本與雜湊 | SHA 釘選 GitHub Actions、`pip --require-hashes`、`npm ci --ignore-scripts`、gitleaks、惡意套件掃描與 **CycloneDX SBOM** |

---

## 系統架構

```mermaid
flowchart LR
  subgraph Clients["使用者端"]
    TG["Telegram App\n（語音與文字）"]
    WEB["Web 語音控制台\n（React 19 + 零拷貝音訊）"]
    LIVE["即時通話 Live 分頁\n（AudioWorklet 16kHz ↑ / 24kHz ↓）"]
  end

  subgraph Edge["邊緣與防護層"]
    BG["BotGuard\n（AES-256-GCM + PoW）"]
    PG["Prompt Guard\n（跨語言共用 NFKC 規則）"]
    WS["零相依 RFC 6455 代理\n（單次通行證 + 同源驗證）"]
  end

  subgraph Core["自適應語音管線"]
    WFQ["有界優先權 / WFQ\nWorkerPool"]
    STT["Whisper / Gemini STT\n（磁碟串流轉錄）"]
    LLM["OpenAI 相容 /\nGemini LLM（SSE 串流）"]
    TTS["並行 TTS\n（Edge / OpenAI / Piper / Gemini）"]
    FF["單執行緒 FFmpeg\n（-c copy / MP3 回退）"]
  end

  subgraph Realtime["即時雙向語音"]
    GL["Gemini Live API\n（gemini-live-1 雙向 WS）"]
  end

  subgraph Infra["狀態與可觀測性"]
    RD["Redis（選用）\nLua 每日額度與信號量\n（Fail-Open）"]
    OBS["Prometheus /metrics\nW3C Traces 與 JSON 日誌"]
  end

  TG --> PG
  WEB --> BG --> PG
  LIVE --> BG --> WS --> GL
  PG --> WFQ --> STT --> LLM --> TTS --> FF
  WFQ -.-> RD
  Core -.-> OBS
  WS -.-> OBS
```

---

## 60 秒快速啟動

### 方式 1：直接下載官方發行版（最簡單 — 分 Windows 與 Linux 兩個版本）

前往 [**GitHub Releases 發行頁**](https://github.com/alicia-w-1228/telegram-voice-bot/releases/latest) 下載對應作業系統的壓縮包（皆含預先編譯的 `dist/`、專屬 `INSTALL.md`、`docs/USER_GUIDE_VISUAL.md`、`SHA256SUMS.txt` 與 CycloneDX SBOM）：

- **Windows 11 / 10**：下載 `telegram-voice-bot-v2.2.0-windows.zip` 與 `SHA256SUMS.txt` → 在 PowerShell 執行 `Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256` 核對雜湊 → 解壓後點兩下 **`Start-Windows.bat`**（或執行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1`）。完整步驟：[`docs/release/INSTALL-WINDOWS.md`](docs/release/INSTALL-WINDOWS.md)。
- **Linux / macOS**：下載 `telegram-voice-bot-v2.2.0-linux.tar.gz` 與 `SHA256SUMS.txt` → 執行 `sha256sum -c SHA256SUMS.txt --ignore-missing` 核對雜湊 → 解壓後執行 `chmod +x ./start-linux.sh && ./start-linux.sh`。完整步驟：[`docs/release/INSTALL-LINUX.md`](docs/release/INSTALL-LINUX.md)。

### 方式 2：Docker Compose（免本機環境安裝）

一行指令啟動 **Web 語音控制台 + Redis**：

```bash
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
cp .env.example .env
# 編輯 .env：填入 ALLOWED_USER_IDS、WEB_API_TOKEN（例如 openssl rand -hex 32），
# 以及任選一套 LLM：OpenAI 相容（LLM_API_BASE + LLM_API_KEY）、免金鑰地端 Ollama（LLM_API_BASE=http://127.0.0.1:11434/v1）或 GEMINI_API_KEY
docker compose up -d
```

啟動後用瀏覽器開啟 **`http://localhost:3000`**。

如果要同時啟動 **Telegram 機器人**：

```bash
cp telegram-voice-bot/.env.example telegram-voice-bot/.env
# 填入 TELEGRAM_BOT_TOKEN、ALLOWED_USER_IDS、ZEN_API_KEY、WHISPER_API_KEY
docker compose --profile telegram up -d
```

### 方式 3：從原始碼一鍵啟動（Web 控制台 + Python 語音引擎）

**事前準備**：[Node.js 22+](https://nodejs.org/)、[Python 3.11+](https://www.python.org/downloads/)（Windows 請勾選 **Add python.exe to PATH**）、以及 `ffmpeg`（Windows：`winget install Gyan.FFmpeg`；Ubuntu/Debian：`sudo apt update && sudo apt install -y ffmpeg python3-venv`）。

- **Linux / macOS**：
  ```bash
  chmod +x ./start-linux.sh && ./start-linux.sh
  ```
- **Windows 11（PowerShell）**：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
  ```

若 `.env` 已事先設定 `LLM_API_BASE`／`LLM_API_KEY`（如 OpenAI、Groq 或免金鑰地端 Ollama），啟動腳本會直接略過 Gemini 金鑰詢問；未設定時才會引導設定 `GEMINI_API_KEY`。隨時可執行 `npm run doctor` 檢查 Node、Python 虛擬環境、FFmpeg 與 `.env` 設定是否就緒。

### 各功能 × API 金鑰需求對照（不綁定 Google！）

> **不需要只用 Google／AI Studio 金鑰！** 只有「**即時通話 Live**（使用 Google 專有 Gemini Live API 協定）」與「Web 錄音 Gemini STT」才需要 `GEMINI_API_KEY`；其餘 Web Bot 對話、Edge-TTS／Piper 語音與 Telegram Bot 皆可使用**原生 Anthropic Claude**、OpenAI、Groq、OpenRouter、DeepSeek 或**免金鑰地端 Ollama / vLLM**。  
> **無任何內建／作者金鑰**：本專案絕不含作者 API Key，所有模型呼叫皆在後端執行（瀏覽器前端看不到金鑰），全程使用您自己的供應商設定（本機 `.env` `chmod 600` 或雲端平台 **Secrets**）。

| 功能／模式 | 需要 Google `GEMINI_API_KEY` 嗎？ | 支援的 LLM／語音供應商 |
|---|---|---|
| **Web Bot 文字對話 + 免費 Edge-TTS／地端 Piper 語音回覆** | **不需要** | **原生 Anthropic Claude**（`LLM_PROVIDER=anthropic`、`ANTHROPIC_API_KEY`、`claude-haiku-5-5` / `claude-sonnet-5-6`，零新增套件）、任一 **OpenAI 相容 API**（OpenAI / Groq / OpenRouter / DeepSeek）、**免金鑰地端 Ollama / vLLM**（`LLM_API_BASE=http://127.0.0.1:11434/v1`），或 Google Gemini |
| **Telegram Bot（語音訊息＋文字對話）** | **不需要** | 獨立於 `telegram-voice-bot/.env` 設定：**原生 Anthropic Claude Messages API**（`ZEN_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`，完整 SSE 串流）或任一 OpenAI 相容 SSE 端點（`ZEN_API_BASE`，含地端 Ollama）＋ Whisper / Edge-TTS / Piper |
| **即時通話 Live 分頁（全雙工 WebSocket）** | **需要（選用功能）** | 串接 Google 專有 **Gemini Live API（`gemini-live-1`）**；未設定 `GEMINI_API_KEY` 僅會停用此分頁，**不會**阻擋系統啟動或 Claude／OpenAI／Ollama 文字對話 |
| **Web 麥克風錄音轉文字（`/api/bot/voice*`）** | **需要（選用功能）** | 目前採用 Gemini 音訊轉錄；若未設定 Google 金鑰，仍可使用 Web 文字對話＋Edge-TTS，或改用 Telegram Bot（採 Whisper STT） |

#### 環境變數快速對照表

| 環境變數 | 用途 | 取得與設定方式 |
|---|---|---|
| **`LLM_PROVIDER`** / **`ANTHROPIC_API_KEY`** / **`ANTHROPIC_MODEL`** | **原生 Claude Messages API**（`claude-haiku-5-5`、`claude-sonnet-5-6` 等） | 設定 `LLM_PROVIDER=anthropic`、`ANTHROPIC_API_KEY` 與 `ANTHROPIC_MODEL`（選填：`ANTHROPIC_PROMPT_CACHE=true`、`ANTHROPIC_WORKSPACE_ID`、`LLM_TIMEOUT_MS=20000`）。零新增 npm 套件，內建 SSRF 防護（預設 `https://api.anthropic.com/v1`）。 |
| **`LLM_PROVIDER`** / **`LLM_API_BASE`** / **`LLM_API_KEY`** / **`LLM_MODEL`** | **可抽換 OpenAI 相容 Web LLM**（OpenAI、Groq、OpenRouter、DeepSeek 或免金鑰地端 Ollama / vLLM） | 設定 `LLM_PROVIDER=openai`、`LLM_API_BASE=https://api.openai.com/v1`（地端 Ollama 設 `http://127.0.0.1:11434/v1` 免金鑰）、`LLM_MODEL` 與 `LLM_API_KEY`。內建 SSRF 防護（遠端限 `https://`，`http://` 僅限本機 loopback）。 |
| **`GEMINI_API_KEY`** *（改用 Claude／OpenAI／Ollama 時為選填）* | **僅於使用即時通話 Live**（`gemini-live-1`）、Web Gemini STT/TTS，或選擇 Gemini 當 Web LLM 時需要 | 至 [Google AI Studio](https://aistudio.google.com/apikey) 或 **Google Cloud Console** 建立 Gemini API **auth key** → 填入 `.env` 或雲端 **Secrets**（支援 `AQ.` 新格式；2026 年 9 月起已拒絕 Standard key）。 |
| **`WEB_API_TOKEN`** | 保護非本機／反向代理（含雲端預覽）的 `/api/*` 與 `/metrics` 存取權限 | **您自行產生的 32+ 字元隨機管理密碼**（`openssl rand -hex 32`）— **不是 Telegram 或 LLM 金鑰**。非本機未設定回 **HTTP 403**；已設定未帶／帶錯 Bearer 回 **HTTP 401**（僅暫存於分頁 `sessionStorage`）。 |
| **`ALLOWED_USER_IDS`** | Fail-Closed 使用者白名單（逗號分隔正整數） | 填入純數字 Telegram User ID（私訊 `@userinfobot` 或檢視 Bot API `getUpdates` 的 `message.from.id` 查詢），**只用網頁版可填自訂正整數**（禁止留空或 `123456`）。**敏感資料提醒**：Telegram User ID 屬敏感個資，請勿 commit、貼到 Issue 或截圖。 |
| **`CSP_FRAME_ANCESTORS`** *（選用）* | 允許受信任的 iframe 預覽網域嵌入 | 預設最嚴格 `'none'` 並附加 `X-Frame-Options: DENY`；僅於需要 iframe 預覽時設定（例如 `'self' https://aistudio.google.com`）。 |

- **Gemini 預設模型**（僅在啟用 Gemini 時使用，皆可透過 `.env` 覆寫）：主對話／STT `gemini-3.1-flash-lite`（`GEMINI_MODEL`）、自動備援 `gemini-4-hydrogen`（`GEMINI_FALLBACK_MODEL`）、Gemini TTS `gemini-3.8-flash-lite-tts`、以及即時雙向語音 `gemini-live-1`（`GEMINI_LIVE_MODEL`）。


### 方式 4：只跑輕量 Telegram Bot（1C/1G VPS）

```bash
cd telegram-voice-bot
python3 -m venv .venv && source .venv/bin/activate
pip install --require-hashes -r requirements.lock
cp .env.example .env && chmod 600 .env
./start.sh --check   # 啟動前環境與設定健檢
./start.sh           # 啟動機器人
```

1C/1G 與標準主機用的 `systemd` 服務範本位於 [`telegram-voice-bot/deploy/`](telegram-voice-bot/deploy/)。

---

## 核心功能與網頁分頁一覽

### 三模式語音與多輪對話
- **Telegram 機器人**：支援語音訊息（`.ogg`/Opus 磁碟串流，Tier-1 上限 5 MB、Tier-2 上限 10 MB）與文字對話，具 SSE 串流編輯回覆、UTF-16 安全自動分段（4,096 code units）、**持久化多輪對話記憶**（`CONVERSATION_STORAGE=auto|redis|sqlite|memory`，支援 Redis TTL 與 WAL `0600` SQLite，故障自動降級 L1 記憶體）、`/reset` 與 `/verify`。
- **Web 語音控制台與動態管理台（`Web Bot`）**：瀏覽器麥克風錄音與即時音量表、零拷貝二進位串流上傳（`/api/bot/voice-stream`）、多機器人切換、錄音串流診斷、**亞秒級零停機設定熱重載**（`POST /api/bot/config` 透過 Redis Pub/Sub 與 `500 ms` 原子 `0600` JSON 檔即時同步至運行中 Telegram Bot），以及**每 5 秒 Telegram Bot 心跳與 50 筆去敏錯誤日誌面板**（`GET /api/bot/runtime-status`）。
- **即時雙向語音通話（`即時通話 Live`，選用 — 需 `GEMINI_API_KEY`）**：透過全雙工 WebSocket 串接 **Gemini Live API**（預設 `gemini-live-1`，可用 `GEMINI_LIVE_MODEL` 自訂），採用瀏覽器 `AudioWorklet` 16 kHz PCM 串流收音與無縫 24 kHz PCM 播放，支援**隨時開口打斷（Barge-in）**、5 種預設聲線切換與即時雙語逐字稿（此模式不需 Python 或 FFmpeg 即可使用）。

| 網頁分頁 | 用途 | 一般使用者需要嗎 |
| --- | --- | --- |
| **Web Bot** | 文字與語音聊天（支援 OpenAI 相容／地端 Ollama／Gemini）、多輪記憶、`/reset` 與 `/status`、多機器人切換、動態參數熱更新與 TTS 探測 | **需要** |
| **即時通話 Live** | Gemini Live API（`gemini-live-1`）WebSocket 低延遲雙向語音通話、即時打斷與雙語字幕（需 `GEMINI_API_KEY`） | **選用（推薦試用）** |
| **系統資源** | 即時排隊深度、回應延遲、Prometheus 指標、Telegram Bot 即時心跳與去敏錯誤日誌 | 選用（管理／開發） |
| **Compliance** | ISO/IEC 27036 供應商風險盤點、CycloneDX 1.5 SBOM 匯出 | 選用（合規／稽核） |
| **壓測報告** | 檢視壓力測試圖表與 PDF 報表匯出 | 選用（效能評估） |
| **GitHub Explorer** | 貼上 GitHub 網址快速檢視原始碼樹與檔案 | 選用 |

### 自適應資源分級（支援 Linux `cgroup` v1/v2）
自動偵測主機與容器的實際可用 RAM 來套用最安全的併發設定（可用 `DEPLOYMENT_PROFILE` 覆寫）：

| 資源等級 | 有效可用記憶體 | 最大機器人數 | Workers | 佇列深度 | 單檔語音上限 | FFmpeg 併發 | Redis 信號量 |
|---|---:|---:|---:|---:|---:|---:|---|
| **Tier-1 (1C/1G)** | `<= 1 GB` | 1 | 1 | 10 | 5 MB | 1 | 停用（本機） |
| **Tier-2S** | `1 – 2 GB` | 3 | 4 | 32 | 10 MB | 最多 2 | 啟用 |
| **Tier-2M** | `2 – 4 GB` | 8 | 6 | 64 | 10 MB | 最多 3 | 啟用 |
| **Tier-2L** | `> 4 GB` | 16 | 8 – 16 | 128 | 10 MB | 最多 4 | 啟用 |

### 可抽換 AI 供應商（雲端或地端皆可）
- **LLM**：**Web 端與 Telegram 端皆可自由抽換** — 支援任一 OpenAI 相容端點（OpenAI / Groq / OpenRouter / DeepSeek）或**免金鑰地端 Ollama / vLLM**（Web 端設 `LLM_API_BASE`；Telegram 端設 `ZEN_API_BASE`），或選用 Google Gemini（`GEMINI_API_KEY`，可額外解鎖即時通話 Live `gemini-live-1`）。
- **STT**：Telegram 端支援 OpenAI Whisper API 或自架 Whisper（`WHISPER_URL`，可從管理台即時熱更新模型與語言）；Web 端麥克風錄音轉錄採用 Gemini 音訊轉文字（選用，需 `GEMINI_API_KEY`）。
- **TTS**：微軟 **Edge-TTS**（免費免金鑰）、**OpenAI TTS**（`TTS_API_BASE` 防 SSRF 檢查）、地端 **Piper**（`.onnx` 防路徑遍歷＋受限 `-threads 1` FFmpeg WAV→MP3 轉碼）與 **Gemini TTS**；支援 `TTS_FALLBACK_PROVIDER=edge|none` 自動備援、`GET /api/bot/tts/probe` 零金鑰可用性探測與純文字優雅降級。

### 縱深防禦安全架構
- **跨語言單一來源 Prompt Injection 防護**：Python 與 TypeScript 共用同一份規則檔（[`injection_rules.json`](telegram-voice-bot/bot/injection_rules.json)），具備 Unicode NFKC 正規化、隱藏／雙向控制字元清除、`<user_message>` 邊界隔離、低優先權 `<operator_persona>` 角色區、參數竄改型別防禦（`server/voiceInputGuard.ts`），以及輸出／串流／日誌機密與系統提示詞哨兵攔截（`AIza...`、`ghp_...`、`sk-...`、Telegram Bot Token、`redis://` 密碼與 PEM 私鑰）。
- **後端強制安全閘道（`server/securityGate.ts`）與 OWASP 加固（`server/owaspHeaders.ts`）**：若 POSIX `.env` 權限非 `0600`、`.env` 被 Git 追蹤、非本機或反向代理未設 32 字元以上高強度 `WEB_API_TOKEN`、或包含禁用 ID `123456`，啟動直接拒絕（`exit 1`）；並強制套用 CSP／HSTS 安全標頭、LLM 輸出 Token 上限與零密鑰設定白名單（`server/runtimeConfigValidation.ts`）。
- **BotGuard、多層速率限制與即時通話 WebSocket 驗證**：全站非 `/health` 路由掛載標準 `express-rate-limit`，並為 `/api/bot/challenge*` 加上每分鐘 12 次獨立限流與每權杖使用限流（每分鐘 60 次／寫入 20 次）、AES-256-GCM 綁定 IP/UA 之 5 分鐘非特權權杖（任何挑戰權杖皆不得略過行為風險評分）、SHA-256 Proof-of-Work 驗證、隱藏表單欄位蜜罐（Form Honeypot）；即時通話採用 **30 秒單次使用、綁定 IP 的通行證**（`POST /api/bot/live-ticket` + `Sec-WebSocket-Protocol` + 同源 `Origin` 驗證），確保 `GEMINI_API_KEY` 絕不離開伺服器。*（注意：BotGuard 僅為低階爬蟲防護，**絕非身分驗證**；公開對外部署務必啟用 `WEB_API_TOKEN` 並搭配 **Cloudflare Turnstile / WAF** 等邊緣防護服務。）*
- **預設介面去敏遮罩與零機密日誌**：介面預設遮罩 `ALLOWED_USER_IDS`、對話 `ID`、氣泡 `uid=***` 與 Redis 端點（`local-redis` / `remote-redis (masked)`）；結構化 JSON 日誌器與 Telegram Bot 錯誤 ring buffer 寫入前一律強制脫敏。
- **部署前基線、OWASP 對照與待辦追蹤**：上線前請核對 [部署前安全與維運自我檢查清單](docs/SECURITY_CHECKLIST.zh-TW.md)、[OWASP Web & LLM 安全合規對照表](docs/OWASP_SECURITY_COMPLIANCE.md) 與 [專案待辦清單（docs/TODO.md）](docs/TODO.md)。

### 內建可觀測性與合規稽核
- **健康與指標端點**：`/health`（存活檢查）、`/ready`（快取式就緒檢查）、`/metrics`（Prometheus v0.0.4 格式，含 `conversation_persistence_errors_total` 與 `tts_fallback_total`）、`/api/bot/runtime-status`（Telegram Bot 即時心跳與去敏錯誤）與即時監控圖表。
- **分散式追蹤**：W3C `traceparent` 貫穿 HTTP → Queue → Worker → STT/LLM/TTS/FFmpeg。
- **供應鏈合規**：內建 CycloneDX 1.5 SBOM 匯出（`/api/observability/sbom`）與 ISO/IEC 27036 供應鏈治理面板。

---

## 測試與驗證指令

```bash
# TypeScript / Web 檢查
npm run lint          # TypeScript 型別檢查
npm run test:guard    # PromptGuard + BotGuard + ClientIP + ActorIdentity 檢查
npm run test:unit     # 單元測試（Node 內建測試執行器）
npm run build         # 編譯正式版 Vite 前端

# 供應鏈惡意套件掃描（零外部相依）
node scripts/check-malicious-packages.mjs

# Python Bot 與橋接層檢查
cd telegram-voice-bot
ruff check . && ruff format --check .
mypy bot/ main.py --ignore-missing-imports
pytest -v --cov=.
```

壓力測試方法與數據請見 [`LOAD_TEST_REPORT.md`](LOAD_TEST_REPORT.md)（[English](LOAD_TEST_REPORT.en.md)）。

---

## 常見問題快速排查

| 常見狀況 | 排查方式 |
| --- | --- |
| 找不到 `node`／`python`／`ffmpeg` | 安裝後請**關閉並重開終端機**，再執行 `npm run doctor` 確認。 |
| 可以打字但無法語音 | 一般語音模式需確認已安裝 `ffmpeg`；瀏覽器在 `http://localhost:3000` 或 HTTPS 需允許麥克風權限。 |
| 出現「未授權」或被拒絕 | 檢查 `.env` 是否已設定 `ALLOWED_USER_IDS`，存檔後重新啟動伺服器。 |
| 遠端存取回傳 401／403 | 非本機尚未設定 `WEB_API_TOKEN` 回 **403**（請於 `.env` 或雲端 Secrets 補設 32+ 字元隨機密碼並重啟）；已設定但未帶／帶錯 Bearer 回 **401**（於網頁跳出的輸入視窗填入該密碼即可，代理後方另需設 `TRUST_PROXY=1`）。 |

---

## 完整文件索引

- [圖解操作手冊（看圖就會用・USER_GUIDE_VISUAL.md）](docs/USER_GUIDE_VISUAL.md)（[English](docs/USER_GUIDE_VISUAL.en.md)）
- [正式版發行安裝指南：Linux](docs/release/INSTALL-LINUX.md) · [Windows 11](docs/release/INSTALL-WINDOWS.md) · [發行驗證與打包安全說明](docs/release/RELEASE_PROCESS.md)
- [部署前安全與維運自我檢查清單](docs/SECURITY_CHECKLIST.zh-TW.md)（[English](docs/SECURITY_CHECKLIST.md)）
- [English README](README.md)
- [Telegram Bot 技術文件](telegram-voice-bot/README.zh-TW.md)（[English](telegram-voice-bot/README.md)）
- [開發者說明](docs/開發者說明.md)（[English](docs/DEVELOPER_GUIDE.en.md)）
- [本機雙平台啟動與開發環境腳本說明](README_LOCAL_RUN.md)（[English](README_LOCAL_RUN.en.md)）
- [安全設計與取捨](docs/安全設計與取捨.md)（[English](docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md)）
- [OpenSpec 規格總索引與架構取捨（ADR）](openspec/README.zh-TW.md)（[English](openspec/README.md)）· [v2.3.1 可抽換 LLM 與安全](openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/design.md) · [待審閱提案：非 LLM 音檔逐字稿](openspec/changes/non-llm-audio-transcription/proposal.md)
- [開發安全規範](docs/開發安全規範.md)（[English](docs/SECURITY_DEVELOPMENT_GUIDELINES.en.md)）
- [測試覆蓋矩陣](docs/測試覆蓋矩陣.md)（[English](docs/TEST_COVERAGE_MATRIX.en.md)）
- [版本更新總表（`VERSION_UPDATE`）](VERSION_UPDATE.md)（[English](VERSION_UPDATE.en.md)）· [變更紀錄（CHANGELOG）](CHANGELOG.zh-TW.md) · [貢獻指南](.github/CONTRIBUTING.zh-TW.md) · [安全回報政策](.github/SECURITY.zh-TW.md)

---

## 參與貢獻與授權

歡迎提交 PR、Issue 與功能建議！請先閱讀 [貢獻指南](.github/CONTRIBUTING.zh-TW.md) 或使用 [Bug 回報](https://github.com/alicia-w-1228/telegram-voice-bot/issues/new?template=bug_report.yml) / [功能許願](https://github.com/alicia-w-1228/telegram-voice-bot/issues/new?template=feature_request.yml) 模板。

如果這個專案對你有幫助，歡迎點一顆 **Star** 支持！本專案採用 [MIT License](LICENSE) 釋出。
