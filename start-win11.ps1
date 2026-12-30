$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Output ""
Write-Output "=== Web Voice Bot (Windows 11) 安全啟動與防呆檢查 ==="

# 1. Node.js 22+ check (required for native Node WebSocket in Gemini Live voice proxy)
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "找不到 node，請先安裝 Node.js 22 LTS 以上版本 (https://nodejs.org/) 並重開終端機。"
}
$nodeVer = (& node -v).Trim().TrimStart("v")
$nodeMajor = [int]($nodeVer.Split(".")[0])
if ($nodeMajor -lt 22) {
    Write-Error "Node.js 版本過舊 (目前 v$nodeVer)，請升級至 Node.js 22 LTS 以上版本 (https://nodejs.org/)。"
}
Write-Output "[OK] Node.js v$nodeVer"

# 2. Python 3.11+ check
if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    Write-Error "找不到 python，請先安裝 Python 3.11+ 並勾選 'Add python.exe to PATH'。"
}
$pyVer = (& python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')").Trim()
$pyParts = $pyVer.Split(".")
if (([int]$pyParts[0] -lt 3) -or (([int]$pyParts[0] -eq 3) -and ([int]$pyParts[1] -lt 11))) {
    Write-Error "Python 版本過舊 (目前 $pyVer)，請安裝 Python 3.11+。"
}
Write-Output "[OK] Python $pyVer"

# 3. ffmpeg check
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Warning "找不到 ffmpeg！純文字對話與「即時通話 Live」仍可用，但一般語音訊息轉檔與 MP3 回覆會失敗。"
    Write-Output "    安裝指令：winget install Gyan.FFmpeg  （裝完後請重開終端機）"
} else {
    Write-Output "[OK] ffmpeg 已安裝"
}

# 4. Auto-enable Git secret leak protection hook if inside a git repo
if ((Test-Path ".git") -and (Get-Command git -ErrorAction SilentlyContinue)) {
    $currentHooks = (& git config --get core.hooksPath 2>$null)
    if ([string]::IsNullOrWhiteSpace($currentHooks) -and (Test-Path ".githooks\pre-commit")) {
        & git config core.hooksPath .githooks
        Write-Output "[OK] 已自動啟用 Git 防金鑰外洩 Hook (.githooks/pre-commit)"
    }
    $trackedEnv = (& git ls-files .env 2>$null)
    if (-not [string]::IsNullOrWhiteSpace($trackedEnv)) {
        Write-Warning "警告：.env 目前被 Git 追蹤中！請執行 'git rm --cached .env' 以免把 API Key 推上 GitHub。"
    }
}

# 5. Install Node.js dependencies safely (never run untrusted third-party install scripts)
if (-not (Test-Path "node_modules")) {
    Write-Output "正在安全安裝 Node.js 依賴 (npm ci --ignore-scripts)..."
    npm ci --ignore-scripts
    npm rebuild esbuild
}

# 6. Create isolated Python venv & install hash-verified production dependencies only
$venvPy = ".\telegram-voice-bot\.venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Write-Output "正在建立 Python 虛擬環境並以雜湊驗證安裝正式依賴 (requirements.lock)..."
    python -m venv telegram-voice-bot\.venv
    & $venvPy -m pip install --require-hashes -r telegram-voice-bot\requirements.lock
}

function Protect-EnvFileAcl([string]$filePath) {
    if (-not (Test-Path $filePath)) { return }
    if (Get-Command icacls -ErrorAction SilentlyContinue) {
        try {
            $owner = "$env:USERDOMAIN\$env:USERNAME"
            if ([string]::IsNullOrWhiteSpace($env:USERDOMAIN)) { $owner = $env:USERNAME }
            & icacls $filePath /inheritance:r /grant:r "${owner}:(R,W)" | Out-Null
        } catch {
            # Ignore ACL failures on non-NTFS / FAT32 / exFAT volumes
        }
    }
}

# 7. Foolproof .env, GEMINI_API_KEY & ALLOWED_USER_IDS setup (masked input + NTFS owner-only ACL)
if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Protect-EnvFileAcl ".env"
    Write-Output "[INFO] 已從 .env.example 建立本機 .env（已套用目前使用者專用存取權限）"
}

