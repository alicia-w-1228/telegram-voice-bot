# 變更紀錄（Changelog）

> 🌐 **語言**：[English](./CHANGELOG.md) | **繁體中文**

本檔案記錄 **Telegram & Web AI Voice Bot** 的所有重要變更。
格式遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) 與[語意化版本控制（Semantic Versioning）](https://semver.org/)。

## [Unreleased] — `v2.3.1` 預發行驗證週期（測試封裝包位於 `preview/v2.3.1-rc.*`）

> 結構化版本更新與根因／取捨對照表請見 [`VERSION_UPDATE.md`](./VERSION_UPDATE.md)（[English](./VERSION_UPDATE.en.md)）與正式 OpenSpec 索引 [`openspec/README.zh-TW.md`](./openspec/README.zh-TW.md)。

### 新增功能（v2.3.1 預發行）
- **原生 Anthropic Claude Messages API（零新增套件，Web 與 Telegram Bot 雙端支援）**：於 Web 端（`server/llmProvider.ts`：`LLM_PROVIDER=anthropic|claude`、`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`、`ANTHROPIC_PROMPT_CACHE`、`ANTHROPIC_WORKSPACE_ID`、可調 `LLM_TIMEOUT_MS`）與 Python Telegram Bot 端（`bot/opencode_client.py`：`ZEN_PROVIDER=anthropic|claude`，完整原生 SSE `content_block_delta` 串流）實作原生 `/v1/messages` 串接；同步補齊 `.githooks/pre-commit` 的 `sk-ant-` 攔截、140 字元長金鑰串流防洩漏與 `main.py` 日誌遮罩（0 新增 npm/pip 套件；176 Node + 424 Python 單元測試全過）。
- **可抽換 Web LLM 供應商與免金鑰地端 Ollama（`server/llmProvider.ts`，PR `#160`）**：徹底解除 Web Bot 對 Google Gemini 鎖定——支援任一 OpenAI 相容 API（`LLM_PROVIDER=openai`、`LLM_API_BASE`、`LLM_API_KEY`、`LLM_MODEL`）、免金鑰地端 Ollama / vLLM（`http://127.0.0.1:11434/v1`）或 Google Gemini；對 `LLM_API_BASE` 實施嚴格防 SSRF 檢查，並於全站雙語文件補齊「各功能 × API 金鑰對照表」，明確將 `GEMINI_API_KEY` 限定於即時通話 Live 與 Web 錄音 Gemini STT。
- **持久化多輪記憶、可插拔 TTS 與亞秒級動態管理熱重載（`openspec/changes/align-issues-22-25-26/`，PR `#109`–`#126`，Issues `#22`, `#25`, `#26`）**：新增 `CONVERSATION_STORAGE=auto|redis|sqlite|memory`（Redis TTL / SQLite WAL `0600`）、修復 `PiperTTSProvider` WAV→MP3 正規化＋`TTS_FALLBACK_PROVIDER`＋零機密 `GET /api/bot/tts/probe`，並推出 `RuntimeConfigManager`（`< 1s` Redis Pub/Sub 與 500ms 原子 `0600` JSON 熱重載）與 5 秒去敏 Telegram Bot 心跳面板（`GET /api/bot/runtime-status`）。
- **全站 100% 雙語文件對等與 OpenSpec 歸檔（PR `#159`, `#161`）**：完成所有文件之 EN ↔ 繁體中文成對同步、於 `.github/workflows/release.yml` 發行包頂層同時隨附 `INSTALL.md` 與 `INSTALL.en.md`、歸檔 `openspec/changes/v2-3-1-pluggable-llm-and-security-hardening/`（ADR-01～05），並起草待審閱提案 `openspec/changes/non-llm-audio-transcription/`。

### 安全與防線加固（v2.3.1 預發行）
- **BotGuard 加固與雙層 HTTP 429 限流（PR `#147`，Issue `#146`）**：移除 `human` 權杖略過行為風險評分的特權（統一 300s `browser` 範圍）、全挑戰模式強制非自動化 UA＋HMAC＋SHA-256 PoW、新增每 IP 挑戰限流（12 req/min）與每權杖使用限流（60 req/min、寫入型 20 req/min），並明文標註 BotGuard 為反爬蟲摩擦層而非身分驗證。
- **OWASP Web + LLM 安全控制（`server/owaspHeaders.ts`、`opencode_client.py`，PR `#110`）**：強制 CSP/HSTS 安全標頭、`maxOutputTokens` 上限、Python `<user_message>` 隔離邊界與跨分塊串流機密／系統提示詞哨兵攔截。
- **金鑰相容性、PII 保護與鎖檔衛生（PR `#131`, `#137`, `#142`, `#144`, `#145`, `#149`, `#151`）**：支援 `AQ.` 開頭 Gemini auth key（`^[A-Za-z0-9._-]{20,}$`）與跨語言脫敏、統一 Telegram User ID 敏感個資提醒、補齊反向代理 WebSocket `Origin` 驗證與獨立 `LIVE_SYSTEM_INSTRUCTION`、移除未使用的 Email/ZIP 與 `firebase`（精簡 147 個套件）及 `bun.lock`，並同步 Python `uv` 雜湊鎖檔。

## [2.2.0] - 2026-12-29

### 新增與強化（Added & Hardened）
- **稽核缺口補齊與 TDD 測試覆蓋率擴充（`promptGuard.ts`、`observability.ts`、`sbomAndSupplierService.ts`、`tests/unit/bot-guard.test.ts`、`tests/unit/observability.test.ts`）**：
  - 補齊先前文件中記載的 `sanitizeBotOutput()` Telegram Bot Token 輸出遮罩缺口，並於結構化 JSON 日誌（`observability.ts`）新增 Telegram Bot Token 與 `redis://` URL 憑證遮罩。
  - 於合規（Compliance）供應商清冊中遮罩 Redis 端點摘要（`local-redis` / `remote-redis (masked)`），並移除 `src/App.tsx` 中最後殘留的舊版 `RepoFetch` 字串。
  - 新增 Web BotGuard（`bot-guard.test.ts`：AES-256-GCM 權杖、驗證挑戰、蜜罐隔離）與可觀測性（`observability.test.ts`：W3C TraceContext、遞迴日誌遮罩、Prometheus 指標匯出）的 TDD 單元測試套件，使 Node 單元測試數量達 **127** 項（自動化單元測試總數達 **521** 項）。
- **UI 隱私遮罩與圖解優先操作指南（`src/components/BotLiveConsole.tsx`、`server.ts`、`src/components/SystemResourcesPanel.tsx`、`index.html`、`docs/USER_GUIDE_VISUAL.md`）**：
  - 在 Config 分頁遮罩 `ALLOWED_USER_IDS`（改為密碼欄位並附明確的顯示／隱藏切換）、遮罩聊天室 `ID` 輸入欄（`type="password"`）、遮罩對話氣泡的 `uid` 徽章（`uid=***` / `***321`），以及遮罩 Redis 目標端點（`local-redis` / `remote-redis (masked)`），確保截圖與實際操作畫面不會外洩使用者 ID 或內部網路位址。
  - 將 `index.html` 標題與中繼資料更新為 `Web Voice Bot — AI Voice Assistant Console`，並新增已脫敏的圖解優先操作指南（`docs/USER_GUIDE_VISUAL.md`，一併打包進 Linux 與 Windows 發行壓縮檔）。
- **CodeQL 安全掃描修復（`server.ts`、`server/voiceInputGuard.ts`、`src/services/github/githubUrlAndTreeUtils.ts`、`src/components/LiveVoicePanel.tsx`）**：
  - **參數竄改型別混淆（Critical ×4）**：新增嚴格的入口守衛（`toStrictAudioBuffer`、`extractStrictString`、`parseVoiceBase64Buffer`），拒絕經竄改的字串／陣列／物件，並將音訊緩衝區長度計算改為 `Buffer.byteLength`。
  - **標準 Express 速率限制（High）**：在所有非存活探針（non-liveness）路由、驗證中介層（`requireNetworkAuth`、`requireApiGuard`、`botGuardMiddleware`）、檔案下載以及正式環境 SPA `sendFile` 回退之前，全面掛載 `express-rate-limit`（`globalRateLimiter` 與 `protectedApiLimiter`）。
  - **嚴格 GitHub URL 解析（High）**：在 `parseGitHubUrl()` 中以不含點號的 GitHub 擁有者語法與嚴格主機名稱驗證，取代原本的 `.includes('github.com')` 子字串檢查。
  - **密碼學安全識別碼與 TDD 測試覆蓋**：以 `crypto.randomUUID()` 取代 `Math.random()` 產生的逐字稿 ID，並新增 `tests/unit/codeql-hardening.test.ts`。
- **前端套件延遲載入（`src/services/github.ts`）**：僅在 `downloadFilesAsZip()` 內部動態匯入 `jszip`，為 Web UI 初始 JS 套件縮減約 96 KB。
- **Redis 配額與分散式租約精準度（`telegram-voice-bot/bot/redis_client.py`、`bridge_lib/admin_commands.py`）**：
  - 更新 `_QUOTA_SCRIPT`，改在 `INCR` 之前先檢查 `current >= limit`，避免被拒絕的請求虛增每日配額計數。
  - 將分散式信號量 Lua 腳本（`_SEM_ACQUIRE_SCRIPT`、`_SEM_RENEW_SCRIPT`、`_SEM_COUNT_SCRIPT`）改用 Redis 伺服器 `TIME`（搭配 `redis.replicate_commands()` 防護），消除跨節點 NTP 時鐘偏移問題。
  - 新增使用 `PING` 的唯讀 `check_redis_health()` 並將 `cmd_status()` 改呼叫該函式，避免狀態輪詢消耗使用者 `12345` 的每日配額。
- **可觀測性 HTTP 伺服器 Slowloris 防禦（`telegram-voice-bot/bot/observability.py`）**：透過 `asyncio.Semaphore(32)` 限制併發連線數、將單行讀取緩衝區上限鎖定為 16 KB、對所有 HTTP 標頭強制套用單一 2.0 秒總時限與 64 行上限、限制 `writer.drain()` 逾時，並加上 `X-Content-Type-Options: nosniff` 與 `Cache-Control: no-store` 標頭。
- **損毀狀態檔保留（`bridge_lib/botstate.py`）**：在重設為預設值之前，先將無法讀取的 `live-state.json` 備份至 `live-state.json.corrupt.<timestamp>`，避免維運人員的歷史資料遭到靜默覆寫。
- **依環境配置自適應調整 HTTP 連線池（`telegram-voice-bot/bot/http_client.py`）**：動態調整 `httpx.Limits`（1C/1G 資源受限主機使用 `10/5`，Tier-2 則使用 `max(20, bot_workers * 4)`），並搭配細粒度逾時設定 `httpx.Timeout(connect=10s, read=timeout, write=30s, pool=10s)`。

## [2.1.0] - 2026-12-28

### 新增（Added）
- **後端強制 Fail-Closed 安全閘道（`server/securityGate.ts`、`GET /api/security/gate`、`src/components/SecurityGatePanel.tsx`）**：
  - **啟動硬性阻擋（exit 1）**：若在 POSIX 系統上 `.env` 具備群組／其他使用者權限（`!= 0600`）、`.env` 被 Git 追蹤、`HOST` 為非本機回環位址或啟用 `TRUST_PROXY=1` 卻未設定 32 字元以上高熵值 `WEB_API_TOKEN`、`WEB_API_TOKEN`/`ADMIN_API_TOKEN` 強度不足、於非回環／代理主機停用 `BOT_GUARD_ENABLED=false`、`GEMINI_API_KEY` 為佔位符，或 `ALLOWED_USER_IDS` 包含已禁用的可猜測 ID `123456`，伺服器將直接拒絕啟動。
  - **執行期後端阻擋（HTTP 403）**：受保護的 AI／語音端點（`/api/bot/chat`、`/api/bot/voice`、`/api/bot/voice-stream`、`/api/bot/live-ticket`、`/api/bot/live-ws`）於每次請求皆強制執行後端安全閘道（包含必填的 `ALLOWED_USER_IDS` 以及遠端主機必須使用 HTTPS `APP_URL`），Web UI 亦會以 `SecurityGatePanel` 鎖定控制台，直到後端閘道驗證通過為止。
  - **強制驗證啟動腳本與 Python 啟動前檢查**：`start-linux.sh`、`start-win11.ps1`、`scripts/doctor.mjs` 與 `telegram-voice-bot/main.py` 現在於強制安全不變量未滿足時會直接中止失敗（禁止跳過 `ALLOWED_USER_IDS`、POSIX 上嚴格檢查 `.env` `0600` 權限）。
  - **測試與反向發行冒煙測試**：新增 `tests/unit/security-gate.test.ts`、於 `telegram-voice-bot/tests/test_main.py` 新增 Python 啟動前安全閘道測試，並於 `.github/workflows/release.yml` 加入啟動拒絕反向驗證檢查。

## [2.0.0] - 2026-12-28

### 新增（Added）
- **官方 Linux 與 Windows 發行套件**：升級 `.github/workflows/release.yml`，建置並實機驗證各平台專屬封裝檔（`telegram-voice-bot-v2.0.0-linux.tar.gz` 與 `telegram-voice-bot-v2.0.0-windows.zip`），內含預先建置的 `dist/`、平台專屬 `INSTALL.md`、`Start-Windows.bat` 啟動器、`SHA256SUMS.txt` 與 CycloneDX SBOM；強化 `start-linux.sh` 與 `start-win11.ps1`，加入 Node 22+ 檢查、雜湊驗證的 `requirements.lock`、`.env` 擁有者專屬權限（`chmod 600` / Windows NTFS `icacls`）與互動式 `ALLOWED_USER_IDS` 設定。
- **Gemini Live API 即時雙向語音模式**：新增零外部相依的 RFC 6455 WebSocket 伺服器（`server/live/wsServer.ts`）、伺服器端 Gemini Live 代理（`server/live/geminiLiveProxy.ts`，預設 `gemini-live-1`，可透過 `GEMINI_LIVE_MODEL` 設定）、單次有效且綁定 IP 的票券交握機制（`POST /api/bot/live-ticket` + `Sec-WebSocket-Protocol` + 同源檢查）、瀏覽器 `AudioWorklet` 16 kHz PCM 擷取與無縫 24 kHz PCM 播放器（支援即時語音打斷 Barge-in，`src/services/liveVoiceAudio.ts`、`src/components/LiveVoicePanel.tsx`），以及單元與本機回環整合測試（`tests/unit/live-voice.test.ts`）。
- **無狀態 AI PR 程式碼審查**：以無工具呼叫且具雜湊驗證的 Python 審查腳本（`.github/scripts/code_review.py` + `.github/workflows/ai-code-review.yml`）取代外部 CLI 工作流程，支援 Gemini（`GEMINI_API_KEY` / `GOOGLE_API_KEY`）與相容 OpenAI 的供應商（`AI_REVIEW_API_KEY` + `AI_REVIEW_API_BASE` + `AI_REVIEW_MODEL`），在金鑰缺失或過期時能優雅略過。
- **安全維運基準與 Codacy 設定**：新增雙語部署前檢查清單（`docs/SECURITY_CHECKLIST.md`），並調整 `.codacy.yml` 以排除 lockfile 與自動產生檔案。
- **一鍵 Docker 部署**：新增多階段非 root `Dockerfile`、輕量級 `telegram-voice-bot/Dockerfile`、`docker-compose.yml`（Web 控制台 + Redis + 選用 `--profile telegram` 機器人）以及 `.dockerignore`。
- **開源展示與社群套件**：新增英文優先的 `README.md`（含主視覺橫幅、Mermaid 架構圖、功能比較矩陣）、一對一同步的 `README.zh-TW.md`、根目錄 MIT `LICENSE` 以及 GitHub Issue Form 範本。
- **Node 優雅關閉與安全標頭**：新增 `SIGTERM`/`SIGINT` 伺服器優雅排空機制（包含關閉進行中的 Live WebSocket 工作階段）、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 與 `Permissions-Policy` 安全標頭，以及依路由區分的 JSON 內容大小上限（預設 `256kb`，語音端點專屬 `25mb`）。
- **前端程式碼分割**：為次要分頁（`LiveVoicePanel`、`SystemResourcesPanel`、`CompliancePanel`、`LoadTestReportPanel`、`EmailDeliveryPanel`）加入 `React.lazy` + `<Suspense>`、統一 `<ErrorBoundary>` 防護，並啟用 React `<StrictMode>`。

### 修正（Fixed）
- **橋接狀態安全性與完整性（P0）**：防止用戶端傳入的 `dayKey` 觸發跨所有機器人／使用者的全域保留資料清除（`bridge_lib/botstate.py`、`bridge_lib/chat_commands.py`）。
- **Telegram 重複送出最終回覆（P0）**：追蹤最後一次串流更新的文字，將 `BadRequest("Message is not modified")` 視為無操作（no-op）而非重送重複的最終訊息（`bot/worker.py`）；同時於串流編輯期間遵守 Telegram `RetryAfter`。
- **元件卸載時誤上傳語音（P0）**：在 `BotLiveConsole.tsx` 卸載清理期間取消並解除綁定 `MediaRecorder` 事件處理器，確保錄音中途切換分頁不會上傳殘缺音訊。
- **FFmpeg 指標重複計數（P0）**：移除 `server.ts` 中重複包覆的 `ffmpegQueueLength.inc()/dec()`。
- **遞迴日誌機密遮罩（P1）**：擴充 `observability.ts` 中的 `logJson()`，對 `extra` 欄位進行遞迴機密遮罩，並防止呼叫端覆寫結構化中繼資料欄位。
- **Unicode NFKC Prompt Guard 一致性（P1）**：在 `promptGuard.ts` 與 `bot/opencode_client.py` 的樣式比對中加入 NFKC 正規化，以攔截利用全形字元繞過的提示詞注入攻擊，同時保留正常的中日韓（CJK）標點符號，並補上 Python 端輸出機密遮罩。
- **Gmail MIME 標頭注入防護（P1）**：在 `src/services/gmail.ts` 中移除 CR/LF 並清理標頭值與附件參數。
- **重試抖動與語音韌性（P1）**：為指數退避（exponential backoff）加入等量抖動（equal jitter，`bot/retry.py`）、從 `tts_note` 清除原始例外文字、修正 Markdown 程式碼區塊正規表示式拼字錯誤，並於 `bridge_lib/voice.py` 容許單句 TTS 失敗。
- **常數時間驗證與子行程安全性（P1）**：將 `timingSafeEqualStr` 升級為零填充固定長度的 `crypto.timingSafeEqual`（不對機密進行雜湊）、為子行程加入 `stdin.on('error')` 與有界輸出緩衝區、依 `apiVersion` 快取 `GoogleGenAI` 用戶端，並以 `requireNetworkAuth` + 每 IP `checkRateLimit` 保護 `DELETE /api/observability/voice-diagnostics`。

## [1.9.0] - 2026-12

### 新增（Added）
- 縱深防禦安全強化：跨語言共用的提示詞注入防護（Prompt Injection Guard，`injection_rules.json`）、AES-256-GCM BotGuard PoW／挑戰權杖、供應鏈治理（`ISO/IEC 27036`）、CycloneDX 1.5 SBOM 匯出，以及惡意套件 lockfile 掃描器。
- Fail-Closed 預設身分機制（移除可猜測的預設使用者 ID `123456`），並以 SHA 釘選（SHA-pinned）GitHub Actions 與 `pip --require-hashes` 收緊 CI／發行管線。
