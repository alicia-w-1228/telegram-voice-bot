/**
 * Zero-dependency Node.js Telegram Bot API long-polling bridge.
 *
 * Lets the Web Voice Bot server connect directly to Telegram using only
 * built-in HTTPS `fetch` (no Python venv/pip or public webhook required).
 *
 * Security invariants:
 * - Reads TELEGRAM_BOT_TOKEN strictly from server-side process.env (never exposed or logged).
 * - Sanitizes all outbound error messages to strip Telegram bot token paths.
 * - Default-deny ALLOWED_USER_IDS check (empty or invalid allowlist rejects all senders).
 * - Per-sender sliding-window rate limiting prevents spam and quota exhaustion.
 * - Screens incoming text through the server's prompt-injection guard before calling the LLM.
 * - Keeps bounded in-memory per-chat history (capped chats, turns, and TTL).
 */

import { parseAllowedUserIdsField } from './runtimeConfigValidation.ts';

const TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const TELEGRAM_MAX_MESSAGE_CHARS = 4000;
export const MAX_TELEGRAM_VOICE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_CHATS = 100;
const MAX_TURNS_PER_CHAT = 12; // 6 user + 6 assistant turns
const CHAT_TTL_MS = 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_EVENTS = 15;
const POLL_TIMEOUT_SEC = 20;
const BACKOFF_INITIAL_MS = 2_000;
const BACKOFF_MAX_MS = 30_000;

export interface TelegramBridgeLogFn {
  (level: 'INFO' | 'WARN' | 'ERROR', message: string, fields?: Record<string, unknown>): void;
}

export interface TelegramVoiceMedia {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  asVoice?: boolean;
}

export interface TelegramBridgeOptions {
  token: string;
  allowedUserIdsRaw: string;
  generateReply: (
    userText: string,
    history: Array<{ role: string; content: string }>
  ) => Promise<{ reply: string; modelUsed?: string }>;
  transcribeVoice?: (
    audioBuf: Buffer,
    mimeType: string
  ) => Promise<{ transcript: string; isSilent?: boolean }>;
  synthesizeVoice?: (replyText: string) => Promise<TelegramVoiceMedia | null>;
  sanitizeInput: (raw: string) => string;
  screenText: (text: string) => string;
  detectInjection: (text: string) => { blocked: boolean; category?: string; reason?: string };
  sanitizeOutput: (raw: string) => string;
  log: TelegramBridgeLogFn;
  fetchImpl?: typeof fetch;
  pollTimeoutSec?: number;
}

export interface TelegramBridgeStatus {
  enabled: boolean;
  connected: boolean;
  mode: 'node-long-polling';
  botUsername: string | null;
  lastError: string | null;
  lastUpdateAt: string | null;
  lastSeenAt: string | null;
  processedCount: number;
  rejectedCount: number;
  allowedCount: number;
  uptimeSeconds: number;
}

interface TelegramFileAttachment {
  file_id: string;
  file_size?: number;
  mime_type?: string;
  duration?: number;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    voice?: TelegramFileAttachment;
    audio?: TelegramFileAttachment;
    from?: { id: number; is_bot?: boolean; username?: string };
    chat?: { id: number; type?: string };
  };
}

export function isSafeTelegramFilePath(rawPath: string | undefined): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.length > 512) return false;
  if (rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/')) return false;
  const parts = rawPath.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return false;
  return /^[A-Za-z0-9_./-]+$/.test(rawPath);
}

interface ChatSession {
  turns: Array<{ role: 'user' | 'model'; content: string }>;
  updatedAt: number;
}

const PLACEHOLDER_TOKENS = new Set([
  '',
  'your_token_here',
  'your_telegram_bot_token',
  'replace_me',
  'changeme',
]);

export function isUsableTelegramToken(raw: string | undefined): boolean {
  const token = (raw ?? '').trim();
  if (!token || PLACEHOLDER_TOKENS.has(token.toLowerCase())) return false;
  // Standard BotFather token shape: <digits>:<secret>
  return /^\d{6,15}:[A-Za-z0-9_-]{25,80}$/.test(token);
}

