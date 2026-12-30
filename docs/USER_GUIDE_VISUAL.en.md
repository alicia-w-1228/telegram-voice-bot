# Web Voice Bot Visual User Guide (Quick Start by Screenshots)

> 🌐 **Language**: **English** | [繁體中文](./USER_GUIDE_VISUAL.md)

> All screenshots were captured after passing two full rounds of real-machine testing. Sensitive fields (`ALLOWED_USER_IDS`, conversation `uid`, and Redis endpoints) are automatically masked by default.

---

## Step 1 | Complete Security Setup to Unlock the System
On first launch, if `ALLOWED_USER_IDS` or `GEMINI_API_KEY` is not configured, the system locks automatically. Follow the red-bordered prompts on screen to update `.env`, restart the server, and click **"Re-verify Security Status" (我已修正，重新驗證安全狀態)**.

![Step 1 Backend Security Verification Gate](./images/guide/guide_step1_security_gate.png)

---

## Step 2 | Enter the Main Console (Web Bot)
Once verification passes, you will enter the main screen: on the **left**, click the microphone to speak or type a message; on the **right**, switch between Windows 11 / Linux to view startup commands.

![Step 2 Main Console Home](./images/guide/guide_step2_web_bot_main.png)

---

## Step 3 | Chat Testing, Prompt Injection Defense & Voice Config (`Config`)
- **Left panel**: Enter a message and click **"Send" (送出)**. Malicious prompt injection attempts are intercepted in real time, and user IDs are masked as `uid=***` by default.
- **Right panel (`Config`)**: Switch the AI voice persona and click **"Apply Settings" (套用設定)**. `ALLOWED_USER_IDS` is masked by default for protection.

![Step 3 Chat Testing & Redacted Configuration](./images/guide/guide_step3_chat_and_config.png)

---

## Step 4 | Real-Time Two-Way Voice Call (`即時通話 Live` / Live Voice)
Click **`即時通話 Live`** (Live Voice) in the top bar → select an **AI Voice Persona** → click **"Start Live Voice Call" (開始即時語音通話)** to converse directly, with real-time transcripts displayed on the right.

![Step 4 Real-Time Live Voice Call Console](./images/guide/guide_step4_live_voice.png)

---

## Step 5 | View System Resources & Alerts (`系統資源` / System Resources)
Click **`系統資源`** (System Resources) in the top bar to inspect queues, latency, and Redis status (the endpoint is redacted as `local-redis`). Below, you can adjust alert thresholds and click **"Apply Settings" (套用設定)**.

![Step 5 System Resources Monitoring](./images/guide/guide_step5_system_resources.png)

---

## Step 6 | Compliance Audit & SBOM Download (`Compliance`)
Click **`Compliance`** in the top bar to check off audit items, or click **"Download CycloneDX SBOM" (下載 CycloneDX SBOM)** to export the dependency inventory.

![Step 6 Compliance Audit](./images/guide/guide_step6_compliance.png)

---

## Step 7 | Inspect Load Test Metrics & Export Reports (`壓測報告` / Load Test Report)
Click **`壓測報告`** (Load Test Report) in the top bar to view concurrency performance metrics. In the top-right corner, you can click **"Download .md" (下載 .md)** or **"Export PDF Report" (匯出 PDF 報告)**.

![Step 7 System Load Test Report](./images/guide/guide_step7_loadtest.png)
