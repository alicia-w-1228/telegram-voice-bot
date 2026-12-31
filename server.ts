import { resolveClientIp } from './clientIp.js';
import { resolveChatId, resolveUserId } from './actorIdentity.js';
import 'dotenv/config';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { spawn } from 'child_process';
import crypto from 'crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  clearRecentLogs,
  estimateHistogramQuantileMs,
  formatTraceparent,
  getRecentLogs,
  getRecentSpans,
  getTraceContext,
  logJson,
  parseTraceparent,
  serverMetrics,
  withSpan,
  type LogLevel,
} from './observability.js';
import {
  MAX_TRANSCRIPT_CHARS,
  MAX_USER_MESSAGE_CHARS,
  checkRateLimit,
  detectPromptInjection,
  prepareHistoryForModel,
  sanitizeBotOutput,
  sanitizeUserInput,
  screenUserText,
  wrapUntrustedUserMessage,
} from './promptGuard.js';
import {
  checkChallengeRateLimit,
  createBotGuardMiddleware,
  evaluateWebBotRequest,
  getBotGuardStats,
  isAutomatedUserAgent,
  issueHumanChallenge,
  maskClientIp,
  verifyHumanChallenge,
} from './botGuard.js';
import {
  GeminiLiveVoiceManager,
  resolveLiveModel,
} from './server/live/geminiLiveProxy.ts';
import { evaluateSecurityGate } from './server/securityGate.ts';
import {
  isCloudHostedRuntime,
  resolveListenHost,
  shouldDisableViteHmr,
} from './server/runtimeHost.mjs';
import {
  extractStrictString,
  parseVoiceBase64Buffer,
  toStrictAudioBuffer,
} from './server/voiceInputGuard.ts';
import {
  buildInteractionInput,
  extractSourcesFromInteraction,
  type WebSearchSource,
} from './server/webSearchGrounding.ts';
import {
  TelegramBotBridge,
  isUsableTelegramToken,
} from './server/telegramBridge.ts';
import {
  buildCspHeader,
  resolveGeminiMaxOutputTokens,
  resolveGeminiSttMaxOutputTokens,
  resolveReferrerPolicy,
  shouldBypassAppCspForTrustedPreview,
  shouldSendHsts,
  shouldSendXFrameOptionsDeny,
} from './server/owaspHeaders.ts';
import {
  createAdminRateLimiter,
  isAllowlistChange,
} from './server/adminAllowlist.ts';
import { createPostDebounceMiddleware } from './server/postDebounce.ts';
import {
  BOT_SYSTEM_INSTRUCTION,
  LIVE_SYSTEM_INSTRUCTION,
  STT_SYSTEM_INSTRUCTION,
} from './server/systemInstructions.ts';
import {
  callAnthropicMessagesChat,
  callOpenAiCompatibleChat,
  inspectWebLlmConfig,
  resolveLlmTimeoutMs,
} from './server/llmProvider.ts';
import {
  probeTtsProviders,
} from './server/ttsConfigGuard.ts';
import {
  publishRuntimeConfig,
  readTelegramBotRuntimeStatus,
  validateRuntimeConfigUpdate,
} from './server/runtimeConfigStore.ts';
import {
  buildIso27036AuditSnapshot,
  generateProjectSbom,
  loadIso27036GovernanceArtifact,
  updateChecklistItem,
} from './supplyChainGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SCRIPT = path.resolve(__dirname, 'bot_bridge.py');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DIST_DIR = path.resolve(__dirname, 'dist');

function fileReadable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function resolvePythonBin(): string {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const winLocal = path.resolve(__dirname, 'telegram-voice-bot', '.venv', 'Scripts', 'python.exe');
  if (fileReadable(winLocal)) return winLocal;
  const posixLocal = path.resolve(__dirname, 'telegram-voice-bot', '.venv', 'bin', 'python');
  if (fileReadable(posixLocal)) return posixLocal;
  const winRoot = path.resolve(__dirname, '.venv', 'Scripts', 'python.exe');
  if (fileReadable(winRoot)) return winRoot;
  const posixRoot = path.resolve(__dirname, '.venv', 'bin', 'python');
  if (fileReadable(posixRoot)) return posixRoot;
  const optVenv = '/opt/bot-venv/bin/python';
  if (fileReadable(optVenv)) return optVenv;
  const tmpPosix = '/tmp/telegram-voice-bot/.venv/bin/python';
  if (fileReadable(tmpPosix)) return tmpPosix;
  return process.platform === 'win32' ? 'python' : 'python3';
}

type ApiKeyState = 'ready' | 'missing' | 'placeholder' | 'invalid_format';

const PLACEHOLDER_KEY_RE =
  /^(my_gemini_api_key|your_api_key|your_gemini_api_key|replace_me|changeme|example|test|xxx+|todo|<.*>)$/i;

function inspectGeminiKeyConfig(): { state: ApiKeyState; hint: string } {
  const raw = process.env.GEMINI_API_KEY;
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {
      state: 'missing',
      hint: '尚未設定 GEMINI_API_KEY。請至 Google AI Studio（建議，https://aistudio.google.com/apikey）或 Google Cloud Console 建立 Gemini API 的 auth key（2026 年 9 月起已拒絕 Standard key），並透過啟動腳本隱藏寫入 .env 或於雲端 Secrets 設定。',
    };
  }
  if (PLACEHOLDER_KEY_RE.test(trimmed)) {
    return {
      state: 'placeholder',
      hint: '偵測到 GEMINI_API_KEY 仍是範例佔位字（例如 MY_GEMINI_API_KEY）。請至 Google AI Studio（建議，https://aistudio.google.com/apikey）或 Google Cloud Console 建立 Gemini API 的 auth key 後更新 .env 並重啟伺服器（2026 年 9 月起已拒絕 Standard key）。',
    };
  }
  if (/\s/.test(trimmed) || trimmed.length < 20) {
    return {
      state: 'invalid_format',
      hint: 'GEMINI_API_KEY 格式異常（包含空白或長度不足 20 字元）。請重新複製完整 auth key 至 .env，避免多餘空格或換行。',
    };
  }
  return {
    state: 'ready',
    hint: '已偵測到有效格式的 GEMINI_API_KEY（僅存於伺服器環境，前端不可見）。',
  };
}

const geminiClientCache = new Map<string, { apiKey: string; client: GoogleGenAI }>();

function getGeminiClient(apiVersion?: string): GoogleGenAI {
  const check = inspectGeminiKeyConfig();
  if (check.state !== 'ready') {
    throw new Error(check.hint);
  }
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const cacheKey = apiVersion ?? 'default';
  const cached = geminiClientCache.get(cacheKey);
  if (cached && cached.apiKey === apiKey) return cached.client;

  if (geminiClientCache.size >= 8) {
    geminiClientCache.clear();
  }
  const client = new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  geminiClientCache.set(cacheKey, { apiKey, client });
  return client;
}

const MAX_FFMPEG_LOG_BYTES = 512 * 1024;

function appendBounded(current: string, chunk: Buffer, maxBytes: number): string {
  if (Buffer.byteLength(current, 'utf-8') >= maxBytes) return current;
  return current + chunk.toString('utf-8');
}

function runFfmpeg(
  args: string[],
  timeoutMs = 15000
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        if (process.platform === 'win32') {
          child.kill();
        } else {
          child.kill('SIGKILL');
        }
        reject(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => {
      stdout = appendBounded(stdout, c, MAX_FFMPEG_LOG_BYTES);
    });
    child.stderr.on('data', (c: Buffer) => {
      stderr = appendBounded(stderr, c, MAX_FFMPEG_LOG_BYTES);
    });
    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }
    });
  });
}

async function checkFfmpegAvailable(): Promise<boolean> {
  try {
    const res = await runFfmpeg(['-version'], 2500);
    return res.code === 0;
  } catch {
    return false;
  }
}

function inputFileNameFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes('webm')) return 'input.webm';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'input.m4a';
  if (m.includes('ogg') || m.includes('opus')) return 'input.ogg';
  if (m.includes('wav')) return 'input.wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'input.mp3';
  return 'input.bin';
}

interface NormalizedAudioResult {
  audioBase64: string;
  audioMimeType: 'audio/mpeg' | 'audio/wav';
  maxVolumeDb: number | null;
  meanVolumeDb: number | null;
  durationSec: number | null;
  isSilent: boolean;
}

/**
 * Single-pass transcoding of any browser audio (WebM/Opus, MP4/AAC, OGG, MP3, WAV)
 * into compact 16kHz mono 32kbps MP3 (8x smaller than PCM WAV for >1min recordings)
 * while measuring raw input peak loudness via volumedetect in the same ffmpeg pipeline.
 * Falls back to 16kHz mono WAV if libmp3lame is unavailable.
 */
async function normalizeAudioToWav(
  audioBase64: string,
  mimeType: string
): Promise<NormalizedAudioResult> {
  const rawBuf = Buffer.from(audioBase64, 'base64');
  return normalizeAudioBufferToWav(rawBuf, mimeType);
}

async function normalizeAudioBufferToWav(
  rawBuf: Buffer,
  mimeType: string
): Promise<NormalizedAudioResult> {
  serverMetrics.ffmpegQueueLength.inc();
  try {
    return await withSpan(
      'worker.ffmpeg_normalize',
      { mime_type: mimeType, input_bytes: rawBuf.byteLength },
      async () => {
        return _normalizeAudioBufferInner(rawBuf, mimeType);
      }
    );
  } finally {
    serverMetrics.ffmpegQueueLength.dec();
  }
}

async function _normalizeAudioBufferInner(
  rawBuf: Buffer,
  mimeType: string
): Promise<NormalizedAudioResult> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-voice-'));
  const safeInputName = inputFileNameFromMime(mimeType);
  const inPath = path.join(workDir, safeInputName);
  const outMp3Path = path.join(workDir, 'output.mp3');
  const outWavPath = path.join(workDir, 'output.wav');

  try {
    if (rawBuf.byteLength < 100) {
      throw new Error('錄音檔案過小（無有效音訊資料），請按住或開啟麥克風說話至少 1 秒再停止。');
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dir from mkdtemp + fixed filename from inputFileNameFromMime() whitelist
    const inFd = fs.openSync(inPath, 'wx', 0o600);
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fd opened just above on the mkdtemp-based inPath, not a filename
      fs.writeFileSync(inFd, rawBuf);
    } finally {
      fs.closeSync(inFd);
    }

    // Single-pass filtergraph: volumedetect runs FIRST on raw input, then highpass + gentle dynamic gain
    const filterChain = 'volumedetect,highpass=f=80,dynaudnorm=f=150:g=15:m=8';
    const ffmpegTimeoutMs = 45_000;

    let outPath = outMp3Path;
    let outMime: 'audio/mpeg' | 'audio/wav' = 'audio/mpeg';

    let conv = await runFfmpeg(
      [
        '-y',
        '-hide_banner',
        '-threads',
        '1',
        '-i',
        inPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-af',
        filterChain,
        '-c:a',
        'libmp3lame',
        '-b:a',
        '32k',
        outMp3Path,
      ],
      ffmpegTimeoutMs
    );

    // Graceful fallback to PCM WAV if libmp3lame is not compiled into host ffmpeg
    if (conv.code !== 0 && /unknown encoder|libmp3lame/i.test(conv.stderr)) {
      outPath = outWavPath;
      outMime = 'audio/wav';
      conv = await runFfmpeg(
        [
          '-y',
          '-hide_banner',
          '-threads',
          '1',
          '-i',
          inPath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-af',
          filterChain,
          '-c:a',
          'pcm_s16le',
          outWavPath,
        ],
        ffmpegTimeoutMs
      );
    }

    if (conv.code !== 0) {
      throw new Error(`無法解碼音訊格式（${mimeType}）：${conv.stderr.trim() || 'ffmpeg error'}`);
    }

    const maxMatch = conv.stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
    const meanMatch = conv.stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
    const durMatch = conv.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
    const timeMatch = [...conv.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/gi)].pop();

    const maxVolumeDb = maxMatch ? Number.parseFloat(maxMatch[1]) : null;
    const meanVolumeDb = meanMatch ? Number.parseFloat(meanMatch[1]) : null;

    let durationSec: number | null = null;
    const activeTime = timeMatch || durMatch;
    if (activeTime) {
      durationSec =
        Number.parseInt(activeTime[1], 10) * 3600 +
        Number.parseInt(activeTime[2], 10) * 60 +
        Number.parseFloat(activeTime[3]);
    }

    const isSilent = maxVolumeDb !== null && maxVolumeDb <= -68;

    let outBuf: Buffer;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp dir from mkdtemp + fixed output filename
      const outFd = fs.openSync(outPath, 'r');
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- fd opened just above on the mkdtemp-based outPath, not a filename
        outBuf = fs.readFileSync(outFd);
      } finally {
        fs.closeSync(outFd);
      }
    } catch {
      throw new Error(`無法解碼音訊格式（${mimeType}）：ffmpeg 未產生輸出音檔`);
    }

    return {
      audioBase64: outBuf.toString('base64'),
      audioMimeType: outMime,
      maxVolumeDb,
      meanVolumeDb,
      durationSec: durationSec !== null ? Math.round(durationSec * 10) / 10 : null,
      isSilent,
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

function runPythonBridge<T>(command: string, payload?: unknown, timeoutMs = 35_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolvePythonBin(), [BRIDGE_SCRIPT, command], {
      cwd: __dirname,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONDONTWRITEBYTECODE: '1',
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
      } catch {
        // ignore kill errors
      }
      reject(new Error(`Python bridge (${command}) timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const MAX_BRIDGE_STDERR_BYTES = 256 * 1024;
    const MAX_BRIDGE_STDOUT_BYTES = 32 * 1024 * 1024;

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk, MAX_BRIDGE_STDOUT_BYTES);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk, MAX_BRIDGE_STDERR_BYTES);
    });
    child.stdin.on('error', () => {
      // Child exited before consuming stdin (EPIPE); handled by the 'close' listener.
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed to start Python bridge: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const trimmed = stdout.trim();
      if (!trimmed) {
        reject(new Error(stderr.trim() || `Python bridge exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(trimmed) as T);
      } catch {
        const lines = trimmed.split('\n');
        const last = lines[lines.length - 1];
        try {
          resolve(JSON.parse(last) as T);
        } catch {
          reject(new Error(`Invalid JSON from bridge (code ${code}): ${trimmed.slice(0, 300)}`));
        }
      }
    });

    if (payload !== undefined) {
      child.stdin.write(JSON.stringify(payload));
    }
    child.stdin.end();
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

interface PrepareResult {
  ok: boolean;
  rejected?: boolean;
  handled?: boolean;
  quotaAllowed?: boolean;
  reason?: string;
  reply?: string;
  reqId?: string;
  history?: Array<{ role: string; content: string }>;
  preLogs?: string[];
  logs?: string[];
  elapsedMs?: number;
}

interface AccessResult {
  ok: boolean;
  rejected?: boolean;
  quotaAllowed?: boolean;
  reason?: string;
  reqId?: string;
  preLogs?: string[];
  logs?: string[];
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('timed out')
  );
}

function formatGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return 'AI 服務目前流量尖峰暫時繁忙（503），請稍候幾秒後重試。';
  }
  if (raw.includes('403') || raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('API key not valid')) {
    return 'Gemini API 金鑰無效或權限不足：本機自架請檢查 .env 內的 GEMINI_API_KEY（可執行 npm run doctor 健檢），雲端請檢查 Secrets 設定。';
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return '已達 API 速率上限（429），請稍後再試。';
  }
  return raw;
}

