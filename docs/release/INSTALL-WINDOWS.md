# Telegram & Web AI Voice Bot — Windows 11 安裝與安全啟動指南

> **繁體中文** · [English Quick Steps](#english-quick-steps)
> 本文件隨 **Windows 發行封裝包** 一起提供，每一個步驟皆與實際啟動腳本 `Start-Windows.bat` / `start-win11.ps1` 完全一致。

---

## 安裝前先確認：為什麼這個安裝流程能保護你的電腦？

1. **SHA-256 檔案指紋驗證**：解壓前先比對官方 `SHA256SUMS.txt`，確認下載的 ZIP 檔未被竄改。
2. **拒絕執行第三方安裝腳本**：腳本只使用 `npm ci --ignore-scripts` 與 `pip install --require-hashes -r telegram-voice-bot\requirements.lock`，不執行未驗證的 postinstall 腳本。
3. **本機限定監聽（`127.0.0.1`）**：預設只綁定 `127.0.0.1:3000`，同一個 Wi-Fi 或外網的駭客**完全連不上**，也不需要打開 Windows 防火牆對外埠口（若跳出防火牆提示，直接按取消或僅限私人即可）。
4. **金鑰隱藏輸入與 NTFS 專屬權限**：`GEMINI_API_KEY` 使用 PowerShell `Read-Host -AsSecureString` 隱藏輸入並寫入本機 `.env`，自動透過 `icacls` 鎖定僅限你目前登入的 Windows 帳號可讀寫，前端網頁完全看不到金鑰。
5. **預設拒絕陌生身分（Fail-Closed）**：未列入 `ALLOWED_USER_IDS` 的請求會被直接拒絕。

---

## 步驟 1：事前準備（只需裝一次）

請安裝以下三項官方工具（安裝完請**關閉並重開 PowerShell**）：

1. **Node.js 22 LTS 以上**：https://nodejs.org/
2. **Python 3.11 以上**：https://www.python.org/downloads/（安裝畫面務必勾選 **`Add python.exe to PATH`**）
3. **ffmpeg**（在 PowerShell 執行）：
   ```powershell
   winget install Gyan.FFmpeg
   ```
4. **免費 Gemini API Key**：前往 https://aistudio.google.com/apikey 建立（免費額度即可使用）

---

## 步驟 2：驗證下載檔案的 SHA-256（防竄改）

開啟 PowerShell 進到「下載」資料夾，計算 ZIP 的 SHA-256 指紋：

```powershell
Get-FileHash .\telegram-voice-bot-v2.0.0-windows.zip -Algorithm SHA256
```

將輸出的 `Hash` 與官方發布頁的 **`SHA256SUMS.txt`** 內對應欄位比對（大小寫不拘），**完全一致**再解壓縮。

---

## 步驟 3：解壓縮並啟動

1. 對 `telegram-voice-bot-v2.0.0-windows.zip` 按右鍵 → **「全部解壓縮」**（建議解壓到不含空白或過長路徑的位置，例如 `C:\Apps\telegram-voice-bot`）。
2. 進到解壓縮後的 `telegram-voice-bot-v2.0.0-windows` 資料夾，任選以下一種方式啟動：
   - **最簡單**：直接點兩下 **`Start-Windows.bat`**
   - **或用 PowerShell**：
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1
     ```

> 若 Windows SmartScreen 顯示「Windows 已保護您的電腦」（因為開源個人專案沒有付費數位簽章），在確認步驟 2 的 SHA-256 吻合後，可點「其他資訊」→「仍要執行」，或改用上方的 PowerShell 指令直接啟動。

首次執行時腳本會依序自動完成：
1. 檢查 Node.js 22+、Python 3.11+、ffmpeg。
2. 以 `npm ci --ignore-scripts` 安全安裝 Node 相依套件。
3. 建立獨立虛擬環境 `telegram-voice-bot\.venv` 並以 `--require-hashes` 安裝正式版 Python 套件。
4. 建立本機 `.env` 並鎖定 NTFS 權限，請你**隱藏輸入 `GEMINI_API_KEY`**。
5. 請你輸入 **`ALLOWED_USER_IDS`**（輸入你的純數字 Telegram User ID，或任意自訂正整數例如 `10001`；若直接按 Enter 略過，Web Bot 會維持預設拒絕，但「即時通話 Live」仍可使用）。
6. 直接以內建編譯好的正式前端（`dist\`）啟動伺服器於 `http://localhost:3000`。

---

## 步驟 4：打開瀏覽器開始使用

用 Chrome 或 Edge 開啟：**`http://localhost:3000`**

- **即時通話 Live 分頁**：點選聲線 → 按 **「開始即時語音通話」** → 允許麥克風權限即可直接雙向即時對話（支援隨時插話打斷與雙語字幕）。
- **Web Bot 分頁**：支援文字聊天、麥克風語音辨識、多輪記憶與 Edge-TTS / Gemini TTS 語音回覆。

隨時可在 PowerShell 執行環境與安全健檢（絕不印出金鑰明文）：

```powershell
npm run doctor
```

---

## 步驟 5：安全維護提醒（不要做這些事）

- **不要把 `.env` 傳給別人或截圖公開**。
- **不要隨便把 `HOST` 改成 `0.0.0.0`**：預設 `127.0.0.1` 最安全，只有你這台電腦自己能連；若日後真的要對外開放，請先逐項完成 `docs\SECURITY_CHECKLIST.md`（設定長隨機 `WEB_API_TOKEN` 與 HTTPS 反向代理）。

---

## English Quick Steps

1. Verify checksum in PowerShell: `Get-FileHash .\telegram-voice-bot-v2.0.0-windows.zip -Algorithm SHA256` and compare with `SHA256SUMS.txt`.
2. Extract the ZIP and double-click `Start-Windows.bat` (or run `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-win11.ps1`).
3. Enter your `GEMINI_API_KEY` (masked input, saved with owner-only NTFS ACL on `.env`) and a numeric `ALLOWED_USER_IDS`.
4. Open `http://localhost:3000` (bound strictly to `127.0.0.1` by default). Run `npm run doctor` anytime for preflight & security diagnostics.
