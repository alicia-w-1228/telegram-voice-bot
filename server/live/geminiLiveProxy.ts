/**
 * Server-side Gemini Live API (BidiGenerateContent) real-time voice proxy.
 *
 * Security invariants:
 * - GEMINI_API_KEY never leaves the server; upstream WS authenticates via `x-goog-api-key` header.
 * - Browser authenticates first over HTTP (`POST /api/bot/live-ticket`, protected by `requireApiGuard`
 *   + `botGuardMiddleware` + rate limit) to receive a 30-second single-use ticket bound to its IP.
 * - The ticket is sent inside `Sec-WebSocket-Protocol` (`ticket.<value>`), never in the URL query
 *   string, and is never echoed back in the 101 response.
 * - Origin header is checked against Host to block Cross-Site WebSocket Hijacking (CSWSH).
 * - Concurrent sessions and idle lifetimes are strictly bounded; SIGTERM/SIGINT cleanly closes all
 *   active sessions.
 */
import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  acceptWebSocketUpgrade,
  parseWebSocketProtocols,
  rejectUpgrade,
  type SimpleWebSocketConnection,
} from './wsServer.ts';

export const LIVE_WS_PATH = '/api/bot/live-ws';
export const LIVE_WS_SUBPROTOCOL = 'voice-live-v1';
export const TICKET_SUBPROTOCOL_PREFIX = 'ticket.';

export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-live-1';
const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const ALLOWED_LIVE_VOICES = new Set(['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir', 'Aoede', 'Leda', 'Orus']);
const TICKET_TTL_MS = 30_000;
const MAX_PENDING_TICKETS = 64;
const DEFAULT_MAX_CONCURRENT_SESSIONS = 4;
const SESSION_IDLE_TIMEOUT_MS = 5 * 60_000;
const CLIENT_KEEPALIVE_INTERVAL_MS = 25_000;
const MAX_AUDIO_CHUNK_BYTES = 64 * 1024;
const MAX_CLIENT_BACKPRESSURE_BYTES = 256 * 1024;

export interface LiveTicketRecord {
  ip: string;
  voiceName: string;
  model: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface LiveVoiceProxyDeps {
  getGeminiApiKey: () => string | null;
  getClientIp: (req: IncomingMessage) => string;
  systemInstruction: string;
  sanitizeOutput: (raw: string) => string;
  screenUserText: (raw: string) => { blocked: boolean; sanitizedText: string };
  log: (level: 'INFO' | 'WARN' | 'ERROR', message: string, extra?: Record<string, unknown>) => void;
  maskIp: (ip: string) => string;
  checkSecurityGate?: () => { passed: boolean; message?: string };
  maxConcurrentSessions?: number;
  upstreamFactory?: (url: string, apiKey: string) => UpstreamWebSocketLike;
}

export interface UpstreamWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (ev: { code?: number; reason?: string }) => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
}

type NodeWebSocketConstructor = new (
  url: string,
  options?: { headers?: Record<string, string> }
) => UpstreamWebSocketLike;

const WS_READY_STATE_OPEN = 1;

export function resolveLiveModel(raw?: string): string {
  const candidate = (raw ?? process.env.GEMINI_LIVE_MODEL ?? '').trim();
  if (!candidate) return DEFAULT_GEMINI_LIVE_MODEL;
  // Restrict to safe model identifier characters (no path traversal or query injection)
  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(candidate)) {
    return DEFAULT_GEMINI_LIVE_MODEL;
  }
  return candidate;
}