async function generateBotReply(
  userText: string,
  history: Array<{ role: string; content: string }>,
  options: { webSearch?: boolean } = {}
): Promise<{ reply: string; llmMs: number; modelUsed: string; webSources: WebSearchSource[] }> {
  const t0 = Date.now();
  const llm = inspectWebLlmConfig();
  const preparedHistory = prepareHistoryForModel(history);
  const wrappedUser = wrapUntrustedUserMessage(screenUserText(userText));
  const chatMaxOutputTokens = resolveGeminiMaxOutputTokens();
  const webSearch = Boolean(options.webSearch);

  if (webSearch && llm.provider !== 'gemini') {
    throw new Error(
      '「聯網搜尋」目前僅支援 Gemini 後端（Google Search Grounding）。請先關閉聯網搜尋，或改用 GEMINI_API_KEY。'
    );
  }

  if (llm.provider === 'anthropic') {
    if (llm.state !== 'ready' || !llm.apiBase || !llm.model) {
      throw new Error(llm.hint);
    }
    const apiKey = (process.env.ANTHROPIC_API_KEY ?? process.env.LLM_API_KEY ?? '').trim();
    const promptCache = ['1', 'true', 'yes'].includes(
      (process.env.ANTHROPIC_PROMPT_CACHE ?? '').trim().toLowerCase()
    );
    const { reply: rawReply, modelUsed } = await callAnthropicMessagesChat({
      apiBase: llm.apiBase,
      apiKey,
      model: llm.model,
      systemInstruction: BOT_SYSTEM_INSTRUCTION,
      history: preparedHistory,
      wrappedUserMessage: wrappedUser,
      maxOutputTokens: chatMaxOutputTokens,
      apiVersion: process.env.ANTHROPIC_API_VERSION,
      workspaceId: process.env.ANTHROPIC_WORKSPACE_ID,
      promptCache,
      timeoutMs: resolveLlmTimeoutMs(),
    });
    const reply = sanitizeBotOutput(rawReply);
    if (!reply) {
      throw new Error('Model returned an empty reply.');
    }
    return {
      reply,
      llmMs: Date.now() - t0,
      modelUsed,
      webSources: [],
    };
  }

  if (llm.provider === 'openai') {
    if (llm.state !== 'ready' || !llm.apiBase || !llm.model) {
      throw new Error(llm.hint);
    }
    const apiKey = (process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? '').trim();
    const { reply: rawReply, modelUsed } = await callOpenAiCompatibleChat({
      apiBase: llm.apiBase,
      apiKey,
      model: llm.model,
      systemInstruction: BOT_SYSTEM_INSTRUCTION,
      history: preparedHistory,
      wrappedUserMessage: wrappedUser,
      maxOutputTokens: chatMaxOutputTokens,
      timeoutMs: resolveLlmTimeoutMs(),
    });
    const reply = sanitizeBotOutput(rawReply);
    if (!reply) {
      throw new Error('Model returned an empty reply.');
    }
    return {
      reply,
      llmMs: Date.now() - t0,
      modelUsed,
      webSources: [],
    };
  }

  const ai = getGeminiClient();

  if (webSearch) {
    const searchModel = (process.env.GEMINI_SEARCH_MODEL || '').trim() || 'gemini-helium';
    const interactionInput = buildInteractionInput(preparedHistory, wrappedUser);
    const searchAttempts = [
      { model: searchModel, timeoutMs: 20_000, delayMs: 0 },
      { model: searchModel, timeoutMs: 20_000, delayMs: 300 },
    ];
    let searchErr: unknown;
    for (const attempt of searchAttempts) {
      if (attempt.delayMs > 0) {
        await new Promise((r) => setTimeout(r, attempt.delayMs));
      }
      try {
        const interaction = await withTimeout(
          ai.interactions.create({
            model: attempt.model,
            input: interactionInput,
            system_instruction: BOT_SYSTEM_INSTRUCTION,
            tools: [{ type: 'google_search' }],
            store: false,
          }),
          attempt.timeoutMs,
          attempt.model
        );
        const reply = sanitizeBotOutput(interaction.output_text ?? '');
        if (!reply) {
          throw new Error('Model returned an empty reply.');
        }
        const webSources = extractSourcesFromInteraction(interaction);
        return {
          reply,
          llmMs: Date.now() - t0,
          modelUsed: attempt.model,
          webSources,
        };
      } catch (err) {
        searchErr = err;
        if (!isTransientGeminiError(err)) {
          break;
        }
      }
    }
    throw new Error(formatGeminiError(searchErr));
  }

  const contents = [
    // Drops non-user/assistant roles and injection-screens user turns (see promptGuard.ts).
    ...preparedHistory.map((turn) => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })),
    {
      role: 'user',
      // Screened here as well (callers already block earlier) so enforcement does not depend on call order.
      parts: [{ text: wrappedUser }],
    },
  ];

  const primaryModel = (process.env.GEMINI_MODEL || '').trim() || 'gemini-3.1-flash-lite';
  const fallbackModel = (process.env.GEMINI_FALLBACK_MODEL || '').trim() || 'gemini-4-hydrogen';

  const attempts: Array<{ model: string; useLowThinking: boolean; timeoutMs: number; delayMs: number }> = [
    { model: primaryModel, useLowThinking: false, timeoutMs: 9000, delayMs: 0 },
    { model: primaryModel, useLowThinking: false, timeoutMs: 10000, delayMs: 300 },
    {
      model: fallbackModel,
      useLowThinking: fallbackModel === 'gemini-4-hydrogen',
      timeoutMs: 10000,
      delayMs: 400,
    },
  ];

  let lastErr: unknown;
  for (const attempt of attempts) {
    if (attempt.delayMs > 0) {
      await new Promise((r) => setTimeout(r, attempt.delayMs));
    }
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: attempt.model,
          contents,
          config: attempt.useLowThinking
            ? {
                systemInstruction: BOT_SYSTEM_INSTRUCTION,
                maxOutputTokens: chatMaxOutputTokens,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              }
            : {
                systemInstruction: BOT_SYSTEM_INSTRUCTION,
                maxOutputTokens: chatMaxOutputTokens,
              },
        }),
        attempt.timeoutMs,
        attempt.model
      );

      const reply = sanitizeBotOutput(response.text ?? '');
      if (!reply) {
        throw new Error('Model returned an empty reply.');
      }

      return {
        reply,
        llmMs: Date.now() - t0,
        modelUsed: attempt.model,
        webSources: [],
      };
    } catch (err) {
      lastErr = err;
      if (!isTransientGeminiError(err)) {
        break;
      }
    }
  }

  throw new Error(formatGeminiError(lastErr));
}

async function transcribeVoiceAudio(
  audioBase64: string,
  audioMimeType: 'audio/mpeg' | 'audio/wav' = 'audio/mpeg',
  durationSec: number | null = null
): Promise<{ transcript: string; sttMs: number }> {
  const geminiCheck = inspectGeminiKeyConfig();
  if (geminiCheck.state !== 'ready') {
    throw new Error(
      'Web 錄音轉文字（STT）目前使用 Gemini 音訊轉錄，需設定 GEMINI_API_KEY；若未設定 Google 金鑰，仍可使用文字對話（OpenAI 相容／地端 Ollama）＋免費 Edge-TTS 語音回覆。'
    );
  }
  const ai = getGeminiClient();
  const t0 = Date.now();

  const promptParts = [
    {
      inlineData: {
        mimeType: audioMimeType,
        data: audioBase64,
      },
    },
    {
      text: 'Transcribe the spoken words in this audio accurately in their original language (use Traditional Chinese if Mandarin Chinese). Output ONLY the transcribed speech text. If there is only silence or background noise with no speech, output an empty string.',
    },
  ];

  // Scale STT timeout dynamically for long recordings (>60s needs >9s)
  const sttTimeoutMs =
    durationSec !== null && durationSec > 45 ? 40_000 : 20_000;

  const primaryModel = (process.env.GEMINI_MODEL || '').trim() || 'gemini-3.1-flash-lite';
  const fallbackModel = (process.env.GEMINI_FALLBACK_MODEL || '').trim() || 'gemini-4-hydrogen';
  const models = [primaryModel, fallbackModel];
  const sttMaxOutputTokens = resolveGeminiSttMaxOutputTokens();
  let lastErr: unknown;

  for (let i = 0; i < models.length; i += 1) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: models[i],
          contents: { parts: promptParts },
          config: {
            systemInstruction: STT_SYSTEM_INSTRUCTION,
            maxOutputTokens: sttMaxOutputTokens,
          },
        }),
        sttTimeoutMs,
        models[i]
      );
      const raw = sanitizeUserInput(response.text ?? '', MAX_TRANSCRIPT_CHARS);
      // Filter out boilerplate silence markers if model outputs them
      const cleaned = /^(?:\[silence\]|\(silence\)|silence|無語音|沒有語音|空白)$/i.test(raw)
        ? ''
        : raw;
      return {
        transcript: cleaned,
        sttMs: Date.now() - t0,
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback = isTransientGeminiError(err) || msg.includes('404') || msg.includes('NOT_FOUND');
      if (!canFallback) {
        break;
      }
    }
  }

  throw new Error(formatGeminiError(lastErr));
}

function cleanTextForGeminiTts(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '（程式碼片段已顯示於畫面）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-•*]\s+/gm, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .trim()
    .slice(0, 900);
}

function mapVoiceNameToGemini(configuredVoice?: string): string {
  const v = (configuredVoice || '').toLowerCase();
  if (v.includes('yunjhe') || v.includes('male') || v.includes('charon')) return 'Charon';
  if (v.includes('xiaoyu') || v.includes('hsiaoyu') || v.includes('zephyr')) return 'Zephyr';
  if (v.includes('puck')) return 'Puck';
  if (v.includes('fenrir')) return 'Fenrir';
  return 'Kore';
}

let cachedPythonEdgeTts: { ok: boolean; checkedAtMs: number } | null = null;

function isPythonEdgeTtsAvailable(): Promise<boolean> {
  const now = Date.now();
  if (cachedPythonEdgeTts && now - cachedPythonEdgeTts.checkedAtMs < 60_000) {
    return Promise.resolve(cachedPythonEdgeTts.ok);
  }
  return new Promise<boolean>((resolve) => {
    const pyBin = resolvePythonBin();
    const child = spawn(pyBin, ['-c', 'import edge_tts'], {
      cwd: __dirname,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      cachedPythonEdgeTts = { ok: false, checkedAtMs: Date.now() };
      resolve(false);
    }, 2500);
    child.on('error', () => {
      clearTimeout(timer);
      cachedPythonEdgeTts = { ok: false, checkedAtMs: Date.now() };
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const ok = code === 0;
      cachedPythonEdgeTts = { ok, checkedAtMs: Date.now() };
      resolve(ok);
    });
  });
}

async function synthesizeSpeechWithGemini(
  replyText: string,
  configuredVoice?: string
): Promise<{
  audioBase64: string;
  audioMimeType: string;
  audioBytes: number;
  ttsMs: number;
  voiceUsed: string;
  modelUsed: string;
}> {
  const cleaned = cleanTextForGeminiTts(replyText);
  if (!cleaned) {
    throw new Error('No speakable text after cleaning.');
  }
  const ai = getGeminiClient('v1beta');
  const voiceName = mapVoiceNameToGemini(configuredVoice);
  const modelUsed = 'gemini-3.8-flash-lite-tts';
  const t0 = Date.now();

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: modelUsed,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleaned,
                  speechMetadata: {
                    style: 'Warm, natural, clear Taiwanese Mandarin voice assistant',
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
        15_000,
        modelUsed
      );

      const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inlineData?.data;
      if (!base64Audio) {
        throw new Error('Gemini TTS returned no audio data.');
      }
      const audioBytes = Buffer.byteLength(base64Audio, 'base64');
      return {
        audioBase64: base64Audio,
        audioMimeType: inlineData?.mimeType || 'audio/wav',
        audioBytes,
        ttsMs: Math.round((Date.now() - t0) * 10) / 10,
        voiceUsed: voiceName,
        modelUsed,
      };
    } catch (err) {
      lastErr = err;
      if (!isTransientGeminiError(err)) {
        break;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function countRedisFailOpenLogs(logs: unknown): void {
  if (!Array.isArray(logs)) return;
  for (const line of logs) {
    if (typeof line === 'string' && /Redis quota check failed|fail-open/i.test(line)) {
      serverMetrics.redisFailuresTotal.inc();
    }
  }
}

const CONSTRAINED_RAM_THRESHOLD_MB = 1024;
/** Default LLM output cap shown in the admin diagnostics view (mirrors compat.py / config.py). */
const DEFAULT_LLM_OUTPUT_LIMIT = 1024;
/** Config key of that cap (same name as the Python env var). Kept as a value so the response literal below is not mistaken for a credential by secret scanners. */
const LLM_OUTPUT_LIMIT_KEY = 'ZEN_MAX_TOKENS';

interface ServerDeploymentProfile {
  mode: 'constrained_1c1g' | 'high_concurrency';
  tier: string;
  reason: string;
  resources: {
    host_total_ram_mb: number;
    host_available_ram_mb: number;
    cgroup_limit_ram_mb: number | null;
    cgroup_available_ram_mb: number | null;
    effective_available_ram_mb: number;
    host_cpu_cores: number;
    effective_cpu_cores: number;
    platform: 'linux' | 'windows';
  };
  cpu_limit: number;
  ram_limit_mb: number;
  max_bots: number;
  bot_workers: number;
  concurrent_updates: number;
  bot_queue_maxsize: number;
  ffmpeg_concurrency: number;
  tts_concurrency: number;
  redis_semaphore_enabled: boolean;
}

function readFirstIntFile(filePath: string): number | null {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- callers pass only fixed /sys/fs/cgroup paths
    const raw = fs.readFileSync(filePath, 'utf-8').trim();
    if (!raw || raw.toLowerCase() === 'max') return null;
    const val = Number.parseInt(raw, 10);
    return Number.isFinite(val) && val >= 0 ? val : null;
  } catch {
    return null;
  }
}

function detectServerDeploymentProfile(): ServerDeploymentProfile {
  const hostCpuCores = Math.max(1, os.cpus().length || 1);
  let cgroupCpuCores: number | null = null;
  try {
    const v2Cpu = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf-8').trim().split(/\s+/);
    if (v2Cpu.length >= 2 && v2Cpu[0] !== 'max') {
      const q = Number.parseInt(v2Cpu[0], 10);
      const p = Number.parseInt(v2Cpu[1], 10);
      if (q > 0 && p > 0) cgroupCpuCores = Math.max(1, Math.ceil(q / p));
    }
  } catch {
    const q1 = readFirstIntFile('/sys/fs/cgroup/cpu/cpu.cfs_quota_us');
    const p1 = readFirstIntFile('/sys/fs/cgroup/cpu/cpu.cfs_period_us');
    if (q1 && p1 && q1 > 0 && p1 > 0) {
      cgroupCpuCores = Math.max(1, Math.ceil(q1 / p1));
    }
  }
  const effectiveCpuCores = cgroupCpuCores ? Math.max(1, Math.min(hostCpuCores, cgroupCpuCores)) : hostCpuCores;

  let hostTotalMb = Math.max(1, Math.floor(os.totalmem() / (1024 * 1024)));
  let hostAvailMb = Math.max(1, Math.floor(os.freemem() / (1024 * 1024)));
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf-8');
    const vals: Record<string, number> = {};
    for (const line of meminfo.split('\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const k = line.slice(0, idx).trim();
      const first = line.slice(idx + 1).trim().split(/\s+/)[0];
      const num = Number.parseInt(first, 10);
      if (Number.isFinite(num)) vals[k] = num;
    }
    if (vals.MemTotal) hostTotalMb = Math.max(1, Math.floor(vals.MemTotal / 1024));
    if (vals.MemAvailable !== undefined) {
      hostAvailMb = Math.max(1, Math.floor(vals.MemAvailable / 1024));
    }
  } catch {
    // Non-Linux or /proc unavailable; os.totalmem()/os.freemem() already set
  }

  let cgLimitMb: number | null = null;
  let cgAvailMb: number | null = null;
  const saneCapBytes = Math.max(hostTotalMb * 2, 1024 * 1024) * 1024 * 1024;
  const v2Max = readFirstIntFile('/sys/fs/cgroup/memory.max');
  if (v2Max !== null && v2Max > 0 && v2Max < saneCapBytes) {
    const v2Cur = readFirstIntFile('/sys/fs/cgroup/memory.current') ?? 0;
    cgLimitMb = Math.max(1, Math.floor(v2Max / (1024 * 1024)));
    cgAvailMb = Math.max(1, Math.floor(Math.max(0, v2Max - v2Cur) / (1024 * 1024)));
  } else {
    const v1Max = readFirstIntFile('/sys/fs/cgroup/memory/memory.limit_in_bytes');
    if (v1Max !== null && v1Max > 0 && v1Max < saneCapBytes) {
      const v1Cur = readFirstIntFile('/sys/fs/cgroup/memory/memory.usage_in_bytes') ?? 0;
      cgLimitMb = Math.max(1, Math.floor(v1Max / (1024 * 1024)));
      cgAvailMb = Math.max(1, Math.floor(Math.max(0, v1Max - v1Cur) / (1024 * 1024)));
    }
  }

  const candidates = [hostAvailMb];
  if (cgAvailMb !== null) candidates.push(cgAvailMb);
  if (cgLimitMb !== null) candidates.push(cgLimitMb);
  const effRam = Math.max(1, Math.min(...candidates));

  const resources = {
    host_total_ram_mb: hostTotalMb,
    host_available_ram_mb: hostAvailMb,
    cgroup_limit_ram_mb: cgLimitMb,
    cgroup_available_ram_mb: cgAvailMb,
    effective_available_ram_mb: effRam,
    host_cpu_cores: hostCpuCores,
    effective_cpu_cores: effectiveCpuCores,
    platform: (process.platform === 'win32' ? 'windows' : 'linux') as 'linux' | 'windows',
  };

  const override = (process.env.DEPLOYMENT_PROFILE || 'auto').trim().toLowerCase();
  const forceConstrained = ['constrained', 'constrained_1c1g', '1c1g', 'low'].includes(override);
  const forceHigh = ['high', 'high_concurrency', 'multibot'].includes(override);

  if (forceConstrained || (!forceHigh && effRam <= CONSTRAINED_RAM_THRESHOLD_MB)) {
    return {
      mode: 'constrained_1c1g',
      tier: 'Tier-1 (1C/1G Single-Bot)',
      reason: forceConstrained
        ? 'Forced via DEPLOYMENT_PROFILE=constrained'
        : `Effective available RAM (${effRam} MB) <= ${CONSTRAINED_RAM_THRESHOLD_MB} MB`,
      resources,
      cpu_limit: 1,
      ram_limit_mb: CONSTRAINED_RAM_THRESHOLD_MB,
      max_bots: 1,
      bot_workers: 1,
      concurrent_updates: 1,
      bot_queue_maxsize: 10,
      ffmpeg_concurrency: 1,
      tts_concurrency: 2,
      redis_semaphore_enabled: false,
    };
  }

  let tier = 'Tier-2L (>4 GB High-Concurrency)';
  let maxBots = 16;
  let botWorkers = Math.min(16, Math.max(8, effectiveCpuCores * 2));
  let concurrentUpdates = botWorkers;
  let queueMaxsize = 128;
  let ffmpegConcurrency = Math.max(1, Math.min(effectiveCpuCores, 4));
  let ttsConcurrency = 16;

  if (effRam <= 2048) {
    tier = 'Tier-2S (>1-2 GB High-Concurrency)';
    maxBots = 3;
    botWorkers = 4;
    concurrentUpdates = 4;
    queueMaxsize = 32;
    ffmpegConcurrency = Math.max(1, Math.min(effectiveCpuCores, 2));
    ttsConcurrency = 6;
  } else if (effRam <= 4096) {
    tier = 'Tier-2M (>2-4 GB High-Concurrency)';
    maxBots = 8;
    botWorkers = 6;
    concurrentUpdates = 6;
    queueMaxsize = 64;
    ffmpegConcurrency = Math.max(1, Math.min(effectiveCpuCores, 3));
    ttsConcurrency = 10;
  }

  return {
    mode: 'high_concurrency',
    tier,
    reason: forceHigh
      ? 'Forced via DEPLOYMENT_PROFILE=high_concurrency'
      : `Effective available RAM (${effRam} MB) > ${CONSTRAINED_RAM_THRESHOLD_MB} MB`,
    resources,
    cpu_limit: effectiveCpuCores,
    ram_limit_mb: effRam,
    max_bots: maxBots,
    bot_workers: botWorkers,
    concurrent_updates: concurrentUpdates,
    bot_queue_maxsize: queueMaxsize,
    ffmpeg_concurrency: ffmpegConcurrency,
    tts_concurrency: ttsConcurrency,
    redis_semaphore_enabled: true,
  };
}

function createAsyncSemaphore(maxPermits: number) {
  const limit = Math.max(1, Math.floor(maxPermits));
  let active = 0;
  const waiters: Array<() => void> = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= limit) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      active += 1;
      try {
        return await fn();
      } finally {
        active -= 1;
        const next = waiters.shift();
        if (next) next();
      }
    },
  };
}

