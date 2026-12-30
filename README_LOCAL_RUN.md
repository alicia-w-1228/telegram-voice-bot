# Web Voice Bot — Windows 11 / Linux 雙平台完整專案

> 🌐 **語言**：[English](./README_LOCAL_RUN.en.md) | **繁體中文**

本專案整合 React + Express 前端與強化版 Python `telegram-voice-bot` 核心，**同一套程式碼同時支援 Windows 11 與 Linux**，且已移除所有個人信箱與本地 Firebase 金鑰設定，可直接推上 GitHub（`.github/workflows/ci.yml` 路徑已同步修正）。

---

## 資料夾結構

```text
telegram-voice-bot/
├── .github/                # GitHub Actions CI、CodeQL、無狀態 AI PR Review
├── Dockerfile              # Web 控制台多階段非 root 容器映像檔
├── docker-compose.yml      # 一鍵啟動 Web + Redis（含 --profile telegram）
├── package.json            # Node.js / Vite / Express（跨平台 clean 指令）
├── server.ts               # Express + 可抽換 LLM（OpenAI 相容／地端 Ollama／Gemini）+ ffmpeg + express-rate-limit
├── server/                 # 可抽換 LLM 供應商 (llmProvider.ts)、安全閘道 (securityGate.ts)、輸入型別防禦 (voiceInputGuard.ts)、RFC 6455 Gemini Live 代理 (live/)
├── bot_bridge.py           # 跨平台 Python 核心橋接（UTF-8 / Windows+Linux）
├── .env.example            # 環境變數範本（零真實金鑰）
├── Start-Windows.bat       # Windows 雙擊啟動器（自動呼叫 start-win11.ps1）
├── start-win11.ps1         # Windows 11 一鍵啟動腳本（含強制安全驗證）
├── start-linux.sh          # Linux / macOS 一鍵啟動腳本（含強制安全驗證）
├── docs/                   # 圖解操作手冊、安全設計、開發規範、測試覆蓋矩陣與待辦清單
├── src/                    # Web Voice Bot 網頁前端（含「即時通話 Live」等 7 個分頁與預設遮罩保護）
└── telegram-voice-bot/     # Python 核心與 420+ 項自動化測試（根目錄另有 150+ 項 Node 測試，最新數量見 CI）
```

> **不綁定 Google 金鑰**：若要用 **OpenAI / Groq / OpenRouter / DeepSeek** 或**免金鑰地端 Ollama**（`LLM_API_BASE=http://127.0.0.1:11434/v1`），只要先在 `.env` 填好 `LLM_API_BASE`（與遠端用 `LLM_API_KEY`），啟動腳本就會直接略過 Gemini 金鑰詢問；**僅「即時通話 Live」分頁與「Web 錄音 Gemini STT」需要 `GEMINI_API_KEY`**。

---

## 方式 A：Windows 11 執行步驟（PowerShell）

1. 安裝必備工具：Node.js 22+、Python 3.11+（勾選 Add to PATH），以及 ffmpeg：
   ```powershell
   winget install Gyan.FFmpeg
   ```
   （安裝後請重開一個新的 PowerShell 視窗）
