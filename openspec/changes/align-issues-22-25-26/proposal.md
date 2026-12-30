# Proposal: Align Open Issues #22, #25, and #26 into Production Architecture

> 🌐 **語言**：[English](./proposal.en.md) | **繁體中文**

> **Change ID**: `align-issues-22-25-26`  
> **Created**: `2026-12-29`  
> **Baseline Commit**: `main @ 8ef8e71` (`v2.2.0` + PR #103 doc sync + PR #104 Email/ZIP removal)  
> **Related GitHub Issues**: `#22`, `#25`, `#26`

---

## Why

目前專案在 GitHub 上共有 **3 筆 OPEN Issue**（`#22`、`#25`、`#26`）。經過逐行對照 `main` 分支實際程式碼後，發現這三項需求目前處於「**已實作基礎骨架，但關鍵交付條件尚未閉環**」的狀態：

| Issue | 標題 | 目前實作進度 | 與 Issue 原始需求的真實落差（Gap） |
|---|---|---|---|
| **#26** | `[feature]無對話記憶（Stateless）限制` | 🟡 約 65% | Telegram Bot 端的 `ConversationStore`（`telegram-voice-bot/bot/memory.py`）目前是**純記憶體 `OrderedDict`**；容器或服務重啟後對話記憶立即歸零，尚未做到 Issue 要求的「**持久化儲存設計**」（Redis / 本機 SQLite 備援）。 |
| **#25** | `[feature]未來可預留 OpenAI TTS 或本機 Piper 的切換介面` | 🟡 約 70% | 已有 `TTSProvider` 抽象（`EdgeTTSProvider`、`OpenAITTSProvider`、`PiperTTSProvider`），但存在 **3 個實戰缺口**：<br>1. **Piper 音訊格式不相容 Bug**：`PiperTTSProvider` 用 `--output-raw` 輸出無檔頭原始 PCM，但下游 `worker.py`／`bridge_lib/voice.py` 以 `.mp3` 送進 `ffmpeg -f concat` 並回傳 `reply.mp3`，實際切到 Piper 會播放／轉檔失敗。<br>2. **Web 設定面板參數不全**：無法透過 UI 設定 `TTS_MODEL`、`TTS_API_BASE`、`PIPER_MODEL_PATH`，也缺少切換前健康檢查（是否已裝 `piper`／模型檔／`TTS_API_KEY`）。<br>3. **缺少執行期備援降級鏈**：主引擎（OpenAI / Piper）異常時未提供可選的自動回退到 Edge-TTS 機制。 |
| **#22** | `[Feature] Implement a Lightweight ASP.NET Core Admin Dashboard for Dynamic Configuration` | 🟡 約 60% | 專案已建置完整的 Node/Express + React 管理控制台（Web Bot、系統資源、Compliance、Security Gate），但與 Issue #22 核心要求仍有 **4 個落差**：<br>1. **技術棧分歧需正式定案**：Issue 草案寫 ASP.NET Core，但現有系統為 Python + Node/React；在 1C/1G 機器再引入 `.NET` 第三套執行期會違反 NFR-01／NFR-03。<br>2. **缺少 `< 1 秒` 零停機熱重載（NFR-02）**：Python `telegram-voice-bot/bot/config.py` 所有參數僅在啟動時讀取一次 `os.environ`；在 Web 控制台改白名單、`TTS_PROVIDER` 等設定**完全不會即時同步到運行中的 Telegram Bot Worker**。<br>3. **缺少部分動態參數（FR-01）**：尚未開放熱修改 `WHISPER_MODEL`、`WHISPER_LANGUAGE`、`SYSTEM_PROMPT`（受安全邊界保護）、`DAILY_REQUEST_LIMIT`。<br>4. **缺少即時 Telegram Bot 連線狀態與去敏錯誤日誌視圖（FR-02）**。 |

如果不將這 3 個缺口補齊，不僅無法誠實關閉 `#22`、`#25`、`#26`，使用者在實際部署時也會遇到「改了設定沒生效」、「Bot 重啟就失憶」、「選 Piper 卻沒聲音」的體驗落差。

---

## What Changes

本次變更提案整合 3 項互補的系統能力（Capabilities），以最小記憶體開銷與零新增執行期的方式一次閉環 `#22`、`#25`、`#26`：

1. **持久化多輪對話記憶（`persistent-conversation-memory`，對應 Issue #26）**
   - 保留現有 `ConversationStore` 作為 L1 有界記憶體快取，新增可插拔 **L2 持久化儲存層**（`CONVERSATION_STORAGE=auto|redis|sqlite|memory`）。
   - 有 Redis 時寫入帶 TTL 的 Redis Key（`tvb:conv:{bot_id}:{chat_id}`）；無 Redis 的 1C/1G 主機自動降級寫入 `STATE_DIR/conversations.sqlite3`（WAL 模式、定期清理過期列與 `MAX_CHATS` 上限）。
   - 保持 Zero-OOM 邊界、`/reset` 雙層同步清除、以及持久化故障時安全降級回純記憶體（不中斷對話）。

2. **完整可切換 TTS 供應商介面與音訊正規化（`pluggable-tts-provider`，對應 Issue #25）**
   - 修復 `PiperTTSProvider` 音訊封裝不相容問題：明確標示供應商輸出格式（`mp3` / `wav` / `pcm_s16le`），並統一透過既有受限 `ffmpeg` 管線安全封裝為 Telegram 與瀏覽器皆可直接播放的標準音訊（`.mp3`／`.ogg`）。
   - 新增非機密供應商執行期設定欄位（`TTS_MODEL`、`TTS_API_BASE`、`PIPER_MODEL_PATH` 路徑白名單驗證）與 `GET /api/bot/tts/probe` 可用性探測 API（只回傳就緒狀態與缺少項目，絕不回傳金鑰值）。
   - 新增可配置的備援降級策略（`TTS_FALLBACK_PROVIDER=edge|none`），當 OpenAI / Piper 逾時或失敗時自動降級，並記錄 per-provider Prometheus 指標。

3. **統一輕量管理後台與 `< 1 秒` 零停機熱重載（`dynamic-admin-config`，對應 Issue #22）**
   - **架構決策（ADR-01）**：正式以現有 **Node/Express + React 管理控制台**取代草案中的 ASP.NET Core，達成單容器／雙容器極簡部署與 1C/1G 低記憶體佔用（滿足 NFR-01、NFR-03）。
   - **零停機熱重載通道（NFR-02）**：建立 `RuntimeConfigManager`（Redis Hash `tvb:runtime_config` + Redis Pub/Sub 通道 `tvb:config_reload`；無 Redis 時退回共享卷原子寫入 `runtime-config.json` + 500ms `mtime` 輕量輪詢），讓管理台修改白名單、TTS、Whisper、System Prompt 補充區、每日配額後 **< 1 秒內生效於運行中的 Python Telegram Bot Worker**，免重啟容器。
   - **安全邊界不妥協（FR-03）**：所有熱更新設定路由維持 `WEB_API_TOKEN` + `ADMIN_API_TOKEN`（選用強化）+ `SecurityGate` + `BotGuard`；**API 金鑰與密碼（`TELEGRAM_BOT_TOKEN`、`GEMINI_API_KEY`、`ZEN_API_KEY`、`TTS_API_KEY`）嚴格禁止透過動態設定讀寫或寫入 Redis**；動態白名單更新強制保留 Fail-Closed（空名單或禁用 `123456` 一律拒絕）。
   - **即時運作與去敏錯誤日誌（FR-02）**：Python Telegram Bot 定期發佈心跳與最近 50 筆「已去敏」錯誤事件（ring buffer），管理台無需進容器即可即時查看連線狀態、佇列深度與錯誤紀錄。

---

## Affected Capabilities

- `openspec/changes/align-issues-22-25-26/specs/persistent-conversation-memory/spec.md`（**ADDED** — Issue #26）
- `openspec/changes/align-issues-22-25-26/specs/pluggable-tts-provider/spec.md`（**ADDED** — Issue #25）
- `openspec/changes/align-issues-22-25-26/specs/dynamic-admin-config/spec.md`（**ADDED** — Issue #22）

---

## Non-Goals（明確不在本次範圍內）

- **不引入 ASP.NET Core / .NET 執行期**：避免在 1C/1G 機器增加第三套語言與記憶體開銷（詳見 `design.md` ADR-01）。
- **不在 Web 管理台編輯或顯示任何 API 金鑰／密碼**：所有 Secret 僅透過主機 `.env`（權限 `0600`）管理，避免 XSS 或操作失誤導致憑證外洩。
- **不新增多人帳號密碼註冊／登入系統**：本專案定位為單人／受信任白名單自架控制台；若未來要建置多人即時通話平台（迷你 LINE），將作為獨立專案開發。
- **不在此變更中實作 OWASP 4 項額外強化**（CSP/HSTS、`maxOutputTokens`、Python 端 LLM 輸出機密遮罩）：可另開獨立 OpenSpec Change 或經確認後併入下一階段。