export function normalizeLiveVoiceName(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (ALLOWED_LIVE_VOICES.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (lower.includes('charon') || lower.includes('yunjhe') || lower.includes('male')) return 'Charon';
  if (lower.includes('zephyr') || lower.includes('xiaoyu') || lower.includes('hsiaoyu')) return 'Zephyr';
  if (lower.includes('puck')) return 'Puck';
  if (lower.includes('fenrir')) return 'Fenrir';
  if (lower.includes('aoede')) return 'Aoede';
  if (lower.includes('leda')) return 'Leda';
  if (lower.includes('orus')) return 'Orus';
  return 'Kore';
}

const AI_STUDIO_SIBLING_HOST_RE = /^ais-(dev|pre)-([a-z0-9-]+\.run\.app)$/i;

function isAllowedByAppUrl(parsedOrigin: URL, appUrlRaw: string): boolean {
  if (!appUrlRaw) return false;
  try {
    const appUrl = new URL(appUrlRaw);
    if (appUrl.protocol !== 'http:' && appUrl.protocol !== 'https:') return false;
    if (parsedOrigin.origin.toLowerCase() === appUrl.origin.toLowerCase()) {
      return true;
    }
    // AI Studio preview serves the same app across matched `ais-dev-<id>.run.app` and `ais-pre-<id>.run.app`
    if (parsedOrigin.protocol === 'https:' && appUrl.protocol === 'https:') {
      const appMatch = AI_STUDIO_SIBLING_HOST_RE.exec(appUrl.hostname);
      const originMatch = AI_STUDIO_SIBLING_HOST_RE.exec(parsedOrigin.hostname);
      if (appMatch && originMatch && appMatch[2].toLowerCase() === originMatch[2].toLowerCase()) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function isSameOriginUpgrade(
  req: IncomingMessage,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    // Non-browser clients without Origin still must present a valid single-use ticket.
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const originHost = parsed.host.toLowerCase();
  const hostHeader = String(req.headers.host ?? '').trim().toLowerCase();
  if (hostHeader && originHost === hostHeader) {
    return true;
  }

  // Only trust X-Forwarded-Host when operator explicitly enabled TRUST_PROXY=1/true
  const trustProxy = ['1', 'true'].includes((env.TRUST_PROXY ?? '').trim().toLowerCase());
  if (trustProxy) {
    const rawForwarded = req.headers['x-forwarded-host'];
    const forwardedStr = Array.isArray(rawForwarded) ? (rawForwarded[0] ?? '') : (rawForwarded ?? '');
    const firstForwarded = forwardedStr.split(',')[0].trim().toLowerCase();
    if (firstForwarded && originHost === firstForwarded) {
      return true;
    }
  }

  const appUrlRaw = (env.APP_URL ?? '').trim();
  if (isAllowedByAppUrl(parsed, appUrlRaw)) {
    return true;
  }

  return false;
}

export function extractTicketFromProtocols(protocols: string[]): string | null {
  for (const proto of protocols) {
    if (proto.startsWith(TICKET_SUBPROTOCOL_PREFIX)) {
      const value = proto.slice(TICKET_SUBPROTOCOL_PREFIX.length).trim();
      if (/^[A-Za-z0-9_-]{16,96}$/.test(value)) {
        return value;
      }
    }
  }
  return null;
}

export function buildGeminiLiveSetupMessage(options: {
  model: string;
  voiceName: string;
  systemInstruction: string;
}): Record<string, unknown> {
  const modelPath = options.model.startsWith('models/')
    ? options.model
    : `models/${options.model}`;
  return {
    setup: {
      model: modelPath,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: options.voiceName,
            },
          },
        },
      },
      systemInstruction: {
        parts: [{ text: options.systemInstruction }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

export interface ParsedGeminiServerEvent {
  setupComplete?: boolean;
  interrupted?: boolean;
  turnComplete?: boolean;
  inputTranscript?: { text: string; finished: boolean };
  outputTranscript?: { text: string; finished: boolean };
  audioChunks: Buffer[];
  goAwayTimeLeft?: string;
}

export function parseGeminiLiveServerPayload(rawJson: string): ParsedGeminiServerEvent | null {
  let msg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return null;
    msg = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const event: ParsedGeminiServerEvent = { audioChunks: [] };

  if (msg.setupComplete !== undefined) {
    event.setupComplete = true;
  }

  if (msg.goAway && typeof msg.goAway === 'object') {
    const goAway = msg.goAway as Record<string, unknown>;
    event.goAwayTimeLeft = typeof goAway.timeLeft === 'string' ? goAway.timeLeft : '';
  }

  const serverContent =
    msg.serverContent && typeof msg.serverContent === 'object'
      ? (msg.serverContent as Record<string, unknown>)
      : null;

  if (serverContent) {
    if (serverContent.interrupted === true) {
      event.interrupted = true;
    }
    if (serverContent.turnComplete === true) {
      event.turnComplete = true;
    }

    if (serverContent.inputTranscription && typeof serverContent.inputTranscription === 'object') {
      const tr = serverContent.inputTranscription as Record<string, unknown>;
      if (typeof tr.text === 'string' && tr.text.length > 0) {
        event.inputTranscript = {
          text: tr.text,
          finished: Boolean(tr.finished),
        };
      }
    }

    if (serverContent.outputTranscription && typeof serverContent.outputTranscription === 'object') {
      const tr = serverContent.outputTranscription as Record<string, unknown>;
      if (typeof tr.text === 'string' && tr.text.length > 0) {
        event.outputTranscript = {
          text: tr.text,
          finished: Boolean(tr.finished),
        };
      }
    }

    const modelTurn =
      serverContent.modelTurn && typeof serverContent.modelTurn === 'object'
        ? (serverContent.modelTurn as Record<string, unknown>)
        : null;
    const parts = Array.isArray(modelTurn?.parts) ? modelTurn.parts : [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const inlineData = (part as Record<string, unknown>).inlineData;
      if (!inlineData || typeof inlineData !== 'object') continue;
      const mimeType = String((inlineData as Record<string, unknown>).mimeType ?? '').toLowerCase();
      const data = (inlineData as Record<string, unknown>).data;
      if (typeof data === 'string' && data.length > 0 && mimeType.startsWith('audio/pcm')) {
        event.audioChunks.push(Buffer.from(data, 'base64'));
      }
    }
  }

  return event;
}

async function decodeUpstreamMessageToString(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf-8');
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf-8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf-8');
  if (data && typeof data === 'object' && typeof (data as { text?: unknown }).text === 'function') {
    return (data as { text: () => Promise<string> }).text();
  }
  return null;
}

function createDefaultUpstreamWebSocket(url: string, apiKey: string): UpstreamWebSocketLike {
  const WsCtor = globalThis.WebSocket as unknown as NodeWebSocketConstructor | undefined;
  if (typeof WsCtor !== 'function') {
    throw new Error('Node.js WebSocket client is unavailable in this runtime (requires Node 22+).');
  }
  return new WsCtor(url, {
    headers: {
      'x-goog-api-key': apiKey,
    },
  });
}

export class GeminiLiveVoiceManager {
  private readonly deps: LiveVoiceProxyDeps;
  private readonly maxConcurrentSessions: number;
  private readonly tickets = new Map<string, LiveTicketRecord>();
  private readonly activeSessions = new Set<() => void>();

  constructor(deps: LiveVoiceProxyDeps) {
    this.deps = deps;
    this.maxConcurrentSessions = Math.max(
      1,
      deps.maxConcurrentSessions ?? DEFAULT_MAX_CONCURRENT_SESSIONS
    );
  }

  get activeSessionCount(): number {
    return this.activeSessions.size;
  }

  get pendingTicketCount(): number {
    this.pruneExpiredTickets();
    return this.tickets.size;
  }

  issueTicket(ip: string, requestedVoice?: string): {
    ok: true;
    ticket: string;
    wsPath: string;
    protocol: string;
    model: string;
    voiceName: string;
    expiresInSec: number;
  } | { ok: false; status: number; error: string } {
    this.pruneExpiredTickets();

    const apiKey = this.deps.getGeminiApiKey();
    if (!apiKey) {
      return {
        ok: false,
        status: 503,
        error: '伺服器尚未設定有效的 GEMINI_API_KEY，無法啟動 Gemini Live 即時語音通話。',
      };
    }

    if (this.activeSessions.size >= this.maxConcurrentSessions) {
      return {
        ok: false,
        status: 429,
        error: `即時語音通話已達同時上限（${this.maxConcurrentSessions} 路），請稍後再試。`,
      };
    }

    if (this.tickets.size >= MAX_PENDING_TICKETS) {
      // Evict oldest pending ticket to keep memory strictly bounded
      const oldestKey = this.tickets.keys().next().value;
      if (oldestKey) this.tickets.delete(oldestKey);
    }

    const ticket = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const voiceName = normalizeLiveVoiceName(requestedVoice);
    const model = resolveLiveModel();

    this.tickets.set(ticket, {
      ip,
      voiceName,
      model,
      createdAtMs: now,
      expiresAtMs: now + TICKET_TTL_MS,
    });

    return {
      ok: true,
      ticket,
      wsPath: LIVE_WS_PATH,
      protocol: LIVE_WS_SUBPROTOCOL,
      model,
      voiceName,
      expiresInSec: Math.floor(TICKET_TTL_MS / 1000),
    };
  }

  consumeTicket(ticket: string, ip: string): LiveTicketRecord | null {
    this.pruneExpiredTickets();
    const record = this.tickets.get(ticket);
    if (!record) return null;
    this.tickets.delete(ticket);
    if (Date.now() > record.expiresAtMs) return null;
    if (record.ip !== ip) return null;
    return record;
  }

  attachToServer(server: HttpServer): void {
    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let pathname = '';
    try {
      const parsed = new URL(req.url ?? '/', 'http://localhost');
      pathname = parsed.pathname;
    } catch {
      return false;
    }

    // Leave non-live-voice upgrades (e.g. Vite HMR in dev mode) completely untouched.
    if (pathname !== LIVE_WS_PATH) {
      return false;
    }

    if (!isSameOriginUpgrade(req)) {
      rejectUpgrade(socket, 403, 'Forbidden', 'Cross-origin WebSocket upgrade rejected.');
      return true;
    }

    if (this.deps.checkSecurityGate) {
      const gate = this.deps.checkSecurityGate();
      if (!gate.passed) {
        rejectUpgrade(
          socket,
          403,
          'Forbidden',
          gate.message || 'Backend security gate failed; live voice upgrade blocked.'
        );
        return true;
      }
    }

    const protocols = parseWebSocketProtocols(req.headers['sec-websocket-protocol']);
    const ticket = extractTicketFromProtocols(protocols);
    const clientIp = this.deps.getClientIp(req);
    const record = ticket ? this.consumeTicket(ticket, clientIp) : null;
    if (!record) {
      rejectUpgrade(socket, 401, 'Unauthorized', 'Missing, expired, or invalid live voice ticket.');
      return true;
    }

    const apiKey = this.deps.getGeminiApiKey();
    if (!apiKey) {
      rejectUpgrade(socket, 503, 'Service Unavailable', 'GEMINI_API_KEY is not configured.');
      return true;
    }

    if (this.activeSessions.size >= this.maxConcurrentSessions) {
      rejectUpgrade(socket, 429, 'Too Many Requests', 'Live voice session limit reached.');
      return true;
    }

    const selectedProtocol = protocols.includes(LIVE_WS_SUBPROTOCOL)
      ? LIVE_WS_SUBPROTOCOL
      : undefined;
    const clientWs = acceptWebSocketUpgrade(req, socket, head, {
      protocol: selectedProtocol,
    });
    if (!clientWs) return true;

    this.startBridgeSession(clientWs, record, apiKey, clientIp);
    return true;
  }

  closeAllSessions(reason = 'server_shutdown'): void {
    for (const closeFn of [...this.activeSessions]) {
      closeFn();
    }
    this.activeSessions.clear();
    this.tickets.clear();
    this.deps.log('INFO', 'Closed all Gemini Live voice sessions', { reason });
  }

  private pruneExpiredTickets(): void {
    const now = Date.now();
    for (const [key, rec] of this.tickets) {
      if (now > rec.expiresAtMs) {
        this.tickets.delete(key);
      }
    }
  }

  private startBridgeSession(
    clientWs: SimpleWebSocketConnection,
    record: LiveTicketRecord,
    apiKey: string,
    clientIp: string
  ): void {
    const sessionId = crypto.randomBytes(6).toString('hex');
    const startedAtMs = Date.now();
    let upstreamReady = false;
    let cleanedUp = false;
    let upstreamWs: UpstreamWebSocketLike | null = null;
    let currentOutputTurnRaw = '';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = (clientCode = 1000, clientReason = 'session_closed') => {
      if (cleanedUp) return;
      cleanedUp = true;
      this.activeSessions.delete(forceClose);
      if (idleTimer) clearTimeout(idleTimer);
      if (keepaliveTimer) clearInterval(keepaliveTimer);

      try {
        if (upstreamWs && upstreamWs.readyState === WS_READY_STATE_OPEN) {
          upstreamWs.close(1000, 'client_closed');
        }
      } catch {
        // ignore upstream close error
      }
      clientWs.close(clientCode, clientReason);

      this.deps.log('INFO', 'Gemini Live voice session ended', {
        session_id: sessionId,
        model: record.model,
        voice: record.voiceName,
        masked_ip: this.deps.maskIp(clientIp),
        duration_ms: Date.now() - startedAtMs,
        active_sessions: this.activeSessions.size,
      });
    };

    const forceClose = () => cleanup(1001, 'server_shutdown');
    this.activeSessions.add(forceClose);

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        clientWs.sendText(
          JSON.stringify({
            type: 'error',
            code: 'idle_timeout',
            message: '即時語音閒置逾時，已自動結束通話。',
          })
        );
        cleanup(1000, 'idle_timeout');
      }, SESSION_IDLE_TIMEOUT_MS);
      if (typeof idleTimer.unref === 'function') {
        idleTimer.unref();
      }
    };
    resetIdleTimer();

    keepaliveTimer = setInterval(() => {
      if (clientWs.isOpen) {
        clientWs.ping();
      }
    }, CLIENT_KEEPALIVE_INTERVAL_MS);
    if (typeof keepaliveTimer.unref === 'function') {
      keepaliveTimer.unref();
    }

    const sendToUpstream = (payload: Record<string, unknown>): boolean => {
      if (!upstreamWs || upstreamWs.readyState !== WS_READY_STATE_OPEN) return false;
      try {
        upstreamWs.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    };

    clientWs.setHandlers({
      onBinary: (pcmChunk: Buffer) => {
        if (!upstreamReady || cleanedUp) return;
        if (pcmChunk.byteLength === 0 || pcmChunk.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
        resetIdleTimer();
        sendToUpstream({
          realtimeInput: {
            audio: {
              mimeType: 'audio/pcm;rate=16000',
              data: pcmChunk.toString('base64'),
            },
          },
        });
      },
      onText: (raw: string) => {
        if (cleanedUp) return;
        let msg: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object') return;
          msg = parsed as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type ?? '');
        if (type === 'ping') {
          clientWs.sendText(JSON.stringify({ type: 'pong', ts: Date.now() }));
          return;
        }
        if (!upstreamReady) return;

        if (type === 'audioStreamEnd') {
          resetIdleTimer();
          sendToUpstream({ realtimeInput: { audioStreamEnd: true } });
          return;
        }

        if (type === 'text' && typeof msg.text === 'string') {
          resetIdleTimer();
          const screened = this.deps.screenUserText(msg.text);
          if (screened.blocked) {
            clientWs.sendText(
              JSON.stringify({
                type: 'error',
                code: 'prompt_blocked',
                message: '輸入內容觸發安全防護規則，未送往模型。',
              })
            );
            return;
          }
          if (screened.sanitizedText) {
            sendToUpstream({
              realtimeInput: { text: screened.sanitizedText },
            });
          }
        }
      },
      onClose: () => cleanup(1000, 'client_disconnected'),
      onError: () => cleanup(1011, 'client_error'),
    });

    const factory = this.deps.upstreamFactory ?? createDefaultUpstreamWebSocket;
    try {
      upstreamWs = factory(GEMINI_LIVE_WS_URL, apiKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to connect to Gemini Live API.';
      this.deps.log('ERROR', 'Failed to initialize upstream Gemini Live WebSocket', {
        session_id: sessionId,
        error: message,
      });
      clientWs.sendText(
        JSON.stringify({
          type: 'error',
          code: 'upstream_init_failed',
          message: '無法初始化 Gemini Live 連線，請確認 Node 版本與網路狀態。',
        })
      );
      cleanup(1011, 'upstream_init_failed');
      return;
    }

    this.deps.log('INFO', 'Gemini Live voice session connecting', {
      session_id: sessionId,
      model: record.model,
      voice: record.voiceName,
      masked_ip: this.deps.maskIp(clientIp),
      active_sessions: this.activeSessions.size,
    });

    upstreamWs.addEventListener('open', () => {
      if (cleanedUp) return;
      const setupPayload = buildGeminiLiveSetupMessage({
        model: record.model,
        voiceName: record.voiceName,
        systemInstruction: this.deps.systemInstruction,
      });
      sendToUpstream(setupPayload);
    });

    upstreamWs.addEventListener('message', (ev) => {
      if (cleanedUp) return;
      void decodeUpstreamMessageToString(ev.data).then((rawJson) => {
        if (!rawJson || cleanedUp) return;
        const parsed = parseGeminiLiveServerPayload(rawJson);
        if (!parsed) return;
        resetIdleTimer();

        if (parsed.setupComplete && !upstreamReady) {
          upstreamReady = true;
          clientWs.sendText(
            JSON.stringify({
              type: 'ready',
              model: record.model,
              voiceName: record.voiceName,
              inputSampleRate: 16000,
              outputSampleRate: 24000,
            })
          );
        }

        if (parsed.interrupted) {
          currentOutputTurnRaw = '';
          clientWs.sendText(JSON.stringify({ type: 'interrupted' }));
        }

        if (parsed.inputTranscript) {
          clientWs.sendText(
            JSON.stringify({
              type: 'inputTranscript',
              text: parsed.inputTranscript.text,
              finished: parsed.inputTranscript.finished,
            })
          );
        }

        if (parsed.outputTranscript) {
          currentOutputTurnRaw += parsed.outputTranscript.text;
          const sanitized = this.deps.sanitizeOutput(currentOutputTurnRaw);
          clientWs.sendText(
            JSON.stringify({
              type: 'outputTranscript',
              text: sanitized,
              finished: parsed.outputTranscript.finished,
              replace: true,
            })
          );
        }

        for (const audioChunk of parsed.audioChunks) {
          // Drop stale output audio if browser socket is severely backpressured
          if (clientWs.bufferedBytes <= MAX_CLIENT_BACKPRESSURE_BYTES) {
            clientWs.sendBinary(audioChunk);
          }
        }

        if (parsed.turnComplete) {
          currentOutputTurnRaw = '';
          clientWs.sendText(JSON.stringify({ type: 'turnComplete' }));
        }

        if (parsed.goAwayTimeLeft !== undefined) {
          clientWs.sendText(
            JSON.stringify({
              type: 'goAway',
              timeLeft: parsed.goAwayTimeLeft,
            })
          );
        }
      });
    });

    upstreamWs.addEventListener('close', (ev) => {
      if (cleanedUp) return;
      const code = typeof ev.code === 'number' ? ev.code : 1000;
      const reason = typeof ev.reason === 'string' ? ev.reason : '';
      if (code !== 1000 && code !== 1001) {
        const friendly =
          code === 1008
            ? 'Gemini Live 拒絕連線或工作階段逾時（請確認 GEMINI_API_KEY 與 GEMINI_LIVE_MODEL 權限）。'
            : `Gemini Live 上游連線已關閉（code ${code}）。`;
        clientWs.sendText(
          JSON.stringify({
            type: 'error',
            code: `upstream_close_${code}`,
            message: friendly,
          })
        );
      }
      this.deps.log('INFO', 'Upstream Gemini Live WebSocket closed', {
        session_id: sessionId,
        upstream_code: code,
        upstream_reason: reason.slice(0, 120),
      });
      cleanup(1000, 'upstream_closed');
    });

    upstreamWs.addEventListener('error', () => {
      if (cleanedUp) return;
      this.deps.log('WARN', 'Upstream Gemini Live WebSocket error', {
        session_id: sessionId,
        model: record.model,
      });
      clientWs.sendText(
        JSON.stringify({
          type: 'error',
          code: 'upstream_error',
          message: '無法連線到 Gemini Live API，請檢查 API Key 或網路連線。',
        })
      );
      cleanup(1011, 'upstream_error');
    });
  }
}
