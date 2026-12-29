/**
 * Strict Zero-Secret Validation for Dynamic Admin Runtime Config (OpenSpec Phase 3 / Issue #22).
 *
 * Security invariants:
 * - Rejects ANY forbidden secret key or unknown field (strict allowlist).
 * - Rejects guessable default ALLOWED_USER_IDS=123456.
 * - Screens CUSTOM_SYSTEM_PROMPT_APPENDIX (<= 500 chars) against prompt-injection rules.
 */
import { detectPromptInjection } from '../promptGuard.js';
import { validateTtsConfigUpdate } from './ttsConfigGuard.ts';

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

function normalizeSecretKey(key: string): string {
  return key.trim().toLowerCase().replace(/-/g, '_');
}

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

export function parseAllowedUserIdsField(
  raw: unknown
): { ok: boolean; ids?: number[]; error?: string } {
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
    const rawAllowlist = sanitizedMap.get('ALLOWED_USER_IDS');
    if (typeof rawAllowlist === 'string' && rawAllowlist.trim().startsWith('****')) {
      sanitizedMap.delete('ALLOWED_USER_IDS');
    } else {
      const parsedIds = parseAllowedUserIdsField(rawAllowlist);
      if (!parsedIds.ok) return { ok: false, error: parsedIds.error };
      sanitizedMap.set('ALLOWED_USER_IDS', (parsedIds.ids ?? []).join(','));
    }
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
