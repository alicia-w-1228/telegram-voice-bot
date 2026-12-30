# Release Policy, Verification & Security Assurance Guide（發版規則與驗證說明）

> 🌐 **語言**：[English](./RELEASE_PROCESS.en.md) | **繁體中文**

> 本文件定義本專案的**正式發版紀律（發版頻率、語意化版本、Pre-release 測試版規則）**，以及每一版發行在發布前自動執行的完整檢查與實機測試流程，同時供**下載使用者**與**維護者**依循。

---

## 一、發版規則與版本號規範（Release Policy）

為確保每一版正式發行都經過完整驗證，避免零散小改動頻繁發版造成使用者困擾，本專案嚴格遵守以下三項規則：

1. **累積變更、定頻發版（Batch & Weekly Cadence）**
   - 小修正、文件調整與非緊急改善**先合併並累積在 `main`**，集中於一次發行推出。
   - 原則上**每週最多發一版**（除非遇高危資安漏洞或嚴重阻斷故障，才啟動緊急 hotfix patch）。
2. **尚在測試的版本一律標記為 Pre-release**
   - 仍在實機驗證或公開試測階段的版本，Tag 與 `package.json` 版本號**必須加上預發佈後綴**（例如 `v2.3.0-rc.1`、`v2.3.0-beta.1`、`v2.3.0-alpha.1`）。
   - `.github/workflows/release.yml` 會自動識別含 `-alpha.*` / `-beta.*` / `-rc.*` 的 Tag，將該發行標記為 GitHub **`Pre-release`**（且**不覆蓋**最新正式版 `Latest` 標籤），待驗證全數通過後才發布正式版（例如 `v2.3.0`）。
3. **嚴格遵守語意化版本（Semantic Versioning, `vMAJOR.MINOR.PATCH`）**

| 版號升法 | 範例 | 適用情境 |
|---|---|---|
| **Patch（修訂號 +1）** | `2.2.0` → **`2.2.1`** | 修 Bug、安全弱點修補、效能小優化、文件／安裝腳本修正（完全向下相容） |
| **Minor（次版號 +1）** | `2.2.0` → **`2.3.0`** | 新增向下相容的新功能（例如持久化對話記憶、可切換 TTS、動態熱重載、可切換 Auth 模組） |
| **Major（主版號 +1）** | `2.x.x` → **`3.0.0`** | 不相容的架構重構、API 或環境設定破壞性變更 |
| **Pre-release（測試版）** | `2.3.0-rc.1` / `2.2.1-beta.1` | 尚在驗證中的候選／測試版（CI 自動標記為 Pre-release） |

> `.github/workflows/release.yml` 已內建正規表示式檢核，不符合 `vX.Y.Z` 或 `vX.Y.Z-{alpha|beta|rc}.N` 格式、不在 `main` 上、或與 `package.json` 版本不符的 Tag 會直接被拒發。

---

## 二、給下載使用者：發行檔案清單與驗證重點

每一次正式發行皆由 GitHub Actions（`.github/workflows/release.yml`）全自動從已審查合併的 `main` 分支產出，不經個人電腦手動打包：

