# Design & Trade-offs: v2.3.1 可抽換 Web LLM、安全防線加固與全站雙語治理

> 🌐 **語言**：[English](./design.en.md) | **繁體中文**

> **Change ID**: `v2-3-1-pluggable-llm-and-security-hardening`  
> **Implemented Commit**: `main @ c42a463`（PRs `#131`–`#160`）

---

## 1. 架構脈絡與設計目標

本專案維持極簡雙執行期架構（Node.js 22 / Express + React Web 控制台；Python 3.11+ 非同步 Telegram Bot），並以 **Tier-1（1 vCPU / 1 GB RAM、免 Redis）** 作為記憶體硬邊界。

在 `v2.3.1` 週期中，所有改動都遵循三條不妥協原則：

1. **零廠商綁定（No Vendor Lock-In）**：一般文字對話與免費語音回覆（Edge-TTS／地端 Piper）不得強制依賴 Google AI Studio 或單一雲端供應商。
2. **確定性安全防線（Fail-Closed & SSRF-Safe）**：開放自訂 LLM 端點時絕不打開 SSRF 破口；BotGuard 絕不提供任何可繞過風險評分的後門。
3. **透明可稽核（Auditable & Bilingual）**：每一項取捨、限制與金鑰邊界都必須同時存在於程式碼、自動化測試與中英文雙語文件。

---

## 2. 系統架構與信任邊界

```mermaid
flowchart LR
    Browser["瀏覽器前端\n(Web Bot / Live Voice)"] -->|"HTTPS / localhost\nWEB_API_TOKEN (遠端必填)"| Guard["BotGuard + Rate Limits\n12/m 挑戰 · 60/m 權杖 · 20/m 寫入\n(無 human 繞過特權)"]
    Guard -->|"統一 browser 300s 權杖"| Gate["SecurityGate (Fail-Closed)\n.env 0600 · ALLOWED_USER_IDS\nLLM_API_BASE SSRF 檢查"]

    Gate -->|"文字對話 /api/bot/chat"| Router["Web LLM Router\n(server/llmProvider.ts)"]
    Router -->|"LLM_PROVIDER=openai / auto\nSSRF: 僅限 https://"| RemoteLLM["OpenAI / Groq /\nOpenRouter / DeepSeek"]
    Router -->|"SSRF: http:// 僅限\n127.0.0.1 / localhost"| LocalLLM["地端 Ollama / vLLM\n(免雲端金鑰)"]
    Router -->|"LLM_PROVIDER=gemini"| GeminiChat["Google Gemini\n(gemini-3.1-flash-lite)"]

    Gate -->|"選用：即時通話 Live\n/api/bot/live-ws (30s 單次票券)"| LiveProxy["RFC 6455 WS Proxy\n(需 GEMINI_API_KEY +\n反向代理 Origin 驗證)"]
    LiveProxy -->|"專有雙向 PCM 協定"| GeminiLive["Gemini Live API\n(gemini-live-1)"]

    Gate -->|"免費 / 地端語音回覆"| TTS["Edge-TTS / Piper / OpenAI TTS"]
```

### 信任邊界說明
- **邊界 A（瀏覽器 → Express）**：所有 LLM 金鑰（`LLM_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`）嚴格留在伺服器環境變數，前端與 `/api/bot/status` 只回傳 `provider`、`state`、`liveVoiceAvailable` 與去敏提示，**零金鑰外洩**。
- **邊界 B（Express → 上游 LLM 端點）**：`validateLlmApiBaseUrl()` 在**啟動期（`SecurityGate`）與每次請求前（`callOpenAiCompatibleChat`）雙重驗證**，杜絕 SSRF 存取雲端 metadata（`169.254.169.254`、`metadata.google.internal`）或內網明文服務。
- **邊界 C（瀏覽器 → `/api/bot/live-ws`）**：透過 `POST /api/bot/live-ticket` 簽發 30 秒單次 IP 綁定通行證，搭配反向代理友善的同源 `Origin` 檢查（支援 `APP_URL`、`Host`、`X-Forwarded-Host`）與獨立 `LIVE_SYSTEM_INSTRUCTION`。

---

## 3. 架構決策紀錄與取捨（ADRs）

### ADR-01：Web LLM 供應商可抽換與 `auto` 模式優先權（狀態：✅ Accepted · 2026-12-30）

