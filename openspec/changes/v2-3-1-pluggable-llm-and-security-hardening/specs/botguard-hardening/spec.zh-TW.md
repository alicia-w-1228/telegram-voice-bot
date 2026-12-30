# Capability: botguard-hardening（BotGuard 反爬蟲加固與多層限流）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **相關 Issue / PR**：`#146` / PR `#147`（`add0b67`）— 移除 `human` 繞過特權、統一挑戰驗證與雙層 HTTP 429 限流

## Purpose

消除 BotGuard 原本的 `human` 風險評分繞過特權，在所有挑戰模式強制執行加密簽章與工作量證明（PoW），對挑戰發行與單一權杖使用量加上 HTTP 429 限流，並於文件誠實定調 BotGuard 僅為反爬蟲摩擦層、絕非身分驗證。

## ADDED Requirements

### Requirement: 統一非特權挑戰權杖範圍
BotGuard（`server/botGuard.ts`）不得簽發任何可略過行為風險評分的權杖範圍；所有通過挑戰的瀏覽器權杖一律使用 300 秒 `browser` 範圍，且每次後續請求皆須持續接受行為風險評估。

#### Scenario: 通過挑戰的 browser 權杖仍受行為風險評分檢核
- **GIVEN** 用戶端完成合法 BotGuard 挑戰並取得 AES-256-GCM 綁定 IP／UA 的 `browser` 權杖（TTL 300 秒）
- **WHEN** 後續請求攜帶此權杖卻出現高風險自動化行為（如短時間異常突發或可疑標頭）
- **THEN** BotGuard 不得因權杖範圍而略過行為風險評分
- **AND** 權杖 payload 不得包含任何可繞過評分的 `human` 特權標記

### Requirement: 全模式強制非自動化 UA、HMAC 簽章與 PoW 驗證
挑戰驗證（`POST /api/bot/challenge/verify`）於所有挑戰模式下皆須要求非自動化 User-Agent、有效伺服器 HMAC 挑戰簽章與有效 SHA-256 Proof-of-Work 解。

#### Scenario: 自動化 User-Agent 或無效 PoW 一律回傳 HTTP 403
- **GIVEN** 用戶端以自動化 User-Agent（如 `curl`、`python-requests`）或無效 PoW nonce／遭竄改 HMAC 提交 `/api/bot/challenge/verify`
- **WHEN** BotGuard 驗證該請求
- **THEN** BotGuard 應回傳 `HTTP 403` 且不得簽發 `X-Bot-Guard-Token`

### Requirement: 每 IP 挑戰限流與每權杖使用量限流（HTTP 429）
BotGuard 應強制套用滑動視窗限流並回傳 `HTTP 429` 與 `Retry-After`：每 IP 呼叫 `/api/bot/challenge*` 上限 **12 次／分鐘**；單一權杖總請求上限 **60 次／分鐘**（其中寫入型請求上限 **20 次／分鐘**）。

#### Scenario: 單一 IP 短時間過量索取挑戰回傳 HTTP 429
- **GIVEN** 單一用戶端 IP 於 60 秒內呼叫 `/api/bot/challenge` 超過 12 次
- **WHEN** 第 13 次請求在視窗內到達
- **THEN** BotGuard 應回傳 `HTTP 429` 並附帶正數 `Retry-After` 標頭

#### Scenario: 單一權杖寫入請求超過每分鐘 20 次回傳 HTTP 429
- **GIVEN** 已驗證的 `browser` 權杖於 60 秒內送出 20 次間隔正常的寫入（`POST`）請求
- **WHEN** 第 21 次寫入請求於同一 60 秒視窗內到達
- **THEN** BotGuard 應以 `HTTP 429` 拒絕該請求

### Requirement: 誠實標註安全邊界（反爬蟲摩擦層，非身分驗證）
專案文件（`README*.md`、`docs/安全設計與取捨.md`、`docs/SECURITY_DESIGN_AND_TRADEOFFS.en.md`）應明文說明 BotGuard 屬於輕量反爬蟲摩擦層而非身分驗證，對外公開部署必須啟用 `WEB_API_TOKEN` 並加掛邊緣 WAF／Cloudflare Turnstile。

#### Scenario: 對外公開部署文件明確要求 WEB_API_TOKEN 與邊緣 WAF
- **GIVEN** 維運者查閱 `README.md` 或 `README.zh-TW.md` 的安全架構章節
- **WHEN** 評估 BotGuard 是否足以保護公開網際網路服務
- **THEN** 文件應明確指出 BotGuard 並非身分驗證，並建議搭配 `WEB_API_TOKEN` 與 Cloudflare Turnstile / WAF