function Get-EnvValue([string]$filePath, [string]$keyName) {
    if (-not (Test-Path $filePath)) { return "" }
    foreach ($line in Get-Content $filePath -Encoding UTF8) {
        $trimmed = $line.Trim()
        if ($trimmed.StartsWith("#") -or (-not $trimmed.Contains("="))) { continue }
        $parts = $trimmed.Split("=", 2)
        if ($parts[0].Trim() -eq $keyName) {
            return $parts[1].Trim().Trim('"').Trim("'")
        }
    }
    return ""
}

function Set-EnvValue([string]$filePath, [string]$keyName, [string]$newValue) {
    $lines = Get-Content $filePath -Encoding UTF8
    $updated = $false
    $out = @()
    foreach ($line in $lines) {
        if ($line -match "^\s*$([regex]::Escape($keyName))\s*=") {
            $out += "$keyName=`"$newValue`""
            $updated = $true
        } else {
            $out += $line
        }
    }
    if (-not $updated) {
        $out += "$keyName=`"$newValue`""
    }
    [System.IO.File]::WriteAllLines((Resolve-Path $filePath), $out, (New-Object System.Text.UTF8Encoding($false)))
    Protect-EnvFileAcl $filePath
}

$placeholderPattern = "^(MY_GEMINI_API_KEY|YOUR_API_KEY|YOUR_GEMINI_API_KEY|REPLACE_ME|CHANGEME|EXAMPLE|TEST|XXX+|TODO|<.*>)$"
$validKeyChars = "^[A-Za-z0-9._-]{20,}$"
$existingKey = Get-EnvValue ".env" "GEMINI_API_KEY"
if ([string]::IsNullOrWhiteSpace($existingKey)) {
    $existingKey = $env:GEMINI_API_KEY
}
$existingLlmBase = Get-EnvValue ".env" "LLM_API_BASE"
if ([string]::IsNullOrWhiteSpace($existingLlmBase)) { $existingLlmBase = $env:LLM_API_BASE }
$existingLlmKey = Get-EnvValue ".env" "LLM_API_KEY"
if ([string]::IsNullOrWhiteSpace($existingLlmKey)) { $existingLlmKey = $env:LLM_API_KEY }
$existingOpenAiKey = Get-EnvValue ".env" "OPENAI_API_KEY"
if ([string]::IsNullOrWhiteSpace($existingOpenAiKey)) { $existingOpenAiKey = $env:OPENAI_API_KEY }
$existingAnthropicKey = Get-EnvValue ".env" "ANTHROPIC_API_KEY"
if ([string]::IsNullOrWhiteSpace($existingAnthropicKey)) { $existingAnthropicKey = $env:ANTHROPIC_API_KEY }

if (-not [string]::IsNullOrWhiteSpace($existingAnthropicKey) -or -not [string]::IsNullOrWhiteSpace($existingLlmBase) -or -not [string]::IsNullOrWhiteSpace($existingLlmKey) -or -not [string]::IsNullOrWhiteSpace($existingOpenAiKey)) {
    Protect-EnvFileAcl ".env"
    Write-Output "[OK] 已偵測到 Claude / OpenAI 相容 / 地端 Ollama LLM 設定（無須強制設定 GEMINI_API_KEY；僅「即時通話 Live」需要 GEMINI_API_KEY）"
} elseif ([string]::IsNullOrWhiteSpace($existingKey) -or ($existingKey -imatch $placeholderPattern) -or ($existingKey -notmatch $validKeyChars)) {
    Write-Output ""
    Write-Output "尚未設定 LLM 連線（可選 Google Gemini，或在 .env 設定 LLM_PROVIDER=anthropic 接原生 Claude、或 LLM_PROVIDER=openai 接 OpenAI / Groq / OpenRouter / 免金鑰地端 Ollama）。"
    Write-Output "若要使用 Google Gemini（同時啟用「即時通話 Live」雙向語音），請至 Google AI Studio（https://aistudio.google.com/apikey）或 Google Cloud Console 建立 auth key。"
    Write-Output "（支援 AQ. 等新格式 auth key；依 Google 文件，2026 年 9 月起已拒絕 Standard key）"
    Write-Output "請貼上 GEMINI_API_KEY（輸入過程會自動隱藏；若要改用 Claude / OpenAI / Ollama，請先按 Ctrl+C 編輯 .env）："
    $secKey = Read-Host "GEMINI_API_KEY" -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secKey)
    try {
        $plainKey = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
    } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }

    if ([string]::IsNullOrWhiteSpace($plainKey) -or ($plainKey -imatch $placeholderPattern) -or ($plainKey -notmatch $validKeyChars)) {
        Write-Error "金鑰為空或格式無效（Gemini API auth key 僅允許英數字與 . _ -，且長度至少 20 字元）。請重新執行本腳本。"
    }
    Set-EnvValue ".env" "GEMINI_API_KEY" $plainKey
    Write-Output "[OK] 已安全寫入本機 .env（已套用本機帳號專用權限）"
} else {
    Protect-EnvFileAcl ".env"
    Write-Output "[OK] GEMINI_API_KEY 已就緒"
}

