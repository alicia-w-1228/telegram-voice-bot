/**
 * Unified Runtime Config Store & Telegram Bot Heartbeat Reader (OpenSpec Phase 3 / Issue #22).
 *
 * Security invariants:
 * - Atomic 0600 file persistence on server-configured JSON paths only (never user-supplied paths).
 * - Optional zero-dependency Redis SET + PUBLISH fan-out (fail-open when Redis is unavailable).
 */
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { parseAllowedUserIdsField } from './runtimeConfigValidation.ts';

export {
  ALLOWED_CONFIG_KEYS,
  FORBIDDEN_SECRET_KEYS,
  MAX_CUSTOM_APPENDIX_CHARS,
  validateRuntimeConfigUpdate,
} from './runtimeConfigValidation.ts';

export const REDIS_RUNTIME_CONFIG_KEY = 'tvb:runtime_config';
export const REDIS_CONFIG_RELOAD_CHANNEL = 'tvb:config_reload';
export const REDIS_BOT_HEARTBEAT_KEY = 'tvb:bot_heartbeat';
export const HEARTBEAT_STALE_SEC = 20;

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

function strOr(val: unknown, fallback: string, lower = false): string {
  const s = typeof val === 'string' ? val.trim() : '';
  const chosen = s || fallback;
  return lower ? chosen.toLowerCase() : chosen;
}

function numOr(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function assertSafeServerStateJsonPath(rawPath: string): string {
  const resolved = path.resolve(rawPath); // nosemgrep
  if (resolved.includes('\0') || !resolved.toLowerCase().endsWith('.json')) {
    throw new Error('State file path must be a valid .json file path');
  }
  return resolved;
}

export function resolveRuntimeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = strOr(env.RUNTIME_CONFIG_PATH, '');
  if (explicit) return assertSafeServerStateJsonPath(explicit);
  const stateDir =
    strOr(env.STATE_DIR, '') ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return assertSafeServerStateJsonPath(path.join(stateDir, 'runtime-config.json')); // nosemgrep
}

export function resolveBotHeartbeatPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = strOr(env.BOT_HEARTBEAT_PATH, '');
  if (explicit) return assertSafeServerStateJsonPath(explicit);
  const stateDir =
    strOr(env.STATE_DIR, '') ||
    path.join(os.homedir(), '.local', 'state', 'telegram-voice-bot');
  return assertSafeServerStateJsonPath(path.join(stateDir, 'bot-heartbeat.json')); // nosemgrep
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
    const dbIndex = parsed.pathname.length > 1 ? parsed.pathname.slice(1) : '';
    const allCmds: string[][] = [];
    if (parsed.password) {
      allCmds.push(
        parsed.username
          ? ['AUTH', decodeURIComponent(parsed.username), decodeURIComponent(parsed.password)]
          : ['AUTH', decodeURIComponent(parsed.password)]
      );
    }
    if (dbIndex && /^\d+$/.test(dbIndex) && dbIndex !== '0') {
      allCmds.push(['SELECT', dbIndex]);
    }
    allCmds.push(...commands, ['QUIT']);

    const socket = net.createConnection({ host, port }); // nosemgrep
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
      socket.write(Buffer.concat(allCmds.map(encodeRespCommand)));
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
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- server-configured state dir only
  fs.mkdirSync(dir, { recursive: true }); // nosemgrep
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(safePath)}.${process.pid}.${nonce}.tmp`); // nosemgrep
  const serialized = JSON.stringify(data, null, 2);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- atomic temp file in trusted state dir
    const fd = fs.openSync(tmpPath, 'w', 0o600); // nosemgrep
    try {
      fs.writeSync(fd, serialized, undefined, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- atomic rename in trusted state dir
    fs.renameSync(tmpPath, safePath); // nosemgrep
  } catch (err) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- cleanup temp file in trusted state dir
      fs.unlinkSync(tmpPath); // nosemgrep
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function readJsonObjectFromServerPath(filePath: string): Record<string, unknown> | null {
  try {
    const safePath = assertSafeServerStateJsonPath(filePath);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- server-configured JSON state file
    const raw = fs.readFileSync(safePath, 'utf8'); // nosemgrep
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

function readExistingAllowedUserIds(filePath: string, env: NodeJS.ProcessEnv): number[] {
  const existing = readJsonObjectFromServerPath(filePath);
  if (existing && Array.isArray(existing.allowedUserIds)) {
    const valid = existing.allowedUserIds
      .map((item: unknown) => Number(item))
      .filter((num: number) => Number.isSafeInteger(num) && num > 0 && num !== 123456);
    if (valid.length > 0) return valid;
  }
  const fromEnv = parseAllowedUserIdsField(env.ALLOWED_USER_IDS ?? '');
  return fromEnv.ok && fromEnv.ids ? fromEnv.ids : [];
}

export async function publishRuntimeConfig(
  mergedConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ document: RuntimeConfigDocument; syncChannels: string[] }> {
  const filePath = resolveRuntimeConfigPath(env);
  const nextVersion = readExistingVersion(filePath) + 1;
  const rawAllowlist = mergedConfig.ALLOWED_USER_IDS;
  let resolvedIds: number[];
  if (
    rawAllowlist === undefined ||
    (typeof rawAllowlist === 'string' && rawAllowlist.trim().startsWith('****'))
  ) {
    resolvedIds = readExistingAllowedUserIds(filePath, env);
  } else {
    const parsedIds = parseAllowedUserIdsField(rawAllowlist);
    resolvedIds = parsedIds.ok && parsedIds.ids ? parsedIds.ids : [];
  }

  const document: RuntimeConfigDocument = {
    version: nextVersion,
    updatedAt: new Date().toISOString(),
    allowedUserIds: resolvedIds,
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
