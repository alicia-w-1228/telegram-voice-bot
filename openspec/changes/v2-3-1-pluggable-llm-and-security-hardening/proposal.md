# Proposal: v2.3.1 可抽換 Web LLM、安全防線加固與全站雙語維運治理

> 🌐 **語言**：[English](./proposal.en.md) | **繁體中文**

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Created**: `2026-12-30`  
> **Status**: `completed`（已實作並合併至 `main @ c42a463`）  
> **Related Issues**: `#113`, `#117`–`#121`, `#125`, `#128`, `#129`, `#132`–`#136`, `#138`, `#140`, `#141`, `#146`, `#148`, `#150`  
> **Related PRs**: `#131`, `#137`, `#142`, `#143`, `#144`, `#145`, `#147`, `#149`, `#151`, `#159`, `#160`

---

## Why

在完成 `align-issues-22-25-26` 後，團隊在 `v2.3.1` 預發行週期中陸續解決了多項實戰安全、相容性與使用者體驗痛點（涵蓋 PR `#131` 至 `#160`）。如果只把改動留在 Git commit 與 PR 留言裡、沒有補齊標準 **OpenSpec 規格與架構取捨（ADR）**，後續協作者與外部審查者將無法快速理解：

1. **為什麼 Web Bot 改成支援 OpenAI 相容／免金鑰 Ollama，卻仍保留 `GEMINI_API_KEY` 給 Live Voice？**
2. **為什麼 BotGuard 移除 `human` 略過評分特權並加上 429 雙層限流，同時強調它「不是身分驗證」？**
3. **為什麼啟動腳本與遮罩規則放行 `AQ.` 金鑰、把 Telegram User ID 列為敏感個資、並要求每一份文件都有完整中英文版與非覆寫式 `preview/v2.3.1-rc.N` 分支？**

下表完整對應本次 `v2.3.1` 週期每一項需求／Issue 與目前 `main` 分支的實作狀態：

| 來源 Issue / 需求 | 主題 | 實作狀態 | 對應 PR / 程式碼落點 |
|---|---|---|---|
| **使用者回饋（反 Google 綁定）** | Web Bot 解除 Google Gemini 鎖定，改為可抽換 OpenAI 相容／免金鑰地端 Ollama，並在文件清楚區分僅 Live Voice 與 Web STT 需 `GEMINI_API_KEY` | ✅ Done | PR `#160`（`server/llmProvider.ts`、`server.ts`、`server/securityGate.ts`、`scripts/doctor.mjs`、`start-*.{sh,ps1}`、`.env.example` 與 5 組雙語文件） |
| **#146** | BotGuard 移除 `human` 特權繞過、全挑戰模式強制 PoW＋HMAC＋非自動化 UA、補齊每 IP 挑戰限流（12/min）與每權杖限流（60/min、寫入 20/min 回 HTTP 429） | ✅ Done | PR `#147`（`server/botGuard.ts`、`tests/unit/bot-guard.test.ts`） |
| **#148** | 啟動腳本正規表示式支援 `AQ.` 新格式 Gemini auth key、補齊 2026 年 9 月停用 Standard key 說明、並在 TS／Python／pre-commit 加入 `AQ.` 機密遮罩 | ✅ Done | PR `#149`（`start-linux.sh`、`start-win11.ps1`、`promptGuard.ts`、`bot/observability.py`、`.githooks/pre-commit`） |
| **#150** | 全站安裝指引與 `.env.example` 統一標示 Telegram User ID 屬敏感 PII、補上 `@userinfobot`／`getUpdates` 查法與網頁專用自訂正整數選項 | ✅ Done | PR `#151`（`.env.example`、`README*.md`、`docs/release/INSTALL-*.md`、`docs/開發者說明.md`） |
| **#138, #140, #141** | 反向代理 WebSocket `Origin` 驗證、拆分 `LIVE_SYSTEM_INSTRUCTION` 與 `BOT_SYSTEM_INSTRUCTION` 防幻覺、文件與實作同步 | ✅ Done | PR `#142`、PR `#144`（`server/live/`、`server/systemInstructions.ts`） |
| **#113, #117–#121, #125, #128, #129, #132–#136** | 雲端預覽（AI Studio / Cloud Run）安全啟動、單一鎖檔（移除 `bun.lock`）、POST 防抖修正、允許名單預設遮罩、Python `uv` 雜湊鎖檔同步 | ✅ Done | PR `#131`、PR `#137`、PR `#144`、PR `#145` |
| **文件雙語與發行治理要求** | 全倉庫 Markdown 文件 100% EN ↔ 繁體中文成對同步、發行包頂層同時內附 `INSTALL.md` 與 `INSTALL.en.md`、發版前強制推至新版 `preview/v2.3.1-rc.N` 並刪除舊分支（禁止 force-push） | ✅ Done | PR `#143`、PR `#159`（`.github/workflows/release.yml`、62+ 份雙語文件） |

