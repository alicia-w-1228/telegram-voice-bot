#!/usr/bin/env bash
set -euo pipefail

echo ""
echo "=== Web Voice Bot (Linux / macOS) 安全啟動與防呆檢查 ==="

# 1. Node.js 22+ check (required for native Node WebSocket in Gemini Live voice proxy)
if ! command -v node >/dev/null 2>&1; then
  echo "錯誤：找不到 node，請先安裝 Node.js 22 LTS 以上版本 (https://nodejs.org/)" >&2
  exit 1
fi
NODE_VER="$(node -v | sed 's/^v//')"
NODE_MAJOR="${NODE_VER%%.*}"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "錯誤：Node.js 版本過舊（目前 v$NODE_VER），請升級至 Node.js 22 LTS 以上版本。" >&2
  exit 1
fi
echo "[OK] Node.js v$NODE_VER"

# 2. Python 3.11+ check
if ! command -v python3 >/dev/null 2>&1; then
  echo "錯誤：找不到 python3，請先安裝 Python 3.11+" >&2
  exit 1
fi
PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
PY_OK="$(python3 -c 'import sys; print(1 if sys.version_info >= (3, 11) else 0)')"
if [ "$PY_OK" != "1" ]; then
  echo "錯誤：Python 版本過舊（目前 $PY_VER），請安裝 Python 3.11+。" >&2
  exit 1
fi
echo "[OK] Python $PY_VER"

# 3. ffmpeg check
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "警告：找不到 ffmpeg！純文字對話與「即時通話 Live」仍可用，但一般語音訊息轉檔與 MP3 回覆會失敗。" >&2
  echo "    Ubuntu/Debian 安裝：sudo apt update && sudo apt install -y ffmpeg python3-venv" >&2
else
  echo "[OK] ffmpeg 已安裝"
fi

# 4. Auto-enable Git secret leak protection hook if inside a git repo
if [ -d ".git" ] && command -v git >/dev/null 2>&1; then
  CURRENT_HOOKS="$(git config --get core.hooksPath 2>/dev/null || true)"
  if [ -z "$CURRENT_HOOKS" ] && [ -f ".githooks/pre-commit" ]; then
    chmod +x .githooks/pre-commit 2>/dev/null || true
    git config core.hooksPath .githooks
    echo "[OK] 已自動啟用 Git 防金鑰外洩 Hook (.githooks/pre-commit)"
  fi
  if git ls-files --error-unmatch .env >/dev/null 2>&1; then
    echo "警告：.env 目前被 Git 追蹤中！請立刻執行 'git rm --cached .env' 以免把 API Key 推上 GitHub。" >&2
  fi
fi

# 5. Install Node.js dependencies safely (never run untrusted third-party install scripts)
if [ ! -d "node_modules" ]; then
  echo "正在安全安裝 Node.js 依賴 (npm ci --ignore-scripts)..."
  npm ci --ignore-scripts
  npm rebuild esbuild
fi

# 6. Create isolated Python venv & install hash-verified production dependencies only
VENV_PY="./telegram-voice-bot/.venv/bin/python"
if [ ! -x "$VENV_PY" ]; then
  echo "正在建立 Python 虛擬環境並以雜湊驗證安裝正式依賴 (requirements.lock)..."
  python3 -m venv telegram-voice-bot/.venv
  "$VENV_PY" -m pip install --require-hashes -r telegram-voice-bot/requirements.lock
fi

# 7. Foolproof .env, GEMINI_API_KEY & ALLOWED_USER_IDS setup (masked input + chmod 600)
if [ ! -f ".env" ]; then
  cp .env.example .env
  chmod 600 .env 2>/dev/null || true
  echo "[INFO] 已從 .env.example 建立本機 .env（權限 600，僅目前使用者可讀寫）"
fi

read_env_val() {
  local key="$1"
  local line
  line="$(grep -E "^[[:space:]]*${key}=" .env 2>/dev/null | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  printf '%s' "$line"
}

write_env_val() {
  local key="$1"
  local val="$2"
  python3 - "$key" "$val" <<'PYEOF'
import pathlib, re, sys
k, v = sys.argv[1], sys.argv[2]
env_file = pathlib.Path(".env")
lines = env_file.read_text(encoding="utf-8").splitlines()
updated = False
out = []
pat = re.compile(rf"^\s*{re.escape(k)}\s*=")
for line in lines:
    if pat.match(line):
        out.append(f'{k}="{v}"')
        updated = True
    else:
        out.append(line)
if not updated:
    out.append(f'{k}="{v}"')
env_file.write_text("\n".join(out) + "\n", encoding="utf-8")
PYEOF
  chmod 600 .env 2>/dev/null || true
}

