# 語音小幫手 使用手冊（繁體中文）

> [English README](README.md) | **繁體中文使用手冊** | [Telegram 版技術文件](telegram-voice-bot/README.md) | [開發者說明](docs/開發者說明.md)

這是一個**可以用說話或打字跟 AI 聊天**的開源語音助手，同時提供 **Web 網頁版** 與 **Telegram 機器人版**。所有設定與金鑰都留在你自己的機器上，最低只需要 **1C/1G** 就能穩定運作，也能隨主機資源自動擴充至多機器人高併發架構。

> 這份手冊寫給**沒有技術背景**的人，照著步驟做就能完成。
> 若你是開發者，可以直接使用 `docker compose up -d` 或閱讀 [English README](README.md) 與 [開發者說明](docs/開發者說明.md)。

---

## 目錄

1. [這是什麼？能做什麼？](#1-這是什麼能做什麼)
2. [最快啟動方式：Docker 一行指令](#2-最快啟動方式docker-一行指令)
3. [本機免 Docker 安裝：準備三樣東西](#3-本機免-docker-安裝準備三樣東西)
4. [第一次安裝與啟動](#4-第一次安裝與啟動)
5. [怎麼使用](#5-怎麼使用)
6. [遇到問題怎麼辦](#6-遇到問題怎麼辦)
7. [安全小提醒與已知限制](#7-安全小提醒與已知限制)

---

## 1. 這是什麼？能做什麼？

- **按住麥克風說話**或**直接打字**，AI 會以文字與自然語音回覆你。
- 具備**多輪對話記憶**（輸入 `/reset` 可清除記憶重新開始）。
- 支援**多個機器人同時管理**，各自獨立記憶與語音聲線。
- 內建多層安全防護：Prompt Injection 攔截、輸出金鑰自動遮蔽、AES-256-GCM BotGuard 防惡意機器人與速率限制。
- 內建系統資源監控（Prometheus `/metrics`）、錄音串流診斷與 CycloneDX SBOM 供應鏈稽核面板。

| 分頁 | 用途 | 一般使用者需要嗎 |
| --- | --- | --- |
| **Web Bot** | 文字與語音聊天、多輪記憶、`/reset` 與 `/status`、多機器人切換、錄音串流診斷 | **需要** |
| **即時通話 Live** | Gemini Live API（`gemini-live-1`，支援免費額度）WebSocket 雙向低延遲通話、即時打斷（Barge-in）與雙語字幕 | **推薦試用** |
| **系統資源** | 即時排隊深度、回應延遲、Prometheus 指標與告警設定 | 選用（管理／開發） |
| **Compliance** | ISO/IEC 27036 供應商風險盤點、CycloneDX 1.5 SBOM 匯出 | 選用（合規／稽核） |
| **壓測報告** | 檢視壓力測試圖表與 PDF 報表匯出 | 選用（效能評估） |
| **Email / ZIP** | 打包下載專案 ZIP 或透過 Google 帳號寄送報告 | 選用 |
| **GitHub Explorer** | 貼上 GitHub 網址快速檢視原始碼樹與檔案 | 選用 |

---

## 2. 最快啟動方式：Docker 一行指令

如果你的電腦或伺服器已安裝 [Docker Desktop](https://www.docker.com/products/docker-desktop/)，不需要手動安裝 Node.js、Python 或 ffmpeg：

```bash
git clone https://github.com/alicia-w-1228/telegram-voice-bot.git
cd telegram-voice-bot
cp .env.example .env
# 在 .env 中填入 GEMINI_API_KEY（與 ALLOWED_USER_IDS）
docker compose up -d
```

啟動後打開瀏覽器前往 **`http://localhost:3000`** 即可開始使用。

若要同時啟動 Telegram Bot：

```bash
cp telegram-voice-bot/.env.example telegram-voice-bot/.env
# 填入 TELEGRAM_BOT_TOKEN、ALLOWED_USER_IDS、ZEN_API_KEY、WHISPER_API_KEY
docker compose --profile telegram up -d
```

---

## 3. 本機免 Docker 安裝：準備三樣東西

| 工具 | 用途 | 下載／安裝方式 |
| --- | --- | --- |
| **Node.js**（22 LTS 或更新） | 啟動 Web 介面與 API 伺服器 | https://nodejs.org/ |
| **Python**（3.11 或更新） | 語音合成（Edge-TTS）與 Bot 核心（Windows 安裝時請勾選 **Add python.exe to PATH**） | https://www.python.org/downloads/ |
| **ffmpeg** | 錄音正規化與音訊合併（缺少時僅能打字） | Windows：`winget install Gyan.FFmpeg`<br>Ubuntu/Debian：`sudo apt update && sudo apt install -y ffmpeg python3-venv` |

**取得 Gemini API 金鑰（免費額度可開始測試）**：
1. 登入 https://aistudio.google.com/apikey 並建立 API Key。
2. 金鑰等同密碼，請勿貼到公開網路或截圖外流。

---

## 4. 第一次安裝與啟動

1. 到 [alicia-w-1228/telegram-voice-bot](https://github.com/alicia-w-1228/telegram-voice-bot) 下載或 `git clone` 專案。
2. 在專案資料夾執行一鍵啟動腳本：
   - **Windows 11 (PowerShell)**：
     ```powershell
     powershell -ExecutionPolicy Bypass -File .\start-win11.ps1
     ```
   - **macOS / Linux**：
     ```bash
     chmod +x ./start-linux.sh && ./start-linux.sh
     ```
3. 依提示貼上 `GEMINI_API_KEY`（隱藏輸入為正常現象）。
4. **設定白名單 `ALLOWED_USER_IDS`**：基於安全預設拒絕所有未知來源，請在 `.env` 填入你的純數字 ID（多人以逗號分隔），存檔後重啟。
5. 用 Chrome / Edge 打開 `http://localhost:3000`。

---

## 5. 怎麼使用

- **打字聊天**：輸入文字按 Enter 送出。
- **語音聊天**：點擊麥克風說話（首次需允許瀏覽器麥克風權限）。
- **常用指令**：`/reset`（清除目前對話記憶）、`/status`（查看系統狀態）。
- **環境健檢**：遇到任何啟動問題，請先在終端機執行 `npm run doctor`。

---

## 6. 遇到問題怎麼辦

| 常見狀況 | 排查方式 |
| --- | --- |
| 找不到 `node`／`python`／`ffmpeg` | 安裝後請**關閉並重開終端機**，再執行 `npm run doctor` 確認。 |
| 可以打字但無法語音 | 確認已安裝 `ffmpeg` 且瀏覽器在 `http://localhost:3000` 已允許麥克風權限。 |
| 出現「未授權」或被拒絕 | 檢查 `.env` 是否已設定 `ALLOWED_USER_IDS`，並重新啟動伺服器。 |
| 遠端存取回傳 403 | 非本機直連（或經反向代理）必須在 `.env` 設定 `WEB_API_TOKEN`。 |

若仍無法解決，請附上終端機錯誤訊息（**務必移除 API 金鑰**）至 [Issues 頁面](https://github.com/alicia-w-1228/telegram-voice-bot/issues) 回報。

---

## 7. 安全小提醒與部署前自我檢查

- `.env` 僅存於本機（已列入 `.gitignore`），請勿上傳或分享給他人，並確認檔案權限為 `600`。
- 預設僅監聽本機 `127.0.0.1:3000`；對外開放前請設定 `WEB_API_TOKEN`、`ADMIN_API_TOKEN` 與 HTTPS 反向代理。
- 內建 Prompt Guard、金鑰脫敏與 BotGuard 屬縱深防禦輔助機制，請仍避免在對話中輸入密碼或機敏個資。
- **正式啟用或部署到主機前，請務必逐項核對**：[部署前安全與維運自我檢查清單（SECURITY_CHECKLIST.md）](docs/SECURITY_CHECKLIST.md)。
- 完整技術規格與安全權衡請參閱 [開發者說明](docs/開發者說明.md) 與 [安全設計與取捨](docs/安全設計與取捨.md)。
