/**
 * Unified Runtime Config Store & Telegram Bot Heartbeat Reader (OpenSpec Phase 3 / Issue #22).
 *
 * Security invariants:
 * - Strict non-secret allowlist: rejects ANY forbidden secret key or unknown field with HTTP 400.
 * - Prompt-injection screening on CUSTOM_SYSTEM_PROMPT_APPENDIX (<= 500 chars).
 * - Atomic 0600 file persistence on server-configured JSON paths only (never user-supplied paths).
 * - Optional zero-dependency Redis SET + PUBLISH fan-out (fail-open when Redis is unavailable).
 */
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { detectPromptInjection } from '../promptGuard.js';
import { validateTtsConfigUpdate } from './ttsConfigGuard.ts';

export const REDIS_RUNTIME_CONFIG_KEY = 'tvb:runtime_config';
export const REDIS_CONFIG_RELOAD_CHANNEL = 'tvb:config_reload';
export const REDIS_BOT_HEARTBEAT_KEY = 'tvb:bot_heartbeat';
export const HEARTBEAT_STALE_SEC = 20;
export const MAX_CUSTOM_APPENDIX_CHARS = 500;

export const FORBIDDEN_SECRET_KEYS = new Set<string>([
  'telegram_bot_token',
  'telegrambottoken',
  'gemini_api_key',
  'geminiapikey',
  'zen_api_key',
  'zenapikey',
  'whisper_api_key',
  'whisperapikey',
  'tts_api_key',
  'ttsapikey',
  'web_api_token',
  'webapitoken',
  'admin_api_token',
  'adminapitoken',
  'bot_guard_secret',
  'botguardsecret',
  'redis_url',
  'redisurl',
]);

export const ALLOWED_CONFIG_KEYS = new Set<string>([
  'ALLOWED_USER_IDS',
  'TTS_PROVIDER',
  'TTS_VOICE',
  'TTS_MODEL',
  'TTS_API_BASE',
  'PIPER_MODEL_PATH',
  'TTS_FALLBACK_PROVIDER',
  'WHISPER_MODEL',
  'WHISPER_LANGUAGE',
  'CONVERSATION_MAX_TURNS',
  'CONVERSATION_TTL_SEC',
  'DAILY_REQUEST_LIMIT',
  'CUSTOM_SYSTEM_PROMPT_APPENDIX',
  'BOT_WORKERS',
  'CONCURRENT_UPDATES',
  'BOT_QUEUE_MAXSIZE',
  'TTS_TIMEOUT_SEC',
  'FFMPEG_TIMEOUT_SEC',
  'ZEN_MAX_TOKENS',
  '_hp',
]);

const WHISPER_MODEL_RE = /^[a-zA-Z0-9._/-]{2,80}$/;

function isValidWhisperLanguage(lang: string): boolean {
  if (!lang) return true;
  const parts = lang.split('-');
  if (parts.length > 2) return false;
  const primary = parts[0] ?? '';
  if (primary.length < 2 || primary.length > 3 || !/^[a-zA-Z]+$/.test(primary)) {
    return false;
  }
  if (parts.length === 2) {
    const region = parts[1] ?? '';
    return region.length >= 2 && region.length <= 4 && /^[a-zA-Z0-9]+$/.test(region);
  }
  return true;
}

export interface RuntimeConfigDocument {
  version: number;
  updatedAt: string;
  allowedUserIds: number[];
  ttsProvider: string;
  ttsVoice: string;
  ttsModel: string;
  ttsApiBase: string;
  piperModelPath: string;
  ttsFallbackProvider: string;
  whisperModel: string;
  whisperLanguage: string;
  conversationMaxTurns: number;
  conversationTtlSec: number;
  dailyRequestLimit: number;
  customSystemPromptAppendix: string;
}

export interface RedactedErrorEvent {
  timestamp: string;
  level: string;
  logger: string;
  message: string;
  req_id: string;
}

export interface TelegramBotRuntimeStatus {
  telegramBotConnected: boolean;
  lastSeenAt: string | null;
  ageSec: number | null;
  configVersion: number;
  runtimeConfigVersion: number;
  queueDepth: number;
  queueMaxsize: number;
  activeWorkers: number;
  uptimeSeconds: number;
  source: 'redis' | 'file' | 'none';
  recentErrors: RedactedErrorEvent[];
}