- **問題**：先前 Web Bot 將 `@google/genai` 寫死在 `server.ts`，導致即使 Telegram Bot 早已支援 OpenAI 相容／Ollama，使用者啟動 Web 控制台時仍被迫去 Google AI Studio 申請金鑰。
- **決策**：新增零外部相依的 `server/llmProvider.ts`（採用 Node 22 原生 `fetch`），支援 `LLM_PROVIDER=auto|openai|gemini`、`LLM_API_BASE`、`LLM_API_KEY`、`LLM_MODEL`。
- **`auto` 偵測優先權的刻意取捨**：
  1. 若使用者明確設定本專案專屬變數 `LLM_API_BASE` 或 `LLM_API_KEY` → **優先走 OpenAI 相容／地端 Ollama**，即使同時有 `GEMINI_API_KEY` 也如此（保留 `liveVoiceAvailable = true`，實現「OpenAI/Ollama 跑文字＋Gemini 跑 Live」混合模式）。
  2. 若僅設定環境通用變數 `OPENAI_API_KEY` 且同時存在 `GEMINI_API_KEY` → **維持走 Gemini**，避免開發者主機 shell 原本就匯出 `OPENAI_API_KEY` 而意外改變預期行為。
  3. 若僅有 `OPENAI_API_KEY`（無 `GEMINI_API_KEY`）→ 自動走 OpenAI。
- **拒絕的替代方案**：
  - *引入 LangChain / Vercel AI SDK*：會大幅增加 `node_modules` 攻擊面與供應鏈審核成本；本專案僅需標準 `/chat/completions` JSON 請求，用 80 行原生 `fetch` 可達到零新增依賴與 100% 可測性。
- **1C/1G 記憶體影響**：`~0 MB` **`[架構估算，未經 profiler 實測]`**（新增 npm 套件數為 `0` **`[實測]`**，無常駐連線池）。

---

### ADR-02：`LLM_API_BASE` 嚴格防 SSRF 規則與本機 Ollama 例外（狀態：✅ Accepted · 2026-12-30）

- **問題**：開放使用者自訂 `LLM_API_BASE` 若不做 URL 驗證，在雲端（GCP / AWS / 阿里雲）部署時可能成為 SSRF 跳板，或誤將 API Key 經明文 `http://` 送往公網。
- **決策**：`validateLlmApiBaseUrl()` 實作四道白名單檢查：
  1. 協定僅限 `https:` 與 `http:`（拒絕 `file:`、`gopher:`、`data:` 等）。
  2. 禁止 URL 內嵌帳號密碼（`https://user:pass@...`），強制透過 `LLM_API_KEY` 傳遞。
  3. 封鎖雲端 metadata 與連結本機位址（`169.254.169.254`、`169.254.*`、`metadata.google.internal`、`metadata.goog`、`100.100.100.200`、`169.254.170.2`、`fe80:*`、`0.0.0.0`、`::`）。
  4. `http://` **嚴格僅允許本機 loopback**（`127.0.0.1`、`localhost`、`::1`），讓地端 Ollama / vLLM / LM Studio 免 TLS 即可使用，且允許免填 `LLM_API_KEY`（預設帶無害佔位 `Bearer ollama`）。
- **誠實的失效模式與取捨**：
  - *不放行內網區網明文 HTTP（如 `http://192.168.1.50:11434/v1`）*：雖然少數區網多機自架者需在內網 Ollama 前加裝 Caddy/Nginx HTTPS 或改用 SSH tunnel，但這能防止 SSRF 掃描內網私人網段與明文憑證外洩。
  - *不內建 DNS rebinding 二次解析檢查*：此變數來自高權限 `.env` / 雲端 Secrets（非來自不可信使用者 HTTP 輸入），因此 URL 靜態驗證＋啟動期 fail-closed 已符合單機威脅模型。

---

### ADR-03：`GEMINI_API_KEY` 作用範圍切分與 Web 錄音 STT 暫緩取捨（狀態：✅ Accepted · 2026-12-30）

- **問題**：使用者明確指出「我知道 Gemini Live 一定要 Google Gemini Key，但不希望為了跑一般對話也被迫去 AI Studio 拿金鑰」。
- **決策**：
  - 將 `SecurityGate`、`scripts/doctor.mjs`、`start-linux.sh`、`start-win11.ps1` 與 `/ready` 改為檢查 `inspectWebLlmConfig().state === 'ready'`；只要 OpenAI 相容或免金鑰本機 Ollama 就緒，即放行啟動與 `/api/bot/chat`，僅將 `liveVoiceAvailable` 標記為 `false`。
  - 呼叫 `transcribeVoiceAudio()`（`/api/bot/voice*`）或 `/api/bot/live-ticket` 而無 `GEMINI_API_KEY` 時，回傳明確可執行的繁中錯誤訊息，說明僅該功能需 Google 金鑰、其餘文字對話＋Edge-TTS 照常可用。