is_invalid_key() {
  local k="$1"
  if [ -z "$k" ] || [ "${#k}" -lt 20 ]; then
    return 0
  fi
  # Strict allowlist: Gemini API auth keys (including AQ. format) only contain [A-Za-z0-9._-] (blocks quotes, $, backticks, spaces)
  if ! printf '%s' "$k" | grep -qE '^[A-Za-z0-9._-]{20,}$'; then
    return 0
  fi
  if printf '%s' "$k" | grep -qiE '^(MY_GEMINI_API_KEY|YOUR_API_KEY|YOUR_GEMINI_API_KEY|REPLACE_ME|CHANGEME|EXAMPLE|TEST|XXX+|TODO)$'; then
    return 0
  fi
  return 1
}

EXISTING_KEY="${GEMINI_API_KEY:-$(read_env_val GEMINI_API_KEY)}"
EXISTING_LLM_BASE="${LLM_API_BASE:-$(read_env_val LLM_API_BASE)}"
EXISTING_LLM_KEY="${LLM_API_KEY:-$(read_env_val LLM_API_KEY)}"
EXISTING_OPENAI_KEY="${OPENAI_API_KEY:-$(read_env_val OPENAI_API_KEY)}"
EXISTING_ANTHROPIC_KEY="${ANTHROPIC_API_KEY:-$(read_env_val ANTHROPIC_API_KEY)}"
if [ -n "$EXISTING_ANTHROPIC_KEY" ] || [ -n "$EXISTING_LLM_BASE" ] || [ -n "$EXISTING_LLM_KEY" ] || [ -n "$EXISTING_OPENAI_KEY" ]; then
  chmod 600 .env 2>/dev/null || true
  echo "[OK] 已偵測到 Claude / OpenAI 相容 / 地端 Ollama LLM 設定（無須強制設定 GEMINI_API_KEY；僅「即時通話 Live」需要 GEMINI_API_KEY）"
elif is_invalid_key "$EXISTING_KEY"; then
  echo ""
  echo "尚未設定 LLM 連線（可選 Google Gemini，或在 .env 設定 LLM_PROVIDER=anthropic 接原生 Claude、或 LLM_PROVIDER=openai 接 OpenAI / Groq / OpenRouter / 免金鑰地端 Ollama）。"
  echo "若要使用 Google Gemini（同時啟用「即時通話 Live」雙向語音），請至 Google AI Studio（https://aistudio.google.com/apikey）或 Google Cloud Console 建立 auth key。"
  echo "（支援 AQ. 等新格式 auth key；依 Google 文件，2026 年 9 月起已拒絕 Standard key）"
  echo "請貼上 GEMINI_API_KEY（輸入過程會自動隱藏；若要改用 Claude / OpenAI / Ollama，請先按 Ctrl+C 編輯 .env）："
  read -rsp "GEMINI_API_KEY: " INPUT_KEY
  echo ""
  INPUT_KEY="$(printf '%s' "$INPUT_KEY" | tr -d '\r\n')"
  if is_invalid_key "$INPUT_KEY"; then
    echo "錯誤：金鑰為空或格式無效（僅允許英數字與 . _ -，不含空白且長度至少 20 字元）。請重新執行 ./start-linux.sh" >&2
    exit 1
  fi
  write_env_val "GEMINI_API_KEY" "$INPUT_KEY"
  echo "[OK] 已安全寫入本機 .env（權限 600）"
else
  chmod 600 .env 2>/dev/null || true
  echo "[OK] GEMINI_API_KEY 已就緒"
fi

EXISTING_ALLOWLIST="${ALLOWED_USER_IDS:-$(read_env_val ALLOWED_USER_IDS)}"
if [ -z "$EXISTING_ALLOWLIST" ] || printf ',%s,' "$EXISTING_ALLOWLIST" | grep -q ',123456,'; then
  echo ""
  echo "安全必要項目：尚未設定有效的 ALLOWED_USER_IDS（禁止留空或使用範例 ID 123456）。"
  echo "請輸入允許使用的純數字使用者 ID（例如你的 Telegram User ID，或自訂本機專用正整數；多人以逗號分隔）："
  read -rp "ALLOWED_USER_IDS: " INPUT_IDS
  INPUT_IDS="$(printf '%s' "$INPUT_IDS" | tr -d ' \r\n')"
  if [ -z "$INPUT_IDS" ] || ! printf '%s' "$INPUT_IDS" | grep -qE '^[1-9][0-9]*(,[1-9][0-9]*)*$' || printf ',%s,' "$INPUT_IDS" | grep -q ',123456,'; then
    echo "錯誤：ALLOWED_USER_IDS 必須為有效正整數（不可留空、不可為 123456）。安全驗證未通過，拒絕啟動。" >&2
    exit 1
  fi
  write_env_val "ALLOWED_USER_IDS" "$INPUT_IDS"
  echo "[OK] 已將白名單寫入本機 .env（權限 600）"
fi

