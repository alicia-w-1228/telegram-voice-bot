# 部署前安全與維運自我檢查清單

> 🌐 **語言**：[English](./SECURITY_CHECKLIST.md) | **繁體中文**

> 適用於本機、VPS 與雲端自架環境的標準部署健檢基準。建議於首次上線前與每次定期維護時逐項確認每個項目皆符合預期安全狀態。

---

## 1. 帳號與存取憑證管理

- [ ] **原始碼託管與雲端主機帳號啟用高強度 2FA**：使用硬體安全金鑰（Passkey / FIDO2）或 Authenticator App（TOTP）；停用簡訊（SMS）備援驗證，並將復原碼離線妥善保存。
- [ ] **最小化且具期限的存取憑證**：定期檢視 Personal Access Tokens、SSH Keys、Deploy Keys 與已授權的第三方應用程式；撤銷閒置項目並設定到期日。
- [ ] **分支保護與自動化驗證**：在預設分支合併變更前，持續將 CI、靜態分析與相依鎖檔驗證設為必要通過條件。
- [ ] **API 金鑰最小化**：
  - 機密僅存放在本機 `.env` 檔案或雲端 Secret Manager 中 — 絕對不可提交至版本控制系統。
  - 定期輪換憑證，或在主機汰換／退役時立即撤銷與輪換。
  - **零雲端金鑰選項（Telegram Bot）**：將 `ZEN_API_BASE` 指向本機 OpenAI 相容執行環境（例如 Ollama），並搭配自架 Whisper 端點（`WHISPER_URL`）及本機 Piper 或 Edge-TTS。

---

## 2. 檔案與執行權限基準

請於部署目錄中執行以下指令，確認符合最小權限原則的擁有者與檔案模式：

```bash
# 確認環境變數檔僅限擁有者本人可讀寫（預期：-rw------- 600）
ls -la .env 2>/dev/null
chmod 600 .env 2>/dev/null || true

# 確認狀態目錄僅限服務帳號私密存取（預期：drwx------ 700）
chmod 700 "${STATE_DIR:-$HOME/.local/state/web-voice-bot}" 2>/dev/null || true
```

- [ ] `.env` 權限為 `0600` 且僅由專屬執行帳號擁有（在 AI Studio / Cloud Run 等託管雲端平台上，請改用平台 **Secrets / Env Vars** 注入環境變數 — 不需要建立 `.env` 檔案）。
- [ ] 執行程序以 **非 root 使用者（non-root user）** 身分運行（透過專案提供的 `Dockerfile` 或 `telegram-voice-bot/deploy/*.service` systemd 沙箱單元）。
- [ ] `ALLOWED_USER_IDS` 已明確填入你自己的純數字 Telegram ID 或自訂正整數（留空預設為全面拒絕；範例值 `123456` 會被系統拒絕）。
- [ ] 只要開放本機迴路以外的存取，已使用自行產生的高熵隨機值設定 `WEB_API_TOKEN`（及管理端點用的 `ADMIN_API_TOKEN`，例如 `openssl rand -hex 32` — **不是**你的 Telegram 或 Gemini 金鑰）。
- [ ] 除非明確需要由受信任的 iframe 預覽主機（例如 `https://aistudio.google.com`）嵌入，否則保持 `CSP_FRAME_ANCESTORS` 未設定（預設 `'none'` + `X-Frame-Options: DENY`）。

---

## 3. 主機與網路設定基準

確認僅有預期的對外入口可供連線，內部服務皆嚴格綁定於本機迴路（`127.0.0.1`）或隔離的容器網路中：

```bash
# 1. 檢視監聽中的 Socket — 確認內部服務嚴格綁定於 127.0.0.1
ss -tulpn

# 2. 驗證主機防火牆規則（預期：預設拒絕連入；僅放行必要的 HTTPS/SSH）
sudo ufw status verbose

# 3. 驗證 SSH 守護程式安全基準（預期：僅允許金鑰登入、停用 root 登入）
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication)\b'
```

預期安全基準：
- [ ] **防火牆**：預設連入（inbound）策略設為 `deny`；僅放行必要的 TLS 入口埠（例如透過反向代理開放 `443/tcp`）與受限的管理存取來源。
- [ ] **本機迴路隔離**：應用程式、指標（metrics）與快取／Redis 埠皆嚴格綁定於 `127.0.0.1`（或在 Docker Compose 內維持僅內部網路存取，不對主機發布埠口）。
- [ ] **TLS 終止**：任何遠端網頁存取皆位於受信任的 HTTPS 反向代理後方（`TRUST_PROXY=1`）。
- [ ] **SSH 強化**：已強制套用 `PermitRootLogin no` 與 `PasswordAuthentication no`。

---

## 4. 定期巡檢與環境驗證

```bash
# 1. 執行內建環境與設定預檢
npm run doctor
# （若為獨立 Telegram Bot 部署）
./telegram-voice-bot/start.sh --check

# 2. 對照已知清單檢視已授權金鑰、排程任務與已啟用的系統服務
cat ~/.ssh/authorized_keys 2>/dev/null
crontab -l 2>/dev/null
systemctl list-unit-files --type=service --state=enabled
```

- [ ] 定期更新作業系統安全修補、Docker 基礎映像檔、Node.js、Python 與鎖定的相依鎖檔。
- [ ] 每次升級後皆確認 `/health` 與 `/ready` 正常回應，並監控 `/metrics` 是否出現異常延遲或錯誤飆升。
- [ ] 確認已授權 SSH 金鑰、排程工作與已啟用的系統服務皆與已建檔的部署清冊一致。
