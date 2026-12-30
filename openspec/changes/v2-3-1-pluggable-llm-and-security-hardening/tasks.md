# Tasks: v2.3.1 可抽換 Web LLM、安全防線加固與全站雙語治理

> 🌐 **語言**：[English](./tasks.en.md) | **繁體中文**

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Workflow**: OpenSpec `spec-driven`（每項任務皆對應能力規格、單元／安全測試、PR 與完成日期）

---

## Phase 1: BotGuard 加固與多層限流（Capability: `botguard-hardening` · Issue #146）
- [x] **1.1** 於 `server/botGuard.ts` 移除 `human` 權杖略過行為風險評分特權，統一 300 秒 `browser` 範圍並於全挑戰模式強制檢查非自動化 UA、HMAC 簽章與 SHA-256 PoW（PR `#147` · `完成日期：2026-12-30`）。
- [x] **1.2** 新增每 IP 挑戰發行限流（12 req/min）與每權杖使用限流（60 req/min、寫入型 20 req/min，回傳 HTTP 429）（PR `#147` · `完成日期：2026-12-30`）。
- [x] **1.3** 擴充 `tests/unit/bot-guard.test.ts` 覆蓋非特權評分、429 挑戰與寫入限流，並於文件明確標註 BotGuard 為反爬蟲摩擦層、建議公開部署搭配 `WEB_API_TOKEN` 與 Cloudflare Turnstile / WAF（PR `#147` · `完成日期：2026-12-30`）。

## Phase 2: `AQ.` 金鑰相容、PII 保護與鎖檔衛生（Capability: `auth-key-pii-and-bilingual-ops` · Issues #148, #150, #128–#141）
- [x] **2.1** 更新 `start-linux.sh` 與 `start-win11.ps1` 正規表示式（`^[A-Za-z0-9._-]{20,}$`）接受 `AQ.` 新格式 Gemini auth key，並於 TS／Python／`.githooks/pre-commit` 補齊 `AQ.` 脫敏與阻擋規則（PR `#149` · `完成日期：2026-12-30`）。
- [x] **2.2** 於 `.env.example`、`README*.md`、`docs/release/INSTALL-*.md` 與開發者文件統一補上 Telegram User ID 敏感個資（PII）警告、`@userinfobot`／`getUpdates` 查詢方法與純網頁自訂正整數選項（PR `#151` · `完成日期：2026-12-30`）。
- [x] **2.3** 完成反向代理 WebSocket `Origin` 驗證、`LIVE_SYSTEM_INSTRUCTION` 與 `BOT_SYSTEM_INSTRUCTION` 拆分防幻覺、移除 `bun.lock` 並同步 Python `uv` 雜湊鎖檔，全數補齊回歸測試（PRs `#131`, `#137`, `#142`, `#144`, `#145` · `完成日期：2026-12-30`）。
- [x] **2.4** 補齊全倉庫 100% EN ↔ 繁體中文雙語文件（含頂部雙向切換列與 0 斷鏈驗證），並更新 `.github/workflows/release.yml` 讓發行包頂層同時內附 `INSTALL.md` 與 `INSTALL.en.md`（PR `#159` · `完成日期：2026-12-30`）。

## Phase 3: 可抽換 Web LLM 供應商與防 SSRF 閘門（Capability: `pluggable-web-llm` · PR #160）
- [x] **3.1** 建立零外部相依 `server/llmProvider.ts`：實作 `validateLlmApiBaseUrl` 嚴格防 SSRF 驗證、`inspectWebLlmConfig` 多模型偵測（OpenAI 相容／免金鑰地端 Ollama／Gemini）與原生 `fetch` 的 `callOpenAiCompatibleChat`（PR `#160` · `完成日期：2026-12-30`）。
- [x] **3.2** 串接 `server.ts`、`server/securityGate.ts`、`scripts/doctor.mjs`、`start-linux.sh` 與 `start-win11.ps1`：使用 OpenAI 相容／免金鑰 Ollama 時不需 `GEMINI_API_KEY` 即可通過安全閘門與 `doctor`，僅將 Gemini 金鑰限定於即時通話 Live 與 Web Gemini STT（PR `#160` · `完成日期：2026-12-30`）。
- [x] **3.3** 於 `.env.example` 與 5 組完整中英文文件加入「各功能 × API 金鑰需求對照表」與 OpenAI／Groq／Ollama 設定範例（PR `#160` · `完成日期：2026-12-30`）。
- [x] **3.4** 新增 `tests/unit/llm-provider.test.ts` 並擴充 `tests/unit/security-gate.test.ts`（涵蓋免金鑰 Ollama 放行、混合模式、SSRF 攔截與 mock `/chat/completions`）；通過 170/170 Node 測試與 421/421 Python 測試（PR `#160` · `完成日期：2026-12-30`）。

## Phase 4: OpenSpec 規格歸檔與預發行驗證治理
- [x] **4.1** 依 `openspec/config.yaml` 規範補齊本變更之完整雙語 OpenSpec 檔案（`.openspec.yaml`、`proposal.{md,en.md}`、`design.{md,en.md}` 含 ADR-01~ADR-05、3 組 `specs/*/spec.{md,zh-TW.md}` 與 `tasks.{md,en.md}`）（`完成日期：2026-12-30`）。
- [x] **4.2** 於 `README.md`、`README.zh-TW.md`、`docs/安全設計與取捨.md` 與 `docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md` 建立直達 `openspec/changes/` 的索引連結，確保任何貢獻者與審查者都能立即查閱所有變更與設計取捨（`完成日期：2026-12-30`）。
- [x] **4.3** 依非覆寫分支治理規範發布最新預發行封裝包（刪除舊 `preview/v2.3.1-rc.*` 分支、開立遞增新分支），保留正式 `v2.3.1` Tag 待跨模型實測核准後再建立（`完成日期：2026-12-30`）。