2. 進到專案資料夾，直接點兩下 **`Start-Windows.bat`**，或執行一鍵啟動腳本：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
   ```
3. 首次執行若 `.env` 尚未設定 `LLM_API_BASE`／`LLM_API_KEY`（OpenAI 相容或免金鑰地端 Ollama），腳本會自動以**隱藏輸入**引導設定 `GEMINI_API_KEY`（Google AI Studio 或 Google Cloud Console 建立之 auth key；僅即時通話 Live 與 Web 錄音 Gemini STT 必備），並要求填入純數字 `ALLOWED_USER_IDS`（禁止留空或 `123456`；只用網頁版可填自訂正整數，Telegram User ID 可私訊 `@userinfobot` 或檢視 Bot API `getUpdates` 的 `message.from.id` 查詢，屬敏感個資請勿 commit、貼 Issue 或截圖），同時鎖定 `.env` NTFS 專屬權限與執行後端安全閘道驗證。
4. 瀏覽器開啟 **http://localhost:3000**（新手操作可搭配 [docs/USER_GUIDE_VISUAL.md](docs/USER_GUIDE_VISUAL.md)）。

---

## 方式 B：Linux 執行步驟（Bash）

1. 安裝必備工具（Ubuntu / Debian 範例）：
   ```bash
   sudo apt update && sudo apt install -y ffmpeg python3-venv
   ```
2. 進到專案資料夾，執行一鍵啟動腳本：
   ```bash
   chmod +x ./start-linux.sh && ./start-linux.sh
   ```
3. 首次執行會自動建立 `.env`（並強制設定 `chmod 600`）：若已事先設定 `LLM_API_BASE`／`LLM_API_KEY`（OpenAI 相容或免金鑰 Ollama）會略過 Gemini 金鑰詢問；否則依提示隱藏輸入 `GEMINI_API_KEY`（僅即時通話 Live 與 Web 錄音 Gemini STT 必備）與必填的純數字 `ALLOWED_USER_IDS`（只用網頁版可填自訂正整數；Telegram User ID 可私訊 `@userinfobot` 或看 Bot API `getUpdates` 查詢，屬敏感個資請勿 commit、貼 Issue 或截圖），通過後端安全閘道驗證後即可啟動。
4. 本機瀏覽器開啟 **http://localhost:3000**（若部署於遠端 Linux IP，必須設定 32 字元以上高強度 `WEB_API_TOKEN` 並掛載 HTTPS 以啟用麥克風權限）。

## 🛠️ 開發環境與資安防護一鍵建置（DeveloperSetting）

專案內建跨平台自動化配置腳本，可一鍵安裝 **Gitleaks**、**Node.js LTS**、**SonarQube for IDE**，並自動掛載 **Git Pre-commit Hook** 防止敏感資料外洩。

> 安全說明：腳本不會執行任何未驗證的遠端程式。Linux 會下載**固定版本**的 Gitleaks 並驗證 SHA-256（可用環境變數 `GITLEAKS_SHA256` 提供你自己取得的雜湊，驗證更嚴格）；macOS 需**先自行安裝 Homebrew**（https://brew.sh）；Windows 的 SonarQube for IDE 需從 Visual Studio 擴充功能管理員**手動安裝**。

### 1. 執行方式（Windows 請先關閉 Visual Studio 再執行）
* **Windows 10 / 11（Visual Studio 2022 / 2026）**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\DeveloperSetting\setup-dev-win10orabove-visualstudio.ps1
  ```
* **Linux（Ubuntu / Debian / Fedora / Arch）**：
  ```bash
  chmod +x ./DeveloperSetting/setup-dev-linux.sh && ./DeveloperSetting/setup-dev-linux.sh
  ```
* **macOS（Apple Silicon & Intel）**：
  ```bash
  chmod +x ./DeveloperSetting/setup-dev-mac.sh && ./DeveloperSetting/setup-dev-mac.sh
  ```

### 2. 執行前完整性驗證（SHA-256）
執行腳本前，建議先計算本機檔案的 SHA-256 指紋並核對是否與下列基準一致：
* `setup-dev-win10orabove-visualstudio.ps1`：`4695255a5384df31f31ce775df5b002b904d6d430d835b365b5d7bff548289e5`
* `setup-dev-linux.sh`：`bd8f67ab2ffd84100e9d5ed8a94cb6e7593fd6aeceda0b6436a055364ecc1895`
* `setup-dev-mac.sh`：`d77a7389269acba90dbdbd1871402d5442029d523c1cb35f7645625938b9b048`

驗證指令：
* **Windows**：`Get-FileHash .\DeveloperSetting\* -Algorithm SHA256 | Format-List`
* **Linux**：`sha256sum ./DeveloperSetting/*.sh`
* **macOS**：`shasum -a 256 ./DeveloperSetting/*.sh`