function normalizeSecretKey(key: string): string {
  return key.trim().toLowerCase().replace(/-/g, '_');
}

function parseAllowedUserIdsField(raw: unknown): { ok: boolean; ids?: number[]; error?: string } {
  if (typeof raw !== 'string' && !Array.isArray(raw)) {
    return { ok: false, error: 'ALLOWED_USER_IDS 必須為逗號分隔的正整數清單。' };
  }
  const parts: string[] = Array.isArray(raw)
    ? raw.map((item) => String(item ?? '').trim()).filter(Boolean)
    : raw
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);

  const ids: number[] = [];
  const seen = new Set<number>();
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return { ok: false, error: `ALLOWED_USER_IDS 包含無效的使用者 ID（${part}）。` };
    }
    const num = Number(part);
    if (!Number.isSafeInteger(num) || num <= 0) {
      return { ok: false, error: 'ALLOWED_USER_IDS 必須為大於 0 的整數。' };
    }
    if (num === 123456) {
      return {
        ok: false,
        error: 'ALLOWED_USER_IDS 禁止使用易被猜測的預設範例 ID（123456），請改為您的真實 Telegram ID。',
      };
    }
    if (!seen.has(num)) {
      seen.add(num);
      ids.push(num);
    }
  }
  return { ok: true, ids };
}

function parseBoundedInt(
  raw: unknown,
  field: string,
  min: number,
  max: number
): { ok: boolean; value?: number; error?: string } {
  if (typeof raw === 'boolean') {
    return { ok: false, error: `${field} 必須為整數。` };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    return { ok: false, error: `${field} 必須為介於 ${min} 到 ${max} 之間的整數。` };
  }
  return { ok: true, value: num };
}

function validateWhisperFields(sanitizedMap: Map<string, unknown>): { ok: boolean; error?: string } {
  if (sanitizedMap.has('WHISPER_MODEL')) {
    const model = String(sanitizedMap.get('WHISPER_MODEL') ?? '').trim();
    if (!WHISPER_MODEL_RE.test(model)) {
      return {
        ok: false,
        error: 'WHISPER_MODEL 格式無效（僅允許 2–80 字元英數與 . _ / -）。',
      };
    }
    sanitizedMap.set('WHISPER_MODEL', model);
  }

  if (sanitizedMap.has('WHISPER_LANGUAGE')) {
    const lang = String(sanitizedMap.get('WHISPER_LANGUAGE') ?? '').trim();
    if (!isValidWhisperLanguage(lang)) {
      return {
        ok: false,
        error: 'WHISPER_LANGUAGE 格式無效（請留空自動偵測，或輸入 ISO-639-1 語言碼如 zh、en、ja）。',
      };
    }
    sanitizedMap.set('WHISPER_LANGUAGE', lang);
  }
  return { ok: true };
}

function validateAppendixField(sanitizedMap: Map<string, unknown>): { ok: boolean; error?: string } {
  if (!sanitizedMap.has('CUSTOM_SYSTEM_PROMPT_APPENDIX')) return { ok: true };
  const appendix = String(sanitizedMap.get('CUSTOM_SYSTEM_PROMPT_APPENDIX') ?? '').trim();
  if (appendix.length > MAX_CUSTOM_APPENDIX_CHARS) {
    return {
      ok: false,
      error: `CUSTOM_SYSTEM_PROMPT_APPENDIX 不可超過 ${MAX_CUSTOM_APPENDIX_CHARS} 字元。`,
    };
  }
  if (appendix && detectPromptInjection(appendix).blocked) {
    return {
      ok: false,
      error:
        'CUSTOM_SYSTEM_PROMPT_APPENDIX 含有疑似提示詞注入或覆寫系統規則之語句，已被安全守衛拒絕。',
    };
  }
  sanitizedMap.set(
    'CUSTOM_SYSTEM_PROMPT_APPENDIX',
    appendix.replace(/<\/?operator_persona>/gi, '').trim()
  );
  return { ok: true };
}

