/**
 * Backend-enforced Security Gate (Fail-Closed).
 *
 * Security invariants are enforced directly by the server at startup AND on every protected
 * AI/voice request — never left solely to operator documentation.
 *
 * Zero secret values are ever returned or logged in violation reports.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inspectWebLlmConfig } from './llmProvider.ts';

export type SecurityViolationPhase = 'startup' | 'runtime';

export interface SecurityViolation {
  id: string;
  phase: SecurityViolationPhase;
  title: string;
  reason: string;
  remediation: string;
}

export interface SecurityGateReport {
  passed: boolean;
  startupPassed: boolean;
  checkedAt: string;
  violations: SecurityViolation[];
}

export interface SecurityGateOptions {
  env?: NodeJS.ProcessEnv;
  host: string;
  rootDir: string;
  platform?: NodeJS.Platform;
  checkGitTrackedEnv?: boolean;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MIN_STRONG_TOKEN_LENGTH = 32;
const MIN_STRONG_TOKEN_UNIQUE_CHARS = 10;
const BANNED_GUESSABLE_USER_IDS = new Set([123456]);

const WEAK_PLACEHOLDER_RE =
  /^(my_gemini_api_key|your_api_key|your_gemini_api_key|replace_me|changeme|example|test|testing|password|secret|admin|token|default|qwerty|123456+|000000+|xxx+|todo|<.*>)$/i;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has((host || '').trim().toLowerCase());
}

export function isStrongSecretToken(raw: string): { ok: boolean; reason?: string } {
  const token = raw.trim();
  if (token.length < MIN_STRONG_TOKEN_LENGTH) {
    return {
      ok: false,
      reason: `長度不足 ${MIN_STRONG_TOKEN_LENGTH} 字元（目前僅 ${token.length} 字元），容易遭暴力猜測。`,
    };
  }
  if (/\s/.test(token)) {
    return { ok: false, reason: '包含空白或換行字元，格式無效。' };
  }
  if (WEAK_PLACEHOLDER_RE.test(token)) {
    return { ok: false, reason: '使用了常見範例或弱密碼字串。' };
  }
  const uniqueChars = new Set(token).size;
  if (uniqueChars < MIN_STRONG_TOKEN_UNIQUE_CHARS) {
    return {
      ok: false,
      reason: `字元變化度不足（僅 ${uniqueChars} 種不重複字元），請改用密碼學隨機字串。`,
    };
  }
  return { ok: true };
}

export function parseValidAllowedUserIds(raw: string | undefined): {
  validIds: number[];
  hasBannedDefault: boolean;
  hasInvalidEntries: boolean;
} {
  const validIds: number[] = [];
  let hasBannedDefault = false;
  let hasInvalidEntries = false;

  for (const part of (raw ?? '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!/^[1-9]\d*$/.test(trimmed)) {
      hasInvalidEntries = true;
      continue;
    }
    const id = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
      hasInvalidEntries = true;
      continue;
    }
    if (BANNED_GUESSABLE_USER_IDS.has(id)) {
      hasBannedDefault = true;
      continue;
    }
    validIds.push(id);
  }

  return { validIds, hasBannedDefault, hasInvalidEntries };
}

function checkPosixEnvPermissions(rootDir: string, platform: NodeJS.Platform): SecurityViolation | null {
  if (platform === 'win32') return null;
  const envPath = path.resolve(rootDir, '.env');
  if (!fs.existsSync(envPath)) return null;

  try {
    const stat = fs.statSync(envPath);
    // Reject if group or world has ANY read/write/execute bit (must be 0600 or stricter)
    if ((stat.mode & 0o077) !== 0) {
      const octal = (stat.mode & 0o777).toString(8).padStart(4, '0');
      return {
        id: 'env_file_permissions',
        phase: 'startup',
        title: '.env 檔案權限過寬',
        reason: `偵測到 .env 目前權限為 ${octal}，同主機其他帳號或程序可能讀取到你的 API 金鑰。`,
        remediation: '請立即執行：chmod 600 .env，然後重新啟動伺服器。',
      };
    }
  } catch {
    return null;
  }
  return null;
}

function checkEnvNotTrackedByGit(rootDir: string): SecurityViolation | null {
  const gitDir = path.resolve(rootDir, '.git');
  if (!fs.existsSync(gitDir)) return null;

  const res = spawnSync('git', ['ls-files', '--error-unmatch', '.env'], {
    cwd: rootDir,
    encoding: 'utf-8',
    shell: false,
    timeout: 5000,
  });
  if (res.status === 0) {
    return {
      id: 'env_git_tracked',
      phase: 'startup',
      title: '.env 正被 Git 追蹤中（高風險外洩）',
      reason: '.env 位於 Git 索引中，一旦執行 git push 就會把真實金鑰公開出去。',
      remediation: '請立即執行：git rm --cached .env，並確認 .env 列於 .gitignore。',
    };
  }
  return null;
}

function checkTokenAndExposure(
  env: NodeJS.ProcessEnv,
  host: string
): SecurityViolation[] {
  const violations: SecurityViolation[] = [];
  const loopback = isLoopbackHost(host);
  const trustProxy = ['1', 'true'].includes((env.TRUST_PROXY ?? '').trim().toLowerCase());
  const webToken = (env.WEB_API_TOKEN ?? '').trim();
  const adminToken = (env.ADMIN_API_TOKEN ?? '').trim();
  const botGuardDisabled = ['0', 'false'].includes((env.BOT_GUARD_ENABLED ?? '').trim().toLowerCase());

  if (!loopback && !webToken) {
    violations.push({
      id: 'non_loopback_missing_web_token',
      phase: 'startup',
      title: '非本機監聽未設定 WEB_API_TOKEN',
      reason: `伺服器監聽於非本機位址 (${host})，但未設定 WEB_API_TOKEN，禁止裸奔啟動。`,
      remediation: '本機使用請將 HOST 設為 127.0.0.1；若需對外或使用 Docker，請在 .env 設定 32 字元以上隨機 WEB_API_TOKEN（openssl rand -hex 32）。',
    });
  }

  if (trustProxy && !webToken) {
    violations.push({
      id: 'trust_proxy_missing_web_token',
      phase: 'startup',
      title: '啟用反向代理模式但未設定 WEB_API_TOKEN',
      reason: 'TRUST_PROXY=1 表示服務位於反向代理後方，必須設定強韌的 WEB_API_TOKEN 才能啟動。',
      remediation: '請在 .env 設定 32 字元以上隨機 WEB_API_TOKEN（openssl rand -hex 32），或關閉 TRUST_PROXY。',
    });
  }

  if (webToken) {
    const check = isStrongSecretToken(webToken);
    if (!check.ok) {
      violations.push({
        id: 'weak_web_api_token',
        phase: 'startup',
        title: 'WEB_API_TOKEN 強度不足',
        reason: check.reason ?? 'WEB_API_TOKEN 不符合最低安全強度要求。',
        remediation: '請以 openssl rand -hex 32 產生至少 32 字元的高熵隨機字串並更新 .env 中的 WEB_API_TOKEN。',
      });
    }
  }

  if (adminToken) {
    const check = isStrongSecretToken(adminToken);
    if (!check.ok) {
      violations.push({
        id: 'weak_admin_api_token',
        phase: 'startup',
        title: 'ADMIN_API_TOKEN 強度不足',
        reason: check.reason ?? 'ADMIN_API_TOKEN 不符合最低安全強度要求。',
        remediation: '請以 openssl rand -hex 32 產生至少 32 字元的高熵隨機字串並更新 .env 中的 ADMIN_API_TOKEN。',
      });
    }
  }

  if ((!loopback || trustProxy) && botGuardDisabled) {
    violations.push({
      id: 'non_loopback_bot_guard_disabled',
      phase: 'startup',
      title: '對外／代理環境禁止關閉 BotGuard',
      reason: '在非本機監聽或反向代理模式下停用 BOT_GUARD_ENABLED 會暴露惡意機器人濫用風險。',
      remediation: '請在 .env 將 BOT_GUARD_ENABLED 設為 "true"（或移除此行使用預設開啟）。',
    });
  }

  const appUrl = (env.APP_URL ?? '').trim();
  if (!loopback && appUrl && /^http:\/\//i.test(appUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(appUrl)) {
    violations.push({
      id: 'non_loopback_insecure_app_url',
      phase: 'runtime',
      title: '對外網址未使用 HTTPS',
      reason: '非本機對外 APP_URL 使用明文 http://，傳輸憑證與語音資料有遭竊聽風險且瀏覽器會封鎖麥克風。',
      remediation: '請在反向代理掛載 TLS 憑證並將 APP_URL 改為 https:// 開頭。',
    });
  }

  return violations;
}

function checkGeminiAndAllowlist(env: NodeJS.ProcessEnv): SecurityViolation[] {
  const violations: SecurityViolation[] = [];
  const llm = inspectWebLlmConfig(env);

  if (llm.state === 'missing') {
    violations.push({
      id: 'gemini_api_key_missing',
      phase: 'runtime',
      title: '尚未設定任何 LLM 連線（Claude／OpenAI 相容／地端 Ollama 或 Gemini）',
      reason: '未設定任何有效的伺服器端 LLM Provider，系統禁止執行 AI 對話呼叫。',
      remediation:
        '一般 Web Bot 對話可任選：(1) 原生 Claude（於 .env 設 LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY + LLM_MODEL=claude-haiku-5-5）；(2) 任何 OpenAI 相容 API（LLM_PROVIDER=openai、LLM_API_BASE、LLM_API_KEY、LLM_MODEL）；(3) 地端免金鑰 Ollama（LLM_PROVIDER=openai + LLM_API_BASE=http://127.0.0.1:11434/v1）；或 (4) Google Gemini auth key（請至 Google AI Studio https://aistudio.google.com/apikey 或 Google Cloud Console 建立並填入 GEMINI_API_KEY，同時啟用「即時通話 Live」；依 Google 文件 2026 年 9 月起已拒絕 Standard key）。',
    });
  } else if (llm.state === 'invalid_url') {
    violations.push({
      id: 'llm_api_base_invalid',
      phase: 'startup',
      title: 'LLM_API_BASE / ANTHROPIC_API_BASE 網址無效或不安全（SSRF 防護攔截）',
      reason: llm.hint,
      remediation:
        '遠端端點必須使用 https://（例如 https://api.anthropic.com/v1 或 https://api.openai.com/v1），僅本機 Ollama / vLLM 允許 http://127.0.0.1 或 http://localhost。',
    });
  } else if (llm.state === 'placeholder' || llm.state === 'invalid_format') {
    violations.push({
      id: 'gemini_api_key_invalid',
      phase: 'startup',
      title:
        llm.provider === 'anthropic'
          ? 'ANTHROPIC_API_KEY 為無效或範例佔位字'
          : llm.provider === 'openai'
            ? 'LLM_API_KEY 為無效或範例佔位字'
            : 'GEMINI_API_KEY 為無效或範例佔位字',
      reason: llm.hint,
      remediation:
        llm.provider === 'anthropic'
          ? '請將 .env 中的 ANTHROPIC_API_KEY（或 LLM_API_KEY）替換為真實的 Claude API 金鑰後重啟伺服器。'
          : llm.provider === 'openai'
            ? '請將 .env 中的 LLM_API_KEY（或 OPENAI_API_KEY）替換為真實金鑰，或將 LLM_API_BASE 指向本機 Ollama（http://127.0.0.1:11434/v1，免金鑰）後重啟伺服器。'
            : '請至 Google AI Studio（建議，https://aistudio.google.com/apikey）或 Google Cloud Console 建立真實有效的 Gemini API auth key，或改設 LLM_PROVIDER=anthropic / openai 使用 Claude、其他家 LLM 或地端 Ollama（支援 AQ. 等新格式，2026 年 9 月起已拒絕 Standard key）。',
    });
  }

  const allow = parseValidAllowedUserIds(env.ALLOWED_USER_IDS);
  if (allow.hasBannedDefault) {
    violations.push({
      id: 'banned_default_user_id',
      phase: 'startup',
      title: 'ALLOWED_USER_IDS 包含禁用之可猜測預設 ID',
      reason: '禁止使用 123456 等公開可猜測的範例 ID 作為存取白名單。',
      remediation: '請將 .env 中的 ALLOWED_USER_IDS 改為你專屬的純數字 Telegram ID 或自訂正整數後重啟。',
    });
  } else if (allow.validIds.length === 0) {
    violations.push({
      id: 'allowed_user_ids_missing',
      phase: 'runtime',
      title: '尚未設定 ALLOWED_USER_IDS 白名單',
      reason: '系統強制 fail-closed：未設定至少一個有效的純數字使用者 ID 前，禁止使用語音與 AI 對話功能。',
      remediation: '請在 .env 設定 ALLOWED_USER_IDS="你的純數字ID"（例如你的 Telegram User ID）後重啟伺服器。',
    });
  }

  return violations;
}

/**
 * Evaluate all mandatory security invariants.
 * - `startupPassed`: must be true before the HTTP server is allowed to listen.
 * - `passed`: must be true before any AI chat, voice upload, or Live Voice session is allowed to run.
 */
export function evaluateSecurityGate(options: SecurityGateOptions): SecurityGateReport {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const violations: SecurityViolation[] = [];

  const permViolation = checkPosixEnvPermissions(options.rootDir, platform);
  if (permViolation) violations.push(permViolation);

  if (options.checkGitTrackedEnv !== false) {
    const gitViolation = checkEnvNotTrackedByGit(options.rootDir);
    if (gitViolation) violations.push(gitViolation);
  }

  violations.push(...checkTokenAndExposure(env, options.host));
  violations.push(...checkGeminiAndAllowlist(env));

  const startupPassed = !violations.some((v) => v.phase === 'startup');
  return {
    passed: violations.length === 0,
    startupPassed,
    checkedAt: new Date().toISOString(),
    violations,
  };
}
