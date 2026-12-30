# OpenSpec 規格總索引（`openspec/`）

> 🌐 **語言**：[English](./README.md) | **繁體中文**

本目錄依 [`config.yaml`](./config.yaml)（`schema: spec-driven`）歸檔 **Telegram & Web AI Voice Bot** 的所有重大變更提案、架構決策取捨（ADR）與可驗證的 `GIVEN/WHEN/THEN` 能力規格，確保任何協作者與審查者都能直接看懂「做了什麼、為什麼這樣取捨、哪些還在待確認」。

## 變更規格清冊

| Change ID | 狀態 | 涵蓋範圍與核心取捨 | 文件入口 |
|---|---|---|---|
| **`non-llm-audio-transcription`** | 🟡 **提案待審閱（尚未異動任何程式碼）** | 不使用 LLM 之音檔轉逐字稿（`POST /api/bot/transcribe`、`json`/`.txt`/`.srt`）、可抽換非 LLM ASR（`whisper_cpp` / `faster_whisper` / `http_whisper`）、靜音點防切字切片、零 LLM 金鑰 `SecurityGate` 解耦與防音訊炸彈護欄。 | [Proposal](./changes/non-llm-audio-transcription/proposal.md) · [Design & ADRs](./changes/non-llm-audio-transcription/design.md) · [Tasks](./changes/non-llm-audio-transcription/tasks.md) |
| **`v2-3-1-pluggable-llm-and-security-hardening`** | ✅ **已完成（`main @ c760672`）** | 可抽換 Web LLM（`server/llmProvider.ts`：OpenAI 相容／免金鑰 Ollama＋防 SSRF 閘門）、`GEMINI_API_KEY` 範圍切分、BotGuard 移除 `human` 繞過與 HTTP 429 限流、`AQ.` 金鑰相容、Telegram User ID PII 保護、以及 100% 雙語與非覆寫預發行分支治理。 | [Proposal](./changes/v2-3-1-pluggable-llm-and-security-hardening/proposal.md) · [Design & ADR-01–05](./changes/v2-3-1-pluggable-llm-and-security-hardening/design.md) · [Tasks](./changes/v2-3-1-pluggable-llm-and-security-hardening/tasks.md) |
| **`align-issues-22-25-26`** | ✅ **已完成（`v2.3.1-rc.1`）** | 持久化多輪記憶（`Redis` TTL / `SQLite` WAL `0600`）、可插拔 TTS（修復 `Piper` WAV→MP3＋`/api/bot/tts/probe`＋備援降級）、以及統一採 Node/Express + React 之亞秒級動態熱重載（ADR-01）。 | [Proposal](./changes/align-issues-22-25-26/proposal.md) · [Design & ADR-01–04](./changes/align-issues-22-25-26/design.md) · [Tasks](./changes/align-issues-22-25-26/tasks.md) |

## 協作規則
1. **先規格、後程式**：所有非微小的架構或功能變更一律先以 `status: proposed` 建立雙語 `proposal`、`design`（含 ADR、替代方案比較與 1C/1G 記憶體影響）、`specs/*/spec.{md,zh-TW.md}`（`GIVEN/WHEN/THEN`）與 `tasks`。
2. **審閱放行閘門**：必須待專案擁有者確認規格與待決 ADR 後，才開始異動程式碼。
3. **100% 雙語對等**：`openspec/` 內所有 Markdown 文件皆成對維護中英文版本且零相對斷鏈。
