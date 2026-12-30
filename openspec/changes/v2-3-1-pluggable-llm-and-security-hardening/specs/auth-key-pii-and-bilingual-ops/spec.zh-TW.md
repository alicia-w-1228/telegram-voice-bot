# Capability: auth-key-pii-and-bilingual-ops（金鑰相容、PII 保護、雙語對等與預發行治理）

> 🌐 **語言**：[English](./spec.md) | **繁體中文**

> **相關 Issues / PRs**：`#148`（PR `#149`）、`#150`（PR `#151`）、`#138`–`#141`（PR `#142`、`#144`）、PR `#143`、PR `#159`

## Purpose

統一支援並脫敏 `AQ.` 新格式 Gemini auth key、落實 Telegram User ID 敏感個資（PII）保護指引、確保全倉庫與發行包達成 100% EN ↔ 繁體中文雙語對等，並將非覆寫式預發行分支治理正式寫入規格。

## ADDED Requirements

### Requirement: AQ. 開頭 Gemini Auth Key 相容性與機密脫敏
啟動腳本（`start-linux.sh`、`start-win11.ps1`）與 `server/securityGate.ts` 應接受含 `.` 字元的 `AQ.` 開頭 Gemini auth key（`^[A-Za-z0-9._-]{20,}$`）；同時 TypeScript（`promptGuard.ts`）、Python（`bot/observability.py`）與 `.githooks/pre-commit` 應遮罩或攔截外洩的 `AQ.` 金鑰。

#### Scenario: AQ. auth key 通過啟動驗證與 Security Gate
- **GIVEN** 一組格式合法的 `AQ.` 開頭 Gemini auth key（長度 >= 20 且含 `.`）
- **WHEN** 經由 `start-linux.sh`、`start-win11.ps1` 與 `evaluateSecurityGate()` 驗證
- **THEN** 驗證應成功通過且不強制要求 `AIza` 前綴

#### Scenario: 外洩的 AQ. 金鑰會於日誌脫敏並遭 pre-commit Hook 攔截
- **GIVEN** 日誌輸出或暫存提交差異（staged diff）中出現 `AQ.` 開頭權杖
- **WHEN** 經過輸出／日誌脫敏器或 `.githooks/pre-commit` 檢查
- **THEN** 日誌與輸出應將其替換為遮罩佔位字，且 pre-commit 應於提交前直接阻擋

### Requirement: Telegram User ID 敏感個資提醒與純網頁替代方案
所有設定文件（`.env.example`、`README*.md`、`docs/release/INSTALL-*.md`、`docs/開發者說明.md`、`docs/DEVELOPER_GUIDE.en.md`）皆應明確提醒真實 Telegram User ID 屬敏感個人識別資料（禁止 commit、貼入 Issue 或出現在截圖），說明 `@userinfobot`／Bot API `getUpdates` 查詢方法，並標註純網頁版可改用自訂正整數（禁 `123456`）。

#### Scenario: 禁用範例 ID 123456 於啟動期被拒，自訂正整數可正常通過
- **GIVEN** 環境設定 `ALLOWED_USER_IDS="123456"`
- **WHEN** 執行 `evaluateSecurityGate()`
- **THEN** `startupPassed` 應為 `false` 且回報違規 `banned_default_user_id`
- **AND** 改設自訂正整數（例如 `ALLOWED_USER_IDS="10001"`）即可通過白名單驗證，不需綁定真實 Telegram 帳號

### Requirement: 全站 100% 雙語文件對等與發行包雙語隨附
倉庫內所有 Markdown 文件皆應成對維護英文與繁體中文版本，頂部附雙向語言切換連結且相對連結 0 斷鏈；Linux 與 Windows 發行壓縮包頂層皆須同時隨附 `INSTALL.md`（繁中）與 `INSTALL.en.md`（英文）。

#### Scenario: 發行封裝包同時含雙語 INSTALL 指南且零機密檔案
- **GIVEN** 由 `main` 建置出的 Linux `.tar.gz` 或 Windows `.zip` 壓縮包
- **WHEN** 發布前進行封裝包內容稽核
- **THEN** 壓縮包頂層應同時存在 `INSTALL.md` 與 `INSTALL.en.md`
- **AND** 壓縮包內不得出現任何 `.env` 檔案

### Requirement: 非覆寫式預發行分支與跨模型驗證發版閘門
預發行測試封裝包應推至全新遞增分支（`preview/vX.Y.Z-rc.N`）並刪除被取代的舊分支 `preview/vX.Y.Z-rc.(N-1)`（禁止 force-push）；未經跨模型驗證與維運者明確授權前，不得自動建立正式 SemVer Git Release Tag。

#### Scenario: 發布新預發行候選包時開新分支並刪舊分支、不強制覆寫
- **GIVEN** 遠端已存在舊預發行分支 `preview/v2.3.1-rc.N`
- **WHEN** `main` 合併新變更後重新打包測試封裝包
- **THEN** 自動化流程應推送全新分支 `preview/v2.3.1-rc.(N+1)` 並刪除 `preview/v2.3.1-rc.N`
- **AND** 在維運者明確核准前不得推送 `v2.3.1` 正式 Git Tag
