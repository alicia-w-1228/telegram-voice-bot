# Tasks: Align Open Issues #22, #25, and #26

> 🌐 **語言**：[English](./tasks.en.md) | **繁體中文**

> **Change ID**: `align-issues-22-25-26`  
> **Workflow**: OpenSpec `spec-driven`（需先確認 `proposal.md`、`specs/*/spec.md`、`design.md` 後再進入實作 `apply` 階段）

---

## Phase 1: Persistent Conversation Memory（Issue #26）
- [x] **1.1** 在 `telegram-voice-bot/bot/config.py` 新增 `CONVERSATION_STORAGE`（`auto|redis|sqlite|memory`，預設 `auto`）並驗證非法值安全退回 `memory`（`完成日期：2026-12-29`）。
- [x] **1.2** 在 `telegram-voice-bot/bot/memory.py` 實作 L2 持久化介面與 `RedisConversationBackend`（key `tvb:conv:{bot_id}:{chat_id}`＋TTL）及 `SQLiteConversationBackend`（`${STATE_DIR}/conversations.sqlite3`，WAL 模式、POSIX `0600`、`max_chats` LRU 清除）（`完成日期：2026-12-29`）。
- [x] **1.3** 整合 `ConversationStore` 啟動／讀取還原（Hydration）、寫入同步、`/reset` 雙層清除、以及 L2 故障時自動降級至 L1 記憶體與 Prometheus 計數指標（`完成日期：2026-12-29`）。
- [x] **1.4** 新增單元測試 `telegram-voice-bot/tests/test_memory_persistence.py`：覆蓋重啟還原、TTL 過期清除、`max_turns`/`max_chats` 上限、`/reset` 持久刪除、Redis 故障降級、以及竄改歷史角色重過濾（OWASP LLM04）（`完成日期：2026-12-29`）。

## Phase 2: Pluggable TTS Provider Hardening（Issue #25）
- [x] **2.1** 在 `telegram-voice-bot/bot/tts_provider.py` 為 `TTSProvider` 加上 `audio_format` 屬性，修復 `PiperTTSProvider`（改輸出含標頭 WAV 並檢查 `.onnx` 路徑防遍歷）（`完成日期：2026-12-29`）。
- [x] **2.2** 更新 `telegram-voice-bot/bot/worker.py` 與 `bridge_lib/voice.py` 音訊串接管線：支援將非 MP3（WAV）透過受限 `ffmpeg -threads 1` 統一正規化為可播放 MP3（`完成日期：2026-12-29`）。
- [x] **2.3** 加入 `TTS_FALLBACK_PROVIDER`（`edge|none`）備援降級鏈與 `tts_fallback_total` Prometheus 指標（`完成日期：2026-12-29`）。
- [x] **2.4** 在 `server.ts` 新增受保護端點 `GET /api/bot/tts/probe`（回報 `edge`/`openai`/`piper` 可用性與缺件原因，零金鑰外洩），並在 `POST /api/bot/config` 加入 `TTS_API_BASE` 防 SSRF 驗證與切換前置檢核（`完成日期：2026-12-29`）。
- [x] **2.5** 更新 `src/components/BotLiveConsole.tsx` 設定面板，補上 `TTS_MODEL`、`TTS_API_BASE`、`PIPER_MODEL_PATH`、`TTS_FALLBACK_PROVIDER` 與各引擎可用燈號（`完成日期：2026-12-29`）。
- [x] **2.6** 新增雙端測試：Python `test_tts_provider.py`（覆蓋 Piper WAV 正規化、路徑遍歷拒絕、fallback 降級）與 Node `tests/unit/tts-probe.test.ts`（覆蓋探測零外洩與 SSRF 阻擋）（`完成日期：2026-12-29`）。

## Phase 3: Dynamic Admin Config & Sub-Second Hot Reload（Issue #22）
- [x] **3.1** 建立 `telegram-voice-bot/bot/runtime_config.py`（`RuntimeConfigManager`）：支援 Redis `tvb:runtime_config` + Pub/Sub `tvb:config_reload` 訂閱，以及無 Redis 時 `runtime-config.json`（500ms `mtime` 輪詢）雙模式熱重載，損毀 payload 保持最後有效設定（Fail-Closed）（`完成日期：2026-12-29`）。
- [x] **3.2** 將 `handlers.py`（`ALLOWED_USER_IDS`）、`worker.py`（TTS／記憶／每日配額）、`whisper.py`（`WHISPER_MODEL`、`WHISPER_LANGUAGE`）、`opencode_client.py`（`<operator_persona>` 補充區）改為從 `RuntimeConfigManager` 即時讀取，移除過期的 import-time 靜態綁定（`完成日期：2026-12-29`）。
- [x] **3.3** 在 `telegram-voice-bot/bot/observability.py` 與 `main.py` 加入每 5 秒發佈之心跳快照（`tvb:bot_heartbeat` / `bot-heartbeat.json`）與最多 50 筆經 `_redact()` 去敏的最近錯誤 ring buffer（`完成日期：2026-12-29`）。
- [x] **3.4** 建立 `server/runtimeConfigStore.ts` 並更新 `server.ts`：強化 `POST /api/bot/config` 嚴格白名單驗證（明確拒絕所有 Secret 欄位、篩查 `CUSTOM_SYSTEM_PROMPT_APPENDIX` 防 Prompt Injection）、寫入同步匯流排（Redis + 原子檔），並新增 `GET /api/bot/runtime-status`（`完成日期：2026-12-29`）。
- [x] **3.5** 更新 `src/components/BotLiveConsole.tsx` 與 `src/components/SystemResourcesPanel.tsx`：新增動態參數編輯欄位、顯示 Telegram Bot 即時連線狀態／套用版本號／去敏錯誤日誌面板（`完成日期：2026-12-29`）。
- [x] **3.6** 更新 `docker-compose.yml` 掛載共享 `shared_config` Volume 並確認單一 `docker compose up` 可同時聯動 Web 與 Telegram Bot（`完成日期：2026-12-29`）。
- [x] **3.7** 新增雙端整合與安全測試：`telegram-voice-bot/tests/test_runtime_config_hot_reload.py`（驗證 `< 1s` 熱重載、損毀設定 Fail-Closed、心跳去敏）與 Node `tests/unit/runtime-config.test.ts`（驗證嚴格白名單拒絕 Secret 欄位、防 Prompt Injection 與未授權拒絕）（`完成日期：2026-12-29`）。

## Phase 4: Verification, Docs & Issue Closure
- [x] **4.1** 執行完整雙端測試與靜態分析：`pytest`（418 項）、`ruff check`、`ruff format --check`、`mypy`、`bandit`、`lizard`、`npm run lint`、`npm run build`、`npm run test:guard`、`npm run test:unit`（141 項）與 `NODE_ENV=production npm start` 啟動煙霧測試（`完成日期：2026-12-29`）。
- [x] **4.2** 同步更新 `README.md`、`README.zh-TW.md`、`docs/測試覆蓋矩陣.md`、`telegram-voice-bot/Spec_bot_management_web.md`（標註 ADR-01 正式定案）與 `docs/TODO.md`（`完成日期：2026-12-29`）。
- [x] **4.3** 建立 PR（#110、#111、#122、#126 與收尾文件 PR），通過全部 GitHub Actions / CodeQL / Codacy 檢查後合併至 `main`，並於 GitHub Issues `#22`、`#25`、`#26` 回覆實作與驗證紀錄後結案（`完成日期：2026-12-29`）。