| 發行檔案 | 說明 |
|---|---|
| `telegram-voice-bot-vX.Y.Z-linux.tar.gz` | Linux 發行包（含預編譯正式前端 `dist/`、頂層 `INSTALL.md`、`start-linux.sh` 與圖解手冊） |
| `telegram-voice-bot-vX.Y.Z-windows.zip` | Windows 11 發行包（含預編譯正式前端 `dist\`、頂層 `INSTALL.md`、`Start-Windows.bat`、`start-win11.ps1` 與圖解手冊） |
| `SHA256SUMS.txt` | 所有壓縮包與 SBOM 的官方 SHA-256 雜湊校驗清單 |
| `sbom-npm.json` | 前端／Node.js 正式相依套件的 CycloneDX SBOM（不含 devDependencies） |
| `sbom-python.json` | Python 正式相依套件的 CycloneDX SBOM（由 `requirements.lock` 產出） |

### 下載後務必確認的 4 件事
1. **優先選擇標示 `Latest` 的正式版**：標記為 `Pre-release` 的版本僅供測試，正式使用請下載最新穩定版。
2. **先驗 `SHA256SUMS.txt` 再解壓**：雜湊值只要有任何一字不符，請立刻刪除檔案、切勿執行。
3. **本機環境安全邊界**：預設僅監聽 `127.0.0.1:3000`；Linux 請保持 `.env` 權限 `600`，Windows 請保持僅限目前帳號的 NTFS ACL。
4. **升級請解壓到新資料夾**：僅複製舊版 `.env` 並重新確認權限，切勿把新版直接覆蓋進舊的 `node_modules` 或 `.venv`。

---

## 三、每版發行前自動通過的 4 道品質與安全關卡

由 `.github/workflows/release.yml` 嚴格把關，**任一關卡失敗即自動中止發布**，不會釋出未驗證完成的檔案：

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
   - 驗證 Tag 符合語意化版本格式、位於 `main` 上且與 `package.json` 完全一致；自動判定 Stable 或 Pre-release
   - 使用 `git archive` 匯出乾淨原始碼樹（不夾帶任何未追蹤或本機機密檔）並檢查兩個壓縮包**零 `.env` 外洩**
   - 產出 `sbom-npm.json`、`sbom-python.json` 與 `SHA256SUMS.txt`
4. **關卡 4 — Linux 發行壓縮包真實解壓啟動實測（Smoke Test）**
   - 在乾淨暫存目錄驗證 `sha256sum -c SHA256SUMS.txt` 並實際解壓剛打包好的 `telegram-voice-bot-vX.Y.Z-linux.tar.gz`
   - 驗證頂層 `INSTALL.md`、`docs/USER_GUIDE_VISUAL.md`、`docs/release/RELEASE_PROCESS.md`、`dist/index.html`、`start-linux.sh` 皆存在且語法正確
   - **負向安全閘門實測**：
     - `.env` 設為 `chmod 644` 時，確認伺服器**拒絕啟動**並回報 `env_file_permissions`
     - `HOST=0.0.0.0` 且未設 `WEB_API_TOKEN` 時，確認伺服器**拒絕啟動**並回報 `non_loopback_missing_web_token`
   - 設為合法 `chmod 600` 後確認 `npm run doctor` 與正式伺服器健康就緒

---

## 四、維護者發版標準作業流程（SOP）

1. **累積與確認發版時機**：確認本週尚未發版（或為緊急資安 hotfix），所有待發 PR 皆已通過 CI、CodeQL、Codacy 並合併至 `main`。
2. **依語意化版本決定版號**：
   - 修 Bug／文件修正 → 升 Patch（例：`2.2.1`）
   - 新增功能 → 升 Minor（例：`2.3.0`）
   - 尚待實機試測 → 先發 Pre-release（例：`2.3.0-rc.1`）
3. **透過 PR 更新版本、建置打包並推上預發行驗證分支（發版前強制跨模型驗證閘門）**：
   - 同步更新 `package.json`、`package-lock.json`、`CHANGELOG.md`、`CHANGELOG.zh-TW.md`、`VERSION_UPDATE.md`、`VERSION_UPDATE.en.md`、`telegram-voice-bot/VERSION_UPDATE.{md,en.md}` 與 `docs/release/INSTALL-{LINUX,WINDOWS}.{md,en.md}`，完成本機全套測試與正式建置驗證（`npm run build`、`npm run test:unit`、`npm run test:guard`、`pytest`）。
   - **預發行封裝包與分支紀律（禁止 force-push）**：
     - 兩個平台封裝包（Linux `.tar.gz` 與 Windows `.zip`）頂層皆須同時內附 **`INSTALL.md`（繁體中文）** 與 **`INSTALL.en.md`（English）**，並保證零 `.env` 或機密檔。
     - 每次重新打包預發行測試檔時，**一律開立遞增的新分支（例如 `preview/v2.3.1-rc.6` → `preview/v2.3.1-rc.7`）並刪除被取代的舊分支，嚴禁對舊預發行分支執行 `git push -f`**，以保留清晰可追蹤的審核歷史。
     - 主動通知專案維護者（附上 `main` Commit SHA、新預發行分支連結與 `SHA256SUMS.txt`），讓維護者交由其他 AI 模型或獨立環境實測運行。
   - **必須等維護者確認外部驗證無誤並明確同意放行後，才能進入步驟 4 推 Tag 正式發版。**
4. **放行後再推 Tag**：
   - 測試版（自動標為 Pre-release）：
     ```bash
     git tag -a v2.3.1-rc.1 -m "Pre-release v2.3.1-rc.1"
     git push origin v2.3.1-rc.1
     ```
   - 正式穩定版（確認測試版與 4 道關卡皆無問題後）：
     ```bash
     git tag -a v2.3.1 -m "Release v2.3.1"
     git push origin v2.3.1
     ```
5. **驗證發行頁**：等待 GitHub Actions `Release` 工作流程 4 道關卡全部通過後，前往 GitHub Releases 確認 `Pre-release`／`Latest` 標記正確，且兩個平台壓縮包、`SHA256SUMS.txt` 與兩份 SBOM 皆完整附上。