$existingAllowlist = Get-EnvValue ".env" "ALLOWED_USER_IDS"
if ([string]::IsNullOrWhiteSpace($existingAllowlist)) {
    $existingAllowlist = $env:ALLOWED_USER_IDS
}
$hasBannedDefault = (",$existingAllowlist," -match ",123456,")
if ([string]::IsNullOrWhiteSpace($existingAllowlist) -or $hasBannedDefault) {
    Write-Output ""
    Write-Output "安全必要項目：尚未設定有效的 ALLOWED_USER_IDS（禁止留空或使用範例 ID 123456）。"
    Write-Output "請輸入允許使用的純數字使用者 ID（例如你的 Telegram User ID，或自訂本機專用正整數；多人以逗號分隔）："
    $inputIds = (Read-Host "ALLOWED_USER_IDS").Trim() -replace "\s+", ""
    if ([string]::IsNullOrWhiteSpace($inputIds) -or ($inputIds -notmatch "^[1-9][0-9]*(,[1-9][0-9]*)*$") -or (",$inputIds," -match ",123456,")) {
        Write-Error "ALLOWED_USER_IDS 必須為有效正整數（不可留空、不可為 123456）。安全驗證未通過，拒絕啟動。"
    }
    Set-EnvValue ".env" "ALLOWED_USER_IDS" $inputIds
    Write-Output "[OK] 已將白名單寫入本機 .env"
}

# 7b. Mandatory security gate check before starting server (fail-closed)
Write-Output ""
Write-Output "=== 執行啟動前強制安全驗證 (node scripts/doctor.mjs) ==="
& node scripts/doctor.mjs
if ($LASTEXITCODE -ne 0) {
    Write-Error "必要安全驗證未通過，系統已中止啟動。請依上方提示修正後重試。"
}

# 8. Port & loopback safety check
$hostAddr = Get-EnvValue ".env" "HOST"
if ([string]::IsNullOrWhiteSpace($hostAddr)) { $hostAddr = "127.0.0.1" }
$portStr = Get-EnvValue ".env" "PORT"
if ([string]::IsNullOrWhiteSpace($portStr)) { $portStr = "3000" }
$portNum = [int]$portStr
$inUse = Get-NetTCPConnection -LocalPort $portNum -State Listen -ErrorAction SilentlyContinue
if ($inUse) {
    Write-Warning "Port $portNum 已被其他程式佔用！若無法啟動，請先關閉佔用程式，或在 .env 設定 PORT=$($portNum + 1)。"
}

Write-Output ""
Write-Output "[SECURITY] 監聽位址：${hostAddr}:${portNum}（預設 127.0.0.1 僅限本機連線，外網無法存取）"
if ((Test-Path "dist\index.html") -and (Test-Path ".\node_modules\.bin\tsx.cmd")) {
    Write-Output "啟動正式版 Web Voice Bot 伺服器（含「即時通話 Live」）-> http://localhost:$portNum"
    $env:NODE_ENV = "production"
    & .\node_modules\.bin\tsx.cmd server.ts
} else {
    Write-Output "啟動開發版 Web Voice Bot 伺服器 -> http://localhost:$portNum"
    npm run dev
}
