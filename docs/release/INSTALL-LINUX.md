# Telegram & Web AI Voice Bot — Linux 安裝與安全啟動指南

> **繁體中文** · [English Quick Steps](#english-quick-steps)
> 本文件隨 **Linux 發行封裝包** 一起提供，每一個步驟皆與實際啟動腳本 `./start-linux.sh` 完全一致。

---

## 安裝前先確認：為什麼這個安裝流程能保護你的電腦？

1. **SHA-256 檔案指紋驗證**：解壓前先比對官方 `SHA256SUMS.txt`，確認下載檔案未被竄改。
2. **拒絕執行第三方安裝腳本**：腳本只使用 `npm ci --ignore-scripts` 與 `pip install --require-hashes -r telegram-voice-bot/requirements.lock`，不執行未驗證的 postinstall 腳本。
3. **本機限定監聽（`127.0.0.1`）**：預設只綁定本機 `127.0.0.1:3000`，區網與外網電腦**完全連不上**，不會被外部掃描入侵。
4. **金鑰零明文、權限 `600`**：`GEMINI_API_KEY` 在終端機**隱藏輸入**並寫入本機 `.env`，自動設定 `chmod 600 .env`（僅你本人可讀寫），且前端網頁完全看不到金鑰。
5. **預設拒絕陌生身分（Fail-Closed）**：未列入 `ALLOWED_USER_IDS` 的請求會被直接拒絕。

---

## 步驟 1：事前準備（只需裝一次）

請確認系統已安裝 **Node.js 22+**、**Python 3.11+** 與 **ffmpeg**：

```bash
# Ubuntu / Debian 範例
sudo apt update && sudo apt install -y python3 python3-venv ffmpeg curl
```

- **Node.js 22 LTS 以上**：https://nodejs.org/（確認 `node -v` 顯示 `v22.x` 或更新）
- **免費 Gemini API Key**：前往 https://aistudio.google.com/apikey 建立（免費額度即可使用）

---

## 步驟 2：驗證下載檔案的 SHA-256（防竄改）

將 `telegram-voice-bot-v2.0.0-linux.tar.gz` 與 `SHA256SUMS.txt` 放在同一個資料夾，執行：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

看到 `telegram-voice-bot-v2.0.0-linux.tar.gz: OK` 代表檔案完整無竄改。

---

## 步驟 3：解壓縮並啟動

```bash
tar -xzf telegram-voice-bot-v2.0.0-linux.tar.gz
cd telegram-voice-bot-v2.0.0-linux
chmod +x ./start-linux.sh
./start-linux.sh
```

首次執行時腳本會依序自動完成：
1. 檢查 Node.js 22+、Python 3.11+、ffmpeg。
2. 以 `npm ci --ignore-scripts` 安全安裝 Node 相依套件。
3. 建立獨立虛擬環境 `telegram-voice-bot/.venv` 並以 `--require-hashes` 安裝正式版 Python 套件。
4. 建立本機 `.env`（`chmod 600`），請你**隱藏輸入 `GEMINI_API_KEY`**。
5. 請你輸入 **`ALLOWED_USER_IDS`**（輸入你的純數字 Telegram User ID，或任意自訂正整數例如 `10001`；若直接按 Enter 略過，Web Bot 會維持預設拒絕，但「即時通話 Live」仍可使用）。
6. 直接以內建編譯好的正式前端（`dist/`）啟動伺服器於 `http://localhost:3000`。

> **低記憶體（<= 1 GB RAM）VPS 說明**：若偵測到主機可用記憶體 <= 1 GB，腳本會自動切換為 **1C/1G 保護模式**，僅啟動單一低耗能 Telegram Bot（請先設定 `telegram-voice-bot/.env`）。

---

## 步驟 4：打開瀏覽器開始使用

用 Chrome / Edge / Firefox 開啟：**`http://localhost:3000`**

- **即時通話 Live 分頁**：點選聲線 → 按 **「開始即時語音通話」** → 允許麥克風權限即可直接雙向即時對話（支援隨時插話打斷與雙語字幕）。
- **Web Bot 分頁**：支援文字聊天、麥克風語音辨識、多輪記憶與 Edge-TTS / Gemini TTS 語音回覆。

隨時可執行環境與安全健檢（絕不印出金鑰明文）：

```bash
npm run doctor
```

---

## 步驟 5：安全維護提醒（不要做這些事）

- **不要把 `.env` 傳給別人或截圖公開**。
- **不要隨便把 `HOST` 改成 `0.0.0.0`**：只有當你真的需要從別台裝置遠端連線時才修改，而且修改前**必須**先在 `.env` 設定 32 位元組隨機 `WEB_API_TOKEN`（例如 `openssl rand -hex 32`）並掛載 HTTPS 反向代理，詳見 `docs/SECURITY_CHECKLIST.md`。

---

## English Quick Steps

1. Verify checksum: `sha256sum -c SHA256SUMS.txt --ignore-missing`
2. Extract & run:
   ```bash
   tar -xzf telegram-voice-bot-v2.0.0-linux.tar.gz
   cd telegram-voice-bot-v2.0.0-linux
   chmod +x ./start-linux.sh && ./start-linux.sh
   ```
3. Enter your `GEMINI_API_KEY` (masked input, saved with `chmod 600 .env`) and a numeric `ALLOWED_USER_IDS`.
4. Open `http://localhost:3000` (bound strictly to `127.0.0.1` by default). Run `npm run doctor` anytime for preflight & security diagnostics.