function validateDynamicFields(
  sanitizedMap: Map<string, unknown>
): { ok: boolean; error?: string } {
  if (sanitizedMap.has('ALLOWED_USER_IDS')) {
    const parsedIds = parseAllowedUserIdsField(sanitizedMap.get('ALLOWED_USER_IDS'));
    if (!parsedIds.ok) return { ok: false, error: parsedIds.error };
    sanitizedMap.set('ALLOWED_USER_IDS', (parsedIds.ids ?? []).join(','));
  }

  const whisperCheck = validateWhisperFields(sanitizedMap);
  if (!whisperCheck.ok) return whisperCheck;

  const intRules: Array<[string, number, number]> = [
    ['CONVERSATION_MAX_TURNS', 0, 20],
    ['CONVERSATION_TTL_SEC', 60, 86400],
    ['DAILY_REQUEST_LIMIT', 0, 10000],
  ];
  for (const [field, min, max] of intRules) {
    if (sanitizedMap.has(field)) {
      const check = parseBoundedInt(sanitizedMap.get(field), field, min, max);
      if (!check.ok) return { ok: false, error: check.error };
      sanitizedMap.set(field, check.value);
    }
  }

  return validateAppendixField(sanitizedMap);
}

export function validateRuntimeConfigUpdate(
  rawBody: unknown,
  env: NodeJS.ProcessEnv = process.env
): { ok: boolean; sanitized?: Record<string, unknown>; error?: string } {
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: '設定內容必須為 JSON 物件。' };
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    const norm = normalizeSecretKey(key);
    if (FORBIDDEN_SECRET_KEYS.has(norm) || FORBIDDEN_SECRET_KEYS.has(norm.replace(/_/g, ''))) {
      return {
        ok: false,
        error: `安全性拒絕：金鑰欄位（${key}）不可透過動態設定 API 讀取或寫入，請直接於主機 .env 設定。`,
      };
    }
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return {
        ok: false,
        error: `不支援的未知設定欄位：${key}（已依嚴格白名單拒絕）。`,
      };
    }
  }

  const ttsCheck = validateTtsConfigUpdate(body, env);
  if (!ttsCheck.ok) {
    return { ok: false, error: ttsCheck.error };
  }

  const sanitizedMap = new Map<string, unknown>();
  for (const [key, val] of Object.entries(body)) {
    if (key === '_hp' || !ALLOWED_CONFIG_KEYS.has(key)) continue;
    sanitizedMap.set(key, val);
  }

  const dynamicCheck = validateDynamicFields(sanitizedMap);
  if (!dynamicCheck.ok) {
    return { ok: false, error: dynamicCheck.error };
  }

  return { ok: true, sanitized: Object.fromEntries(sanitizedMap) };
}

function assertSafeServerStateJsonPath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  if (resolved.includes('\0') || !resolved.toLowerCase().endsWith('.json')) {
    throw new Error('State file path must be a valid .json file path');
  }
  return resolved;
}

export function resolveRuntimeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.RUNTIME_CONFIG_PATH ?? '').trim();
  if (explicit) return assertSafeServerStateJsonPath(explicit);
  const stateDir =
    (env.STATE_DIR ?? '').trim() ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return assertSafeServerStateJsonPath(path.join(stateDir, 'runtime-config.json'));
}

export function resolveBotHeartbeatPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.BOT_HEARTBEAT_PATH ?? '').trim();
  if (explicit) return assertSafeServerStateJsonPath(explicit);
  const stateDir =
    (env.STATE_DIR ?? '').trim() ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return assertSafeServerStateJsonPath(path.join(stateDir, 'bot-heartbeat.json'));
}

function encodeRespCommand(args: string[]): Buffer {
  const chunks: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const buf = Buffer.from(arg, 'utf8');
    chunks.push(Buffer.from(`$${buf.length}\r\n`, 'utf8'), buf, Buffer.from('\r\n', 'utf8'));
  }
  return Buffer.concat(chunks);
}

