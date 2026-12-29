# Release Packaging, Verification & Security Assurance Guide（發行驗證與打包說明）

> 本文件說明每一版正式發行（GitHub Releases）在發布前自動執行的完整檢查與實機測試流程，同時提供給**下載使用者（驗證檔案真實性）**與**維護者（執行新版發行）**參考。

---

## 一、給下載使用者：發行檔案清單與驗證重點

每一次正式發行（例如 `v2.2.0`）皆由 GitHub Actions（`.github/workflows/release.yml`）全自動從已審查合併的 `main` 分支產出，不經個人電腦手動打包：

| 發行檔案 | 說明 |
|---|---|
| `telegram-voice-bot-vX.Y.Z-linux.tar.gz` | Linux 發行包（含預編譯正式前端 `dist/`、頂層 `INSTALL.md`、`start-linux.sh` 與圖解手冊） |
| `telegram-voice-bot-vX.Y.Z-windows.zip` | Windows 11 發行包（含預編譯正式前端 `dist\`、頂層 `INSTALL.md`、`Start-Windows.bat`、`start-win11.ps1` 與圖解手冊） |
| `SHA256SUMS.txt` | 所有壓縮包與 SBOM 的官方 SHA-256 雜湊校驗清單 |
| `sbom-npm.json` | 前端／Node.js 正式相依套件的 CycloneDX SBOM（不含 devDependencies） |
| `sbom-python.json` | Python 正式相依套件的 CycloneDX SBOM（由 `requirements.lock` 產出） |

### 下載後務必確認的 4 件事
1. **先驗 `SHA256SUMS.txt` 再解壓**：雜湊值只要有任何一字不符，請立刻刪除檔案、切勿執行。
2. **確認檔案來源為官方 GitHub Releases**：切勿從第三方鏡像站或社群轉傳壓縮包下載。
3. **本機環境安全邊界**：預設僅監聽 `127.0.0.1:3000`；Linux 請保持 `.env` 權限 `600`，Windows 請保持僅限目前帳號的 NTFS ACL。
4. **升級請解壓到新資料夾**：僅複製舊版 `.env` 並重新確認權限，切勿把新版直接覆蓋進舊的 `node_modules` 或 `.venv`。

---

## 二、每版發行前自動通過的 4 道品質與安全關卡

由 `.github/workflows/release.yml` 嚴格把關，**任一關卡失敗即自動中止發布**，不會釋出半成品：

1. **關卡 1 — 完整 CI 與安全掃描（`ci`）**
   - Python 3.11 / 3.12 全套 `pytest`、`ruff check`、`ruff format --check`、`mypy`
   - Node.js `npm ci --ignore-scripts`、`npm run lint`、`npm run build`、`npm run test:guard`、`npm run test:unit`
   - 惡意套件鎖檔掃描、相依漏洞檢核與靜態安全分析（CodeQL / Codacy）
2. **關卡 2 — Windows 真實環境啟動與邊界實測（`verify-windows` on `windows-latest`）**
   - PowerShell 官方語法解析驗證 `start-win11.ps1` 零語法錯誤
   - 以 `npm ci --ignore-scripts` + `npm rebuild esbuild` 與 `pip install --require-hashes` 建立乾淨執行環境
   - 設定 NTFS 僅限本人權限之 `.env`、執行 `npm run doctor`
   - 實際啟動正式版伺服器，驗證 `/health`、`/ready`、`/`、`/api/bot/challenge`
   - **負向安全驗證**：確認未通過 BotGuard 的請求回 `403`，以及帶偽造 `X-Forwarded-For` 且無 `WEB_API_TOKEN` 的請求回 `403`
3. **關卡 3 — 乾淨打包、零機密檢查與 SBOM／SHA-256 產出（`release`）**
   - 驗證 Git Tag 位於 `main` 上且版本號與 `package.json` 完全一致
   - 使用 `git archive` 匯出乾淨原始碼樹（不夾帶任何未追蹤或本機機密檔）並檢查兩個壓縮包**零 `.env` 外洩**
   - 產出 `sbom-npm.json`、`sbom-python.json` 與 `SHA256SUMS.txt`
4. **關卡 4 — Linux 發行壓縮包真實解壓啟動實測（Smoke Test）**
   - 在乾淨暫存目錄驗證 `sha256sum -c SHA256SUMS.txt` 並實際解壓剛打包好的 `telegram-voice-bot-vX.Y.Z-linux.tar.gz`
   - 驗證頂層 `INSTALL.md`、`docs/USER_GUIDE_VISUAL.md`、`dist/index.html`、`start-linux.sh` 皆存在且語法正確
   - **負向安全閘門實測**：
     - `.env` 設為 `chmod 644` 時，確認伺服器**拒絕啟動**並回報 `env_file_permissions`
     - `HOST=0.0.0.0` 且未設 `WEB_API_TOKEN` 時，確認伺服器**拒絕啟動**並回報 `non_loopback_missing_web_token`
   - 設為合法 `chmod 600` 後確認 `npm run doctor` 與正式伺服器健康就緒

---

## 三、維護者發行步驟檢查清單

發布新版本（例如 `v2.3.0`）前請依序確認：

1. 確認所有變更已透過 PR 通過 CI、CodeQL 與 Codacy 並合併至 `main`。
2. 更新 `package.json`、`package-lock.json`、`CHANGELOG.md` 與 `docs/release/INSTALL-{LINUX,WINDOWS}.md` 中的版本號。
3. 確認文件與實際程式碼一致（包含 `README.md`、`README.zh-TW.md` 與圖解手冊 `docs/USER_GUIDE_VISUAL.md`）。
4. 於 `main` 最新 commit 建立並推送對應版本 Tag：
   ```bash
   git tag -a v2.3.0 -m "Release v2.3.0"
   git push origin v2.3.0
   ```
5. 等待 GitHub Actions `Release` 工作流程四道關卡全部轉綠後，前往 GitHub Releases 確認兩個平台壓縮包、`SHA256SUMS.txt` 與兩份 SBOM 皆已附上。
