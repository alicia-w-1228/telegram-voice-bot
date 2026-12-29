/**
 * Unified Runtime Config Store & Telegram Bot Heartbeat Reader (OpenSpec Phase 3 / Issue #22).
 *
 * Security invariants:
 * - Strict non-secret allowlist: rejects ANY forbidden secret key or unknown field with HTTP 400.
 * - Prompt-injection screening on CUSTOM_SYSTEM_PROMPT_APPENDIX (<= 500 chars).
 * - Atomic 0600 file persistence on server-configured paths only (never user-supplied paths).
 * - Optional zero-dependency Redis SET + PUBLISH fan-out (fail-open when Redis is unavailable).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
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
const WHISPER_LANG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?$/;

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
  const parts: string[] = Array.isArray(raw)
    ? raw.map((item) => String(item ?? '').trim()).filter(Boolean)
    : typeof raw === 'string'
      ? raw
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : [];

  if (typeof raw !== 'string' && !Array.isArray(raw)) {
    return { ok: false, error: 'ALLOWED_USER_IDS 必須為逗號分隔的正整數清單。' };
  }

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

export function validateRuntimeConfigUpdate(
  body: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): { ok: boolean; sanitized?: Record<string, unknown>; error?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: '設定內容必須為 JSON 物件。' };
  }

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

  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(body)) {
    if (key === '_hp') continue;
    sanitized[key] = val;
  }

  if (sanitized.ALLOWED_USER_IDS !== undefined) {
    const parsedIds = parseAllowedUserIdsField(sanitized.ALLOWED_USER_IDS);
    if (!parsedIds.ok) return { ok: false, error: parsedIds.error };
    sanitized.ALLOWED_USER_IDS = (parsedIds.ids ?? []).join(',');
  }

  if (sanitized.WHISPER_MODEL !== undefined) {
    const model = String(sanitized.WHISPER_MODEL ?? '').trim();
    if (!WHISPER_MODEL_RE.test(model)) {
      return {
        ok: false,
        error: 'WHISPER_MODEL 格式無效（僅允許 2–80 字元英數與 . _ / -）。',
      };
    }
    sanitized.WHISPER_MODEL = model;
  }

  if (sanitized.WHISPER_LANGUAGE !== undefined) {
    const lang = String(sanitized.WHISPER_LANGUAGE ?? '').trim();
    if (lang && !WHISPER_LANG_RE.test(lang)) {
      return {
        ok: false,
        error: 'WHISPER_LANGUAGE 格式無效（請留空自動偵測，或輸入 ISO-639-1 語言碼如 zh、en、ja）。',
      };
    }
    sanitized.WHISPER_LANGUAGE = lang;
  }

  if (sanitized.CONVERSATION_MAX_TURNS !== undefined) {
    const check = parseBoundedInt(sanitized.CONVERSATION_MAX_TURNS, 'CONVERSATION_MAX_TURNS', 0, 20);
    if (!check.ok) return { ok: false, error: check.error };
    sanitized.CONVERSATION_MAX_TURNS = check.value;
  }

  if (sanitized.CONVERSATION_TTL_SEC !== undefined) {
    const check = parseBoundedInt(sanitized.CONVERSATION_TTL_SEC, 'CONVERSATION_TTL_SEC', 60, 86400);
    if (!check.ok) return { ok: false, error: check.error };
    sanitized.CONVERSATION_TTL_SEC = check.value;
  }

  if (sanitized.DAILY_REQUEST_LIMIT !== undefined) {
    const check = parseBoundedInt(sanitized.DAILY_REQUEST_LIMIT, 'DAILY_REQUEST_LIMIT', 0, 10000);
    if (!check.ok) return { ok: false, error: check.error };
    sanitized.DAILY_REQUEST_LIMIT = check.value;
  }

  if (sanitized.CUSTOM_SYSTEM_PROMPT_APPENDIX !== undefined) {
    const appendix = String(sanitized.CUSTOM_SYSTEM_PROMPT_APPENDIX ?? '').trim();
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
    sanitized.CUSTOM_SYSTEM_PROMPT_APPENDIX = appendix
      .replace(/<\/?operator_persona>/gi, '')
      .trim();
  }

  return { ok: true, sanitized };
}

export function resolveRuntimeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.RUNTIME_CONFIG_PATH ?? '').trim();
  if (explicit) return path.resolve(explicit);
  const stateDir =
    (env.STATE_DIR ?? '').trim() ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return path.join(stateDir, 'runtime-config.json');
}

export function resolveBotHeartbeatPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.BOT_HEARTBEAT_PATH ?? '').trim();
  if (explicit) return path.resolve(explicit);
  const stateDir =
    (env.STATE_DIR ?? '').trim() ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return path.join(stateDir, 'bot-heartbeat.json');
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
    const timer = setTimeout(() => finish(null), timeoutMs);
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
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${nonce}.tmp`);
  const serialized = JSON.stringify(data, null, 2);
  try {
    const fd = fs.openSync(tmpPath, 'w', 0o600);
    try {
      fs.writeSync(fd, serialized, undefined, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function readExistingVersion(filePath: string): number {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    const v = Number(parsed.version ?? 0);
    return Number.isInteger(v) && v >= 0 ? v : 0;
  } catch {
    return 0;
  }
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
    ttsProvider: String(mergedConfig.TTS_PROVIDER ?? 'edge').trim().toLowerCase() || 'edge',
    ttsVoice: String(mergedConfig.TTS_VOICE ?? 'zh-TW-HsiaoChenNeural').trim() || 'zh-TW-HsiaoChenNeural',
    ttsModel: String(mergedConfig.TTS_MODEL ?? 'tts-1').trim() || 'tts-1',
    ttsApiBase: String(mergedConfig.TTS_API_BASE ?? 'https://api.openai.com/v1').trim() || 'https://api.openai.com/v1',
    piperModelPath: String(mergedConfig.PIPER_MODEL_PATH ?? '').trim(),
    ttsFallbackProvider:
      String(mergedConfig.TTS_FALLBACK_PROVIDER ?? 'edge').trim().toLowerCase() || 'edge',
    whisperModel:
      String(mergedConfig.WHISPER_MODEL ?? 'whisper-large-v3-turbo').trim() ||
      'whisper-large-v3-turbo',
    whisperLanguage: String(mergedConfig.WHISPER_LANGUAGE ?? '').trim(),
    conversationMaxTurns: Number(mergedConfig.CONVERSATION_MAX_TURNS ?? 6),
    conversationTtlSec: Number(mergedConfig.CONVERSATION_TTL_SEC ?? 3600),
    dailyRequestLimit: Number(mergedConfig.DAILY_REQUEST_LIMIT ?? 50),
    customSystemPromptAppendix: String(mergedConfig.CUSTOM_SYSTEM_PROMPT_APPENDIX ?? '').trim(),
  };

  const syncChannels: string[] = [];
  writeJsonAtomic0600(filePath, document);
  syncChannels.push('file');

  const redisUrl = (env.REDIS_URL ?? '').trim();
  if (redisUrl) {
    const serialized = JSON.stringify(document);
    const resp = await runRedisRespCommands(redisUrl, [
      ['SET', REDIS_RUNTIME_CONFIG_KEY, serialized],
      ['PUBLISH', REDIS_CONFIG_RELOAD_CHANNEL, String(document.version)],
    ]);
    if (resp && resp.includes('+OK')) {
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function normalizeErrorEvents(raw: unknown): RedactedErrorEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-50).map((item) => {
    const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      timestamp: String(rec.timestamp ?? ''),
      level: String(rec.level ?? 'ERROR'),
      logger: String(rec.logger ?? 'bot'),
      message: String(rec.message ?? ''),
      req_id: String(rec.req_id ?? '-'),
    };
  });
}

export async function readTelegramBotRuntimeStatus(
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now()
): Promise<TelegramBotRuntimeStatus> {
  const runtimeConfigVersion = readExistingVersion(resolveRuntimeConfigPath(env));
  const hbPath = resolveBotHeartbeatPath(env);
  let payload: Record<string, unknown> | null = null;
  let source: 'redis' | 'file' | 'none' = 'none';

  try {
    const raw = fs.readFileSync(hbPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
      source = 'file';
    }
  } catch {
    // Heartbeat file not yet created
  }

  const redisUrl = (env.REDIS_URL ?? '').trim();
  if (!payload && redisUrl) {
    const resp = await runRedisRespCommands(redisUrl, [['GET', REDIS_BOT_HEARTBEAT_KEY]]);
    const redisParsed = extractLastRespBulkJson(resp);
    if (redisParsed) {
      payload = redisParsed;
      source = 'redis';
    }
  }

  if (!payload) {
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
    configVersion: Number(payload.configVersion ?? 0) || 0,
    runtimeConfigVersion,
    queueDepth: Number(payload.queueDepth ?? 0) || 0,
    queueMaxsize: Number(payload.queueMaxsize ?? 0) || 0,
    activeWorkers: Number(payload.activeWorkers ?? 0) || 0,
    uptimeSeconds: Number(payload.uptimeSeconds ?? 0) || 0,
    source,
    recentErrors: normalizeErrorEvents(payload.recentErrors),
  };
}
