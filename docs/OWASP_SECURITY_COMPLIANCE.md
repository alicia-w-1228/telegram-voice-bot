# OWASP Top 10（Web + LLM 2025）安全合規對照報告

> 🌐 **語言**：[English](./OWASP_SECURITY_COMPLIANCE.en.md) | **繁體中文**

> **盤點與補齊日期**：`2026-12-29`  
> **適用範圍**：`telegram-voice-bot` 全棧（Node.js/Express Web 控制台、React 前端、Python Telegram Bot 核心）

---

## 一、OWASP Top 10（Web 應用程式安全基準）

| 項目 | 狀態 | 實作控制措施（對應程式與測試） |
|---|---|---|
| **A01 Broken Access Control** | ✅ 已強化 | Fail-Closed [`server/securityGate.ts`](../server/securityGate.ts)（啟動與執行期強制攔截）、強制 `ALLOWED_USER_IDS`（禁 `123456`）、非本機強制 32+ 字元 `WEB_API_TOKEN`（常數時間比對）、即時通話 30 秒單次 IP 綁定票證＋同源驗證（[`server/live/geminiLiveProxy.ts`](../server/live/geminiLiveProxy.ts)） |
| **A02 Cryptographic Failures** | ✅ 已強化 | AES-256-GCM 綁定 IP/UA 短期權杖、`crypto.randomUUID()`、POSIX `.env` 強制 `0600`、遠端強制 HTTPS `APP_URL`、HTTPS／受信任代理自動送出 **`Strict-Transport-Security` (HSTS)**（[`server/owaspHeaders.ts`](../server/owaspHeaders.ts)） |
| **A03 Injection** | ✅ 已強化 | 無 SQL 查詢面、`spawn()` 全採參數陣列（不用 `shell: true`）、[`server/voiceInputGuard.ts`](../server/voiceInputGuard.ts) 防參數型別混淆、跨語言共享 `injection_rules.json`、React 預設轉義（無 `dangerouslySetInnerHTML`） |
| **A04 Insecure Design** | ✅ 已強化 | Fail-Closed 啟動閘門、三層速率限制（`express-rate-limit` + `checkRateLimit` + Redis Lua）、Observability Slowloris 連線與標頭上限、隱藏表單欄位蜜罐＋IP 隔離 |
| **A05 Security Misconfiguration** | ✅ 已強化 | 關閉 `x-powered-by`，全站回應設定 **`Content-Security-Policy` (CSP)**（正式版 `script-src 'self'; object-src 'none'; frame-ancestors 'none'`）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`（[`server/owaspHeaders.ts`](../server/owaspHeaders.ts) + `tests/unit/owasp-hardening.test.ts`） |
| **A06 Vulnerable & Outdated Components** | ✅ 已強化 | `npm ci --ignore-scripts`、Python `--require-hashes`、`scripts/check-malicious-packages.mjs`、CI `dependency-review` + `pip-audit` + CodeQL + Codacy + CycloneDX SBOM |
| **A07 Identification & Authentication Failures** | ✅ 已強化 | 強制高熵 32+ 字元 Token、單次使用防重放（PoW 挑戰＋Live WS Ticket）、阻擋 Telegram Bot 帳號迴圈 |
| **A08 Software & Data Integrity Failures** | ✅ 已強化 | 發行包與開發腳本全面 SHA-256 校驗、損毀狀態自動備份、GitHub Actions 全鎖定完整 commit SHA |
| **A09 Security Logging & Monitoring Failures** | ✅ 已強化 | 結構化 JSON 日誌＋Prometheus `/metrics`、BotGuard 阻斷與蜜罐統計、日誌遞迴遮罩 API Key／Telegram Token／Redis 密碼 |
| **A10 SSRF** | ✅ 已強化 | Express 唯一本機探測鎖死 `127.0.0.1`、GitHub URL 主機與 owner 正則驗證、模型 ID 白名單正則 |

---

## 二、OWASP Top 10 for LLM Applications（2025 大模型安全基準）

| 項目 | 狀態 | 實作控制措施（對應程式與測試） |
|---|---|---|
| **LLM01 Prompt Injection** | ✅ 雙端同步強化 | Web（[`promptGuard.ts`](../promptGuard.ts)）與 Python（[`opencode_client.py`](../telegram-voice-bot/bot/opencode_client.py)）共用單一 `injection_rules.json`、NFKC 正規化＋去除零寬／雙向隱形字元、**雙端皆以 `<user_message>...</user_message>` 邊界標籤隔離使用者輸入並跳脫標籤逃逸**、語音轉錄後二次過濾 |
| **LLM02 Sensitive Information Disclosure** | ✅ 雙端同步強化 | Web [`sanitizeBotOutput`](../promptGuard.ts) 與 Python [`sanitize_bot_output`](../telegram-voice-bot/bot/opencode_client.py)（含 SSE `chat_stream` 滑動視窗遮罩）全面遮蔽 Gemini／GitHub／OpenAI／Telegram Token、`redis://` 密碼與私鑰；`GEMINI_API_KEY` 永不送至瀏覽器 |
| **LLM03 Supply Chain** | ✅ 已強化 | 官方 API 端點鎖定、模型識別字白名單正則、套件雜湊鎖定與惡意套件掃描 |
| **LLM04 Data & Model Poisoning** | ✅ 已強化 | 對話歷史送進模型前皆重過角色白名單（捨棄偽造 `system`/`tool`）與注入／機密篩檢 |
| **LLM05 Improper Output Handling** | ✅ 已強化 | 模型回覆僅作純文字渲染與字數上限截斷（4,000 字），不進 `eval`／`spawn`／SQL／`innerHTML` |
| **LLM06 Excessive Agency** | ✅ 已強化 | 零 Function Calling／Shell／檔案工具授權（最小權限原則） |
| **LLM07 System Prompt Leakage** | ✅ 雙端同步強化 | Web 與 Python 端皆內嵌 `SYSTEM_POLICY_SENTINEL`（`UNTRUSTED_USER_DATA_BOUNDARY`），一旦偵測模型輸出包含哨兵字串立即整句攔截替換 |
| **LLM08 Vector & Embedding Weaknesses** | ➖ 不適用 | 系統未使用 RAG 或向量資料庫 |
| **LLM09 Misinformation** | ✅ 基礎防護 | STT 嚴格逐字指令與靜音雜訊過濾；非醫療／金融自動決策系統 |
| **LLM10 Unbounded Consumption** | ✅ 雙端同步強化 | Python 端設 `ZEN_MAX_TOKENS`＋Redis 配額＋5–10 MB 音檔上限；Web 端於 Gemini Chat／STT 呼叫明確套用 **`maxOutputTokens`**（`GEMINI_MAX_OUTPUT_TOKENS`，上限鎖定 `64..4096`，預設 `1024`／STT `512`）＋三層速率限制＋Live 4 連線／5 分鐘閒置上限 |
