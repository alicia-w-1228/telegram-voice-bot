# 專案待辦與改善追蹤清單（TODO）

> 🌐 **語言**：[English](./TODO.en.md) | **繁體中文**

> 本清單由逐檔比對全專案 Markdown 文件與現行程式碼後彙整建立，包含已立即完成打勾之項目（含完成日期）與尚未執行之待辦事項（供後續排程推進）。
> **最後盤點日期**：`2026-12-30`

---

## 一、已完成項目（已打勾並標註完成日期）

- [x] **修復 GitHub CodeQL 開放安全警報（Critical ×4 參數竄改、High 速率限制與不完整 URL 檢查）** — `完成日期：2026-12-29`（PR #100，`server/voiceInputGuard.ts`、`express-rate-limit`、`githubUrlAndTreeUtils.ts`）
- [x] **底層效能與穩定性優化（JSZip 延遲載入、Redis 唯讀健康探測與伺服器 TIME 租約、Observability 防 Slowloris、損毀狀態自動備份、`httpx` 自適應連線池）** — `完成日期：2026-12-29`（PR #99）
- [x] **前端與 Compliance 介面全面去敏遮罩並重截 7 張無敏感資訊操作圖** — `完成日期：2026-12-29`（PR #101、`BotLiveConsole.tsx`、`server.ts`、`SystemResourcesPanel.tsx`、`sbomAndSupplierService.ts`）
- [x] **建立「看圖就會用」圖解操作手冊 `docs/USER_GUIDE_VISUAL.md`** — `完成日期：2026-12-29`（PR #101，並隨 `v2.2.0` 壓縮包一同打包）
- [x] **關閉輸出／日誌遮罩已知缺口（補齊 Telegram Bot Token 與 `redis://` URL 密碼遮罩）** — `完成日期：2026-12-29`（PR #102、`promptGuard.ts`、`observability.ts`）
- [x] **補齊高優先級安全模組 TDD 測試（Web BotGuard 與 Observability，Node 測試增至 127 項、全專案 521 項）** — `完成日期：2026-12-29`（PR #102、`tests/unit/bot-guard.test.ts`、`tests/unit/observability.test.ts`）
- [x] **清除最後一處舊模板名稱 `RepoFetch`** — `完成日期：2026-12-29`（PR #101–#102、`index.html`、`src/App.tsx`）
- [x] **發布經 Linux + Windows 雙平台實機 Smoke Test 驗證之正式版 `v2.2.0`** — `完成日期：2026-12-29`（含 `SHA256SUMS.txt` 與 CycloneDX SBOM）
- [x] **逐檔開啟比對全專案 Markdown 文件並修正所有與程式不相符之處** — `完成日期：2026-12-29`
- [x] **移除 `Email / ZIP` 分頁、Gmail／Firebase OAuth 服務與後端專案 ZIP 動態打包端點** — `完成日期：2026-12-29`（PR #104，刪除 `EmailDeliveryPanel.tsx`、`gmail.ts`、`googleAuth.ts`，卸載 `firebase` 精簡 147 個套件）
- [x] **補齊雙平台發行安裝注意事項、發行驗證說明與 SemVer／Pre-release／每週定頻發版規範** — `完成日期：2026-12-29`（PR #105–#106，`docs/release/INSTALL-{LINUX,WINDOWS}.md`、`docs/release/RELEASE_PROCESS.md`、`.github/workflows/release.yml`）
- [x] **修復 Issue #107（`npm start` 改用 `tsx server.ts`、將 `tsx` 移入 `dependencies` 並加入 CI 啟動煙霧測試）** — `完成日期：2026-12-29`（PR #108）
- [x] **拍板 Issue #22 與 `Spec_bot_management_web.md` 路線（ADR-01）**：正式決議由現有 **Node/Express + React + Python** 完成動態管理後台與熱重載，建立 OpenSpec `openspec/changes/align-issues-22-25-26/` — `完成日期：2026-12-29`（PR #109）
- [x] **補齊 OWASP Web + LLM 對照檢出的 4 項安全強化（CSP/HSTS、`maxOutputTokens`、Python `<user_message>` 邊界標籤＋模型回覆／串流機密與系統提示詞哨兵攔截）** — `完成日期：2026-12-29`（PR #110，`server/owaspHeaders.ts`、`opencode_client.py`）
- [x] **依已核准之 OpenSpec（`align-issues-22-25-26`）完整實作 Issues #26、#25、#22 並通過雙端 TDD 與靜態安全檢查** — `完成日期：2026-12-29`（PR #111、#122、#126）
- [x] **清除 CodeQL 開放警報、移除 `bun.lock`、同步 Python `uv` 雜湊鎖檔與修復雲端預覽／反向代理 WebSocket Origin（Issues #112–#141）** — `完成日期：2026-12-30`（PRs #131, #137, #142–#145）
- [x] **強化 BotGuard（移除 `human` 繞過特權、統一 300s `browser` 權杖、補齊每 IP 12/m 與每權杖 60/m・寫入 20/m HTTP 429 限流，Issue #146）** — `完成日期：2026-12-30`（PR #147）
- [x] **支援 `AQ.` 新格式 Gemini auth key 驗證與跨語言脫敏（Issue #148），並全站補齊 Telegram User ID PII 保護提醒（Issue #150）** — `完成日期：2026-12-30`（PRs #149, #151）
- [x] **達成全站 100% EN ↔ 繁體中文雙語文件對等與發行包頂層雙語 `INSTALL.{md,en.md}`** — `完成日期：2026-12-30`（PR #159）
- [x] **新增可抽換 Web LLM 供應商（`server/llmProvider.ts`：OpenAI 相容／免金鑰地端 Ollama＋防 SSRF 閘門），解除 Google Gemini 鎖定並於全站文件補上「功能 × API 金鑰矩陣」** — `完成日期：2026-12-30`（PR #160，Node 測試增至 170 項、Python 421 項）
- [x] **歸檔 `v2.3.1` 雙語 OpenSpec 變更與 ADR-01～05、補齊 `VERSION_UPDATE`／`CHANGELOG`／`openspec/README` 並起草「不使用 LLM 之音檔逐字稿」待審閱提案** — `完成日期：2026-12-30`（PR #161、PR #162）
- [x] **全面補標 OpenSpec／`VERSION_UPDATE` 數值來源（明確區分 `[實測]`、`[估算／待實測]`、`[設計上限]`、`[Schema 範例]`）並修正 `TODO` 檔案行數為 `wc -l` 實測值** — `完成日期：2026-12-30`（`v2.3.1-rc.8`，純文件異動）