function trimTrailingSlashes(raw: string): string {
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 47 /* '/' */) {
    end -= 1;
  }
  return end === raw.length ? raw : raw.slice(0, end);
}

function sanitizeBotId(raw: unknown): string {
  const input = String(raw ?? '').trim().slice(0, 128).toLowerCase();
  let buf = '';
  let inDisallowedRun = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const isAllowed =
      (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '-';
    if (isAllowed) {
      buf += ch;
      inDisallowedRun = false;
    } else if (!inDisallowedRun) {
      buf += '-';
      inDisallowedRun = true;
    }
  }
  let start = 0;
  let end = buf.length;
  while (start < end && buf[start] === '-') start += 1;
  while (end > start && buf[end - 1] === '-') end -= 1;
  const cleaned = buf.slice(start, end).slice(0, 32);
  return cleaned || 'default';
}

function extractBotId(req: express.Request, bodyFallback?: unknown): string {
  const headerVal = req.headers['x-bot-id'];
  const raw =
    (typeof headerVal === 'string' && headerVal.trim()) ||
    (typeof req.query.botId === 'string' && req.query.botId.trim()) ||
    bodyFallback ||
    'default';
  return sanitizeBotId(raw);
}

const SERVER_DEPLOYMENT_PROFILE = detectServerDeploymentProfile();
const nodeFfmpegSemaphore = createAsyncSemaphore(SERVER_DEPLOYMENT_PROFILE.ffmpeg_concurrency);

async function executeConversationPipeline(params: {
  botId?: string;
  userId: number;
  chatId: number | string;
  text: string;
  isVoice: boolean;
  webSearch?: boolean;
  reqId?: string;
  preLogs?: string[];
  sttMs?: number;
}) {
  const botId = sanitizeBotId(params.botId ?? 'default');
  const reqStartedMs = Date.now();
  const sanitizedText = sanitizeUserInput(params.text, MAX_USER_MESSAGE_CHARS);

  try {
    return await withSpan(
      'worker.process',
      { bot_id: botId, chat_id: String(params.chatId), is_voice: params.isVoice },
      async () => {
        const prep = await withSpan('queue.prepare', { bot_id: botId, is_voice: params.isVoice }, () =>
          runPythonBridge<PrepareResult>('prepare', {
            botId,
            userId: params.userId,
            chatId: params.chatId,
            text: sanitizedText,
            isVoice: params.isVoice,
            reqId: params.reqId,
            preLogs: params.preLogs,
          })
        );

        countRedisFailOpenLogs(prep.preLogs);
        countRedisFailOpenLogs(prep.logs);

        if (prep.rejected || prep.handled) {
          return prep;
        }

        if (prep.quotaAllowed === false) {
          return {
            ...prep,
            ok: false,
            rejected: true,
            reason: prep.reason || '今日額度已用完，請明天再試。',
          };
        }

        // Layer 1 Prompt Injection Guard: intercept before calling Gemini or mutating ConversationStore
        const injectionCheck = detectPromptInjection(sanitizedText);
        if (injectionCheck.blocked) {
          const reqId = prep.reqId ?? params.reqId ?? '-';
          const guardLog = `[WARN] [req=${reqId}] PromptGuard blocked message (category=${injectionCheck.category}): ${injectionCheck.reason}`;
          logJson('WARN', 'PromptGuard blocked request', {
            req_id: reqId,
            category: injectionCheck.category,
          });
          return {
            ok: true,
            blocked: true,
            blockCategory: injectionCheck.category,
            reply: `已攔截疑似 Prompt Injection 攻擊（${injectionCheck.reason}）。此訊息未送交 AI 模型、亦未寫入對話記憶，以確保系統安全。若為一般技術提問，請換個方式描述。`,
            reqId,
            sentences: [],
            audioBase64: null,
            audioMimeType: null,
            audioBytes: 0,
            sttMs: params.sttMs ?? 0,
            llmMs: 0,
            ttsMs: 0,
            ffmpegMs: 0,
            logs: [...(prep.preLogs ?? []), guardLog],
            elapsedMs: 1,
          };
        }

        const [{ reply, llmMs, webSources }, edgeTtsReady] = await Promise.all([
          withSpan('worker.llm', { is_voice: params.isVoice, web_search: Boolean(params.webSearch) }, () =>
            generateBotReply(sanitizedText, prep.history ?? [], {
              webSearch: Boolean(params.webSearch),
            })
          ),
          params.isVoice ? isPythonEdgeTtsAvailable() : Promise.resolve(false),
        ]);

        let finalized: Record<string, unknown>;
        if (params.isVoice && !edgeTtsReady) {
          // Run Python state persistence and native Gemini 3.8 Flash Lite TTS concurrently for lowest latency
          const [finRes, geminiTtsRes] = await withSpan(
            'worker.tts_and_finalize',
            { is_voice: true, tts_engine: 'gemini-3.8-flash-lite-tts' },
            async () => {
              const finPromise = runPythonBridge<Record<string, unknown>>('finalize', {
                botId,
                userId: params.userId,
                chatId: params.chatId,
                text: sanitizedText,
                reply,
                reqId: prep.reqId,
                isVoice: params.isVoice,
                skipTts: true,
                preLogs: prep.preLogs ?? [],
                sttMs: params.sttMs ?? 0,
                llmMs,
              });
              const ttsPromise = withSpan(
                'worker.gemini_tts',
                { model: 'gemini-3.8-flash-lite-tts' },
                () =>
                  synthesizeSpeechWithGemini(reply).then(
                    (ok) => ({ ok: true as const, data: ok }),
                    (err) => ({
                      ok: false as const,
                      error: err instanceof Error ? err.message : String(err),
                    })
                  )
              );
              return Promise.all([finPromise, ttsPromise]);
            }
          );

          finalized = { ...finRes };
          const existingLogs = Array.isArray(finalized.logs) ? (finalized.logs as string[]) : [];
          const reqTag = String(prep.reqId ?? params.reqId ?? '-');
          if (geminiTtsRes.ok) {
            finalized.audioBase64 = geminiTtsRes.data.audioBase64;
            finalized.audioMimeType = geminiTtsRes.data.audioMimeType;
            finalized.audioBytes = geminiTtsRes.data.audioBytes;
            finalized.ttsMs = geminiTtsRes.data.ttsMs;
            finalized.ttsNote = null;
            finalized.elapsedMs = Math.round(
              (params.sttMs ?? 0) + llmMs + geminiTtsRes.data.ttsMs
            );
            finalized.logs = [
              ...existingLogs,
              `[INFO] [req=${reqTag}] Gemini TTS (${geminiTtsRes.data.modelUsed}, voice=${geminiTtsRes.data.voiceUsed}) synthesized ${geminiTtsRes.data.audioBytes} bytes WAV in ${geminiTtsRes.data.ttsMs}ms (parallel with state save)`,
            ];
          } else {
            finalized.ttsNote = `TTS 降級為純文字回覆（Gemini TTS 失敗：${geminiTtsRes.error}）`;
            finalized.logs = [
              ...existingLogs,
              `[WARN] [req=${reqTag}] Gemini TTS failed, graceful degradation to text: ${geminiTtsRes.error}`,
            ];
          }
        } else {
          finalized = await withSpan(
            'worker.tts_and_finalize',
            { is_voice: params.isVoice, tts_engine: 'python-edge-tts' },
            async () => {
              if (params.isVoice) {
                serverMetrics.ffmpegQueueLength.inc();
              }
              try {
                return await runPythonBridge<Record<string, unknown>>('finalize', {
                  botId,
                  userId: params.userId,
                  chatId: params.chatId,
                  text: sanitizedText,
                  reply,
                  reqId: prep.reqId,
                  isVoice: params.isVoice,
                  preLogs: prep.preLogs ?? [],
                  sttMs: params.sttMs ?? 0,
                  llmMs,
                });
              } finally {
                if (params.isVoice) {
                  serverMetrics.ffmpegQueueLength.dec();
                }
              }
            }
          );

          // Automatic Gemini TTS fallback if Python edge-tts failed or returned no audio
          if (params.isVoice && !finalized.audioBase64 && reply) {
            const reqTag = String(prep.reqId ?? params.reqId ?? '-');
            const existingLogs = Array.isArray(finalized.logs) ? (finalized.logs as string[]) : [];
            try {
              const configuredVoice =
                typeof finalized.ttsVoice === 'string' ? finalized.ttsVoice : undefined;
              const fallbackTts = await withSpan(
                'worker.gemini_tts_fallback',
                { model: 'gemini-3.8-flash-lite-tts' },
                () => synthesizeSpeechWithGemini(reply, configuredVoice)
              );
              finalized.audioBase64 = fallbackTts.audioBase64;
              finalized.audioMimeType = fallbackTts.audioMimeType;
              finalized.audioBytes = fallbackTts.audioBytes;
              finalized.ttsMs = fallbackTts.ttsMs;
              finalized.ttsNote = null;
              finalized.logs = [
                ...existingLogs,
                `[INFO] [req=${reqTag}] Fallback Gemini TTS (${fallbackTts.modelUsed}, voice=${fallbackTts.voiceUsed}) synthesized ${fallbackTts.audioBytes} bytes WAV in ${fallbackTts.ttsMs}ms`,
              ];
            } catch (fallbackErr) {
              const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
              finalized.logs = [
                ...existingLogs,
                `[WARN] [req=${reqTag}] Gemini TTS fallback also failed: ${fbMsg}`,
              ];
            }
          }
        }

        const ttsMs = Number(finalized.ttsMs ?? 0);
        if (ttsMs > 0) {
          serverMetrics.ttsWaitSeconds.observe(ttsMs / 1000);
        }
        const ttsNote = typeof finalized.ttsNote === 'string' ? finalized.ttsNote.trim() : '';
        if (ttsNote) {
          serverMetrics.ttsDegradedTotal.inc();
          serverMetrics.setLastTtsNote(ttsNote);
        } else if (ttsMs > 0) {
          serverMetrics.setLastTtsNote(null);
        }

        const ctx = getTraceContext();
        logJson('INFO', 'Conversation pipeline completed', {
          req_id: String(prep.reqId ?? params.reqId ?? '-'),
          is_voice: params.isVoice,
          llm_ms: llmMs,
          tts_ms: ttsMs,
          audio_bytes: Number(finalized.audioBytes ?? 0),
          duration_ms: Date.now() - reqStartedMs,
        });

        const finalLogs = Array.isArray(finalized.logs) ? (finalized.logs as string[]) : [];
        if (params.webSearch) {
          finalLogs.push(
            `[INFO] [req=${String(prep.reqId ?? params.reqId ?? '-')}] Google Search Grounding returned ${webSources.length} source(s)`
          );
        }

        return {
          ...finalized,
          logs: finalLogs,
          webSources,
          traceId: ctx.traceId,
          spanId: ctx.spanId,
        };
      }
    );
  } finally {
    // Queue depth and end-to-end request duration are recorded by the /api/bot HTTP middleware
  }
}

function getClientIp(req: express.Request): string {
  return resolveClientIp(req);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  const len = Math.max(bufA.length, bufB.length, 1);
  const paddedA = Buffer.alloc(len);
  const paddedB = Buffer.alloc(len);
  bufA.copy(paddedA);
  bufB.copy(paddedB);
  const bytesEqual = crypto.timingSafeEqual(paddedA, paddedB);
  return bytesEqual && bufA.length === bufB.length;
}

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

// A reverse proxy (nginx, Caddy, a cloud load balancer sidecar...) on the same host also
// connects from 127.0.0.1, which would make every remote visitor look "local". Requests that
// carry forwarding headers were relayed by a proxy, so they are never treated as direct-local.
const FORWARDING_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
] as const;

function isDirectLoopbackRequest(req: express.Request): boolean {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
  return !FORWARDING_HEADERS.some((h) => req.headers[h] !== undefined);
}

/**
 * Network-level access control shared by every non-public route:
 *  - WEB_API_TOKEN configured -> a matching `Authorization: Bearer` token is required, always.
 *  - not configured          -> only a direct (non-proxied) loopback connection is allowed.
 * There is deliberately no "cloud-hosted" exemption: a public URL needs the token too.
 */
function enforceNetworkAuth(req: express.Request, res: express.Response): boolean {
  const configuredToken = (process.env.WEB_API_TOKEN || '').trim();

  if (configuredToken) {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!bearer || !timingSafeEqualStr(bearer, configuredToken)) {
      res.status(401).json({ error: 'Unauthorized: invalid or missing API token.' });
      return false;
    }
    return true;
  }

  if (!isDirectLoopbackRequest(req)) {
    res.status(403).json({
      code: 'server_missing_web_api_token',
      error: 'Forbidden: non-loopback access requires WEB_API_TOKEN to be configured.',
    });
    return false;
  }
  return true;
}

/** Guard for protected routes (API, metrics, observability, compliance, downloads). */
function requireNetworkAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (enforceNetworkAuth(req, res)) next();
}

function verifyOptionalAdminToken(req: express.Request, res: express.Response): boolean {
  const configuredToken = (process.env.ADMIN_API_TOKEN || '').trim();
  if (!configuredToken) return true;
  const headerToken =
    String(req.headers['x-admin-token'] || '').trim() ||
    String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!headerToken || !timingSafeEqualStr(headerToken, configuredToken)) {
    res.status(403).json({
      error: '管理端點已啟用 ADMIN_API_TOKEN 保護，請提供正確的 X-Admin-Token 標頭。',
    });
    return false;
  }
  return true;
}

function hasValidWebApiBearerToken(req: express.Request): boolean {
  const configuredToken = (process.env.WEB_API_TOKEN || '').trim();
  if (!configuredToken) return false;
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return Boolean(bearer && timingSafeEqualStr(bearer, configuredToken));
}

function enforceBotGuard(
  req: express.Request,
  res: express.Response,
  options: { honeypotValue?: unknown; payloadFingerprint?: string } = {}
): boolean {
  const ip = getClientIp(req);
  const verdict = evaluateWebBotRequest(req, ip, {
    ...options,
    authenticatedByApiToken: hasValidWebApiBearerToken(req),
  });
  if (verdict.allowed) {
    return true;
  }

  if (verdict.action === 'block') {
    serverMetrics.botGuardBlockedTotal.inc();
    logJson('WARN', 'BotGuard blocked malicious or automated request', {
      path: req.path,
      masked_ip: maskClientIp(ip),
      risk_score: verdict.riskScore,
      reasons: verdict.reasons,
      retry_after_sec: verdict.retryAfterSec ?? 0,
    });
    res.status(403).json({
      ok: false,
      botBlocked: true,
      error: verdict.message || '偵測到惡意機器人行為，請求已被封鎖。',
      reason: verdict.message || '偵測到惡意機器人行為，請求已被封鎖。',
      reasons: verdict.reasons,
      retryAfterSec: verdict.retryAfterSec ?? 180,
    });
    return false;
  }

  serverMetrics.botGuardChallengedTotal.inc();
  logJson('INFO', 'BotGuard issued human verification challenge', {
    path: req.path,
    masked_ip: maskClientIp(ip),
    risk_score: verdict.riskScore,
    reasons: verdict.reasons,
  });
  res.status(403).json({
    ok: false,
    challengeRequired: true,
    error: verdict.message || '請先完成人機驗證以繼續操作。',
    reason: verdict.message || '請先完成人機驗證以繼續操作。',
    reasons: verdict.reasons,
    challenge: verdict.challenge,
  });
  return false;
}

