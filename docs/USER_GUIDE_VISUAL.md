# Web Voice Bot 圖解操作手冊（看圖就會用）

> 🌐 **語言**：[English](./USER_GUIDE_VISUAL.en.md) | **繁體中文**

> 所有截圖皆來自實機兩輪測試通過後的畫面，敏感欄位（`ALLOWED_USER_IDS`、對話 `uid`、Redis 端點）已由程式預設遮罩保護。

---

## Step 1｜完成安全設定，解鎖系統
首次啟動若未設定 `ALLOWED_USER_IDS` 或 `GEMINI_API_KEY`，系統會自動鎖定。依畫面紅框提示修改 `.env` 並重啟後，按 **「我已修正，重新驗證安全狀態」**。

![Step 1 後端安全驗證閘道](./images/guide/guide_step1_security_gate.png)

---

## Step 2｜進入主控台（Web Bot）
驗證通過後進入主畫面：**左側**按麥克風說話或打字；**右側**可切換 Windows 11 / Linux 查看啟動指令。

![Step 2 主控台首頁](./images/guide/guide_step2_web_bot_main.png)

---

## Step 3｜對話測試、防注入保護與語音設定（Config）
- **左側**：輸入訊息按 **「送出」**，惡意提示詞注入會即時攔截，使用者 ID 預設遮罩為 `uid=***`。
- **右側 `Config`**：切換語音聲線後按 **「套用設定」**，`ALLOWED_USER_IDS` 預設遮罩保護。

![Step 3 對話測試與去敏設定](./images/guide/guide_step3_chat_and_config.png)

---

## Step 4｜即時雙向語音通話（即時通話 Live）
點上方 **`即時通話 Live`** → 選擇 **AI 語音角色** → 按 **「開始即時語音通話」** 即可直接對話，右側即時顯示逐字稿。

![Step 4 即時語音通話控制台](./images/guide/guide_step4_live_voice.png)

---

## Step 5｜查看系統資源與告警（系統資源）
點上方 **`系統資源`** 檢視佇列、延遲與 Redis 狀態（端點已去敏為 `local-redis`），下方可調整告警門檻並按 **「套用設定」**。

![Step 5 系統資源監控](./images/guide/guide_step5_system_resources.png)

---

## Step 6｜合規稽核與 SBOM 下載（Compliance）
點上方 **`Compliance`** 勾選檢核表，或按 **「下載 CycloneDX SBOM」** 匯出套件清單。

![Step 6 Compliance 稽核](./images/guide/guide_step6_compliance.png)

---

## Step 7｜檢視壓測數據與匯出報告（壓測報告）
點上方 **`壓測報告`** 查看併發效能數據，右上角可 **「下載 .md」** 或 **「匯出 PDF 報告」**。

![Step 7 系統壓力測試報告](./images/guide/guide_step7_loadtest.png)
