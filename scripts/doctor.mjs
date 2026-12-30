#!/usr/bin/env node
/**
 * Cross-platform (Windows 11 / Linux / macOS) self-hosting preflight doctor.
 * Run with: npm run doctor
 * Never prints secret values — only pass/warn/fail diagnostics and exact fix commands.
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  isCloudHostedRuntime,
  isLoopbackHost,
  resolveListenHost,
} from '../server/runtimeHost.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';

const PLACEHOLDER_RE =
  /^(my_gemini_api_key|your_api_key|your_gemini_api_key|replace_me|changeme|example|test|xxx+|todo|<.*>)$/i;

let failures = 0;
let warnings = 0;

function pass(label, detail) {
  console.log(`  [OK]   ${label}${detail ? ` — ${detail}` : ''}`);
}

function warn(label, detail, fix) {
  warnings += 1;
  console.log(`  [WARN] ${label}${detail ? ` — ${detail}` : ''}`);
  if (fix) console.log(`         建議處理：${fix}`);
}

function fail(label, detail, fix) {
  failures += 1;
  console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  if (fix) console.log(`         修正方式：${fix}`);
}

function runCmd(cmd, args, cwd = ROOT) {
  // eslint-disable-next-line security/detect-child-process -- runCmd is called only with literals (git/ffmpeg) or the locally resolved Python binary (PYTHON_BIN/venv, operator-controlled); shell=false
  return spawnSync(cmd, args, {
    cwd,
    encoding: 'utf-8',
    shell: false,
    timeout: 10000,
  });
}

function parseEnvFile(filePath) {
  // Null-prototype object: keys come from a user-editable .env, so `__proto__=x` must stay a plain key.
  const result = Object.create(null);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- local CLI diagnostics; paths are repo-relative constants or the user's own .env
  if (!fs.existsSync(filePath)) return result;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- local CLI diagnostics; paths are repo-relative constants or the user's own .env
  const content = fs.readFileSync(filePath, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function resolvePythonBin() {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const candidates = [
    path.join(ROOT, 'telegram-voice-bot', '.venv', 'Scripts', 'python.exe'),
    path.join(ROOT, 'telegram-voice-bot', '.venv', 'bin', 'python'),
    path.join(ROOT, '.venv', 'Scripts', 'python.exe'),
    path.join(ROOT, '.venv', 'bin', 'python'),
    '/opt/bot-venv/bin/python',
  ];
  for (const c of candidates) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- local CLI diagnostics; paths are repo-relative constants or the user's own .env
    if (fs.existsSync(c)) return c;
  }
  return IS_WIN ? 'python' : 'python3';
}

function checkPortAvailable(port, hostAddr) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => {
      resolve(false);
    });
    srv.once('listening', () => {
      srv.close(() => {
        resolve(true);
      });
    });
    srv.listen({ port, host: hostAddr, exclusive: true });
  });
}

function inspectOptionalPythonDeps(pyBin) {
  const probeScript =
    'import importlib.util, json; mods = ["redis", "edge_tts", "dotenv", "httpx", "telegram", "faster_whisper", "pytest"]; print(json.dumps([m for m in mods if importlib.util.find_spec(m) is None]))';
  const depCheck = runCmd(pyBin, ['-c', probeScript]);
  if (depCheck.status !== 0) {
    warn(
      '選用 Python 套件檢測失敗',
      'Web / Gemini Live 即時通話仍可運作，但無法驗證本機 Python 橋接與 Telegram Bot 相依套件',
      IS_WIN
        ? '執行 powershell -NoProfile -ExecutionPolicy Bypass -File .\\start-win11.ps1 自動建立虛擬環境'
        : '執行 ./start-linux.sh 自動建立虛擬環境'
    );
    return;
  }
  let missing = [];
  try {
    const parsed = JSON.parse(depCheck.stdout.trim());
    if (Array.isArray(parsed)) {
      missing = parsed.filter((item) => typeof item === 'string');
    }
  } catch {
    missing = ['unknown'];
  }

  if (missing.length === 0) {
    pass('選用 Python 語音與 Bot 套件', 'redis / edge-tts / dotenv / httpx / telegram / faster-whisper / pytest 皆可用');
    return;
  }

  const bridgeMissing = missing.filter((m) => ['redis', 'edge_tts', 'dotenv', 'httpx'].includes(m));
  const botExtraMissing = missing.filter((m) => ['telegram', 'faster_whisper', 'pytest'].includes(m));
  const details = [];
  if (bridgeMissing.length > 0) {
    details.push(`橋接選用缺失：${bridgeMissing.join(', ')}（bot_bridge 會 fail-open 降級，一般 MP3/Edge-TTS 回覆受影響）`);
  }
  if (botExtraMissing.length > 0) {
    details.push(`Telegram Bot / 本機 STT / 測試選用缺失：${botExtraMissing.join(', ')}`);
  }
  warn(
    '選用 Python 套件部分缺失（不影響 Web / Gemini Live）',
    details.join('；'),
    IS_WIN
      ? '若需使用 Telegram Bot 或本機 Edge-TTS，請執行 .\\start-win11.ps1 建立虛擬環境'
      : '若需使用 Telegram Bot 或本機 Edge-TTS，請執行 ./start-linux.sh 建立虛擬環境'
  );
}

async function main() {
  const cloudRuntime = isCloudHostedRuntime(process.env);
  console.log('');
  console.log('=== Web Voice Bot 環境與安全防呆檢查 (npm run doctor) ===');
  console.log(
    `作業系統：${IS_WIN ? 'Windows' : process.platform} (${process.arch})${cloudRuntime ? ' [雲端託管模式]' : ''}`
  );
  console.log('');
  console.log('--- [必備] Web / Gemini Live 核心執行環境 ---');

  // 1. Node.js >= 22
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (nodeMajor >= 22) {
    pass('Node.js 版本', `v${process.versions.node}`);
  } else {
    fail(
      'Node.js 版本過舊',
      `目前 v${process.versions.node}，需 Node.js 22+（即時通話 WebSocket 代理需求）`,
      '請至 https://nodejs.org/ 安裝 Node.js 22 LTS 或更新版本'
    );
  }

  // 2. node_modules
  if (fs.existsSync(path.join(ROOT, 'node_modules'))) {
    pass('Node.js 套件 (node_modules)', '已安裝');
  } else {
    fail('找不到 node_modules', '尚未安裝前端與伺服器套件', '請執行：npm ci --ignore-scripts && npm rebuild esbuild');
  }

  // 3. .env, GEMINI_API_KEY, ALLOWED_USER_IDS & HOST exposure check (never prints secrets!)
  const envPath = path.join(ROOT, '.env');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-root .env path resolved from __dirname
  const envExists = fs.existsSync(envPath); // nosemgrep
  const envMap = parseEnvFile(envPath);
  const apiKey = (process.env.GEMINI_API_KEY ?? envMap.GEMINI_API_KEY ?? '').trim();
  const llmProviderRaw = (process.env.LLM_PROVIDER ?? envMap.LLM_PROVIDER ?? 'auto').trim().toLowerCase();
  const llmApiBase = (process.env.LLM_API_BASE ?? envMap.LLM_API_BASE ?? process.env.OPENAI_API_BASE ?? envMap.OPENAI_API_BASE ?? '').trim();
  const llmApiKey = (process.env.LLM_API_KEY ?? envMap.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? envMap.OPENAI_API_KEY ?? '').trim();
  const anthropicApiBase = (process.env.ANTHROPIC_API_BASE ?? envMap.ANTHROPIC_API_BASE ?? '').trim();
  const anthropicApiKey = (process.env.ANTHROPIC_API_KEY ?? envMap.ANTHROPIC_API_KEY ?? '').trim();
  const explicitOpenAiEnv = Boolean((process.env.LLM_API_BASE ?? envMap.LLM_API_BASE ?? '').trim()) || Boolean((process.env.LLM_API_KEY ?? envMap.LLM_API_KEY ?? '').trim());
  const usingAnthropic =
    llmProviderRaw === 'anthropic' ||
    llmProviderRaw === 'claude' ||
    (llmProviderRaw === 'auto' &&
      (Boolean(anthropicApiBase) || (!apiKey && !explicitOpenAiEnv && !llmApiKey && Boolean(anthropicApiKey))));
  const usingOpenAi =
    !usingAnthropic &&
    (llmProviderRaw === 'openai' ||
      llmProviderRaw === 'openai-compatible' ||
      llmProviderRaw === 'ollama' ||
      (llmProviderRaw === 'auto' && !apiKey && (Boolean(llmApiBase) || Boolean(llmApiKey))));

  if (usingAnthropic) {
    const effectiveBase = anthropicApiBase || (process.env.LLM_API_BASE ?? envMap.LLM_API_BASE ?? '').trim() || 'https://api.anthropic.com/v1';
    const effectiveKey = anthropicApiKey || (process.env.LLM_API_KEY ?? envMap.LLM_API_KEY ?? '').trim();
    const localBase = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(effectiveBase);
    const httpsBase = /^https:\/\//i.test(effectiveBase);
    if (!localBase && !httpsBase) {
      fail(
        'ANTHROPIC_API_BASE / LLM_API_BASE 格式不安全',
        `遠端端點必須使用 https://（目前值：${effectiveBase}）`,
        '請改為 https://api.anthropic.com/v1 或 https:// 開頭的代理端點'
      );
    } else if (!effectiveKey || PLACEHOLDER_RE.test(effectiveKey) || /\s/.test(effectiveKey) || (!localBase && effectiveKey.length < 16)) {
      fail(
        'ANTHROPIC_API_KEY 未設定或格式異常',
        '使用原生 Claude Messages API 時須填入有效的 ANTHROPIC_API_KEY（或 LLM_API_KEY）',
        '請於 .env 填入真實的 Claude Console API 金鑰（不須強制設定 GEMINI_API_KEY）'
      );
    } else {
      pass('Web LLM 設定檢查（原生 Claude Messages API）', '已設定 Anthropic 端點與金鑰（已遮罩不顯示）');
    }
    if (!apiKey) {
      warn(
        '即時通話 Live（選用）未設定 GEMINI_API_KEY',
        'Web Bot 文字／語音回覆可正常使用原生 Claude API；僅「即時通話 Live」與「Web 錄音 Gemini STT」需要 Google GEMINI_API_KEY',
        '若要啟用即時雙向語音通話，可再至 Google AI Studio（https://aistudio.google.com/apikey）或 Google Cloud Console 建立 auth key 填入 GEMINI_API_KEY'
      );
    }
  } else if (usingOpenAi) {
    const effectiveBase = llmApiBase || (llmProviderRaw === 'ollama' ? 'http://127.0.0.1:11434/v1' : 'https://api.openai.com/v1');
    const localBase = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(effectiveBase);
    const httpsBase = /^https:\/\//i.test(effectiveBase);
    if (!localBase && !httpsBase) {
      fail(
        'LLM_API_BASE 格式不安全',
        `遠端端點必須使用 https://（目前值：${effectiveBase}）`,
        '請改為 https:// 開頭的 OpenAI 相容端點，或本機 Ollama（http://127.0.0.1:11434/v1）'
      );
    } else if (localBase && !llmApiKey) {
      pass('Web LLM 設定檢查（地端 Ollama / OpenAI 相容）', `使用本機端點 ${effectiveBase}（免雲端金鑰）`);
    } else if (!llmApiKey || PLACEHOLDER_RE.test(llmApiKey) || /\s/.test(llmApiKey) || (!localBase && llmApiKey.length < 16)) {
      fail(
        'LLM_API_KEY 未設定或格式異常',
        '使用遠端 OpenAI 相容 LLM 時須填入有效的 LLM_API_KEY（或 OPENAI_API_KEY）',
        '請在 .env 填入真實 LLM_API_KEY，或將 LLM_API_BASE 指向本機 Ollama（http://127.0.0.1:11434/v1，免金鑰）'
      );
    } else {
      pass('Web LLM 設定檢查（OpenAI 相容）', '已設定遠端端點與金鑰（已遮罩不顯示）');
    }
    if (!apiKey) {
      warn(
        '即時通話 Live（選用）未設定 GEMINI_API_KEY',
        'Web Bot 文字／語音回覆可正常使用你目前的 OpenAI 相容 / Ollama LLM；僅「即時通話 Live」分頁需要 Google GEMINI_API_KEY',
        '若要啟用即時雙向語音通話，可再至 Google AI Studio（https://aistudio.google.com/apikey）或 Google Cloud Console 建立 auth key 填入 GEMINI_API_KEY'
      );
    }
  } else if (!apiKey) {
    fail(
      '尚未設定任何 LLM 連線（Claude／OpenAI 相容／地端 Ollama 或 Gemini）',
      cloudRuntime
        ? '雲端環境變數 / Secrets 尚未注入 ANTHROPIC_API_KEY、LLM_API_KEY 或 GEMINI_API_KEY'
        : envExists
          ? '.env 存在但尚未設定 ANTHROPIC_API_KEY、LLM_API_BASE / LLM_API_KEY 或 GEMINI_API_KEY'
          : '找不到 .env 檔案',
      cloudRuntime
        ? '可在 Secrets 設定原生 Claude（LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY）、任一 OpenAI 相容 LLM（LLM_PROVIDER=openai + LLM_API_BASE + LLM_API_KEY），或設定 GEMINI_API_KEY（同時啟用即時通話 Live）'
        : IS_WIN
          ? '執行 .\\start-win11.ps1 設定 GEMINI_API_KEY，或在 .env 設 LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY，或 LLM_PROVIDER=openai + LLM_API_BASE（支援 OpenAI / Groq / OpenRouter / 免金鑰地端 Ollama）'
          : '執行 ./start-linux.sh 設定 GEMINI_API_KEY，或在 .env 設 LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY，或 LLM_PROVIDER=openai + LLM_API_BASE（支援 OpenAI / Groq / OpenRouter / 免金鑰地端 Ollama）'
    );
  } else if (PLACEHOLDER_RE.test(apiKey)) {
    fail(
      'GEMINI_API_KEY 仍是範例佔位字',
      '尚未替換成真實的 Gemini API auth key',
      '請至 Google AI Studio（建議，https://aistudio.google.com/apikey）或 Google Cloud Console 建立 auth key，或改設 LLM_PROVIDER=anthropic / openai 使用 Claude、其他家 LLM 或地端 Ollama'
    );
  } else if (/\s/.test(apiKey) || apiKey.length < 20) {
    fail(
      'GEMINI_API_KEY 格式異常',
      '金鑰包含空白或長度不足 20 字元（支援 AQ. 等新格式 auth key，不限定 AIza 前綴）',
      '請重新複製完整 auth key 並確認沒有多餘空格或換行'
    );
  } else {
    pass('GEMINI_API_KEY 格式檢查', '已設定且非範例佔位字（已遮罩不顯示，同時支援 Web Bot 與即時通話 Live）');
  }

  // 3a. POSIX .env permission enforcement (must be 0600 or stricter)
  if (!IS_WIN && envExists) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-root .env path resolved from __dirname
    const stat = fs.statSync(envPath); // nosemgrep
    if ((stat.mode & 0o077) !== 0) {
      const octal = (stat.mode & 0o777).toString(8).padStart(4, '0');
      fail(
        '.env 檔案權限過寬',
        `目前權限為 ${octal}（同主機其他帳號可能讀到金鑰）`,
        '請立刻執行：chmod 600 .env'
      );
    } else {
      pass('.env 檔案權限檢查', '僅目前使用者可讀寫 (0600)');
    }
  }

  const allowIds = (process.env.ALLOWED_USER_IDS ?? envMap.ALLOWED_USER_IDS ?? '').trim();
  const parsedIds = allowIds
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[1-9]\d*$/.test(s));
  if (parsedIds.includes('123456')) {
    fail(
      'ALLOWED_USER_IDS 包含禁用的範例預設 ID (123456)',
      '禁止使用公開可猜測的範例 ID 作為存取白名單',
      '請將 ALLOWED_USER_IDS 改為你專屬的純數字 Telegram ID 或自訂正整數'
    );
  } else if (parsedIds.length > 0) {
    pass('ALLOWED_USER_IDS 白名單', '已設定（預設拒絕未知來源）');
  } else {
    fail(
      'ALLOWED_USER_IDS 尚未設定',
      '後端強制 fail-closed：未設定至少一個有效的純數字 ID 前，系統禁止執行 AI 與語音通話',
      cloudRuntime
        ? '請在雲端 Secrets 設定 ALLOWED_USER_IDS（填你的純數字 Telegram ID 或自訂正整數，禁 123456）'
        : '請在 .env 填入 ALLOWED_USER_IDS="你的純數字ID"（例如你的 Telegram ID 或自訂正整數）'
    );
  }

  const hostAddr = resolveListenHost(process.env, envMap);
  const webToken = (process.env.WEB_API_TOKEN ?? envMap.WEB_API_TOKEN ?? '').trim();
  const adminToken = (process.env.ADMIN_API_TOKEN ?? envMap.ADMIN_API_TOKEN ?? '').trim();
  const trustProxy = ['1', 'true'].includes(
    (process.env.TRUST_PROXY ?? envMap.TRUST_PROXY ?? '').trim().toLowerCase()
  );
  const loopbackHost = isLoopbackHost(hostAddr);
  const isStrongToken = (t) =>
    t.length >= 32 && !/\s/.test(t) && !PLACEHOLDER_RE.test(t) && new Set(t).size >= 10;

  if ((!loopbackHost || trustProxy) && !webToken) {
    fail(
      '非本機或代理環境缺少 WEB_API_TOKEN',
      `HOST=${hostAddr}${cloudRuntime ? ' (雲端預設綁定)' : ''}, TRUST_PROXY=${trustProxy ? '1' : '0'} 禁止在無強韌權杖下開放 API`,
      cloudRuntime
        ? '請執行 openssl rand -hex 32 產生自訂隨機密碼並寫入雲端 Secrets 的 WEB_API_TOKEN'
        : '本機使用請將 HOST 設為 127.0.0.1；若需對外請執行 openssl rand -hex 32 並寫入 WEB_API_TOKEN'
    );
  } else if (webToken && !isStrongToken(webToken)) {
    fail(
      'WEB_API_TOKEN 強度不足',
      '長度不足 32 字元、含空白或變化度過低',
      '請執行 openssl rand -hex 32 產生至少 32 字元的高熵隨機權杖'
    );
  } else if (loopbackHost && !trustProxy) {
    pass('網路監聽位址安全', `僅綁定本機 (${hostAddr})，外部網路無法直接連線`);
  } else {
    pass(
      '網路監聽位址安全',
      `監聽 ${hostAddr}${cloudRuntime ? '（雲端環境）' : ''}，已設定高強度 WEB_API_TOKEN 保護`
    );
  }

  if (adminToken && !isStrongToken(adminToken)) {
    fail(
      'ADMIN_API_TOKEN 強度不足',
      '長度不足 32 字元、含空白或變化度過低',
      '請執行 openssl rand -hex 32 產生至少 32 字元的高熵隨機權杖'
    );
  }

  // 4. Git safety guardrails (.gitignore + tracked .env + pre-commit hook)
  const gitDir = path.join(ROOT, '.git');
  if (fs.existsSync(gitDir)) {
    const trackedEnv = runCmd('git', ['ls-files', '--error-unmatch', '.env']);
    if (trackedEnv.status === 0) {
      fail(
        '危險：.env 正被 Git 追蹤中！',
        '若執行 git push 會把你的 API Key 公開到 GitHub',
        '立刻執行：git rm --cached .env'
      );
    } else {
      pass('Git 安全檢查 (.env)', '.env 未被 Git 追蹤');
    }

    const hooksPath = runCmd('git', ['config', '--get', 'core.hooksPath']);
    const defaultHookExists = fs.existsSync(path.join(gitDir, 'hooks', 'pre-commit'));
    if (hooksPath.status === 0 && hooksPath.stdout.trim() === '.githooks') {
      pass('Git 防外洩 pre-commit Hook', '已啟用 (.githooks/pre-commit，支援自動串接 Gitleaks)');
    } else if (defaultHookExists) {
      pass('Git 防外洩 pre-commit Hook', '已啟用 (.git/hooks/pre-commit)');
    } else {
      warn(
        'Git 防外洩 Hook 尚未啟用',
        '建議啟用內建 pre-commit 檢查，避免誤把 .env 或 API Key commit 上去',
        '執行：git config core.hooksPath .githooks（或執行 DeveloperSetting/ 內建腳本）'
      );
    }
  } else {
    pass('Git 追蹤檢查', '目前為發行封裝解壓目錄（非 Git repo）');
  }

  // 5. Port check bound to the actual listen host (127.0.0.1 vs 0.0.0.0)
  const port = Number.parseInt(process.env.PORT ?? envMap.PORT ?? '3000', 10) || 3000;
  const portFree = await checkPortAvailable(port, hostAddr);
  if (portFree) {
    pass(`Port ${hostAddr}:${port} 檢查`, '目前未被佔用，可直接啟動');
  } else {
    warn(
      `Port ${hostAddr}:${port} 已被佔用`,
      '可能是本服務已在執行中，或同主機反向代理／其他程式已監聽該位址',
      `若要改用其他埠號，請設定 PORT=${port + 1}`
    );
  }

  console.log('');
  console.log('--- [選用] Telegram Bot / 本機語音管線（缺失不阻擋 Web / Gemini Live） ---');

  // 6. Python >= 3.11 & optional bot/bridge packages (WARN only so Web Live Voice stays runnable)
  const pyBin = resolvePythonBin();
  const pyVer = runCmd(pyBin, [
    '-c',
    'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")',
  ]);
  if (pyVer.status === 0 && pyVer.stdout.trim()) {
    const verStr = pyVer.stdout.trim();
    const [maj, min] = verStr.split('.').map((n) => Number.parseInt(n, 10));
    if (maj > 3 || (maj === 3 && min >= 11)) {
      pass('Python 執行環境（選用）', `${verStr} (${pyBin})`);
      inspectOptionalPythonDeps(pyBin);
    } else {
      warn(
        'Python 版本過舊（選用）',
        `目前 ${verStr}，Telegram Bot 與本機 Python 語音橋接建議 Python 3.11+（不影響 Gemini Live）`,
        '請安裝 Python 3.11 以上版本'
      );
    }
  } else {
    warn(
      '找不到 Python 3.11+（選用）',
      `${pyVer.error?.message ?? pyVer.stderr?.trim() ?? '無法執行 python'}（Web / Gemini Live 仍可用，但 Telegram Bot 與本機 Edge-TTS 無法使用）`,
      IS_WIN
        ? '若需本機語音／Telegram Bot，請安裝 Python 3.11+ 並勾選 Add python.exe to PATH'
        : '若需本機語音／Telegram Bot，請執行 sudo apt update && sudo apt install -y python3 python3-venv'
    );
  }

  // 7. ffmpeg (optional)
  const ff = runCmd('ffmpeg', ['-version']);
  if (ff.status === 0) {
    const firstLine = (ff.stdout || '').split(/\r?\n/)[0] || 'available';
    pass('ffmpeg 音訊引擎（選用）', firstLine.slice(0, 64));
  } else {
    warn(
      '找不到 ffmpeg（選用）',
      '純文字對話與「即時通話 Live」仍可用，但一般語音訊息轉檔與 MP3 回覆會失敗',
      IS_WIN
        ? 'winget install Gyan.FFmpeg（裝完後請重開終端機）'
        : 'sudo apt update && sudo apt install -y ffmpeg'
    );
  }

  console.log('');
  if (failures > 0) {
    console.log(`檢查完成：${failures} 項待修正，${warnings} 項提醒。修正後即可執行 npm run dev。`);
    process.exit(1);
  } else if (warnings > 0) {
    console.log(`檢查完成：核心項目皆通過，另有 ${warnings} 項提醒。`);
  } else {
    console.log('檢查完成：全部環境與防呆安全項目皆通過！可執行 npm run dev 啟動。');
  }
  console.log('');
}

main().catch((err) => {
  console.error('Doctor execution error:', err);
  process.exit(1);
});