async function createServer() {
  const configuredHost = resolveListenHost(process.env);
  const getSecurityGateReport = () =>
    evaluateSecurityGate({
      host: configuredHost,
      rootDir: __dirname,
    });

  // Mandatory fail-closed startup security gate: refuse to start if host/token/file-permission invariants fail
  const startupGate = getSecurityGateReport();
  if (!startupGate.startupPassed) {
    const startupViolations = startupGate.violations.filter((v) => v.phase === 'startup');
    const cloudPreviewGuidanceOnly =
      isCloudHostedRuntime() &&
      startupViolations.length > 0 &&
      startupViolations.every((v) => v.id === 'non_loopback_missing_web_token');
    if (cloudPreviewGuidanceOnly) {
      logJson(
        'WARN',
        'Cloud runtime started in locked Security Gate guidance mode (WEB_API_TOKEN not yet configured; all /api/* and /metrics remain fail-closed 403)',
        {
          host: configuredHost,
          violation_ids: startupViolations.map((v) => v.id),
        }
      );
      console.warn(
        '\n[SECURITY GATE LOCKED] 偵測到雲端環境尚未設定 WEB_API_TOKEN：已以鎖定引導模式啟動（所有 /api/* 與 /metrics 均回傳 403 拒絕存取），請於雲端 Secrets 設定 32+ 字元 WEB_API_TOKEN 與 ALLOWED_USER_IDS 後重啟。\n'
      );
    } else {
      logJson('ERROR', 'Startup security gate failed; refusing to start server', {
        host: configuredHost,
        violation_ids: startupViolations.map((v) => v.id),
      });
      console.error('\n[SECURITY GATE BLOCKED] 系統偵測到未完成的安全必要項目，已拒絕啟動：\n');
      for (const v of startupViolations) {
        console.error(`  ✗ [${v.id}] ${v.title}`);
        console.error(`    原因：${v.reason}`);
        console.error(`    修正：${v.remediation}\n`);
      }
      process.exit(1);
    }
  }

  const app = express();
  const isProdMode = process.env.NODE_ENV === 'production' && fileReadable(DIST_DIR);
  const bypassAppCsp = shouldBypassAppCspForTrustedPreview(process.env);
  const cspHeaderValue = buildCspHeader(isProdMode, process.env);
  const sendXFrameDeny = shouldSendXFrameOptionsDeny(process.env);
  const referrerPolicyValue = resolveReferrerPolicy(process.env);
  const trustProxyEnabled = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
  const adminRateLimiter = createAdminRateLimiter((req) => getClientIp(req));
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!bypassAppCsp) {
      res.setHeader('Content-Security-Policy', cspHeaderValue);
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (sendXFrameDeny) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('Referrer-Policy', referrerPolicyValue);
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
    if (shouldSendHsts(req, trustProxyEnabled)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  const startedAtMs = Date.now();

  // Observability probes & Prometheus metrics (never leak secrets or PII)
  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'web-voice-bot',
      uptime_seconds: Math.round(((Date.now() - startedAtMs) / 1000) * 1000) / 1000,
    });
  });

  // Standard Express rate limiting across all non-liveness routes (authorization, file I/O, SPA, and APIs)
  const globalRateLimiter = rateLimit({
    windowMs: 60_000,
    limit: Math.max(
      60,
      Number(process.env.GLOBAL_RATE_LIMIT_PER_MIN || (isProdMode ? 300 : 600))
    ),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    validate: false,
    message: { error: '請求過於頻繁，已觸發全域速率保護，請稍後再試。' },
  });
  const protectedApiLimiter = rateLimit({
    windowMs: 60_000,
    limit: Math.max(30, Number(process.env.PROTECTED_RATE_LIMIT_PER_MIN || 120)),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    validate: false,
    message: { error: '受保護 API 請求過於頻繁，請稍後再試。' },
  });
  app.use(globalRateLimiter);

  // Cached single-flight readiness check for Python bridge (10s positive TTL, 2s negative TTL)
  // Prevents concurrent /ready probes from spawning a storm of python3 subprocesses.
  interface BridgeReadiness {
    pythonOk: boolean;
    ffmpegOk: boolean;
    checkedAtMs: number;
  }
  let cachedBridgeReadiness: BridgeReadiness | null = null;
  let inFlightBridgeReadiness: Promise<BridgeReadiness> | null = null;

  async function getCachedBridgeReadiness(): Promise<BridgeReadiness> {
    const now = Date.now();
    if (cachedBridgeReadiness) {
      const ttl = cachedBridgeReadiness.pythonOk ? 10_000 : 2_000;
      if (now - cachedBridgeReadiness.checkedAtMs < ttl) {
        return cachedBridgeReadiness;
      }
    }
    if (!inFlightBridgeReadiness) {
      inFlightBridgeReadiness = (async () => {
        let pythonOk = false;
        let ffmpegOk = false;
        try {
          const data = await runPythonBridge<Record<string, unknown>>('status');
          pythonOk = true;
          ffmpegOk = Boolean(data.ffmpegAvailable);
        } catch {
          pythonOk = false;
        }
        const snapshot: BridgeReadiness = {
          pythonOk,
          ffmpegOk,
          checkedAtMs: Date.now(),
        };
        cachedBridgeReadiness = snapshot;
        return snapshot;
      })().finally(() => {
        inFlightBridgeReadiness = null;
      });
    }
    return inFlightBridgeReadiness;
  }

  app.get('/ready', async (_req, res) => {
    const llmCheck = inspectWebLlmConfig();
    const bridge = await getCachedBridgeReadiness();
    const ready = bridge.pythonOk && llmCheck.state === 'ready';
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      service: 'web-voice-bot',
      checks: {
        python_bridge: bridge.pythonOk,
        ffmpeg: bridge.ffmpegOk,
        llm_provider: llmCheck.provider,
        llm_state: llmCheck.state,
        live_voice_available: llmCheck.liveVoiceAvailable,
        gemini_api_key_state: llmCheck.state,
        queue_depth: serverMetrics.queueDepth.get(),
        ffmpeg_queue_length: serverMetrics.ffmpegQueueLength.get(),
        cache_age_ms: Math.max(0, Date.now() - bridge.checkedAtMs),
      },
    });
  });

  // Everything below except /health and /ready is non-public: launcher scripts, SBOM, supply-chain
  // and compliance data, diagnostics and metrics must not be readable by unauthenticated callers.
  app.use(
    [
      '/metrics',
      '/api/security',
      '/api/observability',
      '/api/compliance',
      '/api/download',
      '/api/telegram',
    ],
    protectedApiLimiter,
    requireNetworkAuth
  );

  // Backend-enforced Security Gate inspection endpoint (protected by requireNetworkAuth + rate limit)
  app.get('/api/security/gate', (req, res) => {
    const rate = checkRateLimit(getClientIp(req));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: `請求過於頻繁，請於 ${rate.retryAfterSec} 秒後再試。` });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(getSecurityGateReport());
  });

  app.get('/metrics', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(serverMetrics.renderPrometheus());
  });

  // Live Prometheus + Redis TCP health + process resource telemetry for System Resources tab
  interface RedisProbeSnapshot {
    status: 'healthy' | 'fail_open';
    target: string;
    latencyMs: number | null;
    error: string | null;
    checkedAtMs: number;
    failuresTotal: number;
  }

  interface ServerRollingSample {
    timestamp: string;
    queueDepth: number;
    queueDepthPeak: number;
    ffmpegQueueLength: number;
    ffmpegQueuePeak: number;
    reqAvgMs: number;
    reqP95Ms: number;
    ttsAvgMs: number;
    ttsP95Ms: number;
    rssMb: number;
    heapUsedMb: number;
    cpuPercent: number;
  }

  let cachedRedisProbe: RedisProbeSnapshot | null = null;
  let inFlightRedisProbe: Promise<RedisProbeSnapshot> | null = null;
  let prevCpuUsage = process.cpuUsage();
  let prevCpuTimestampMs = Date.now();
  let prevHostCpuTotals = readHostCpuTotals();
  let lastCpuPercent = 0;
  let lastWindowQueuePeak = 0;
  let lastWindowFfmpegPeak = 0;
  const MAX_HISTORY_SAMPLES = 36;
  const observabilityHistory: ServerRollingSample[] = [];

  function readHostCpuTotals(): { idle: number; total: number } {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    return { idle, total };
  }

  function parseRedisTarget(): { host: string; port: number; label: string } {
    const raw = (process.env.REDIS_URL || 'redis://127.0.0.1:6379/0').trim();
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname || '127.0.0.1';
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : 6379;
      const safePort = Number.isFinite(port) && port > 0 && port <= 65535 ? port : 6379;
      const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
      return {
        host,
        port: safePort,
        label: isLocal ? 'local-redis' : 'remote-redis (masked)',
      };
    } catch {
      return { host: '127.0.0.1', port: 6379, label: 'local-redis' };
    }
  }

  async function probeRedisHealth(force = false): Promise<RedisProbeSnapshot> {
    const now = Date.now();
    if (!force && cachedRedisProbe && now - cachedRedisProbe.checkedAtMs < 10_000) {
      return {
        ...cachedRedisProbe,
        failuresTotal: serverMetrics.redisFailuresTotal.get(),
      };
    }
    if (!inFlightRedisProbe) {
      const { host, port, label } = parseRedisTarget();
      inFlightRedisProbe = new Promise<RedisProbeSnapshot>((resolve) => {
        const started = performance.now();
        const socket = new net.Socket();
        let settled = false;

        const finish = (ok: boolean, errorMsg: string | null) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          const latencyMs = Math.round((performance.now() - started) * 10) / 10;
          if (!ok && (force || cachedRedisProbe === null || cachedRedisProbe.status === 'healthy')) {
            serverMetrics.redisFailuresTotal.inc();
          }
          const snapshot: RedisProbeSnapshot = {
            status: ok ? 'healthy' : 'fail_open',
            target: label,
            latencyMs: ok ? latencyMs : null,
            error: errorMsg,
            checkedAtMs: Date.now(),
            failuresTotal: serverMetrics.redisFailuresTotal.get(),
          };
          cachedRedisProbe = snapshot;
          resolve(snapshot);
        };

        socket.setTimeout(500);
        socket.once('connect', () => finish(true, null));
        socket.once('timeout', () => finish(false, 'Connection timed out (500ms)'));
        socket.once('error', (err: NodeJS.ErrnoException) =>
          finish(false, err.code || err.message || 'Connection refused')
        );
        socket.connect(port, host);
      }).finally(() => {
        inFlightRedisProbe = null;
      });
    }
    return inFlightRedisProbe;
  }

  function parsePrometheusText(raw: string): {
    queueDepth: number;
    ffmpegQueueLength: number;
    redisFailuresTotal: number;
    requestDuration: {
      count: number;
      sumSec: number;
      avgMs: number;
      p50Ms: number;
      p95Ms: number;
      p99Ms: number;
      buckets: Array<{ le: number; count: number }>;
    };
    ttsWait: {
      count: number;
      sumSec: number;
      avgMs: number;
      p50Ms: number;
      p95Ms: number;
      p99Ms: number;
      buckets: Array<{ le: number; count: number }>;
    };
  } {
    const gauges: Record<string, number> = {};
    const histBuckets: Record<string, Array<{ le: number; count: number }>> = {
      request_duration_seconds: [],
      tts_wait_seconds: [],
    };
    const histMeta: Record<string, { sum: number; count: number }> = {
      request_duration_seconds: { sum: 0, count: 0 },
      tts_wait_seconds: { sum: 0, count: 0 },
    };

    for (const rawLine of raw.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const bucketMatch = line.match(
        /^(request_duration_seconds|tts_wait_seconds)_bucket\{le="([^"]+)"\}\s+([0-9.eE+-]+)/
      );
      if (bucketMatch) {
        const [, name, leStr, valStr] = bucketMatch;
        if (leStr !== '+Inf') {
          histBuckets[name].push({ le: Number.parseFloat(leStr), count: Number.parseFloat(valStr) });
        }
        continue;
      }
      const metaMatch = line.match(
        /^(request_duration_seconds|tts_wait_seconds)_(sum|count)\s+([0-9.eE+-]+)/
      );
      if (metaMatch) {
        const [, name, kind, valStr] = metaMatch;
        histMeta[name][kind as 'sum' | 'count'] = Number.parseFloat(valStr);
        continue;
      }
      const simpleMatch = line.match(
        /^(queue_depth|ffmpeg_queue_length|redis_failures_total)\s+([0-9.eE+-]+)/
      );
      if (simpleMatch) {
        gauges[simpleMatch[1]] = Number.parseFloat(simpleMatch[2]);
      }
    }

    const buildHist = (name: 'request_duration_seconds' | 'tts_wait_seconds') => {
      const buckets = histBuckets[name].sort((a, b) => a.le - b.le);
      const { sum, count } = histMeta[name];
      return {
        count,
        sumSec: Math.round(sum * 1000) / 1000,
        avgMs: count > 0 ? Math.round((sum / count) * 10000) / 10 : 0,
        p50Ms: estimateHistogramQuantileMs(buckets, count, 0.5),
        p95Ms: estimateHistogramQuantileMs(buckets, count, 0.95),
        p99Ms: estimateHistogramQuantileMs(buckets, count, 0.99),
        buckets,
      };
    };

    return {
      queueDepth: gauges.queue_depth ?? 0,
      ffmpegQueueLength: gauges.ffmpeg_queue_length ?? 0,
      redisFailuresTotal: gauges.redis_failures_total ?? 0,
      requestDuration: buildHist('request_duration_seconds'),
      ttsWait: buildHist('tts_wait_seconds'),
    };
  }

  async function tryScrapePythonBotMetrics(): Promise<{ raw: string; endpoint: string } | null> {
    const port = Number.parseInt(process.env.METRICS_PORT || '9090', 10);
    if (!Number.isFinite(port) || port <= 0) return null;
    const url = `http://127.0.0.1:${port}/metrics`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 250);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) return null;
      const text = await resp.text();
      if (!text.includes('queue_depth')) return null;
      return { raw: text, endpoint: url };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function sampleProcessCpuPercent(): number {
    const now = Date.now();
    const elapsedMs = now - prevCpuTimestampMs;
    if (elapsedMs >= 400) {
      const diff = process.cpuUsage(prevCpuUsage);
      const totalCpuMs = (diff.user + diff.system) / 1000;
      const cores = Math.max(1, os.cpus().length);
      const rawProcessPct = (totalCpuMs / elapsedMs) * 100;

      const curHost = readHostCpuTotals();
      const totalDelta = curHost.total - prevHostCpuTotals.total;
      const idleDelta = curHost.idle - prevHostCpuTotals.idle;
      const rawHostPct =
        totalDelta > 0 ? Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100)) : 0;

      const combined = Math.min(100 * cores, Math.max(rawProcessPct, rawHostPct));
      lastCpuPercent =
        combined > 0 && combined < 1
          ? Math.round(combined * 100) / 100
          : Math.round(combined * 10) / 10;

      prevCpuUsage = process.cpuUsage();
      prevCpuTimestampMs = now;
      prevHostCpuTotals = curHost;
    }
    return lastCpuPercent;
  }

  function recordHistorySample(): ServerRollingSample {
    const reqSnap = serverMetrics.requestDurationSeconds.snapshot();
    const ttsSnap = serverMetrics.ttsWaitSeconds.snapshot();
    const queueDepthPeak = serverMetrics.queueDepth.consumeWindowPeak();
    const ffmpegQueuePeak = serverMetrics.ffmpegQueueLength.consumeWindowPeak();
    lastWindowQueuePeak = queueDepthPeak;
    lastWindowFfmpegPeak = ffmpegQueuePeak;

    const mem = process.memoryUsage();
    const cpuPercent = sampleProcessCpuPercent();

    const sample: ServerRollingSample = {
      timestamp: new Date().toISOString(),
      queueDepth: serverMetrics.queueDepth.get(),
      queueDepthPeak,
      ffmpegQueueLength: serverMetrics.ffmpegQueueLength.get(),
      ffmpegQueuePeak,
      reqAvgMs: reqSnap.count > 0 ? Math.round((reqSnap.sum / reqSnap.count) * 10000) / 10 : 0,
      reqP95Ms: estimateHistogramQuantileMs(reqSnap.buckets, reqSnap.count, 0.95),
      ttsAvgMs: ttsSnap.count > 0 ? Math.round((ttsSnap.sum / ttsSnap.count) * 10000) / 10 : 0,
      ttsP95Ms: estimateHistogramQuantileMs(ttsSnap.buckets, ttsSnap.count, 0.95),
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      cpuPercent,
    };

    observabilityHistory.push(sample);
    if (observabilityHistory.length > MAX_HISTORY_SAMPLES) {
      observabilityHistory.shift();
    }
    return sample;
  }

  // Continuously capture genuine 2-second telemetry snapshots (including short request peaks)
  // even while the user is chatting/recording in another tab.
  recordHistorySample();
  const historyTimer = setInterval(() => {
    recordHistorySample();
  }, 2000);
  if (typeof historyTimer.unref === 'function') {
    historyTimer.unref();
  }

  async function buildLiveObservabilitySnapshot(forceRedisProbe = false) {
    const [pythonMetrics, redisHealth, bridge] = await Promise.all([
      tryScrapePythonBotMetrics(),
      probeRedisHealth(forceRedisProbe),
      getCachedBridgeReadiness(),
    ]);

    const llmCheck = inspectWebLlmConfig();
    const prometheusRaw = pythonMetrics ? pythonMetrics.raw : serverMetrics.renderPrometheus();
    const source = pythonMetrics ? 'python-bot' : 'web-express';
    const scrapeEndpoint = pythonMetrics ? pythonMetrics.endpoint : '/metrics';

    const parsed = pythonMetrics
      ? (() => {
          const base = parsePrometheusText(prometheusRaw);
          return {
            ...base,
            queueDepthPeak: base.queueDepth,
            queueDepthAllTimePeak: base.queueDepth,
            queueTasksTotal: base.requestDuration.count,
            ffmpegQueuePeak: base.ffmpegQueueLength,
            ffmpegTasksTotal: base.ffmpegQueueLength,
            ttsDegradedTotal: 0,
            lastTtsNote: null as string | null,
          };
        })()
      : (() => {
          const reqSnap = serverMetrics.requestDurationSeconds.snapshot();
          const ttsSnap = serverMetrics.ttsWaitSeconds.snapshot();
          const currentQueue = serverMetrics.queueDepth.get();
          const currentFfmpeg = serverMetrics.ffmpegQueueLength.get();
          return {
            queueDepth: currentQueue,
            queueDepthPeak: Math.max(
              currentQueue,
              serverMetrics.queueDepth.peekWindowPeak(),
              lastWindowQueuePeak
            ),
            queueDepthAllTimePeak: serverMetrics.queueDepth.getAllTimePeak(),
            queueTasksTotal: serverMetrics.queueDepth.getTotalEntered(),
            ffmpegQueueLength: currentFfmpeg,
            ffmpegQueuePeak: Math.max(
              currentFfmpeg,
              serverMetrics.ffmpegQueueLength.peekWindowPeak(),
              lastWindowFfmpegPeak
            ),
            ffmpegTasksTotal: serverMetrics.ffmpegQueueLength.getTotalEntered(),
            redisFailuresTotal: serverMetrics.redisFailuresTotal.get(),
            ttsDegradedTotal: serverMetrics.ttsDegradedTotal.get(),
            lastTtsNote: serverMetrics.getLastTtsNote(),
            requestDuration: {
              count: reqSnap.count,
              sumSec: Math.round(reqSnap.sum * 1000) / 1000,
              avgMs: reqSnap.count > 0 ? Math.round((reqSnap.sum / reqSnap.count) * 10000) / 10 : 0,
              p50Ms: estimateHistogramQuantileMs(reqSnap.buckets, reqSnap.count, 0.5),
              p95Ms: estimateHistogramQuantileMs(reqSnap.buckets, reqSnap.count, 0.95),
              p99Ms: estimateHistogramQuantileMs(reqSnap.buckets, reqSnap.count, 0.99),
              buckets: reqSnap.buckets,
            },
            ttsWait: {
              count: ttsSnap.count,
              sumSec: Math.round(ttsSnap.sum * 1000) / 1000,
              avgMs: ttsSnap.count > 0 ? Math.round((ttsSnap.sum / ttsSnap.count) * 10000) / 10 : 0,
              p50Ms: estimateHistogramQuantileMs(ttsSnap.buckets, ttsSnap.count, 0.5),
              p95Ms: estimateHistogramQuantileMs(ttsSnap.buckets, ttsSnap.count, 0.95),
              p99Ms: estimateHistogramQuantileMs(ttsSnap.buckets, ttsSnap.count, 0.99),
              buckets: ttsSnap.buckets,
            },
          };
        })();

    const mem = process.memoryUsage();
    const cpuPercent = sampleProcessCpuPercent();
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));

    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(((Date.now() - startedAtMs) / 1000) * 10) / 10,
      source,
      scrapeEndpoint,
      metrics: parsed,
      prometheusRaw,
      history: [...observabilityHistory],
      redis: {
        ...redisHealth,
        failuresTotal: Math.max(redisHealth.failuresTotal, parsed.redisFailuresTotal),
        failOpenCooldownSec: 30,
      },
      system: {
        cpuPercent,
        cpuCores: Math.max(1, os.cpus().length),
        loadAvg1m: Math.round((os.loadavg()[0] || 0) * 100) / 100,
        rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
        totalMemMb,
        pythonBridgeReady: bridge.pythonOk,
        ffmpegAvailable: bridge.ffmpegOk,
        geminiKeyState: llmCheck.state,
        llmProvider: llmCheck.provider,
        liveVoiceAvailable: llmCheck.liveVoiceAvailable,
        readyCacheAgeMs: Math.max(0, Date.now() - bridge.checkedAtMs),
      },
      deploymentProfile: detectServerDeploymentProfile(),
      botGuard: getBotGuardStats(),
      recentSpans: getRecentSpans().slice(-12).reverse(),
    };
  }

  app.get('/api/observability/live', async (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const snapshot = await buildLiveObservabilitySnapshot(false);
      res.status(200).json(snapshot);
    } catch (err) {
      logJson('ERROR', 'Failed to build live observability snapshot', {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to collect observability snapshot.' });
      }
    }
  });

  app.get('/api/observability/logs', (req, res) => {
    const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 100;
    const rawLevel = String(req.query.level ?? 'ALL').trim().toUpperCase();
    const level: LogLevel | 'ALL' =
      rawLevel === 'INFO' || rawLevel === 'WARN' || rawLevel === 'ERROR' ? rawLevel : 'ALL';
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
    const logs = getRecentLogs({ limit, level, q });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      count: logs.length,
      logs,
    });
  });

  app.delete('/api/observability/logs', (req, res) => {
    if (!verifyOptionalAdminToken(req, res)) return;
    const rate = checkRateLimit(getClientIp(req));
    if (!rate.allowed) {
      res.status(429).json({
        error: `請求過於頻繁，請於 ${rate.retryAfterSec} 秒後再試。`,
      });
      return;
    }
    clearRecentLogs();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, count: 0 });
  });

  app.post('/api/observability/probe', async (_req, res) => {
    const started = performance.now();
    try {
      await withSpan('observability.live_probe', { trigger: 'manual_ui' }, async () => {
        serverMetrics.queueDepth.inc();
        try {
          await probeRedisHealth(true);
          await getCachedBridgeReadiness();
        } finally {
          serverMetrics.queueDepth.dec();
        }
      });
      serverMetrics.requestDurationSeconds.observe((performance.now() - started) / 1000);
      recordHistorySample();
      res.setHeader('Cache-Control', 'no-store');
      const snapshot = await buildLiveObservabilitySnapshot(false);
      res.status(200).json(snapshot);
    } catch (err) {
      logJson('ERROR', 'Observability live probe failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        res.status(500).json({ error: 'Observability probe failed.' });
      }
    }
  });

  interface HealthCheckCommand {
    label: string;
    command: string;
  }

  interface HealthCheckItem {
    id: string;
    name: string;
    category: string;
    status: 'ok' | 'warning' | 'error';
    detail: string;
    version: string | null;
    fixSummary: string;
    fixCommands: HealthCheckCommand[];
  }

  function inspectPythonEnvironment(pythonBin: string): Promise<{
    executableFound: boolean;
    pythonVersion: string | null;
    pythonExecutable: string | null;
    redisInstalled: boolean;
    redisVersion: string | null;
    redisAsyncOk: boolean;
    modules: Record<string, boolean>;
    error: string | null;
  }> {
    return new Promise((resolve) => {
      const probeScript = [
        'import importlib, importlib.util, json, sys',
        'mods = ["redis", "edge_tts", "httpx", "dotenv", "telegram", "prometheus_client"]',
        'found = {m: importlib.util.find_spec(m) is not None for m in mods}',
        'redis_ver = None',
        'redis_async = False',
        'if found["redis"]:',
        '    try:',
        '        import redis as _r',
        '        from redis.asyncio import Redis as _AR',
        '        redis_ver = getattr(_r, "__version__", "unknown")',
        '        redis_async = _AR is not None',
        '    except Exception:',
        '        redis_async = False',
        'print(json.dumps({',
        '    "version": sys.version.split()[0],',
        '    "executable": sys.executable,',
        '    "redisVersion": redis_ver,',
        '    "redisAsyncOk": redis_async,',
        '    "modules": found',
        '}))',
      ].join('\n');

      // eslint-disable-next-line security/detect-child-process -- pythonBin is resolved server-side by resolvePythonBin() (env/venv paths), argv is fixed, shell=false
      const child = spawn(pythonBin, ['-B', '-c', probeScript], {
        cwd: __dirname,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          PYTHONDONTWRITEBYTECODE: '1',
        },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (result: {
        executableFound: boolean;
        pythonVersion: string | null;
        pythonExecutable: string | null;
        redisInstalled: boolean;
        redisVersion: string | null;
        redisAsyncOk: boolean;
        modules: Record<string, boolean>;
        error: string | null;
      }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        try {
          child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
        } catch {
          // ignore
        }
        finish({
          executableFound: false,
          pythonVersion: null,
          pythonExecutable: null,
          redisInstalled: false,
          redisVersion: null,
          redisAsyncOk: false,
          modules: {},
          error: 'Python 環境檢查逾時（5 秒）',
        });
      }, 5000);

      child.stdout.on('data', (c: Buffer) => {
        stdout += c.toString('utf-8');
      });
      child.stderr.on('data', (c: Buffer) => {
        stderr += c.toString('utf-8');
      });
      child.on('error', (err) => {
        finish({
          executableFound: false,
          pythonVersion: null,
          pythonExecutable: null,
          redisInstalled: false,
          redisVersion: null,
          redisAsyncOk: false,
          modules: {},
          error: err.message,
        });
      });
      child.on('close', (code) => {
        if (code !== 0 || !stdout.trim()) {
          finish({
            executableFound: false,
            pythonVersion: null,
            pythonExecutable: null,
            redisInstalled: false,
            redisVersion: null,
            redisAsyncOk: false,
            modules: {},
            error: stderr.trim() || `Python exited with code ${code}`,
          });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as {
            version?: string;
            executable?: string;
            redisVersion?: string | null;
            redisAsyncOk?: boolean;
            modules?: Record<string, boolean>;
          };
          const modules = parsed.modules ?? {};
          finish({
            executableFound: true,
            pythonVersion: parsed.version ?? null,
            pythonExecutable: parsed.executable ?? null,
            redisInstalled: Boolean(modules.redis),
            redisVersion: parsed.redisVersion ?? null,
            redisAsyncOk: Boolean(parsed.redisAsyncOk),
            modules,
            error: null,
          });
        } catch (err) {
          finish({
            executableFound: false,
            pythonVersion: null,
            pythonExecutable: null,
            redisInstalled: false,
            redisVersion: null,
            redisAsyncOk: false,
            modules: {},
            error: err instanceof Error ? err.message : '無法解析 Python 檢查輸出',
          });
        }
      });
    });
  }

  async function inspectFfmpegVersion(): Promise<{
    installed: boolean;
    version: string | null;
    error: string | null;
  }> {
    try {
      const res = await runFfmpeg(['-version'], 3500);
      if (res.code === 0) {
        const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim() || '';
        const verMatch = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
        return {
          installed: true,
          version: verMatch ? verMatch[1] : firstLine.slice(0, 48) || 'installed',
          error: null,
        };
      }
      return {
        installed: false,
        version: null,
        error: res.stderr.trim() || `ffmpeg exited with code ${res.code}`,
      };
    } catch (err) {
      return {
        installed: false,
        version: null,
        error: err instanceof Error ? err.message : 'ffmpeg not found in PATH',
      };
    }
  }

  app.post('/api/observability/health-check', async (_req, res) => {
    const started = performance.now();
    const hostOs: 'linux' | 'windows' = process.platform === 'win32' ? 'windows' : 'linux';
    const pythonBin = resolvePythonBin();
    serverMetrics.queueDepth.inc();

    let payload;
    try {
      payload = await withSpan(
        'observability.system_health_check',
        { trigger: 'manual_ui', host_os: hostOs },
        async () => {
          const [pyEnv, ffmpegInfo, redisProbe] = await Promise.all([
            inspectPythonEnvironment(pythonBin),
            inspectFfmpegVersion(),
            probeRedisHealth(true),
          ]);

        const checks: HealthCheckItem[] = [];

        // 1. Python redis module check
        const pipBin =
          pythonBin.includes('/opt/bot-venv/')
            ? '/opt/bot-venv/bin/pip'
            : hostOs === 'windows'
              ? '.\\telegram-voice-bot\\.venv\\Scripts\\pip.exe'
              : 'python3 -m pip';

        if (!pyEnv.executableFound) {
          checks.push({
            id: 'python_redis_module',
            name: 'Python redis 模組',
            category: 'Python 相依套件',
            status: 'error',
            version: null,
            detail: `無法執行 Python 解譯器（${pythonBin}）：${pyEnv.error || '找不到執行檔'}，因此無法載入 redis.asyncio 模組。`,
            fixSummary: '請先執行一鍵啟動／修復腳本建立虛擬環境並安裝 redis 套件。',
            fixCommands:
              hostOs === 'windows'
                ? [
                    {
                      label: 'Windows 一鍵修復腳本',
                      command: 'powershell -ExecutionPolicy Bypass -File .\\start-win11.ps1',
                    },
                    {
                      label: '手動安裝 redis 套件',
                      command: 'python -m pip install -r telegram-voice-bot/requirements.txt',
                    },
                  ]
                : [
                    {
                      label: 'Linux 一鍵修復腳本',
                      command: 'chmod +x ./start-linux.sh && ./start-linux.sh',
                    },
                    {
                      label: '建立虛擬環境並安裝 redis',
                      command:
                        'python3 -m venv /opt/bot-venv && /opt/bot-venv/bin/pip install -r telegram-voice-bot/requirements.txt',
                    },
                  ],
          });
        } else if (!pyEnv.redisInstalled || !pyEnv.redisAsyncOk) {
          checks.push({
            id: 'python_redis_module',
            name: 'Python redis 模組',
            category: 'Python 相依套件',
            status: 'error',
            version: pyEnv.redisVersion,
            detail: !pyEnv.redisInstalled
              ? `目前 Python（${pyEnv.pythonVersion ?? 'unknown'}）缺少 redis 模組（ModuleNotFoundError: No module named 'redis'），每日配額與 Redis 客戶端將處於降級模式。`
              : `已偵測到 redis 套件，但無法匯入 redis.asyncio.Redis，請升級至 redis>=5。`,
            fixSummary: '請安裝或升級 redis>=5 套件，或執行完整相依套件安裝指令。',
            fixCommands: [
              {
                label: '安裝 redis 模組（>=5）',
                command: `${pipBin} install --upgrade "redis>=5"`,
              },
              {
                label: '安裝全部 Bot 相依套件',
                command: `${pipBin} install -r telegram-voice-bot/requirements.txt`,
              },
            ],
          });
        } else {
          checks.push({
            id: 'python_redis_module',
            name: 'Python redis 模組',
            category: 'Python 相依套件',
            status: 'ok',
            version: pyEnv.redisVersion ? `redis ${pyEnv.redisVersion}` : '已安裝',
            detail: `已於 ${pyEnv.pythonExecutable ?? pythonBin}（Python ${pyEnv.pythonVersion ?? ''}）成功載入 redis.asyncio.Redis 模組。`,
            fixSummary: '模組狀態正常；如需重新安裝或升級版本可使用下方指令。',
            fixCommands: [
              {
                label: '驗證／升級 redis 模組',
                command: `${pipBin} install --upgrade "redis>=5"`,
              },
            ],
          });
        }

        // 2. FFmpeg binary check
        if (!ffmpegInfo.installed) {
          checks.push({
            id: 'ffmpeg_binary',
            name: 'FFmpeg 音訊引擎',
            category: '系統工具',
            status: 'error',
            version: null,
            detail: `系統 PATH 中找不到 ffmpeg（${ffmpegInfo.error || 'command not found'}），麥克風錄音正規化與 MP3 語音拼接功能將無法運作。`,
            fixSummary:
              hostOs === 'windows'
                ? '請使用 winget 安裝 FFmpeg，安裝完成後重新開啟終端機並重啟伺服器。'
                : '請使用系統套件管理器安裝 ffmpeg，安裝完成後重新執行健康檢查。',
            fixCommands:
              hostOs === 'windows'
                ? [
                    {
                      label: 'Windows (winget) 安裝 FFmpeg',
                      command: 'winget install --id Gyan.FFmpeg -e',
                    },
                    {
                      label: '驗證 FFmpeg 安裝版本',
                      command: 'ffmpeg -version',
                    },
                  ]
                : [
                    {
                      label: 'Ubuntu / Debian 安裝 FFmpeg',
                      command: 'sudo apt update && sudo apt install -y ffmpeg',
                    },
                    {
                      label: 'macOS (Homebrew) 安裝 FFmpeg',
                      command: 'brew install ffmpeg',
                    },
                  ],
          });
        } else {
          checks.push({
            id: 'ffmpeg_binary',
            name: 'FFmpeg 音訊引擎',
            category: '系統工具',
            status: 'ok',
            version: `ffmpeg ${ffmpegInfo.version}`,
            detail: '已偵測到可用的 ffmpeg 執行檔，支援麥克風錄音轉碼正規化與多段 MP3 語音拼接。',
            fixSummary: 'FFmpeg 運作正常；可使用下方指令檢視編解碼器與版本資訊。',
            fixCommands: [
              {
                label: '檢查 FFmpeg 版本',
                command: 'ffmpeg -version',
              },
            ],
          });
        }

        // 3. Python core dependencies (edge_tts, httpx, dotenv, telegram, prometheus_client)
        const requiredModules: Array<{ mod: string; pkg: string }> = [
          { mod: 'edge_tts', pkg: 'edge-tts' },
          { mod: 'httpx', pkg: 'httpx' },
          { mod: 'dotenv', pkg: 'python-dotenv' },
          { mod: 'telegram', pkg: 'python-telegram-bot' },
          { mod: 'prometheus_client', pkg: 'prometheus-client' },
        ];
        const missingMods = requiredModules.filter((m) => !pyEnv.modules[m.mod]);
        if (!pyEnv.executableFound || missingMods.length > 0) {
          const missingNames = missingMods.map((m) => m.pkg);
          checks.push({
            id: 'python_core_packages',
            name: 'Python 核心語音與監控套件',
            category: 'Python 相依套件',
            status: missingMods.length > 0 ? 'warning' : 'error',
            version: pyEnv.pythonVersion ? `Python ${pyEnv.pythonVersion}` : null,
            detail: !pyEnv.executableFound
              ? '無法檢查 Python 核心套件，因為尚未找到可用的 Python 環境。'
              : `缺少以下套件：${missingNames.join('、')}。缺少 edge-tts 時語音回覆將降級為純文字。`,
            fixSummary: '請安裝 requirements.txt 內的所有必要套件與 prometheus-client。',
            fixCommands: [
              {
                label: '一次補齊全部缺少套件',
                command: `${pipBin} install -r telegram-voice-bot/requirements.txt prometheus-client`,
              },
              {
                label: '執行完整環境診斷 (doctor)',
                command: 'npm run doctor',
              },
            ],
          });
        } else {
          checks.push({
            id: 'python_core_packages',
            name: 'Python 核心語音與監控套件',
            category: 'Python 相依套件',
            status: 'ok',
            version: pyEnv.pythonVersion ? `Python ${pyEnv.pythonVersion}` : '已就緒',
            detail:
              'edge-tts、httpx、python-dotenv、python-telegram-bot 與 prometheus-client 皆已安裝就緒。',
            fixSummary: '全部核心相依套件皆完整無缺；可隨時執行 doctor 腳本複檢。',
            fixCommands: [
              {
                label: '執行環境診斷腳本',
                command: 'npm run doctor',
              },
            ],
          });
        }

        // 4. Redis server TCP reachability (distinct from Python redis module)
        if (redisProbe.status === 'healthy') {
          checks.push({
            id: 'redis_server_tcp',
            name: 'Redis 伺服器連線狀態',
            category: '快取與配額服務',
            status: 'ok',
            version: redisProbe.latencyMs !== null ? `${redisProbe.latencyMs} ms` : '線上',
            detail: `成功透過 TCP 連線至 Redis（${redisProbe.target}），每日請求配額將持久化保存。`,
            fixSummary: 'Redis 伺服器連線正常。',
            fixCommands: [
              {
                label: '測試 Redis PING',
                command: 'redis-cli ping',
              },
            ],
          });
        } else {
          checks.push({
            id: 'redis_server_tcp',
            name: 'Redis 伺服器連線狀態',
            category: '快取與配額服務',
            status: 'warning',
            version: redisProbe.target,
            detail: `目前無法連上 Redis 伺服器（${redisProbe.target}：${redisProbe.error || '連線被拒'}）。系統已啟用 Fail-Open 降級放行（不影響對話），若需持久化每日配額請啟動 Redis。`,
            fixSummary: '可選擇在本機啟動 redis-server 或透過 Docker 快速啟動 Redis 容器。',
            fixCommands: [
              {
                label: '使用 Docker 啟動 Redis',
                command: 'docker run -d --name voice-bot-redis -p 6379:6379 redis:7-alpine',
              },
              {
                label: 'Ubuntu / Debian 安裝並啟動 Redis',
                command: 'sudo apt install -y redis-server && sudo systemctl enable --now redis-server',
              },
            ],
          });
        }

        // 5. Web LLM credential readiness (supports OpenAI-compatible / local Ollama / Google Gemini)
        const llmCheck = inspectWebLlmConfig();
        checks.push({
          id: 'gemini_api_key',
          name: llmCheck.provider === 'openai' ? 'Web LLM 連線設定（OpenAI 相容／Ollama）' : 'Web LLM 金鑰設定（Gemini）',
          category: 'AI 服務憑證',
          status: llmCheck.state === 'ready' ? 'ok' : 'warning',
          version: llmCheck.state === 'ready' ? `${llmCheck.provider}: ready` : llmCheck.state,
          detail: llmCheck.hint,
          fixSummary:
            llmCheck.state === 'ready'
              ? `伺服器已具備有效的 ${llmCheck.provider} LLM 設定${llmCheck.liveVoiceAvailable ? '（同時支援即時通話 Live）' : '（若要啟用即時通話 Live 再另設 GEMINI_API_KEY）'}。`
              : '請在 .env 設任一 OpenAI 相容端點（含免金鑰地端 Ollama），或填入 GEMINI_API_KEY（同時支援即時通話 Live）後重啟伺服器。',
          fixCommands:
            llmCheck.state === 'ready'
              ? [
                  {
                    label: '執行健康檢查腳本',
                    command: 'npm run doctor',
                  },
                ]
              : [
                  {
                    label: '複製範例環境設定檔',
                    command: 'cp .env.example .env',
                  },
                  {
                    label: '檢查伺服器環境狀態',
                    command: 'npm run doctor',
                  },
                ],
        });

        // 6. ISO/IEC 27036 Supply Chain & CycloneDX SBOM compliance check
        const scAudit = buildIso27036AuditSnapshot();
        const scStatus: 'ok' | 'warning' =
          scAudit.summary.unpinnedSbomComponents > 0 ||
          scAudit.summary.contractClausesCompleted < scAudit.summary.contractClausesTotal
            ? 'warning'
            : 'ok';
        checks.push({
          id: 'iso27036_supply_chain_sbom',
          name: 'ISO/IEC 27036 供應鏈與 SBOM 稽核',
          category: '供應鏈資安治理',
          status: scStatus,
          version: `${scAudit.summary.totalSbomComponents} 元件 · ${scAudit.summary.totalSuppliers} 供應商`,
          detail: `已盤點 ${scAudit.summary.totalSuppliers} 項外部供應商（高風險 ${scAudit.summary.highRiskSuppliers}）與 ${scAudit.summary.totalSbomComponents} 項 npm/PyPI 元件；未鎖定版本 ${scAudit.summary.unpinnedSbomComponents} 項，合約 5 大條款完成 ${scAudit.summary.contractClausesCompleted}/${scAudit.summary.contractClausesTotal}，14 天退場檢核 ${scAudit.summary.offboardingCompleted}/${scAudit.summary.offboardingTotal}。`,
          fixSummary:
            scStatus === 'ok'
              ? '供應鏈盤點、SBOM 版本鎖定與委外條款檢核皆已就緒。'
              : '建議展開上方「供應鏈稽核 (27036)」面板完成 5 大合約條款與退場確認，並匯出 CycloneDX 1.5 SBOM 歸檔。',
          fixCommands: [
            {
              label: '下載 CycloneDX 1.5 SBOM (JSON)',
              command: 'curl -fsSL http://127.0.0.1:3000/api/observability/sbom -o sbom-cyclonedx.json',
            },
            {
              label: '檢視 ISO/IEC 27036 稽核快照',
              command: 'curl -fsSL http://127.0.0.1:3000/api/observability/supply-chain',
            },
          ],
        });

        const okCount = checks.filter((c) => c.status === 'ok').length;
        const warningCount = checks.filter((c) => c.status === 'warning').length;
        const errorCount = checks.filter((c) => c.status === 'error').length;
        const overallStatus: 'healthy' | 'warning' | 'error' =
          errorCount > 0 ? 'error' : warningCount > 0 ? 'warning' : 'healthy';

        return {
          checkedAt: new Date().toISOString(),
          elapsedMs: Math.round((performance.now() - started) * 10) / 10,
          hostOs,
          pythonBin: pyEnv.pythonExecutable ?? pythonBin,
          pythonVersion: pyEnv.pythonVersion,
          overallStatus,
          summary: {
            ok: okCount,
            warning: warningCount,
            error: errorCount,
            total: checks.length,
          },
          checks,
        };
      }
    );
    } finally {
      serverMetrics.queueDepth.dec();
      serverMetrics.requestDurationSeconds.observe((performance.now() - started) / 1000);
      recordHistorySample();
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(payload);
  });

  // ISO/IEC 27036 Supply Chain Audit, Artifact Metadata Governance, and CycloneDX 1.5 SBOM endpoints
  app.get('/api/observability/supply-chain', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(buildIso27036AuditSnapshot());
  });

  app.get('/api/compliance/iso27036', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(buildIso27036AuditSnapshot());
  });

  app.get('/api/compliance/iso27036/download', (_req, res) => {
    const artifact = loadIso27036GovernanceArtifact();
    if (!artifact.sourceAvailable || !artifact.rawMarkdown) {
      res.status(404).json({ ok: false, error: 'ISO/IEC 27036 governance artifact not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="iso27036_supply_chain_governance.md"'
    );
    res.status(200).send(artifact.rawMarkdown);
  });

  app.get('/api/observability/sbom', (_req, res) => {
    const sbom = generateProjectSbom();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/vnd.cyclonedx+json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="web-voice-bot-sbom-cyclonedx.json"');
    res.status(200).send(JSON.stringify(sbom, null, 2));
  });

  app.post(
    '/api/observability/supply-chain/checklist',
    express.json({ limit: '16kb' }),
    (req, res) => {
      if (!verifyOptionalAdminToken(req, res)) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!enforceBotGuard(req, res, { honeypotValue: body._hp ?? body.website_url })) return;
      const id = String(body.id ?? '').trim();
      const checked = Boolean(body.checked);
      const note = typeof body.note === 'string' ? body.note : undefined;
      const result = updateChecklistItem(id, checked, note);
      res.setHeader('Cache-Control', 'no-store');
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error });
        return;
      }
      res.status(200).json({
        ok: true,
        item: result.item,
        audit: buildIso27036AuditSnapshot(),
      });
    }
  );

  // Durable bounded ring buffer for client Web Audio / WebSocket / MediaRecorder stream diagnostic reports
  interface StoredVoiceDiagnosticReport {
    receivedAt: string;
    startedAt: string;
    endedAt: string | null;
    sessionId: string;
    status: string;
    verdict: string;
    verdictReason: string;
    mimeType: string;
    targetBitrateBps: number;
    userAgentShort: string;
    snapshot: Record<string, unknown>;
    over60sCheckpoints: unknown[];
    recentEvents: unknown[];
  }
  const MAX_VOICE_DIAG_REPORTS = 30;

  function resolveVoiceDiagStorePath(): string {
    const explicit = (process.env.VOICE_DIAG_FILE || '').trim();
    if (explicit) return explicit;
    const baseDir =
      process.platform === 'win32'
        ? process.env.LOCALAPPDATA || os.tmpdir()
        : process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
    const dir = path.join(baseDir, 'web-voice-bot');
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- VOICE_DIAG_STORE_PATH comes from operator env/OS state dir, never from request data
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, 'voice-diagnostics.json');
    } catch {
      return path.join(os.tmpdir(), 'web-voice-bot-voice-diagnostics.json');
    }
  }

  const VOICE_DIAG_STORE_PATH = resolveVoiceDiagStorePath();

  function loadPersistedVoiceDiagnostics(): StoredVoiceDiagnosticReport[] {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- VOICE_DIAG_STORE_PATH comes from operator env/OS state dir, never from request data
      if (!fs.existsSync(VOICE_DIAG_STORE_PATH)) return [];
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- VOICE_DIAG_STORE_PATH comes from operator env/OS state dir, never from request data
      const raw = fs.readFileSync(VOICE_DIAG_STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.slice(0, MAX_VOICE_DIAG_REPORTS) as StoredVoiceDiagnosticReport[];
    } catch {
      return [];
    }
  }

  function savePersistedVoiceDiagnostics(reports: StoredVoiceDiagnosticReport[]): void {
    try {
      const tmpPath = `${VOICE_DIAG_STORE_PATH}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- VOICE_DIAG_STORE_PATH comes from operator env/OS state dir, never from request data
      fs.writeFileSync(tmpPath, JSON.stringify(reports.slice(0, MAX_VOICE_DIAG_REPORTS), null, 2), 'utf-8');
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- VOICE_DIAG_STORE_PATH comes from operator env/OS state dir, never from request data
      fs.renameSync(tmpPath, VOICE_DIAG_STORE_PATH);
    } catch {
      // Best-effort persistence; never break request handling
    }
  }

  const recentVoiceDiagnostics: StoredVoiceDiagnosticReport[] = loadPersistedVoiceDiagnostics();

  app.post(
    '/api/observability/voice-diagnostics',
    express.json({ limit: '512kb' }),
    (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const nowIso = new Date().toISOString();
      const sessionId = String(body.sessionId ?? 'unknown').slice(0, 64);
      const startedAt =
        typeof body.startedAt === 'string' && body.startedAt.trim()
          ? body.startedAt.slice(0, 64)
          : nowIso;
      const endedAt =
        typeof body.endedAt === 'string' && body.endedAt.trim()
          ? body.endedAt.slice(0, 64)
          : null;
      const status = String(body.status ?? 'unknown').slice(0, 32);
      const verdict = String(body.verdict ?? 'HEALTHY').slice(0, 48);
      const verdictReason = String(body.verdictReason ?? '').slice(0, 360);
      const mimeType = String(body.mimeType ?? 'unknown').slice(0, 64);
      const targetBitrateBps = Number(body.targetBitrateBps ?? 0);
      const userAgentShort = String(body.userAgentShort ?? 'unknown').slice(0, 64);
      const snapshot =
        body.snapshot && typeof body.snapshot === 'object'
          ? (body.snapshot as Record<string, unknown>)
          : {};
      const wsBuffer =
        snapshot.wsBuffer && typeof snapshot.wsBuffer === 'object'
          ? (snapshot.wsBuffer as Record<string, unknown>)
          : {};
      const latency =
        snapshot.latency && typeof snapshot.latency === 'object'
          ? (snapshot.latency as Record<string, unknown>)
          : {};
      const over60sCheckpoints = Array.isArray(body.over60sCheckpoints)
        ? body.over60sCheckpoints.slice(-60)
        : [];
      const recentEvents = Array.isArray(body.recentEvents) ? body.recentEvents.slice(-120) : [];

      const report: StoredVoiceDiagnosticReport = {
        receivedAt: nowIso,
        startedAt,
        endedAt,
        sessionId,
        status,
        verdict,
        verdictReason,
        mimeType,
        targetBitrateBps: Number.isFinite(targetBitrateBps) ? targetBitrateBps : 0,
        userAgentShort,
        snapshot,
        over60sCheckpoints,
        recentEvents,
      };

      const existingIdx = recentVoiceDiagnostics.findIndex((r) => r.sessionId === sessionId);
      if (existingIdx >= 0) {
        recentVoiceDiagnostics[existingIdx] = report;
      } else {
        recentVoiceDiagnostics.unshift(report);
        if (recentVoiceDiagnostics.length > MAX_VOICE_DIAG_REPORTS) {
          recentVoiceDiagnostics.pop();
        }
      }
      savePersistedVoiceDiagnostics(recentVoiceDiagnostics);

      const logLevel: 'INFO' | 'WARN' | 'ERROR' =
        verdict === 'BUFFER_OVERFLOW' ||
        verdict === 'WEB_AUDIO_TIMEOUT' ||
        verdict === 'RECORDER_STALL_TIMEOUT' ||
        verdict === 'UPLOAD_TIMEOUT' ||
        verdict === 'API_TIMEOUT' ||
        verdict === 'UNKNOWN_TAB_TERMINATION'
          ? 'ERROR'
          : verdict === 'HEALTHY'
            ? 'INFO'
            : 'WARN';

      logJson(logLevel, 'Web Audio stream diagnostic report received', {
        session_id: sessionId,
        status,
        verdict,
        verdict_reason: verdictReason,
        mime_type: mimeType,
        elapsed_sec: snapshot.elapsedSec ?? null,
        over_60s_active: Boolean(snapshot.over60sTrackingActive),
        over_60s_checkpoints: over60sCheckpoints.length,
        buffered_bytes: snapshot.bufferedBytes ?? null,
        ws_transport_mode: wsBuffer.transportMode ?? null,
        ws_buffered_amount_bytes: wsBuffer.bufferedAmountBytes ?? null,
        buffer_utilization_pct: wsBuffer.bufferUtilizationPct ?? null,
        chunk_count: snapshot.chunkCount ?? null,
        max_chunk_gap_ms: snapshot.maxChunkGapMs ?? null,
        upload_rtt_ms: latency.uploadRttMs ?? null,
        ffmpeg_normalize_ms: latency.ffmpegNormalizeMs ?? null,
        stt_api_ms: latency.sttApiMs ?? null,
        llm_api_ms: latency.llmApiMs ?? null,
        audio_ctx_state: snapshot.audioContextState ?? null,
        audio_clock_stall_sec: snapshot.audioClockStallSec ?? null,
        js_heap_used_mb: snapshot.jsHeapUsedMb ?? null,
        js_heap_pct: snapshot.jsHeapPercent ?? null,
      });

      res.status(202).json({ ok: true, sessionId, verdict });
    }
  );

  app.get('/api/observability/voice-diagnostics', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      count: recentVoiceDiagnostics.length,
      reports: recentVoiceDiagnostics,
    });
  });

  app.delete('/api/observability/voice-diagnostics', (req, res) => {
    const rate = checkRateLimit(getClientIp(req));
    if (!rate.allowed) {
      res.status(429).json({
        error: `請求過於頻繁，請於 ${rate.retryAfterSec} 秒後再試。`,
      });
      return;
    }
    recentVoiceDiagnostics.length = 0;
    savePersistedVoiceDiagnostics(recentVoiceDiagnostics);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, count: 0 });
  });

  // W3C TraceContext + Prometheus latency/queue instrumentation + structured JSON request logging on /api/bot/*
  app.use('/api/bot', (req, res, next) => {
    const incoming = parseTraceparent(
      typeof req.headers.traceparent === 'string' ? req.headers.traceparent : undefined
    );
    const reqStarted = Date.now();
    const reqStartedPerf = performance.now();
    serverMetrics.queueDepth.inc();
    let released = false;
    const releaseQueue = () => {
      if (!released) {
        released = true;
        serverMetrics.queueDepth.dec();
      }
    };
    void withSpan(
      `http.${req.method.toLowerCase()}`,
      { path: req.path },
      async (ctx) => {
        const tp = formatTraceparent(ctx);
        if (tp) res.setHeader('traceparent', tp);
        res.setHeader('X-Trace-Id', ctx.traceId);
        res.setHeader('X-Span-Id', ctx.spanId);
        await new Promise<void>((resolve) => {
          res.on('finish', () => {
            const elapsedSec = Math.max(0, (performance.now() - reqStartedPerf) / 1000);
            releaseQueue();
            serverMetrics.requestDurationSeconds.observe(elapsedSec);
            logJson('INFO', 'HTTP API request completed', {
              method: req.method,
              path: req.originalUrl,
              status: res.statusCode,
              duration_ms: Date.now() - reqStarted,
            });
            resolve();
          });
          res.on('close', () => {
            releaseQueue();
            resolve();
          });
          next();
        });
      },
      incoming
    );
  });

  app.use('/api/bot', protectedApiLimiter, requireNetworkAuth);
  // Scope the 25 MB JSON payload cap exclusively to base64 voice uploads; keep all other JSON routes tight (256 KB).
  app.use('/api/bot/voice', express.json({ limit: '25mb' }));
  app.use(express.json({ limit: '256kb' }));
  app.use(
    (
      err: Error & { type?: string; status?: number },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && err.type === 'entity.too.large') {
        res.status(413).json({
          error: '錄音檔案體積超過伺服器上限（25 MB），請縮短錄音長度後再試。',
        });
        return;
      }
      if (err && err.status === 400) {
        res.status(400).json({ error: '請求 JSON 格式無效，請重新送出。' });
        return;
      }
      next(err);
    }
  );

  // Server-side BotGuard middleware on all /api/bot/* routes:
  // validates BOT_GUARD_SECRET tokens/challenges and returns 403 Forbidden on invalid/missing proof
  const botGuardMiddleware = createBotGuardMiddleware({
    getClientIp,
    isApiTokenAuthenticated: hasValidWebApiBearerToken,
    exemptPaths: ['/challenge', '/challenge/verify'],
    requireToken: true,
    onBlock: (req, ip, verdict) => {
      serverMetrics.botGuardBlockedTotal.inc();
      logJson('WARN', 'BotGuard middleware blocked malicious or unauthorized request', {
        path: req.originalUrl,
        masked_ip: maskClientIp(ip),
        risk_score: verdict.riskScore,
        reasons: verdict.reasons,
        retry_after_sec: verdict.retryAfterSec ?? 0,
      });
    },
    onChallenge: (req, ip, verdict) => {
      serverMetrics.botGuardChallengedTotal.inc();
      logJson('INFO', 'BotGuard middleware issued verification challenge', {
        path: req.originalUrl,
        masked_ip: maskClientIp(ip),
        challenge_mode: verdict.challengeMode ?? 'human',
        risk_score: verdict.riskScore,
        reasons: verdict.reasons,
      });
    },
  });
  const postDebounceMiddleware = createPostDebounceMiddleware(getClientIp, {
    windowMs: 800,
    exemptPaths: ['/challenge', '/challenge/verify'],
  });
  app.use('/api/bot', botGuardMiddleware, postDebounceMiddleware);

  // Runtime backend security gate: blocks AI chat, voice uploads, and Live Voice unless all mandatory invariants pass
  const requireSecurityGate: express.RequestHandler = (req, res, next) => {
    const report = getSecurityGateReport();
    if (report.passed) {
      next();
      return;
    }
    logJson('WARN', 'Backend security gate blocked protected AI/voice request', {
      path: req.originalUrl,
      violation_ids: report.violations.map((v) => v.id),
    });
    res.status(403).json({
      ok: false,
      securityGateBlocked: true,
      error: '系統安全驗證未通過，後端已禁止執行此操作。請完成必要安全設定後重試。',
      violations: report.violations,
    });
  };
  app.use(
    ['/api/bot/chat', '/api/bot/voice', '/api/bot/voice-stream', '/api/bot/live-ticket'],
    requireSecurityGate
  );

  const liveVoiceManager = new GeminiLiveVoiceManager({
    getGeminiApiKey: () => {
      const check = inspectGeminiKeyConfig();
      if (check.state !== 'ready') return null;
      return (process.env.GEMINI_API_KEY ?? '').trim() || null;
    },
    getClientIp: (req) => resolveClientIp(req),
    systemInstruction: LIVE_SYSTEM_INSTRUCTION,
    sanitizeOutput: sanitizeBotOutput,
    screenUserText: (raw: string) => {
      const sanitizedText = sanitizeUserInput(raw);
      const verdict = detectPromptInjection(sanitizedText);
      return { blocked: verdict.blocked, sanitizedText };
    },
    checkSecurityGate: () => {
      const report = getSecurityGateReport();
      return {
        passed: report.passed,
        message: report.passed
          ? undefined
          : `Security gate blocked (${report.violations.map((v) => v.id).join(', ')})`,
      };
    },
    log: logJson,
    maskIp: maskClientIp,
    maxConcurrentSessions: Math.max(
      1,
      Math.min(16, Number.parseInt(process.env.GEMINI_LIVE_MAX_SESSIONS || '4', 10) || 4)
    ),
  });

  app.get('/api/bot/live-status', (_req, res) => {
    const keyCheck = inspectGeminiKeyConfig();
    const llmCheck = inspectWebLlmConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      apiKeyReady: keyCheck.state === 'ready',
      apiKeyState: keyCheck.state,
      apiKeyHint:
        keyCheck.state === 'ready'
          ? keyCheck.hint
          : '「即時通話 Live」使用 Google Gemini Live API 雙向串流協定，需設定 GEMINI_API_KEY（可至 Google AI Studio 或 Google Cloud Console 建立 auth key）。若僅使用 Web Bot 文字／語音回覆，可直接使用原生 Claude（LLM_PROVIDER=anthropic）、任意 OpenAI 相容 API 或免金鑰地端 Ollama，不強制需要 GEMINI_API_KEY。',
      webLlmProvider: llmCheck.provider,
      webLlmReady: llmCheck.state === 'ready',
      model: resolveLiveModel(),
      activeSessions: liveVoiceManager.activeSessionCount,
    });
  });

  app.post('/api/bot/live-ticket', (req, res) => {
    const ip = getClientIp(req);
    const rate = checkRateLimit(ip);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        ok: false,
        error: `請求過於頻繁，請於 ${rate.retryAfterSec} 秒後再試。`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestedVoice = typeof body.voiceName === 'string' ? body.voiceName : undefined;
    const issued = liveVoiceManager.issueTicket(ip, requestedVoice);
    res.setHeader('Cache-Control', 'no-store');
    if (!issued.ok) {
      res.status(issued.status).json({ ok: false, error: issued.error });
      return;
    }
    res.json(issued);
  });

  app.get('/api/bot/status', async (_req, res) => {
    const keyCheck = inspectWebLlmConfig();
    const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
    const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 22;
    const hostOs = process.platform === 'win32' ? 'windows' : 'linux';
    const gitHookConfigured = fileReadable(path.resolve(__dirname, '.githooks', 'pre-commit'));
    const envGitignored = fileReadable(path.resolve(__dirname, '.gitignore'));

    try {
      const data = await runPythonBridge<Record<string, unknown>>('status');
      const ffmpegOk = Boolean(data.ffmpegAvailable);
      res.json({
        ...data,
        botGuard: getBotGuardStats(),
        preflight: {
          nodeVersion: `v${process.versions.node}`,
          nodeOk,
          pythonOk: true,
          pythonHint: `Python ${String(data.pythonVersion ?? '')} 與核心相依套件已就緒`,
          ffmpegOk,
          ffmpegHint: ffmpegOk
            ? 'ffmpeg 已安裝，支援麥克風正規化與 MP3 語音合成'
            : hostOs === 'windows'
              ? '缺少 ffmpeg：請執行 winget install Gyan.FFmpeg 並重開終端機'
              : '缺少 ffmpeg：請執行 sudo apt update && sudo apt install -y ffmpeg',
          apiKeyState: keyCheck.state,
          apiKeyHint: keyCheck.hint,
          gitGuardAvailable: gitHookConfigured && envGitignored,
          promptGuardActive: true,
          botGuardActive: true,
        },
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Python bridge unavailable';
      const ffmpegOk = await checkFfmpegAvailable();
      const fixCmd =
        hostOs === 'windows'
          ? 'powershell -ExecutionPolicy Bypass -File .\\start-win11.ps1'
          : 'chmod +x ./start-linux.sh && ./start-linux.sh';
      res.status(200).json({
        hostOs,
        pythonVersion: 'missing',
        ffmpegAvailable: ffmpegOk,
        ffprobeAvailable: ffmpegOk,
        redisFailOpenOk: false,
        redisCheckMs: 0,
        gitBranch: 'local',
        gitCommit: 'uninitialized',
        commitsAhead: [],
        config: {
          ALLOWED_USER_IDS: '',
          TTS_PROVIDER: 'edge',
          TTS_VOICE: 'zh-TW-HsiaoChenNeural',
          TTS_MODEL: 'tts-1',
          TTS_API_BASE: 'https://api.openai.com/v1',
          PIPER_MODEL_PATH: '',
          TTS_FALLBACK_PROVIDER: 'edge',
          WHISPER_MODEL: 'whisper-large-v3-turbo',
          WHISPER_LANGUAGE: 'zh',
          BOT_WORKERS: 1,
          CONCURRENT_UPDATES: 1,
          BOT_QUEUE_MAXSIZE: 10,
          CONVERSATION_MAX_TURNS: 6,
          CONVERSATION_TTL_SEC: 3600,
          DAILY_REQUEST_LIMIT: 50,
          TTS_TIMEOUT_SEC: 15,
          FFMPEG_TIMEOUT_SEC: 30,
          [LLM_OUTPUT_LIMIT_KEY]: DEFAULT_LLM_OUTPUT_LIMIT,
          CUSTOM_SYSTEM_PROMPT_APPENDIX: '',
        },
        deploymentProfile: detectServerDeploymentProfile(),
        activeBots: [
          {
            botId: 'default',
            name: '主語音助手',
            ttsVoice: 'zh-TW-HsiaoChenNeural',
            weight: 1,
            enabled: true,
          },
        ],
        memoryStats: { activeChats: 0, totalMessages: 0, maxTurns: 6 },
        botGuard: getBotGuardStats(),
        preflight: {
          nodeVersion: `v${process.versions.node}`,
          nodeOk,
          pythonOk: false,
          pythonHint: `Python 虛擬環境或套件尚未就緒（${errMsg}）。請執行 ${fixCmd} 或 npm run doctor。`,
          ffmpegOk,
          ffmpegHint: ffmpegOk
            ? 'ffmpeg 已安裝，支援麥克風正規化與 MP3 語音合成'
            : hostOs === 'windows'
              ? '請確認已安裝 ffmpeg（winget install Gyan.FFmpeg）'
              : '請確認已安裝 ffmpeg（sudo apt install -y ffmpeg）',
          apiKeyState: keyCheck.state,
          apiKeyHint: keyCheck.hint,
          gitGuardAvailable: gitHookConfigured && envGitignored,
          promptGuardActive: true,
          botGuardActive: true,
        },
      });
    }
  });

  // Dedicated per-IP rate limiter on BotGuard challenge endpoints (Issue #146)
  const challengeRateLimiter = rateLimit({
    windowMs: 60_000,
    limit: Math.max(6, Number(process.env.BOT_CHALLENGE_RATE_LIMIT_PER_MIN || 12)),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    validate: false,
    message: {
      ok: false,
      rateLimited: true,
      botGuardRejected: true,
      error: '挑戰端點請求過於頻繁，請稍後再試（429 Too Many Requests）。',
    },
  });

  app.get('/api/bot/challenge', challengeRateLimiter, (req, res) => {
    const ip = getClientIp(req);
    const hpHeader = typeof req.headers['x-honeypot'] === 'string' ? req.headers['x-honeypot'].trim() : '';
    if (hpHeader) {
      evaluateWebBotRequest(req, ip, { honeypotValue: hpHeader });
      serverMetrics.botGuardBlockedTotal.inc();
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({
        ok: false,
        botBlocked: true,
        botGuardRejected: true,
        error: '偵測到自動化惡意機器人行為（誘捕陷阱觸發），請求已被封鎖（403 Forbidden）。',
      });
      return;
    }
    const challengeRate = checkChallengeRateLimit(ip);
    if (!challengeRate.allowed) {
      const retryAfterSec = challengeRate.retryAfterSec ?? 60;
      serverMetrics.botGuardBlockedTotal.inc();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        ok: false,
        rateLimited: true,
        botGuardRejected: true,
        retryAfterSec,
        error: `驗證題目索取過於頻繁，請於 ${retryAfterSec} 秒後再試（429 Too Many Requests）。`,
      });
      return;
    }
    const challenge = issueHumanChallenge(ip);
    const automatedUa = isAutomatedUserAgent(req.headers['user-agent']);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      challenge,
      challengeMode: automatedUa ? 'human' : 'pow',
      tokenHeader: 'X-Bot-Guard-Token',
      tokenEncryption: 'aes-256-gcm',
      browserTokenTtlSec: 300,
      humanTokenTtlSec: 300,
    });
  });

  const handleBotChallengeSubmit: express.RequestHandler = (req, res) => {
    const ip = getClientIp(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const hpVal =
      (typeof body._hp === 'string' ? body._hp.trim() : '') ||
      (typeof body.website_url === 'string' ? body.website_url.trim() : '') ||
      (typeof req.headers['x-honeypot'] === 'string' ? req.headers['x-honeypot'].trim() : '');
    if (hpVal) {
      evaluateWebBotRequest(req, ip, { honeypotValue: hpVal });
      serverMetrics.botGuardBlockedTotal.inc();
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({
        ok: false,
        botBlocked: true,
        botGuardRejected: true,
        error: '偵測到自動化惡意機器人行為（誘捕陷阱觸發），來源已暫時封鎖（403 Forbidden）。',
      });
      return;
    }

    // If caller invokes POST /api/bot/challenge with no proof fields yet, issue a fresh challenge
    const hasProofFields =
      body.challengeId !== undefined ||
      body.answer !== undefined ||
      body.powSolution !== undefined ||
      body.mode !== undefined;
    if (!hasProofFields && trimTrailingSlashes(req.path) === '/api/bot/challenge') {
      const challengeRate = checkChallengeRateLimit(ip);
      if (!challengeRate.allowed) {
        const retryAfterSec = challengeRate.retryAfterSec ?? 60;
        serverMetrics.botGuardBlockedTotal.inc();
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          ok: false,
          rateLimited: true,
          botGuardRejected: true,
          retryAfterSec,
          error: `驗證題目索取過於頻繁，請於 ${retryAfterSec} 秒後再試（429 Too Many Requests）。`,
        });
        return;
      }
      const challenge = issueHumanChallenge(ip);
      const automatedUa = isAutomatedUserAgent(req.headers['user-agent']);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        step: 'challenge_issued',
        challenge,
        challengeMode: automatedUa ? 'human' : 'pow',
        tokenHeader: 'X-Bot-Guard-Token',
        tokenEncryption: 'aes-256-gcm',
      });
      return;
    }

    const result = verifyHumanChallenge(ip, body.challengeId, body.answer, {
      mode: body.mode,
      powSolution: body.powSolution,
      challengeSignature: body.challengeSignature,
      userAgent: req.headers['user-agent'],
    });
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok || !result.humanToken) {
      if (result.remainingAttempts === 0 || result.forbidden) {
        serverMetrics.botGuardBlockedTotal.inc();
      }
      if (result.rateLimited) {
        res.setHeader('Retry-After', String(result.retryAfterSec ?? 60));
      }
      res.status(result.rateLimited ? 429 : 403).json({
        ok: false,
        rateLimited: Boolean(result.rateLimited),
        retryAfterSec: result.retryAfterSec,
        botGuardRejected: true,
        error: result.error || '驗證失敗，請求已拒絕（403 Forbidden）。',
        remainingAttempts: result.remainingAttempts,
      });
      return;
    }

    res.setHeader('X-Bot-Guard-Token', result.humanToken);
    res.json({
      ok: true,
      humanToken: result.humanToken,
      tokenHeader: 'X-Bot-Guard-Token',
      encrypted: true,
      algorithm: result.algorithm ?? 'aes-256-gcm',
      scope: result.scope ?? 'browser',
      expiresAt: result.expiresAt,
      expiresInSec: result.expiresInSec,
    });
  };

  app.post('/api/bot/challenge', challengeRateLimiter, handleBotChallengeSubmit);
  app.post('/api/bot/challenge/verify', challengeRateLimiter, handleBotChallengeSubmit);

  app.get('/api/bot/bots', async (_req, res) => {
    try {
      const data = await runPythonBridge('bots', { action: 'list' });
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list bots' });
    }
  });

  app.post('/api/bot/bots', adminRateLimiter, async (req, res) => {
    if (!verifyOptionalAdminToken(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const data = await runPythonBridge<Record<string, unknown>>('bots', body);
      if (data && data.ok === false) {
        res.status(409).json(data);
        return;
      }
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bot management failed' });
    }
  });

  app.get('/api/bot/history', async (req, res) => {
    try {
      const botId = extractBotId(req);
      const chatId = String(resolveChatId(hasValidWebApiBearerToken(req), req.query.chatId, resolveUserId(false, undefined)));
      const dayKey = typeof req.query.dayKey === 'string' ? req.query.dayKey : undefined;
      const data = await runPythonBridge('history', { botId, chatId, dayKey });
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'History fetch failed' });
    }
  });

  app.post('/api/bot/history/sync', async (req, res) => {
    try {
      const body = req.body ?? {};
      const botId = extractBotId(req, body.botId);
      const chatId = String(resolveChatId(hasValidWebApiBearerToken(req), body.chatId, resolveUserId(false, undefined)));
      const dayKey = typeof body.dayKey === 'string' ? body.dayKey : undefined;
      const turns = Array.isArray(body.turns) ? body.turns.slice(-5) : [];
      const data = await runPythonBridge('sync_history', { botId, chatId, dayKey, turns });
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'History sync failed' });
    }
  });

  app.get('/api/bot/tts/probe', (req, res) => {
    if (!verifyOptionalAdminToken(req, res)) return;
    const report = probeTtsProviders(process.env);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...report });
  });

  const telegramBridge = new TelegramBotBridge({
    token: process.env.TELEGRAM_BOT_TOKEN ?? '',
    allowedUserIdsRaw: process.env.ALLOWED_USER_IDS ?? '',
    generateReply: (userText, history) => generateBotReply(userText, history),
    transcribeVoice: async (audioBuf, mimeType) => {
      const normalized = await normalizeAudioBufferToWav(audioBuf, mimeType);
      if (normalized.isSilent) {
        return { transcript: '', isSilent: true };
      }
      const { transcript } = await transcribeVoiceAudio(
        normalized.audioBase64,
        normalized.audioMimeType,
        normalized.durationSec
      );
      return { transcript, isSilent: !transcript.trim() };
    },
    synthesizeVoice: async (replyText) => {
      const tts = await synthesizeSpeechWithGemini(replyText);
      const rawBuf = Buffer.from(tts.audioBase64, 'base64');
      if (rawBuf.byteLength === 0) return null;
      const mimeLower = tts.audioMimeType.toLowerCase();
      // Convert Gemini TTS output to compact OGG/Opus for native Telegram voice bubble playback
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tts-'));
      try {
        const isRawPcm = mimeLower.includes('l16') || mimeLower.includes('pcm');
        const rateMatch = /rate=(\d{4,6})/i.exec(tts.audioMimeType);
        const inFile = isRawPcm ? 'input.pcm' : inputFileNameFromMime(tts.audioMimeType);
        const inPath = path.join(workDir, inFile);
        const outOggPath = path.join(workDir, 'reply.ogg');
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- mkdtemp dir + fixed allowlisted filename
        fs.writeFileSync(inPath, rawBuf, { mode: 0o600 });

        const ffmpegArgs = [
          '-y',
          '-hide_banner',
          '-threads',
          '1',
          ...(isRawPcm
            ? ['-f', 's16le', '-ar', rateMatch ? rateMatch[1] : '24000', '-ac', '1']
            : []),
          '-i',
          inPath,
          '-c:a',
          'libopus',
          '-b:a',
          '32k',
          '-ac',
          '1',
          outOggPath,
        ];
        const conv = await runFfmpeg(ffmpegArgs, 20_000);
        if (conv.code === 0 && fs.existsSync(outOggPath)) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed output filename inside mkdtemp dir
          const oggBuf = fs.readFileSync(outOggPath);
          if (oggBuf.byteLength > 0) {
            return {
              buffer: oggBuf,
              mimeType: 'audio/ogg',
              filename: 'reply.ogg',
              asVoice: true,
            };
          }
        }
        // Fallback to raw audio upload if OGG/Opus conversion is unavailable
        logJson('WARN', 'Telegram TTS OGG/Opus conversion failed; falling back to sendAudio', {
          ffmpeg_code: conv.code ?? -1,
          error: (conv.stderr || '').trim().slice(-200) || 'non-zero exit',
        });
        return {
          buffer: rawBuf,
          mimeType: isRawPcm ? 'audio/wav' : tts.audioMimeType,
          filename: mimeLower.includes('mpeg') || mimeLower.includes('mp3') ? 'reply.mp3' : 'reply.wav',
          asVoice: false,
        };
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
    sanitizeInput: sanitizeUserInput,
    screenText: screenUserText,
    detectInjection: detectPromptInjection,
    sanitizeOutput: sanitizeBotOutput,
    log: (level, message, fields) => logJson(level, message, fields),
  });

  app.get('/api/telegram/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, ...telegramBridge.getStatus() });
  });

  app.get('/api/bot/runtime-status', async (req, res) => {
    if (!verifyOptionalAdminToken(req, res)) return;
    try {
      const status = await readTelegramBotRuntimeStatus(process.env);
      const bridgeStatus = telegramBridge.getStatus();
      res.setHeader('Cache-Control', 'no-store');
      if (!status.telegramBotConnected && bridgeStatus.enabled) {
        res.json({
          ok: true,
          ...status,
          telegramBotConnected: bridgeStatus.connected,
          lastSeenAt: bridgeStatus.lastSeenAt ?? status.lastSeenAt,
          ageSec: bridgeStatus.lastSeenAt
            ? Math.max(0, Math.floor((Date.now() - Date.parse(bridgeStatus.lastSeenAt)) / 1000))
            : status.ageSec,
          uptimeSeconds: bridgeStatus.uptimeSeconds || status.uptimeSeconds,
          recentErrors:
            bridgeStatus.lastError && status.recentErrors.length === 0
              ? [
                  {
                    timestamp: new Date().toISOString(),
                    level: 'ERROR',
                    logger: 'node-telegram-bridge',
                    message: bridgeStatus.lastError,
                    req_id: '-',
                  },
                ]
              : status.recentErrors,
          bridge: bridgeStatus,
        });
        return;
      }
      res.json({ ok: true, ...status, bridge: bridgeStatus });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read Telegram Bot runtime status',
      });
    }
  });

  app.post('/api/bot/config', adminRateLimiter, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (isAllowlistChange(body) && !(process.env.ADMIN_API_TOKEN ?? '').trim()) {
      res.status(403).json({
        ok: false,
        error: '修改 ALLOWED_USER_IDS 白名單必須先在伺服器設定 ADMIN_API_TOKEN 並於請求提供 X-Admin-Token。',
      });
      return;
    }
    if (!verifyOptionalAdminToken(req, res)) return;
    const validation = validateRuntimeConfigUpdate(body, process.env);
    if (!validation.ok || !validation.sanitized) {
      res.status(400).json({ ok: false, error: validation.error ?? '動態設定驗證失敗。' });
      return;
    }
    try {
      const data = await runPythonBridge<{ ok?: boolean; config?: Record<string, unknown> }>(
        'config',
        validation.sanitized
      );
      const mergedConfig = data.config ?? validation.sanitized;
      const runtimePublishInput =
        validation.sanitized.ALLOWED_USER_IDS !== undefined
          ? { ...mergedConfig, ALLOWED_USER_IDS: validation.sanitized.ALLOWED_USER_IDS }
          : mergedConfig;
      const published = await publishRuntimeConfig(runtimePublishInput, process.env);
      res.json({
        ...data,
        runtimeConfigVersion: published.document.version,
        syncChannels: published.syncChannels,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Config update failed' });
    }
  });

  app.post('/api/bot/chat', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawText = extractStrictString(body.text);
    const rate = checkRateLimit(getClientIp(req));
    if (!rate.allowed) {
      res.status(429).json({
        error: `請求過於頻繁，已觸發速率保護，請於 ${rate.retryAfterSec} 秒後再試。`,
      });
      return;
    }
    try {
      const botId = extractBotId(req, typeof body.botId === 'string' ? body.botId : undefined);
      const authed = hasValidWebApiBearerToken(req);
      const userId = resolveUserId(authed, body.userId);
      const chatId = resolveChatId(authed, body.chatId, userId);
      if (rawText.length > MAX_USER_MESSAGE_CHARS * 2) {
        res.status(413).json({
          error: `訊息長度超過安全上限（最多 ${MAX_USER_MESSAGE_CHARS} 字元），請精簡後再送出。`,
        });
        return;
      }
      const text = sanitizeUserInput(rawText, MAX_USER_MESSAGE_CHARS);
      const isVoice = Boolean(body.isVoice ?? true);
      const webSearch = body.webSearch === true;

      const data = await executeConversationPipeline({
        botId,
        userId,
        chatId,
        text,
        isVoice,
        webSearch,
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Chat execution failed' });
    }
  });

  async function processIncomingVoiceBuffer(params: {
    res: express.Response;
    botId?: string;
    userId: number;
    chatId: number | string;
    rawBuf: Buffer;
    mimeType: string;
    clientTranscript: string;
    isVoice: boolean;
    webSearch?: boolean;
    sessionId?: string;
  }): Promise<void> {
    const { res, userId, chatId, rawBuf, mimeType, clientTranscript, isVoice, webSearch, sessionId } = params;
    const botId = sanitizeBotId(params.botId ?? 'default');
    const tPipeline = Date.now();

    // 1. Enforce allowlist + quota before invoking ffmpeg/STT
    const access = await runPythonBridge<AccessResult>('check_access', { botId, userId, chatId });
    if (access.rejected || access.quotaAllowed === false) {
      res.json({
        ok: false,
        rejected: true,
        quotaAllowed: access.quotaAllowed ?? false,
        reason: access.reason || '今日額度已用完，請明天再試。',
        reqId: access.reqId,
        logs: access.logs ?? [],
        elapsedMs: 1,
      });
      return;
    }

    // 2. Single-pass transcode to compact 16kHz mono 32kbps MP3 (or WAV fallback),
    //    throttled by adaptive host FFmpeg concurrency semaphore to support multi-bot voice bursts safely.
    //    (ffmpegQueueLength gauge is incremented/decremented inside normalizeAudioBufferToWav.)
    const tFfmpeg = Date.now();
    const normalized = await nodeFfmpegSemaphore.run(() =>
      normalizeAudioBufferToWav(rawBuf, mimeType)
    );
    const normalizeMs = Date.now() - tFfmpeg;

    logJson('INFO', 'Voice audio normalized', {
      session_id: sessionId ?? '-',
      input_bytes: rawBuf.byteLength,
      output_mime: normalized.audioMimeType,
      duration_sec: normalized.durationSec,
      max_volume_db: normalized.maxVolumeDb,
      normalize_ms: normalizeMs,
    });

    if (normalized.isSilent && !clientTranscript) {
      res.status(422).json({
        error: `偵測到麥克風錄音完全靜音（峰值音量 ${normalized.maxVolumeDb} dB，長度 ${normalized.durationSec ?? 0} 秒）。請檢查電腦麥克風是否靜音，或在上方「麥克風裝置」選單切換其他輸入裝置後再試。`,
        diagnostics: {
          maxVolumeDb: normalized.maxVolumeDb,
          meanVolumeDb: normalized.meanVolumeDb,
          durationSec: normalized.durationSec,
          normalizeMs,
          isSilent: true,
        },
      });
      return;
    }

    // 3. Server-side STT on compact normalized 16kHz mono MP3/WAV (with browser live-caption fallback)
    let transcript = '';
    let sttMs = 0;
    try {
      const sttRes = await transcribeVoiceAudio(
        normalized.audioBase64,
        normalized.audioMimeType,
        normalized.durationSec
      );
      transcript = sttRes.transcript;
      sttMs = sttRes.sttMs;
    } catch (err) {
      if (!clientTranscript) {
        throw err;
      }
    }

    if (!transcript && clientTranscript) {
      transcript = clientTranscript;
    }

    if (!transcript) {
      res.status(422).json({
        error: `有收到聲音（峰值 ${normalized.maxVolumeDb ?? '?'} dB，長度 ${normalized.durationSec ?? '?'} 秒），但無法辨識清楚字句，請靠近麥克風說慢一點再試。`,
        diagnostics: {
          maxVolumeDb: normalized.maxVolumeDb,
          meanVolumeDb: normalized.meanVolumeDb,
          durationSec: normalized.durationSec,
          normalizeMs,
          isSilent: false,
        },
      });
      return;
    }

    // 4. Execute multi-turn AI reply + Python ConversationStore + TTSProvider + ffmpeg
    const result = await executeConversationPipeline({
      botId,
      userId,
      chatId,
      text: transcript,
      isVoice,
      webSearch: Boolean(webSearch),
      reqId: access.reqId,
      preLogs: access.preLogs ?? [],
      sttMs,
    });

    res.json({
      ...result,
      botId,
      transcript,
      sttMs,
      diagnostics: {
        maxVolumeDb: normalized.maxVolumeDb,
        durationSec: normalized.durationSec,
        normalizeMs,
        totalVoicePipelineMs: Date.now() - tPipeline,
        inputBytes: rawBuf.byteLength,
      },
    });
  }

  // Zero-copy binary audio upload route: eliminates 8x-10x browser FileReader + Base64 + JSON.stringify peak RAM
  app.post(
    '/api/bot/voice-stream',
    express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' }),
    async (req, res) => {
      const rawBuf = toStrictAudioBuffer(req.body);
      const rate = checkRateLimit(getClientIp(req));
      if (!rate.allowed) {
        res.status(429).json({
          error: `語音請求過於頻繁，已觸發速率保護，請於 ${rate.retryAfterSec} 秒後再試。`,
        });
        return;
      }
      try {
        if (rawBuf.byteLength === 0) {
          res.status(400).json({ error: '未收到二進位錄音資料，請重新錄音。' });
          return;
        }
        const botId = extractBotId(req);
        const authed = hasValidWebApiBearerToken(req);
        const userId = resolveUserId(authed, Number.parseInt(String(req.headers['x-voice-user-id'] ?? ''), 10));
        const chatId = resolveChatId(authed, String(req.headers['x-voice-chat-id'] ?? '').trim(), userId);
        const mimeType = String(req.headers['x-voice-mime-type'] ?? req.headers['content-type'] ?? 'audio/webm');
        const isVoice = String(req.headers['x-voice-is-voice'] ?? 'true') !== 'false';
        const webSearch = String(req.headers['x-voice-web-search'] ?? 'false') === 'true';
        const sessionId = String(req.headers['x-voice-session-id'] ?? '').slice(0, 64);

        let decodedTranscript = '';
        const encodedTranscript = String(req.headers['x-voice-client-transcript-b64'] ?? '').trim();
        if (encodedTranscript) {
          try {
            decodedTranscript = Buffer.from(encodedTranscript, 'base64').toString('utf-8');
          } catch {
            decodedTranscript = '';
          }
        }
        const clientTranscript = sanitizeUserInput(decodedTranscript, MAX_TRANSCRIPT_CHARS);

        await processIncomingVoiceBuffer({
          res,
          botId,
          userId,
          chatId,
          rawBuf,
          mimeType,
          clientTranscript,
          isVoice,
          webSearch,
          sessionId,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Voice stream processing failed' });
      }
    }
  );

  app.post('/api/bot/voice', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const audioBase64 = extractStrictString(body.audioBase64).trim();
    const rate = checkRateLimit(getClientIp(req));
    if (!rate.allowed) {
      res.status(429).json({
        error: `語音請求過於頻繁，已觸發速率保護，請於 ${rate.retryAfterSec} 秒後再試。`,
      });
      return;
    }
    try {
      const botId = extractBotId(req, typeof body.botId === 'string' ? body.botId : undefined);
      const authed = hasValidWebApiBearerToken(req);
      const userId = resolveUserId(authed, body.userId);
      const chatId = resolveChatId(authed, body.chatId, userId);
      const mimeType = extractStrictString(body.mimeType) || 'audio/webm';
      const clientTranscript = sanitizeUserInput(
        extractStrictString(body.clientTranscript),
        MAX_TRANSCRIPT_CHARS
      );
      const isVoice = body.isVoice !== undefined ? Boolean(body.isVoice) : true;
      const webSearch = body.webSearch === true;
      const sessionId = extractStrictString(body.sessionId)
        ? extractStrictString(body.sessionId).slice(0, 64)
        : undefined;

      if (!audioBase64) {
        res.status(400).json({ error: '未收到錄音資料，請重新錄音。' });
        return;
      }

      const rawBuf = parseVoiceBase64Buffer(audioBase64);
      await processIncomingVoiceBuffer({
        res,
        botId,
        userId,
        chatId,
        rawBuf,
        mimeType,
        clientTranscript,
        isVoice,
        webSearch,
        sessionId,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Voice processing failed' });
    }
  });

  app.post('/api/bot/run-tests', adminRateLimiter, async (req, res) => {
    if (!verifyOptionalAdminToken(req, res)) return;
    try {
      const data = await runPythonBridge('tests');
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Test runner failed' });
    }
  });

  app.get('/api/download/launcher/:platform', (req, res) => {
    const platform = req.params.platform;
    if (platform === 'windows') {
      res.setHeader('Content-Disposition', 'attachment; filename="start-win11.ps1"');
      res.sendFile(path.resolve(__dirname, 'start-win11.ps1'), (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: 'Windows launcher script not found.' });
        }
      });
      return;
    }
    if (platform === 'linux') {
      res.setHeader('Content-Disposition', 'attachment; filename="start-linux.sh"');
      res.sendFile(path.resolve(__dirname, 'start-linux.sh'), (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: 'Linux launcher script not found.' });
        }
      });
      return;
    }
    res.status(400).json({ error: 'Unsupported platform. Use "windows" or "linux".' });
  });

  const isProd = process.env.NODE_ENV === 'production' && fileReadable(DIST_DIR);

  if (isProd) {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(DIST_DIR, 'index.html'));
    });
  } else {
    const disableHmr = shouldDisableViteHmr(process.env);
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, watch: null } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  const host = configuredHost;
  const httpServer = app.listen(port, host, () => {
    logJson('INFO', `Server listening on http://${host}:${port}`, {
      host,
      port,
      endpoints: ['/health', '/ready', '/metrics', '/api/security/gate'],
    });
  });
  // Allow >1-minute voice uploads + STT + TTS pipelines without premature socket resets
  httpServer.requestTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;
  liveVoiceManager.attachToServer(httpServer);
  if (isUsableTelegramToken(process.env.TELEGRAM_BOT_TOKEN)) {
    telegramBridge.start();
  }

  let shuttingDown = false;
  const shutdown = (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(historyTimer);
    liveVoiceManager.closeAllSessions(signal);
    void telegramBridge.stop();
    logJson('INFO', `Graceful shutdown initiated (${signal})`, { signal, exit_code: exitCode });
    const forceTimer = setTimeout(() => {
      logJson('WARN', 'Graceful shutdown drain timeout reached; forcing exit', { signal });
      process.exit(exitCode || 1);
    }, 10_000);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }
    httpServer.close(() => {
      clearTimeout(forceTimer);
      process.exit(exitCode);
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM', 0));
  process.once('SIGINT', () => shutdown('SIGINT', 0));
  process.once('uncaughtException', (err) => {
    logJson('ERROR', 'Fatal uncaught exception; draining and exiting', {
      error: err instanceof Error ? err.message : String(err),
    });
    shutdown('uncaughtException', 1);
  });
}

process.on('unhandledRejection', (reason) => {
  logJson('ERROR', 'Unhandled promise rejection caught', {
    error: reason instanceof Error ? reason.message : String(reason),
  });
});

createServer().catch((err) => {
  logJson('ERROR', 'Failed to start server', {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