function runRedisRespCommands(
  redisUrl: string,
  commands: string[][],
  timeoutMs = 800
): Promise<string | null> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(redisUrl);
    } catch {
      resolve(null);
      return;
    }
    if (parsed.protocol !== 'redis:') {
      resolve(null);
      return;
    }
    const host = parsed.hostname || '127.0.0.1';
    const port = parsed.port ? Number(parsed.port) : 6379;
    const dbIndex = parsed.pathname && parsed.pathname.length > 1 ? parsed.pathname.slice(1) : '';
    const allCmds: string[][] = [];
    if (parsed.password) {
      if (parsed.username) {
        allCmds.push(['AUTH', decodeURIComponent(parsed.username), decodeURIComponent(parsed.password)]);
      } else {
        allCmds.push(['AUTH', decodeURIComponent(parsed.password)]);
      }
    }
    if (dbIndex && /^\d+$/.test(dbIndex) && dbIndex !== '0') {
      allCmds.push(['SELECT', dbIndex]);
    }
    allCmds.push(...commands, ['QUIT']);

    const socket = net.createConnection({ host, port });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };
    const timer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
    socket.on('connect', () => {
      const payload = Buffer.concat(allCmds.map(encodeRespCommand));
      socket.write(payload);
    });
    socket.on('data', (chunk) => {
      chunks.push(chunk);
    });
    socket.on('end', () => {
      clearTimeout(timer);
      finish(Buffer.concat(chunks).toString('utf8'));
    });
    socket.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
  });
}