# 7b. Mandatory security gate check before starting server (fail-closed)
echo ""
echo "=== 執行啟動前強制安全驗證 (node scripts/doctor.mjs) ==="
if ! node scripts/doctor.mjs; then
  echo "錯誤：必要安全驗證未通過，系統已中止啟動。請依上方提示修正後重試。" >&2
  exit 1
fi

# 8. Adaptive Resource Detection (<= 1 GB RAM -> 1C/1G Single Telegram Bot; > 1 GB -> Unified High-Concurrency Single Website)
PROFILE_EVAL="$(PYTHONPATH=telegram-voice-bot PYTHONDONTWRITEBYTECODE=1 "$VENV_PY" telegram-voice-bot/bot/resource_profile.py --shell 2>/dev/null || PYTHONPATH=telegram-voice-bot PYTHONDONTWRITEBYTECODE=1 python3 telegram-voice-bot/bot/resource_profile.py --shell 2>/dev/null || true)"
if [ -n "$PROFILE_EVAL" ]; then
  eval "$PROFILE_EVAL"
fi
PROFILE_MODE="${PROFILE_MODE:-high_concurrency}"
EFFECTIVE_RAM_MB="${EFFECTIVE_RAM_MB:-2048}"
EFFECTIVE_CPU_CORES="${EFFECTIVE_CPU_CORES:-2}"
MAX_BOT_INSTANCES="${MAX_BOT_INSTANCES:-4}"

echo "[RESOURCE] 偵測到有效可用記憶體: ${EFFECTIVE_RAM_MB} MB / CPU: ${EFFECTIVE_CPU_CORES} 核心"
echo "[RESOURCE] 自動選定部署模式: ${PROFILE_MODE} (${PROFILE_TIER:-default}, max_bots=${MAX_BOT_INSTANCES})"

if [ "$PROFILE_MODE" = "constrained_1c1g" ]; then
  echo ""
  echo "=================================================================="
  echo " [1C/1G 保護模式] 伺服器可用記憶體 <= 1 GB (${EFFECTIVE_RAM_MB} MB)"
  echo " 僅啟用受限 1 核心 CPU / 1 GB RAM 單一 Telegram Bot，不啟動高併發多 Bot 與多餘服務"
  echo "=================================================================="
  export DEPLOYMENT_PROFILE="constrained"
  export MAX_BOT_INSTANCES="1"
  export BOT_WORKERS="1"
  export CONCURRENT_UPDATES="1"
  export BOT_QUEUE_MAXSIZE="10"
  export FFMPEG_CONCURRENCY="1"
  export TTS_CONCURRENCY="2"
  export REDIS_SEMAPHORE_ENABLED="false"
  export OMP_NUM_THREADS="1"
  if command -v taskset >/dev/null 2>&1; then
    exec taskset -c 0 "$VENV_PY" telegram-voice-bot/main.py
  else
    exec "$VENV_PY" telegram-voice-bot/main.py
  fi
fi

# 9. Port & loopback safety check (default HOST=127.0.0.1 — local-only, inaccessible from external network)
export DEPLOYMENT_PROFILE="${DEPLOYMENT_PROFILE:-auto}"
export MAX_BOT_INSTANCES
export BOT_WORKERS="${BOT_WORKERS:-4}"
export CONCURRENT_UPDATES="${CONCURRENT_UPDATES:-4}"
export BOT_QUEUE_MAXSIZE="${BOT_QUEUE_MAXSIZE:-32}"
export FFMPEG_CONCURRENCY="${FFMPEG_CONCURRENCY:-2}"
export TTS_CONCURRENCY="${TTS_CONCURRENCY:-8}"
export REDIS_SEMAPHORE_ENABLED="${REDIS_SEMAPHORE_ENABLED:-true}"

HOST_ADDR="${HOST:-$(read_env_val HOST)}"
HOST_ADDR="${HOST_ADDR:-127.0.0.1}"
PORT_NUM="${PORT:-$(read_env_val PORT)}"
PORT_NUM="${PORT_NUM:-3000}"

if command -v ss >/dev/null 2>&1 && ss -ltn "( sport = :$PORT_NUM )" 2>/dev/null | grep -q ":$PORT_NUM"; then
  echo "警告：Port $PORT_NUM 已被其他程式佔用！若無法啟動，請在 .env 設定 PORT=$((PORT_NUM + 1))" >&2
fi

echo ""
echo "[SECURITY] 監聽位址：${HOST_ADDR}:${PORT_NUM}（預設 127.0.0.1 僅限本機連線，外網無法存取）"
if [ -f "dist/index.html" ] && [ -x "./node_modules/.bin/tsx" ]; then
  echo "啟動正式版 Web Voice Bot 伺服器（含「即時通話 Live」）-> http://localhost:${PORT_NUM}"
  exec env NODE_ENV=production ./node_modules/.bin/tsx server.ts
else
  echo "啟動開發版 Web Voice Bot 伺服器 -> http://localhost:${PORT_NUM}"
  exec npm run dev
fi
