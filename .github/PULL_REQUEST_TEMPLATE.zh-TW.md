> 🌐 **語言**：[English](./PULL_REQUEST_TEMPLATE.md) | **繁體中文**

## 變更內容（What）

<!-- 簡要說明本次變更內容 -->

## 變更動機（Why）

<!-- 說明背景與動機 -->

## 檢查清單（Checklist）

- [ ] Python 檢查通過（`pytest`、`ruff check .`、`mypy bot/ main.py --ignore-missing-imports`）
- [ ] Web/Node 檢查通過（`npm run lint`、`npm run test:guard`、`npm run test:unit`、`npm run build`）
- [ ] 無寫死之機密資訊（No hardcoded secrets）
- [ ] 若行為有所變更，已更新 `CHANGELOG.md` 與相關文件
- [ ] 採用約定式提交（Conventional commit）訊息
- [ ] 遵循 [docs/開發安全規範.md](https://github.com/alicia-w-1228/telegram-voice-bot/blob/main/docs/開發安全規範.md)：新增路由預設為非公開、使用常值子行程 `argv`、禁止動態匯入、不使用疑似機密的命名
- [ ] 任何 `nosec` / `eslint-disable` / `noqa` 皆已在行內說明理由，並追蹤確認來源非使用者輸入
- [ ] 重構變更已證明「無行為改變」（記錄前後對照）並補上回歸測試

## 安全性取捨（若本 PR 新增或變更防護措施，或涉及驗證／輸入處理／相依套件則必填；否則請填 "N/A"）

<!-- 請於 PR 中記錄設計考量；若有變更防護層級，請同步更新 docs/安全設計與取捨.md。僅完成實作並不足夠，請清楚說明取捨依據。 -->

- **威脅（Threat）**：此變更針對哪類攻擊者或保護哪項資產？（參閱 [docs/安全設計與取捨.md](https://github.com/alicia-w-1228/telegram-voice-bot/blob/main/docs/安全設計與取捨.md) 中的威脅模型）
- **為何採用此控制措施（Why this control）**：曾評估過哪些替代方案？為何予以排除？
- **失效模式（Failure modes）**：此機制在什麼情況下會失效或被繞過？採 fail closed 還是 fail open？原因為何？
- **規模限制（Scale limit）**：在什麼規模或部署型態下會不再適用（例如多實例、多使用者）？
- **驗證方式（Verification）**：由哪項測試或 CI 步驟驗證？請坦白說明尚未驗證的部分。

- [ ] 已更新 `docs/安全設計與取捨.md`（或 N/A：未變更防護層級）