---

## What Changes

本次 OpenSpec 變更正式歸納並定錨三大能力模組，讓任何新加入的貢獻者或 AI 審查工具都能直接從 `openspec/` 讀懂設計規格與取捨：

1. **可抽換 Web LLM 供應商與防 SSRF 閘門（`pluggable-web-llm`）**
   - Web Bot 文字對話可自由切換任一 OpenAI 相容端點（OpenAI / Groq / OpenRouter / DeepSeek）、免金鑰本機 Ollama / vLLM，或 Google Gemini。
   - 強制對 `LLM_API_BASE` 執行 SSRF 檢查（遠端限 `https://`，`http://` 僅限本機 loopback，封鎖雲端 metadata、連結本機位址、URL 帳密與非 HTTP 協定）。
   - 明確切分 `GEMINI_API_KEY` 作用範圍：僅 **Gemini Live Voice（`gemini-live-1`）** 與 **Web 錄音 Gemini STT** 需要，未設定時絕不阻擋 OpenAI／Ollama 文字對話、`npm run doctor` 或 `SecurityGate`。

2. **BotGuard 防爬蟲加固與多層速率限制（`botguard-hardening`）**
   - 移除 `human` 權杖略過行為風險評分的特權路徑，統一為 300 秒 `browser` 範圍權杖。
   - 全模式強制檢查非自動化 User-Agent、HMAC 挑戰簽章與 SHA-256 Proof-of-Work。
   - 補齊每 IP 挑戰發行限流（12 req/min）與每權杖使用限流（60 req/min、寫入型 20 req/min，回 HTTP 429）。
   - 在規格與文件中明文定調：BotGuard 是輕量反爬蟲摩擦層，**絕非身分驗證**，對外公開部署必須搭配 `WEB_API_TOKEN` 與邊緣 WAF / Cloudflare Turnstile。

3. **金鑰格式相容、PII 隱私防線、雙語文件對等與預發行治理（`auth-key-pii-and-bilingual-ops`）**
   - 啟動腳本、安全閘門與跨語言脫敏管線統一支援 `AQ.` 新格式 Gemini auth key 並防洩漏。
   - 將 Telegram User ID 明確歸類為敏感個資（PII），提供純網頁版免填真實 Telegram ID 的替代方案與預設 UI 遮罩。
   - 規範全專案 100% 雙語（EN ↔ 繁體中文）文件成對維護、發行壓縮包雙語 `INSTALL.{md,en.md}` 隨附，以及「開新 `preview/vX.Y.Z-rc.N` 分支＋刪除舊分支、絕不 force-push、未經跨模型驗證不打正式 Tag」的發行紀律。

---

## Affected Capabilities

- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/pluggable-web-llm/spec.md`（[繁體中文](./specs/pluggable-web-llm/spec.zh-TW.md) — **ADDED**）
- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/botguard-hardening/spec.md`（[繁體中文](./specs/botguard-hardening/spec.zh-TW.md) — **ADDED**）
- `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/specs/auth-key-pii-and-bilingual-ops/spec.md`（[繁體中文](./specs/auth-key-pii-and-bilingual-ops/spec.zh-TW.md) — **ADDED**）

---

## Non-Goals（明確不在本次 `v2.3.1` 範圍內）

- **不在 Web 端新增自架 Whisper / OpenAI Audio STT 轉錄管線**：目前 Web 麥克風上傳（`/api/bot/voice*`）仍沿用 Gemini 音訊轉錄，以避免在 `v2.3.1` 修復版膨脹依賴與記憶體；不設 Google Key 的使用者可使用 Web 文字對話＋Edge-TTS／Piper，或使用 Telegram Bot（已內建 OpenAI／自架 Whisper STT）。未來若要讓 Web 麥克風錄音也完全脫離 Gemini，應另開獨立 OpenSpec 變更實作 OpenAI-compatible `/audio/transcriptions` 轉接器。
- **不嘗試以非 Google 模型模擬 Gemini Live API 原生全雙工音訊 WebSocket**：即時通話 Live 分頁依賴 Google 專有的 `gemini-live-1` 雙向 PCM 協定，無法靠一般 REST `/chat/completions` 取代。
- **不把 BotGuard 升級成分散式 Redis WAF 或商用 CAPTCHA 取代品**：單機 1C/1G 場景刻意維持記憶體狀態零依賴；公開對外服務應透過邊緣 CDN（如 Cloudflare Turnstile / WAF）補強。
- **不在此變更中自動打上 `v2.3.1` 正式 Git Release Tag**：依發行治理規範，必須先透過 `preview/v2.3.1-rc.N` 驗證包完成跨模型與實機確認後，才由人工核准建立正式 Tag。