- **刻意取捨（為什麼 `v2.3.1` 暫不重寫 Web 麥克風 STT）**：
  - Web 端 `/api/bot/voice*` 目前透過 `@google/genai` 直接送音訊轉文字；若要讓 Web 麥克風也支援自訂 Whisper `/audio/transcriptions`，需要新增 multipart/form-data 上傳與另一組 `STT_API_BASE`／`STT_API_KEY` SSRF 檢查與測試，屬於新功能範疇（minor 版本）。
  - 在 `v2.3.1`（patch 版本）選擇**先誠實、醒目地把「功能 × API 金鑰對照表」寫入全部 11 份檔案**，並告知使用者免 Google 金鑰的兩條現成路徑（Web 文字＋Edge-TTS／Piper，或 Telegram Bot＋Whisper）。

---

### ADR-04：BotGuard 移除 `human` 繞過特權與雙層 429 限流（狀態：✅ Accepted · 2026-12-30，對應 Issue #146）

- **問題**：先前 BotGuard 簽發 `scope: "human"` 權杖後會略過後續行為風險評分，且 `/api/bot/challenge` 缺少獨立限流，讓自動化腳本有機可乘。
- **決策**：
  1. 全面移除 `human` 特權繞過；所有通過挑戰的瀏覽器統一取得 300 秒 `browser` 權杖，**每個請求仍須經過行為風險評分**。
  2. 所有挑戰模式一律要求非自動化 User-Agent、HMAC-SHA256 挑戰簽章與 SHA-256 Proof-of-Work。
  3. 新增兩層 429 限流：每 IP `/api/bot/challenge*` 上限 **12 req/min**；每權杖上限 **60 req/min**（其中寫入型請求上限 **20 req/min**）。
- **取捨與誠實上限**：
  - BotGuard 仍採用單機記憶體狀態（零 Redis 依賴，適合 1C/1G），多實例部署或重啟時狀態會重置。
  - 明文宣告 BotGuard 僅為「低階爬蟲摩擦層」，**絕非身分驗證**；公開網際網路部署必須啟用 `WEB_API_TOKEN` 並加掛 Cloudflare Turnstile / WAF。

---

### ADR-05：`AQ.` 金鑰相容、PII 保護、全站雙語與非覆寫預發行分支治理（狀態：✅ Accepted · 2026-12-30，對應 Issues #148, #150）

- **決策 1（`AQ.` Auth Key 相容與脫敏）**：Google 自 2026 年 9 月起拒絕 Standard key 並推行含 `.` 字元的 `AQ.` auth key；因此啟動腳本格式檢查放寬為 `^[A-Za-z0-9._-]{20,}$`，同時在 `promptGuard.ts`、`bot/observability.py` 與 `.githooks/pre-commit` 加入 `AQ.` 脫敏／攔截規則，確保相容與防洩漏兩全。
- **決策 2（Telegram User ID 視為敏感 PII）**：在所有安裝指南、`.env.example` 與 UI 預設遮罩明確警告勿將真實 Telegram User ID 寫入 Git、Issue 或截圖，並明示純網頁版可改用自訂本機正整數（僅禁 `123456`）。
- **決策 3（100% EN ↔ 繁體中文雙語對等）**：全倉庫所有文件強制成對維護（頂部雙向語言切換列），`.github/workflows/release.yml` 與預發行封裝包頂層同時提供 `INSTALL.md`（繁中）與 `INSTALL.en.md`（英文），消除中英文版本落差。
- **決策 4（禁止 force-push 預發行分支）**：每次更新預發行封裝包一律開立遞增的新分支（例如 `preview/v2.3.1-rc.5` → `rc.6`）並刪除舊分支，保留乾淨審核紀錄；未經跨模型驗證與人工確認絕不自動打上 `v2.3.1` 正式 Tag。

---

### ADR-06：原生 Anthropic Claude Messages API 零 SDK 雙端整合（狀態：✅ Accepted · 2026-12-30）

