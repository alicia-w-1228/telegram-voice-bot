# Telegram & Web AI Voice Bot — Windows 11 安裝與安全啟動指南

> 🌐 **語言**：[English](./INSTALL-WINDOWS.en.md) | **繁體中文**

> **繁體中文** · [English Quick Steps](#english-quick-steps)  
> 本文件隨 **Windows 發行封裝包** 一起提供（解壓後即為頂層 `INSTALL.md`），每一個步驟皆與實際啟動腳本 `Start-Windows.bat` / `start-win11.ps1` 及 Windows 自動實測流程完全一致。

---

## 安裝前先確認：發行包內含什麼？為什麼安全？

### 官方 GitHub Releases 提供的檔案
| 檔案名稱 | 用途 | 使用者必須下載嗎 |
|---|---|---|
| `telegram-voice-bot-v2.2.0-windows.zip` | Windows 正式發行包（已內建預編譯前端 `dist\` 與圖解手冊，**保證不含任何 `.env` 或金鑰**） | **必須** |
| `SHA256SUMS.txt` | 所有發行檔案的官方 SHA-256 檔案指紋清冊 | **必須（用於驗證未被竄改）** |
| `sbom-npm.json` / `sbom-python.json` | CycloneDX 軟體物料清單（供資安／合規稽核查驗所有相依套件） | 選用 |

### 內建 5 道保護機制
1. **SHA-256 檔案指紋驗證**：解壓前先比對官方 `SHA256SUMS.txt`，確認下載的 ZIP 檔未被竄改。
2. **拒絕執行第三方安裝腳本**：腳本只使用 `npm ci --ignore-scripts`（僅白名單重編 `esbuild`）與 `pip install --require-hashes -r telegram-voice-bot\requirements.lock`，不執行未驗證的 `postinstall` 腳本。
3. **本機限定監聽（`127.0.0.1`）**：預設只綁定 `127.0.0.1:3000`，同一個 Wi-Fi 或外網的駭客**完全連不上**，也不需要打開 Windows 防火牆對外埠口（若跳出 Windows Defender 防火牆提示，直接按「取消」即可，不需開放公用網路）。
4. **金鑰隱藏輸入與 NTFS 專屬權限**：`GEMINI_API_KEY` 使用 PowerShell `Read-Host -AsSecureString` 隱藏輸入並寫入本機 `.env`，自動透過 `icacls` 鎖定僅限你目前登入的 Windows 帳號可讀寫，前端網頁完全看不到金鑰。
5. **預設拒絕陌生身分（Fail-Closed）**：未列入 `ALLOWED_USER_IDS` 的請求會被直接拒絕；任何必要安全項目未完成時，後端會直接拒絕啟動或回傳 `HTTP 403`。

---

## 步驟 1：事前準備（只需裝一次）

請安裝以下三項官方工具（安裝完請**關閉並重開 PowerShell**，確保 `PATH` 生效）：

1. **Node.js 22 LTS 以上**：https://nodejs.org/
2. **Python 3.11 以上**：https://www.python.org/downloads/（安裝畫面務必勾選 **`Add python.exe to PATH`**）
3. **ffmpeg**（在 PowerShell 執行）：
   ```powershell
   winget install Gyan.FFmpeg
   ```
4. **LLM 後端設定（以下 4 種任選其一，不綁定 Google！）**：
   - **方案 A（原生 Anthropic Claude，不需 Google 金鑰）**：在 `.env` 設定 `LLM_PROVIDER=anthropic`、`ANTHROPIC_API_KEY` 與 `ANTHROPIC_MODEL=claude-haiku-5-5`（或 `claude-sonnet-5-6`；選填 `ANTHROPIC_PROMPT_CACHE=true`、`LLM_TIMEOUT_MS=20000`）。
   - **方案 B（任一 OpenAI 相容 API，不需 Google 金鑰）**：在 `.env` 設定 `LLM_PROVIDER=openai`、`LLM_API_BASE`（如 OpenAI `https://api.openai.com/v1`、Groq `https://api.groq.com/openai/v1`）、`LLM_API_KEY` 與 `LLM_MODEL`。
   - **方案 C（地端 Ollama / vLLM，完全免金鑰、零雲端費用）**：在 `.env` 設定 `LLM_PROVIDER=openai`、`LLM_API_BASE=http://127.0.0.1:11434/v1` 與 `LLM_MODEL=llama3.2`（不需填任何 API Key）。
   - **方案 D（Google Gemini，選用；僅「即時通話 Live」與「Web 錄音 Gemini STT」必備）**：至 [Google AI Studio](https://aistudio.google.com/apikey) 或 **Google Cloud Console** 建立 Gemini API **auth key**（支援 `AQ.` 新格式；依 [Google 文件](https://ai.google.dev/gemini-api/docs/api-key)，2026 年 9 月起已拒絕 Standard key）。

| 功能／模式 | 需要 `GEMINI_API_KEY` 嗎？ |
|---|---|
| Web Bot 文字對話 + 免費 Edge-TTS／地端 Piper 語音 | **不需要**（可用原生 Claude／OpenAI 相容／免金鑰 Ollama／Gemini） |
| Telegram Bot（`telegram-voice-bot\.env`） | **不需要**（獨立支援原生 Claude／OpenAI 相容／Ollama + Whisper） |
| **即時通話 Live 分頁（Gemini Live API 雙向串流）**與 Web 錄音 Gemini STT | **需要**（未設僅停用這兩項，不影響 Claude／OpenAI／Ollama 文字對話） |

---

## 步驟 2：驗證下載檔案的 SHA-256（防竄改，務必執行）

開啟 PowerShell 進到「下載」資料夾，計算 ZIP 的 SHA-256 指紋：

```powershell
Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256
```

將輸出的 `Hash` 與官方發布頁的 **`SHA256SUMS.txt`** 內對應欄位比對（大小寫不拘）：
- **完全一致**：可以安心繼續步驟 3。
- **有任何一字不符**：**請立刻刪除該 ZIP 檔、切勿解壓縮或執行**，並改從官方 GitHub Releases 頁面重新下載。

---

## 步驟 3：解壓縮並啟動

1. 對 `telegram-voice-bot-v2.2.0-windows.zip` 按右鍵 → **「全部解壓縮」**（建議解壓到**不含中文空白或過長路徑**的位置，例如 `C:\Apps\telegram-voice-bot`，可避免 Windows 260 字元路徑上限問題）。
2. 進到解壓縮後的 `telegram-voice-bot-v2.2.0-windows` 資料夾，任選以下一種方式啟動：
   - **最簡單**：直接點兩下 **`Start-Windows.bat`**
   - **或用 PowerShell**：
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
     ```

> **Windows SmartScreen 提示說明**：因為開源個人專案尚未購買付費程式碼簽章，首次雙擊 `.bat` 時 Windows SmartScreen 可能會顯示「Windows 已保護您的電腦」。在確認步驟 2 的 **SHA-256 完全吻合**後，點「其他資訊」→「仍要執行」，或改用上方的 PowerShell 指令直接啟動即可。
>
> **安全安裝提醒**：發行包已內建預先編譯完成的正式前端 `dist\`，不需再執行 `npm run build`。若你改採手動安裝套件，**切勿直接執行未加保護的 `npm install`**，請務必使用：
> ```powershell
> npm ci --ignore-scripts
> npm rebuild esbuild
> ```

首次執行時腳本會依序自動完成並由**系統強制檢核**（任何一項未通過都會拒絕啟動）：
1. 檢查 Node.js 22+、Python 3.11+、ffmpeg。
2. 以 `npm ci --ignore-scripts` 安全安裝 Node 相依套件，並僅針對白名單套件執行 `npm rebuild esbuild`。
3. 建立獨立虛擬環境 `telegram-voice-bot\.venv` 並以 `--require-hashes` 安裝正式版 Python 套件。
4. 建立本機 `.env` 並透過 `icacls` 鎖定 NTFS 僅限目前帳號存取：若你已事先在 `.env` 設定 OpenAI 相容 API 或地端 Ollama（`LLM_API_BASE`／`LLM_API_KEY`），腳本會**直接略過 Gemini 金鑰詢問**；否則會以**隱藏輸入**引導填入 `GEMINI_API_KEY`。
5. 請你輸入 **`ALLOWED_USER_IDS`**（**必填**，多人以逗號分隔；系統會自動拒絕留空或禁用範例 ID `123456`）：
   - **敏感資料提醒**：Telegram User ID 屬於敏感的個人識別資料，**請勿 commit 進 Git、貼到 GitHub Issue 或出現在截圖中**。
   - **只用網頁版**：可直接使用自訂本機專用正整數（禁 `123456`），不需填寫真實 Telegram User ID。
   - **查詢自己的 Telegram User ID**：在 Telegram 私訊 `@userinfobot`（或對自己的 Bot 傳一則訊息後，於 Telegram Bot API `getUpdates` 回傳的 `message.from.id` 查看純數字 ID），取得後僅填入本機 `.env`。
6. 自動執行強制安全驗證（`node scripts/doctor.mjs` + 後端 `SecurityGate`）：若非本機監聽缺少 32 字元以上高強度 `WEB_API_TOKEN`、`LLM_API_BASE` 違反防 SSRF 規則、或未完成必要設定，**後端會直接拒絕啟動或回傳 HTTP 403 鎖定操作介面**。
7. 全部通過後，直接以正式版前端（`dist\`）啟動伺服器於 `http://localhost:3000`。

---

## 步驟 4：打開瀏覽器開始使用

用 Chrome 或 Edge 開啟：**`http://localhost:3000`**

- **Web Bot 分頁**：支援文字聊天（OpenAI 相容／免金鑰地端 Ollama／Gemini）、多輪記憶與免費 Edge-TTS／地端 Piper／Gemini TTS 語音回覆（Web 麥克風錄音轉文字 STT 則需 `GEMINI_API_KEY`）。
- **即時通話 Live 分頁（選用，需 `GEMINI_API_KEY`）**：點選聲線 → 按 **「開始即時語音通話」** → 允許麥克風權限即可直接雙向即時對話（支援隨時插話打斷與雙語字幕）。
- **圖解操作手冊**：隨附 `docs\USER_GUIDE_VISUAL.md`（看圖就會用，含去敏實機操作截圖）。

> **瀏覽器麥克風權限與代理伺服器注意事項**：
> - 瀏覽器只會在 **`http://localhost:3000`**（本機）或 **`https://`** 網址下開放麥克風錄音與即時語音。切勿使用明文區網 IP（如 `http://192.168.x.x:3000`），否則瀏覽器會禁用麥克風且後端也會因安全策略拒絕連線。
> - 若你的電腦有設定公司／系統 Proxy，請在 Windows「設定 → 網路和網際網路 → Proxy」確認勾選 **「不要將 Proxy 伺服器用於近端（內部網路）位址」**，避免本機請求被附加 `X-Forwarded-For` 而觸發後端防偽造攔截（HTTP 403）。

隨時可在 PowerShell 執行環境與安全健檢（輸出已自動去敏，絕不印出金鑰明文）：

```powershell
npm run doctor
```

---

## 步驟 5：後端強制安全閘門與常見排錯對照

系統不再只靠文件提醒，以下規則皆由後端程式碼強制檢核並阻擋；若啟動被擋或收到 `HTTP 403`，請對照下表處理：

| 現象／錯誤識別碼 | 原因 | 修正方式 |
|---|---|---|
| `llm_api_base_invalid`（啟動直接退出） | `LLM_API_BASE` 使用非法的協定、含帳密或指向雲端中繼資料／非本機明文 HTTP（防 SSRF） | 遠端端點請改用 `https://`（如 `https://api.openai.com/v1`）；`http://` 僅限本機 `127.0.0.1`／`localhost`（如 Ollama `http://127.0.0.1:11434/v1`） |
| `non_loopback_missing_web_token` 或 `trust_proxy_missing_web_token` | `HOST` 不是 `127.0.0.1` 或設了 `TRUST_PROXY=1`，但沒有 32 字元以上高強度 `WEB_API_TOKEN` | 本機使用請改回 `HOST=127.0.0.1` 並留空 `TRUST_PROXY`；遠端或雲端部署請產生 32-byte（64 字元 hex）高強度隨機密碼（Git Bash：`openssl rand -hex 32`，或 PowerShell：`$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToHexString($b)`）填入 `.env` 或雲端 Secrets 的 `WEB_API_TOKEN`（這不是 Telegram 或 LLM 金鑰） |
| `allowed_user_ids_missing` 或 `allowed_user_ids_banned_default` | 未填 `ALLOWED_USER_IDS` 或使用了禁用範例值 `123456` | 在 `.env`（或雲端 Secrets）填入自己的純數字 Telegram User ID（可私訊 `@userinfobot` 查詢）或網頁版自訂正整數（可多個，以逗號分隔；屬敏感個資請勿外流），並重新啟動 |
| `HTTP 403`（開本機網頁就被擋） | 系統 Proxy 把 `localhost` 繞到外部代理，附加了 `X-Forwarded-For` | 開啟 Windows Proxy 設定的「略過近端位址」選項 |
| `Port 3000` 已被佔用 | 本機其他服務正在使用 3000 埠 | 在 `.env` 設定 `PORT=3001`（維持 `HOST=127.0.0.1`）後重啟 |
| `python` / `ffmpeg` 找不到指令 | 剛安裝完尚未重開視窗，或安裝 Python 時未勾選加入 PATH | 關閉並重新開啟 PowerShell；若仍找不到，重新執行 Python 安裝程式勾選 `Add python.exe to PATH` |
| `esbuild` 執行檔缺失錯誤 | 手動跑了 `npm ci --ignore-scripts` 但漏了重建 `esbuild` | 執行 `npm rebuild esbuild` 後重啟 |

> 若計畫將系統**對外公開或部署到雲端（Cloud Run / AI Studio 等）**，雲端環境不需要建立 `.env` 檔案，請直接於平台 Secrets 設定任一 LLM 後端（`LLM_API_BASE` + `LLM_API_KEY` + `LLM_MODEL` 或 `GEMINI_API_KEY`）、`WEB_API_TOKEN`（`openssl rand -hex 32`）與 `ALLOWED_USER_IDS`（禁 `123456`），並先完整核對隨附的 `docs\SECURITY_CHECKLIST.md`（強制 HTTPS 反向代理、防火牆只開 443、不對外暴露 Redis 6379 與指標 9090）。

---

## 步驟 6：升級新版與防機密外洩注意事項

- **安全升級新版**：請將新版 `.zip` 解壓到**全新的資料夾**，僅把舊資料夾的 `.env` 複製過去，並確認僅限目前帳號存取：
  ```powershell
  icacls .env /inheritance:r /grant:r "${env:USERNAME}:(R,W)"
  ```
  **切勿直接解壓覆蓋舊的 `node_modules` 或 `.venv`**，以免殘留舊版相依套件。
- **回報問題／分享截圖前必查**：**絕對不要**把 `.env`、`telegram-voice-bot\.env`、本機 `live-state.json` 或你的真實 **Telegram User ID**（敏感個人識別資料）commit 進 Git、貼上 GitHub Issue 或出現在截圖中；需要提供診斷資訊時，請貼上 `npm run doctor` 的去敏輸出即可。
- **發行驗證流程透明化**：每一版正式發行在發布前皆自動通過完整 CI、Windows 實機啟動驗證、Linux 發行包解壓實測與負向安全閘門測試，詳見 `docs\release\RELEASE_PROCESS.md`。

---

## English Quick Steps

1. **Verify checksum in PowerShell** (delete immediately if hash mismatches):
   ```powershell
   Get-FileHash .\telegram-voice-bot-v2.2.0-windows.zip -Algorithm SHA256
   ```
   Compare with `SHA256SUMS.txt` from the official GitHub Release page.
2. **Extract & run** (extract to a short path such as `C:\Apps\telegram-voice-bot`; pre-built `dist\` is bundled):
   Double-click `Start-Windows.bat` or run:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
   ```
   *(If installing dependencies manually, always run `npm ci --ignore-scripts` followed by `npm rebuild esbuild` instead of plain `npm install`.)*
3. **Complete mandatory security prompts**: Configure any LLM backend (pre-set `LLM_API_BASE` + `LLM_API_KEY` for OpenAI/Groq/Ollama in `.env` to skip the Gemini prompt, or enter `GEMINI_API_KEY` when prompted — required only for Live Voice & Web Gemini STT) and a non-empty numeric `ALLOWED_USER_IDS` (`123456` is rejected; for Web-only usage you may use any custom positive integer, or look up your Telegram User ID via `@userinfobot` / Bot API `getUpdates` `message.from.id`). **Treat your Telegram User ID as sensitive PII** — never commit it, paste it into issues, or expose it in screenshots. The backend Security Gate automatically blocks startup or AI/voice requests (`HTTP 403`) if any security invariant is unmet.
4. **Open `http://localhost:3000`** (bound strictly to `127.0.0.1` by default; required for browser microphone access). Bypass system proxies for local addresses. Run `npm run doctor` anytime for redacted diagnostics.
5. **Upgrading**: Extract the new release into a fresh directory, copy only `.env`, and re-apply owner-only `icacls`. Never share `.env`, `live-state.json`, or your real Telegram User ID when reporting issues.
