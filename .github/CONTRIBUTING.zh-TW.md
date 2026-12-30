# 貢獻指南

> 🌐 **語言**：[English](./CONTRIBUTING.md) | **繁體中文**

1. Fork 本儲存庫
2. 建立功能分支（feature branch）
3. 進行修改
4. 執行 Python 檢查（`cd telegram-voice-bot && pytest && ruff check . && mypy bot/ main.py --ignore-missing-imports`）與 Web/Node 檢查（`npm run lint && npm run test:guard && npm run test:unit && npm run build`）——全部皆須通過
5. 使用約定式提交（Conventional Commits）格式撰寫 commit 訊息
6. 開啟目標指向 `main` 的 Pull Request

## 開發規範

- **請務必閱讀並遵循 [docs/開發安全規範.md](../docs/開發安全規範.md)**（涵蓋機密管理、對外暴露路由、子行程／路徑／匯入規範、靜態檢查抑制政策與 PR 前檢查）。此規範對每一次變更皆為強制要求，包含由 AI 協助產生的程式碼。
- 修改部署或驗證設定前，請先檢視 [docs/SECURITY_CHECKLIST.md](../docs/SECURITY_CHECKLIST.md)。
- CI 與 CodeQL 檢查皆須通過
- 禁止寫死任何機密資訊（hardcoded secrets）
- 遵循既有程式碼風格（Python 使用 `ruff`，Web/Node 使用嚴格模式的 TypeScript）