export function redactTelegramToken(input: string, token?: string): string {
  let out = input;
  if (token && token.length >= 6) {
    out = out.split(token).join('***REDACTED***');
  }
  return out
    .replace(/(https?:\/\/api\.telegram\.org\/bot)[^/\s]+/gi, '$1***REDACTED***')
    .replace(/\b\d{6,15}:[A-Za-z0-9_-]{25,80}\b/g, '***REDACTED***');
}

export function parseTelegramAllowedIds(raw: string | undefined): Set<number> {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return new Set();
  const parsed = parseAllowedUserIdsField(trimmed);
  if (!parsed.ok || !parsed.ids) return new Set();
  return new Set(parsed.ids);
}

export function chunkTelegramMessage(
  text: string,
  maxLen: number = TELEGRAM_MAX_MESSAGE_CHARS
): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const chunks: string[] = [];
  let remaining = normalized;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.5)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.5)) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks.filter(Boolean);
}

export class TelegramBotBridge {
  private readonly token: string;
  private readonly allowedUserIds: Set<number>;
  private readonly fetchImpl: typeof fetch;
  private readonly pollTimeoutSec: number;
  private readonly options: TelegramBridgeOptions;

  private running = false;
  private connected = false;
  private botUsername: string | null = null;
  private lastError: string | null = null;
  private lastUpdateAt: string | null = null;
  private lastSeenAt: string | null = null;
  private processedCount = 0;
  private rejectedCount = 0;
  private startedAtMs = 0;
  private offset = 0;
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;

  private readonly chats = new Map<number, ChatSession>();
  private readonly rateBuckets = new Map<number, number[]>();

  constructor(options: TelegramBridgeOptions) {
    this.options = options;
    this.token = options.token.trim();
    this.allowedUserIds = parseTelegramAllowedIds(options.allowedUserIdsRaw);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.pollTimeoutSec = options.pollTimeoutSec ?? POLL_TIMEOUT_SEC;
  }

