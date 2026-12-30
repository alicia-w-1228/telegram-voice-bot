# Pre-Deployment Security & Operations Checklist / 部署前安全與維運自我檢查清單

> 🌐 **Language**: **English** | [繁體中文](./SECURITY_CHECKLIST.zh-TW.md)

> Standard operational hardening baseline for self-hosted deployments. Verify every item meets the expected state before running on a personal workstation, VPS, or cloud host.
>
> 適用於本機、VPS 與雲端自架環境的標準部署健檢基準。建議於首次上線前與每次定期維護時逐項確認。

---

## 1. Account & Access Hygiene / 帳號與存取憑證管理

- [ ] **Strong 2FA enabled on source/hosting accounts**: Use a hardware security key (Passkey / FIDO2) or an authenticator app (TOTP); disable SMS-based fallback and store recovery codes offline.
  - 原始碼託管與雲端主機帳號均已啟用硬體金鑰（Passkey）或 Authenticator App 雙重驗證，並離線妥善保存復原碼。
- [ ] **Minimal, short-lived access tokens**: Periodically review Personal Access Tokens, SSH keys, Deploy Keys, and authorized third-party apps; revoke any unused entries and set expiration dates.
  - 定期檢視 Personal Access Tokens、SSH Keys、Deploy Keys 與第三方授權應用程式，移除閒置項目並設定到期日。
- [ ] **Branch protection & automated verification**: Keep CI, static analysis, and lockfile verification required on the default branch before merging changes.
  - 預設分支保持自動化測試、靜態掃描與相依鎖檔驗證為必過條件。
- [ ] **API key minimization**:
  - Store secrets only in local `.env` files or your cloud secret manager — never commit them to version control.
  - Rotate credentials on a regular schedule or immediately when retiring a host.
  - **Zero-cloud-key option (Telegram Bot)**: Point `ZEN_API_BASE` to a local OpenAI-compatible runtime (e.g. Ollama), pair with a self-hosted Whisper endpoint (`WHISPER_URL`) and local Piper or Edge-TTS.

---

## 2. File & Runtime Permissions / 檔案與執行權限基準

Run inside your deployment directory to verify least-privilege ownership and file modes:

```bash
# Confirm environment files are owner-readable/writable only (expected: -rw------- 600)
ls -la .env 2>/dev/null
chmod 600 .env 2>/dev/null || true

# Confirm state directory is private to the service user (expected: drwx------ 700)
chmod 700 "${STATE_DIR:-$HOME/.local/state/web-voice-bot}" 2>/dev/null || true
```

- [ ] `.env` permissions are `0600` and owned exclusively by the dedicated runtime user (on managed cloud platforms like AI Studio / Cloud Run, inject variables via platform **Secrets / Env Vars** instead — no `.env` file is required).
- [ ] Runtime process executes under a **non-root user** (via the provided `Dockerfile` or `telegram-voice-bot/deploy/*.service` systemd sandboxing units).
- [ ] `ALLOWED_USER_IDS` is explicitly configured with your own numeric Telegram ID or custom positive integer (empty defaults to deny-all; `123456` is rejected).
- [ ] `WEB_API_TOKEN` (and `ADMIN_API_TOKEN` for admin endpoints) are set with self-generated high-entropy random values (`openssl rand -hex 32` — **not** your Telegram or Gemini key) whenever accessed beyond direct loopback.
- [ ] `CSP_FRAME_ANCESTORS` remains unset (`'none'` + `X-Frame-Options: DENY`) unless explicitly required by a trusted iframe preview host such as `https://aistudio.google.com`.

---

## 3. Host & Network Baseline / 主機與網路設定基準

Verify that only intended public entry points are reachable and internal services remain bound to loopback (`127.0.0.1`) or an isolated container network:

```bash
# 1. Inspect listening sockets — verify internal services bind strictly to 127.0.0.1
ss -tulpn

# 2. Verify host firewall policy (expected: default deny incoming; allow only required HTTPS/SSH)
sudo ufw status verbose

# 3. Verify SSH daemon baseline (expected: key-based auth only, root login disabled)
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication)\b'
```

Expected baseline:
- [ ] **Firewall**: Default inbound policy set to `deny`; only required TLS entry ports (e.g. `443/tcp` via reverse proxy) and restricted management access are allowed.
- [ ] **Loopback isolation**: Application, metrics, and cache/Redis ports bind strictly to `127.0.0.1` (or remain internal-only inside Docker Compose without host port publication).
- [ ] **TLS termination**: Any remote web access sits behind a trusted HTTPS reverse proxy (`TRUST_PROXY=1`).
- [ ] **SSH hardening**: `PermitRootLogin no` and `PasswordAuthentication no` enforced.

---

## 4. Ongoing Maintenance & Host Audit / 定期巡檢與環境驗證

```bash
# 1. Run built-in environment & configuration preflight
npm run doctor
# (For standalone Telegram Bot)
./telegram-voice-bot/start.sh --check

# 2. Review authorized keys, scheduled tasks, and enabled system services against your known inventory
cat ~/.ssh/authorized_keys 2>/dev/null
crontab -l 2>/dev/null
systemctl list-unit-files --type=service --state=enabled
```

- [ ] Keep OS security patches, Docker base images, Node.js, Python, and pinned lockfiles updated regularly.
- [ ] Verify `/health` and `/ready` after every upgrade, and monitor `/metrics` for unexpected latency or error spikes.
- [ ] Confirm authorized keys, scheduled jobs, and enabled services match your documented deployment inventory.