---

## 二、待辦事項（尚未執行，依優先順序排列）

### 高優先（待審閱提案／安全與測試強化）
- [ ] **實作「不使用 LLM 模型之音檔逐字稿轉錄系統」（`openspec/changes/non-llm-audio-transcription/`）** — `提案建立日期：2026-12-30`
  - 狀態：🟡 **`proposed`（待專案擁有者審閱確認 ADR-01～04 後才開始異動程式碼）**。
- [ ] **補齊 Express HTTP 路由層獨立整合測試檔（`tests/unit/server-routes.test.ts`）** — `建立日期：2026-12-29`
  - 說明：目前由實機 E2E 腳本（21 項）與 Release Smoke Test 覆蓋，尚未納入 `npm run test:unit` 每次 PR 自動執行。
- [ ] **補齊 `supplyChainGuard`（ISO 27036／SBOM）與 `GitHub Explorer`（錄製回應）單元測試** — `建立日期：2026-12-29`
  - 說明：消除 `docs/測試覆蓋矩陣.md` 中剩餘的網頁端 ❌ 測試缺口。

### 中優先（程式碼架構重構與實機驗證）
- [ ] **依 `refactory.md` 分批拆分大型檔案 `server.ts`（3,921 行 `[實測]`）與 `BotLiveConsole.tsx`（3,756 行 `[實測]`）** — `建立日期：2026-12-29`
  - 說明：拆成 routes / controllers / services 與 React hooks / 子元件，維持對外 API 與行為 100% 不變（並加回歸測試）。
- [ ] **實機驗證 `DeveloperSetting/setup-dev-linux.sh` 與 `DeveloperSetting/setup-dev-mac.sh`** — `建立日期：2026-12-29`
  - 說明：目前 `start-linux.sh` 與 `start-win11.ps1` 已於 CI 實機驗證，但開發機初始化腳本尚未於獨立實機跑完一輪。
- [ ] **提供去識別化真實語音樣本（`telegram-voice-bot/tests/fixtures/`）以補齊真實 STT / TTS 測試** — `建立日期：2026-12-29`
  - 說明：需由擁有者提供不含個人隱私的測試錄音檔。

### 新專案與可擴充模組規劃
- [ ] **可切換身分驗證模組（Firebase Auth / Supabase Auth 一鍵切換）與新獨立專案「迷你版 LINE 一對一 WebRTC 即時語音通話平台」** — `建立日期：2026-12-29`
  - 說明：待確認要建置於現有專案或新獨立專案，以及是否連線 Google Cloud Starter Tier 自動建立 Firebase 專案部署上線。