- **問題**：雖然 Anthropic 提供 OpenAI 相容端點（`https://api.anthropic.com/v1`）可快速試通，但官方明確將相容層定位為測試用途，正式使用（如 Prompt Caching、原生 `system` 欄位、精準錯誤碼 `529` 與穩定 SSE 串流）須使用原生 Messages API（`POST /v1/messages`）。
- **決策**：
  1. **零新增外部 SDK 套件**：拒絕安裝 `@anthropic-ai/sdk` 或 Python `anthropic` SDK；Web 端直接於 `server/llmProvider.ts` 以 Node 22 原生 `fetch` 實作 `callAnthropicMessagesChat()`，Python Telegram Bot 端於 `telegram-voice-bot/bot/opencode_client.py` 複用既有 `httpx` 同時實作非串流 `chat()` 與原生 SSE `chat_stream()`（`content_block_delta` / `text_delta`）。新增執行期套件數為 `0` **`[實測]`**、前端 bundle 膨脹 `0 bytes` **`[實測]`**。
  2. **嚴格協定正規化與可選強化**：
     - 將系統提示詞放入頂層 `system` 欄位（開啟 `ANTHROPIC_PROMPT_CACHE=true` 時附加 `cache_control: { type: "ephemeral" }`）。
     - 透過 `buildAnthropicMessages()` / `_build_anthropic_messages()` 將 `model` 轉為 `assistant`、移除開頭非 `user` 歷史、合併相鄰同角色對話，確保永遠符合 Anthropic 嚴格交替角色規範（避免 HTTP 400）。
     - 支援 `ANTHROPIC_API_VERSION`（預設 `2023-06-01`）、選填 `ANTHROPIC_WORKSPACE_ID`（白名單正規式 `^[A-Za-z0-9._-]{1,128}$` 防止標頭注入）與可調 `LLM_TIMEOUT_MS`（預設 `20000`，安全夾限 `5000–120000`）。
  3. **安全與金鑰防洩漏同步加固**：
     - `ANTHROPIC_API_BASE` 共用 `validateLlmApiBaseUrl()` SSRF 檢查；`.githooks/pre-commit` 新增零依賴 `sk-ant-[0-9A-Za-z_-]{20,}` 攔截規則；Python `opencode_client.py` 將串流尾端緩衝 `_SUSPICIOUS_TAIL_RE` 的 `sk-` 上限由 `60` 擴增至 `140` 字元，確保 ~108 字元的 `sk-ant-api03-...` 金鑰跨分塊串流時不會半途外洩；`main.py` 將 `ANTHROPIC_API_KEY` 納入 `TokenRedactingFormatter` 與錯誤 Ring Buffer 遮罩清單。
- **誠實取捨與限制**：
  - 原生 Claude 僅負責文字對話（搭配免費 Edge-TTS / 地端 Piper 即可語音回覆）；Web 麥克風 Gemini STT 與「即時通話 Live」仍需選填 `GEMINI_API_KEY`。
  - 因無正式付費 Claude 金鑰，目前驗證方式為雙端 mock HTTP / SSE 單元測試（Node `176/176` `[實測]`、Python `424/424` `[實測]`），真實雲端實機連線待擁有者填入自備金鑰測試。

---

## 4. 降級與故障模式總表

| 元件 | 故障情境 | 系統行為 | 使用者感知與處置 |
|---|---|---|---|
| `llmProvider.ts` | 未設 `GEMINI_API_KEY`，但已設原生 Claude 或 OpenAI 相容／地端 Ollama | **正常啟動與對話**；僅 `liveVoiceAvailable = false` | Web Bot 文字＋Edge-TTS 照常運作；Live 分頁提示補設 `GEMINI_API_KEY` |
| `llmProvider.ts` | `ANTHROPIC_API_BASE` / `LLM_API_BASE` 指向 `169.254.169.254` 或遠端明文 `http://` | **Fail-Closed 拒絕啟動**（`llm_api_base_invalid`） | 印出防 SSRF 修正指引，絕不發出外連請求 |
| `llmProvider.ts` | Claude API 回傳 HTTP `401/403`、`429`、`529` 或逾時 | 單次請求失敗並回傳去敏中文提示（不含金鑰） | 伺服器不崩潰；可檢查金鑰／`ANTHROPIC_WORKSPACE_ID` 或調高 `LLM_TIMEOUT_MS` |
| `llmProvider.ts` | 地端 Ollama 未啟動或逾時（> `LLM_TIMEOUT_MS`） | 單次請求失敗並回傳安全錯誤訊息（不含金鑰） | 伺服器不崩潰，重啟 Ollama 後即恢復 |
| `transcribeVoiceAudio` | 使用 Claude／OpenAI／Ollama（無 `GEMINI_API_KEY`）卻按 Web 麥克風錄音 | 攔截並回傳明確繁中說明 | 引導改用文字對話＋Edge-TTS，或補設 `GEMINI_API_KEY` |
| `botGuard.ts` | 單一權杖 1 分鐘內超過 60 次請求或 20 次寫入 | 回傳 **HTTP 429**＋`Retry-After` | 正常人類互動不受影響；濫用腳本被節流 |

---

## 5. 1C/1G 記憶體與資源影響評估

- **新增執行期套件**：`0` **`[實測]`**（`server/llmProvider.ts` 全程使用 Node 22 內建 `fetch`、`URL` 與 `AbortController`）。
- **常駐記憶體增幅**：`< 1 MB` **`[架構估算，未經 profiler 實測]`**（BotGuard 權杖速率視窗採固定上限清理機制，避免記憶體洩漏）。
- **建置產物影響**：`0 bytes` 前端 bundle 膨脹 **`[實測]`**（所有 LLM 路由、SSRF 防護與 BotGuard 限流皆僅執行於伺服器端）。