  getStatus(): TelegramBridgeStatus {
    return {
      enabled: isUsableTelegramToken(this.token),
      connected: this.connected,
      mode: 'node-long-polling',
      botUsername: this.botUsername,
      lastError: this.lastError,
      lastUpdateAt: this.lastUpdateAt,
      lastSeenAt: this.lastSeenAt,
      processedCount: this.processedCount,
      rejectedCount: this.rejectedCount,
      allowedCount: this.allowedUserIds.size,
      uptimeSeconds: this.startedAtMs ? Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)) : 0,
    };
  }

  start(): void {
    if (this.running) return;
    if (!isUsableTelegramToken(this.token)) {
      this.lastError = 'TELEGRAM_BOT_TOKEN 格式不正確或尚未設定。';
      return;
    }
    this.running = true;
    this.startedAtMs = Date.now();
    this.abortController = new AbortController();
    this.options.log('INFO', 'Telegram bridge starting (Node.js long-polling)', {
      allowed_count: this.allowedUserIds.size,
    });
    if (this.allowedUserIds.size === 0) {
      this.options.log(
        'WARN',
        'Telegram bridge allowlist is empty; all incoming Telegram messages will be rejected (fail-closed)'
      );
    }
    this.loopPromise = this.runLoop().catch((err) => {
      const msg = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
      this.lastError = msg;
      this.connected = false;
      this.options.log('ERROR', 'Telegram bridge loop terminated unexpectedly', { error: msg });
    });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.connected = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.loopPromise) {
      try {
        await this.loopPromise;
      } catch {
        // Already logged in start()
      }
      this.loopPromise = null;
    }
    this.options.log('INFO', 'Telegram bridge stopped');
  }

  private async callApi<T>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<T> {
    const url = `${TELEGRAM_API_ORIGIN}/bot${this.token}/${method}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (err) {
      const safe = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
      throw new Error(`Telegram API ${method} network error: ${safe}`);
    }

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
    };

    if (!res.ok || data.ok === false) {
      const code = data.error_code ?? res.status;
      const desc = redactTelegramToken(data.description ?? `HTTP ${res.status}`, this.token);
      const err = new Error(`Telegram API ${method} failed (${code}): ${desc}`);
      (err as Error & { statusCode?: number }).statusCode = code;
      throw err;
    }
    return data.result as T;
  }

  private checkSenderRateLimit(userId: number, now = Date.now()): boolean {
    const prev = this.rateBuckets.get(userId) ?? [];
    const recent = prev.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX_EVENTS) {
      this.rateBuckets.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.rateBuckets.set(userId, recent);
    // Keep bucket map bounded
    if (this.rateBuckets.size > 500) {
      for (const [k, list] of this.rateBuckets.entries()) {
        if (list.every((ts) => now - ts >= RATE_LIMIT_WINDOW_MS)) {
          this.rateBuckets.delete(k);
        }
      }
    }
    return true;
  }

  private pruneChats(now = Date.now()): void {
    for (const [chatId, session] of this.chats.entries()) {
      if (now - session.updatedAt > CHAT_TTL_MS) {
        this.chats.delete(chatId);
      }
    }
    while (this.chats.size > MAX_CHATS) {
      const oldestKey = this.chats.keys().next().value;
      if (oldestKey === undefined) break;
      this.chats.delete(oldestKey);
    }
  }

  private async sendText(chatId: number, text: string): Promise<void> {
    const chunks = chunkTelegramMessage(text);
    for (const chunk of chunks) {
      await this.callApi('sendMessage', {
        chat_id: chatId,
        text: chunk,
        disable_web_page_preview: true,
      });
    }
  }

  private async downloadTelegramFile(fileId: string): Promise<Buffer> {
    const info = await this.callApi<{ file_path?: string; file_size?: number }>('getFile', {
      file_id: fileId,
    });
    if (typeof info?.file_size === 'number' && info.file_size > MAX_TELEGRAM_VOICE_BYTES) {
      throw new Error('語音檔案超過 10 MB 上限。');
    }
    const filePath = info?.file_path;
    if (!isSafeTelegramFilePath(filePath)) {
      throw new Error('Telegram 回傳無效的檔案路徑。');
    }
    const downloadUrl = `${TELEGRAM_API_ORIGIN}/file/bot${this.token}/${filePath}`;
    let res: Response;
    try {
      res = await this.fetchImpl(downloadUrl, { method: 'GET' });
    } catch (err) {
      const safe = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
      throw new Error(`Telegram 語音下載失敗: ${safe}`);
    }
    if (!res.ok) {
      throw new Error(`Telegram 語音下載失敗（HTTP ${res.status}）。`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_TELEGRAM_VOICE_BYTES) {
      throw new Error('語音檔案超過 10 MB 上限。');
    }
    return buf;
  }

  private async sendVoiceOrAudio(chatId: number, media: TelegramVoiceMedia): Promise<void> {
    const useVoice = Boolean(media.asVoice);
    const method = useVoice ? 'sendVoice' : 'sendAudio';
    const fieldName = useVoice ? 'voice' : 'audio';
    const form = new FormData();
    form.append('chat_id', String(chatId));
    const bytes = new Uint8Array(
      media.buffer.buffer,
      media.buffer.byteOffset,
      media.buffer.byteLength
    );
    const copy = new Uint8Array(bytes);
    form.append(fieldName, new Blob([copy], { type: media.mimeType }), media.filename);

    const url = `${TELEGRAM_API_ORIGIN}/bot${this.token}/${method}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        body: form,
      });
    } catch (err) {
      const safe = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
      throw new Error(`Telegram ${method} network error: ${safe}`);
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      error_code?: number;
    };
    if (!res.ok || data.ok === false) {
      const code = data.error_code ?? res.status;
      const desc = redactTelegramToken(data.description ?? `HTTP ${res.status}`, this.token);
      throw new Error(`Telegram ${method} failed (${code}): ${desc}`);
    }
  }

  /** Exposed for unit testing update processing directly. */
  async handleUpdate(update: TelegramUpdate): Promise<void> {
    const msg = update?.message;
    if (!msg || !msg.chat || !msg.from) return;
    if (msg.from.is_bot) return;

    const userId = msg.from.id;
    const chatId = msg.chat.id;
    const now = Date.now();
    this.lastUpdateAt = new Date(now).toISOString();

    if (!Number.isInteger(userId) || userId <= 0 || !this.allowedUserIds.has(userId)) {
      this.rejectedCount += 1;
      this.options.log('WARN', 'Telegram message rejected (sender not in ALLOWED_USER_IDS)');
      if (this.checkSenderRateLimit(userId, now)) {
        await this.sendText(chatId, '此機器人已啟用存取限制，您的帳號尚未在伺服器允許清單中。').catch(
          () => {}
        );
      }
      return;
    }

    if (!this.checkSenderRateLimit(userId, now)) {
      this.options.log('WARN', 'Telegram message rate-limited');
      await this.sendText(chatId, '請求過於頻繁，請稍候再試。').catch(() => {});
      return;
    }

    const attachment = msg.voice ?? msg.audio;
    let rawText = typeof msg.text === 'string' ? msg.text.trim() : '';
    let isVoiceMessage = false;

    if (!rawText && attachment) {
      if (!this.options.transcribeVoice) {
        await this.sendText(chatId, '目前尚未啟用伺服器語音轉文字功能，請先傳送文字訊息。');
        return;
      }
      if (typeof attachment.file_size === 'number' && attachment.file_size > MAX_TELEGRAM_VOICE_BYTES) {
        await this.sendText(chatId, '語音檔案超過 10 MB 上限，請錄製較短的訊息。');
        return;
      }
      isVoiceMessage = true;
      try {
        const audioBuf = await this.downloadTelegramFile(attachment.file_id);
        const mimeType = attachment.mime_type || (msg.voice ? 'audio/ogg' : 'audio/mpeg');
        const stt = await this.options.transcribeVoice(audioBuf, mimeType);
        rawText = (stt.transcript ?? '').trim();
        if (stt.isSilent || !rawText) {
          await this.sendText(chatId, '沒有偵測到清晰語音，請再說一次試試。');
          return;
        }
      } catch (err) {
        const msgText = redactTelegramToken(
          err instanceof Error ? err.message : String(err),
          this.token
        );
        this.lastError = msgText;
        this.options.log('ERROR', 'Telegram voice STT failed', { error: msgText });
        await this.sendText(chatId, '語音辨識失敗，請稍後再試或改傳文字訊息。').catch(() => {});
        return;
      }
    }

    if (!rawText) {
      await this.sendText(chatId, '請傳送文字或語音訊息。');
      return;
    }

    const cmd = isVoiceMessage ? '' : rawText.split(/\s+/)[0]?.toLowerCase().split('@')[0];
    if (cmd === '/start' || cmd === '/help') {
      await this.sendText(
        chatId,
        '已連線到 Web Voice Bot！\n直接輸入文字或傳送語音訊息即可對話。\n可用指令：/status、/reset、/help'
      );
      return;
    }
    if (cmd === '/reset') {
      this.chats.delete(chatId);
      await this.sendText(chatId, '已清除此對話的記憶。');
      return;
    }
    if (cmd === '/status') {
      const s = this.getStatus();
      await this.sendText(
        chatId,
        `連線狀態：正常（node-long-polling）\n語音支援：${this.options.transcribeVoice ? '已啟用' : '未啟用'}\n已處理訊息：${s.processedCount}\n運行秒數：${s.uptimeSeconds}s`
      );
      return;
    }

    const sanitized = this.options.sanitizeInput(rawText);
    const screened = this.options.screenText(sanitized);
    const injection = this.options.detectInjection(sanitized);
    if (injection.blocked) {
      this.rejectedCount += 1;
      this.options.log('WARN', 'Telegram message blocked by PromptGuard', {
        category: injection.category ?? 'unknown',
        is_voice: isVoiceMessage,
      });
      await this.sendText(chatId, '此訊息因安全檢查未送交模型處理，請換個方式描述。');
      return;
    }

    this.pruneChats(now);
    const existing = this.chats.get(chatId) ?? { turns: [], updatedAt: now };
    try {
      const { reply } = await this.options.generateReply(screened, existing.turns);
      const safeReply = this.options.sanitizeOutput(reply) || '（模型未回傳內容）';
      existing.turns.push({ role: 'user', content: screened });
      existing.turns.push({ role: 'model', content: safeReply });
      if (existing.turns.length > MAX_TURNS_PER_CHAT) {
        existing.turns.splice(0, existing.turns.length - MAX_TURNS_PER_CHAT);
      }
      existing.updatedAt = Date.now();
      this.chats.set(chatId, existing);
      this.processedCount += 1;

      const textToSend = isVoiceMessage ? `🎙 ${sanitized}\n\n${safeReply}` : safeReply;
      await this.sendText(chatId, textToSend);

      if (isVoiceMessage && this.options.synthesizeVoice) {
        try {
          const media = await this.options.synthesizeVoice(safeReply);
          if (media && media.buffer.byteLength > 0) {
            await this.sendVoiceOrAudio(chatId, media);
          }
        } catch (ttsErr) {
          const safeErr = redactTelegramToken(
            ttsErr instanceof Error ? ttsErr.message : String(ttsErr),
            this.token
          );
          this.options.log('WARN', 'Telegram TTS reply failed; text reply already sent', {
            error: safeErr,
          });
        }
      }

      this.options.log('INFO', 'Telegram message replied', {
        processed_count: this.processedCount,
        is_voice: isVoiceMessage,
      });
    } catch (err) {
      const msgText = redactTelegramToken(
        err instanceof Error ? err.message : String(err),
        this.token
      );
      this.lastError = msgText;
      this.options.log('ERROR', 'Telegram reply generation failed', { error: msgText });
      await this.sendText(chatId, '回覆處理失敗，請稍後再試或檢查後端日誌。').catch(() => {});
    }
  }

  private async runLoop(): Promise<void> {
    let backoffMs = BACKOFF_INITIAL_MS;

    // Verify token via getMe first (also populates botUsername without logging token)
    while (this.running) {
      try {
        const me = await this.callApi<{ id: number; username?: string }>(
          'getMe',
          undefined,
          this.abortController?.signal
        );
        this.botUsername = me?.username ? `@${me.username}` : null;
        this.connected = true;
        this.lastSeenAt = new Date().toISOString();
        this.lastError = null;
        this.options.log('INFO', 'Telegram bridge connected', {
          bot_username: this.botUsername ?? 'unknown',
        });
        break;
      } catch (err) {
        if (!this.running) return;
        const msg = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
        const code = (err as Error & { statusCode?: number }).statusCode;
        this.connected = false;
        this.lastError = msg;
        this.options.log('ERROR', 'Telegram bridge authentication/connect failed', {
          error: msg,
          status: code ?? 0,
        });
        // Invalid token — stop retrying aggressively
        if (code === 401 || code === 404) {
          this.running = false;
          return;
        }
        await this.sleepAbortable(backoffMs);
        backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * 2);
      }
    }

    backoffMs = BACKOFF_INITIAL_MS;
    while (this.running) {
      try {
        const updates = await this.callApi<TelegramUpdate[]>(
          'getUpdates',
          {
            offset: this.offset,
            timeout: this.pollTimeoutSec,
            allowed_updates: ['message'],
          },
          this.abortController?.signal
        );
        this.connected = true;
        this.lastSeenAt = new Date().toISOString();
        this.lastError = null;
        backoffMs = BACKOFF_INITIAL_MS;

        if (Array.isArray(updates)) {
          for (const upd of updates) {
            if (!this.running) break;
            if (typeof upd?.update_id === 'number' && upd.update_id >= this.offset) {
              this.offset = upd.update_id + 1;
            }
            await this.handleUpdate(upd);
          }
        }
      } catch (err) {
        if (!this.running) return;
        const msg = redactTelegramToken(err instanceof Error ? err.message : String(err), this.token);
        const code = (err as Error & { statusCode?: number }).statusCode;
        this.connected = false;
        this.lastError =
          code === 409
            ? '偵測到重複的 Telegram 連線或 Webhook（HTTP 409），請先清除 Webhook 或停止另一個 Bot 實例。'
            : msg;
        this.options.log('WARN', 'Telegram polling error; retrying', {
          error: this.lastError,
          status: code ?? 0,
        });
        await this.sleepAbortable(backoffMs);
        backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * 2);
      }
    }
  }

  private sleepAbortable(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (!this.running) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.abortController?.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      this.abortController?.signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