function writeJsonAtomic0600(filePath: string, data: unknown): void {
  const safePath = assertSafeServerStateJsonPath(filePath);
  const dir = path.dirname(safePath);
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- server-configured state dir only
  fs.mkdirSync(dir, { recursive: true });
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(safePath)}.${process.pid}.${nonce}.tmp`);
  const serialized = JSON.stringify(data, null, 2);
  try {
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- atomic temp file in trusted state dir
    const fd = fs.openSync(tmpPath, 'w', 0o600);
    try {
      fs.writeSync(fd, serialized, undefined, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- atomic rename in trusted state dir
    fs.renameSync(tmpPath, safePath);
  } catch (err) {
    try {
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- cleanup temp file in trusted state dir
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function readJsonObjectFromServerPath(filePath: string): Record<string, unknown> | null {
  try {
    const safePath = assertSafeServerStateJsonPath(filePath);
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- server-configured JSON state file
    const raw = fs.readFileSync(safePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readExistingVersion(filePath: string): number {
  const parsed = readJsonObjectFromServerPath(filePath);
  const v = Number(parsed?.version ?? 0);
  return Number.isInteger(v) && v >= 0 ? v : 0;
}

function strOr(val: unknown, fallback: string, lower = false): string {
  const s = typeof val === 'string' ? val.trim() : '';
  const chosen = s || fallback;
  return lower ? chosen.toLowerCase() : chosen;
}

function numOr(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export async function publishRuntimeConfig(
  mergedConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ document: RuntimeConfigDocument; syncChannels: string[] }> {
  const filePath = resolveRuntimeConfigPath(env);
  const nextVersion = readExistingVersion(filePath) + 1;
  const parsedIds = parseAllowedUserIdsField(mergedConfig.ALLOWED_USER_IDS ?? '');

  const document: RuntimeConfigDocument = {
    version: nextVersion,
    updatedAt: new Date().toISOString(),
    allowedUserIds: parsedIds.ok && parsedIds.ids ? parsedIds.ids : [],
    ttsProvider: strOr(mergedConfig.TTS_PROVIDER, 'edge', true),
    ttsVoice: strOr(mergedConfig.TTS_VOICE, 'zh-TW-HsiaoChenNeural'),
    ttsModel: strOr(mergedConfig.TTS_MODEL, 'tts-1'),
    ttsApiBase: strOr(mergedConfig.TTS_API_BASE, 'https://api.openai.com/v1'),
    piperModelPath: strOr(mergedConfig.PIPER_MODEL_PATH, ''),
    ttsFallbackProvider: strOr(mergedConfig.TTS_FALLBACK_PROVIDER, 'edge', true),
    whisperModel: strOr(mergedConfig.WHISPER_MODEL, 'whisper-large-v3-turbo'),
    whisperLanguage: strOr(mergedConfig.WHISPER_LANGUAGE, ''),
    conversationMaxTurns: numOr(mergedConfig.CONVERSATION_MAX_TURNS, 6),
    conversationTtlSec: numOr(mergedConfig.CONVERSATION_TTL_SEC, 3600),
    dailyRequestLimit: numOr(mergedConfig.DAILY_REQUEST_LIMIT, 50),
    customSystemPromptAppendix: strOr(mergedConfig.CUSTOM_SYSTEM_PROMPT_APPENDIX, ''),
  };

  const syncChannels: string[] = [];
  writeJsonAtomic0600(filePath, document);
  syncChannels.push('file');

  const redisUrl = strOr(env.REDIS_URL, '');
  if (redisUrl) {
    const serialized = JSON.stringify(document);
    const resp = await runRedisRespCommands(redisUrl, [
      ['SET', REDIS_RUNTIME_CONFIG_KEY, serialized],
      ['PUBLISH', REDIS_CONFIG_RELOAD_CHANNEL, String(document.version)],
    ]);
    if (resp?.includes('+OK')) {
      syncChannels.push('redis');
    }
  }

  return { document, syncChannels };
}

function extractLastRespBulkJson(rawResp: string | null): Record<string, unknown> | null {
  if (!rawResp) return null;
  const start = rawResp.indexOf('{');
  const end = rawResp.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(rawResp.slice(start, end + 1)) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function normalizeErrorEvents(raw: unknown): RedactedErrorEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-50).map((item) => {
    const rec = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      timestamp: strOr(rec.timestamp, ''),
      level: strOr(rec.level, 'ERROR'),
      logger: strOr(rec.logger, 'bot'),
      message: strOr(rec.message, ''),
      req_id: strOr(rec.req_id, '-'),
    };
  });
}

function buildOfflineRuntimeStatus(runtimeConfigVersion: number): TelegramBotRuntimeStatus {
  return {
    telegramBotConnected: false,
    lastSeenAt: null,
    ageSec: null,
    configVersion: 0,
    runtimeConfigVersion,
    queueDepth: 0,
    queueMaxsize: 0,
    activeWorkers: 0,
    uptimeSeconds: 0,
    source: 'none',
    recentErrors: [],
  };
}

export async function readTelegramBotRuntimeStatus(
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now()
): Promise<TelegramBotRuntimeStatus> {
  const runtimeConfigVersion = readExistingVersion(resolveRuntimeConfigPath(env));
  const hbPath = resolveBotHeartbeatPath(env);
  let payload = readJsonObjectFromServerPath(hbPath);
  let source: 'redis' | 'file' | 'none' = payload ? 'file' : 'none';

  const redisUrl = strOr(env.REDIS_URL, '');
  if (!payload && redisUrl) {
    const resp = await runRedisRespCommands(redisUrl, [['GET', REDIS_BOT_HEARTBEAT_KEY]]);
    const redisParsed = extractLastRespBulkJson(resp);
    if (redisParsed) {
      payload = redisParsed;
      source = 'redis';
    }
  }

  if (!payload) {
    return buildOfflineRuntimeStatus(runtimeConfigVersion);
  }

  const lastSeenAt = typeof payload.updatedAt === 'string' ? payload.updatedAt : null;
  const parsedTs = lastSeenAt ? Date.parse(lastSeenAt) : Number.NaN;
  const ageSec = Number.isFinite(parsedTs)
    ? Math.max(0, Math.round((nowMs - parsedTs) / 100) / 10)
    : null;
  const connected = ageSec !== null && ageSec <= HEARTBEAT_STALE_SEC;

  return {
    telegramBotConnected: connected,
    lastSeenAt,
    ageSec,
    configVersion: numOr(payload.configVersion, 0),
    runtimeConfigVersion,
    queueDepth: numOr(payload.queueDepth, 0),
    queueMaxsize: numOr(payload.queueMaxsize, 0),
    activeWorkers: numOr(payload.activeWorkers, 0),
    uptimeSeconds: numOr(payload.uptimeSeconds, 0),
    source,
    recentErrors: normalizeErrorEvents(payload.recentErrors),
  };
}
