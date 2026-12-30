/**
 * Pluggable Web LLM provider configuration, SSRF-guarded OpenAI-compatible client,
 * and Gemini Live availability detection.
 *
 * Design principles:
 * - Web Bot text/voice chat is NOT locked to Google Gemini: operators can choose
 *   any OpenAI-compatible endpoint (OpenAI, Groq, OpenRouter, DeepSeek, etc.),
 *   a zero-key local Ollama / vLLM server (`http://127.0.0.1:11434/v1`), or Google Gemini.
 * - Only the "Live Voice" tab (`Gemini Live API` bidirectional audio WebSocket)
 *   requires `GEMINI_API_KEY`; omitting it disables only Live Voice without blocking Web Bot.
 */

export type WebLlmProviderKind = 'gemini' | 'openai';

export type LlmConfigState = 'ready' | 'missing' | 'placeholder' | 'invalid_format' | 'invalid_url';

export interface WebLlmInspection {
  provider: WebLlmProviderKind;
  state: LlmConfigState;
  liveVoiceAvailable: boolean;
  isLoopbackBase: boolean;
  apiBase?: string;
  model?: string;
  hint: string;
}

const PLACEHOLDER_KEY_RE =
  /^(my_gemini_api_key|your_api_key|your_gemini_api_key|your_openai_api_key|your_llm_api_key|replace_me|changeme|example|test|xxx+|todo|<.*>)$/i;

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
  '169.254.170.2',
]);

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/**
 * Validates an OpenAI-compatible `LLM_API_BASE` URL against SSRF and plaintext remote egress:
 * - Allows `https://` to non-metadata, non-link-local hosts.
 * - Allows `http://` ONLY for explicit loopback (`127.0.0.1`, `localhost`, `[::1]`) so local
 *   Ollama / vLLM / LM Studio run cleanly without TLS overhead.
 * - Blocks cloud metadata IPs, link-local ranges (`169.254.*`, `fe80:*`), credentials in URL,
 *   and non-HTTP(S) schemes (`file:`, `gopher:`, etc.).
 */
export function validateLlmApiBaseUrl(rawUrl: string): {
  ok: boolean;
  normalized?: string;
  isLoopback?: boolean;
  reason?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'LLM_API_BASE 為空。' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'LLM_API_BASE 不是有效的 URL 格式。' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'LLM_API_BASE 只允許 https://（或本機回環 http://127.0.0.1 / localhost）。' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'LLM_API_BASE 不可內嵌帳號密碼，請改用 LLM_API_KEY 環境變數。' };
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, reason: 'LLM_API_BASE 缺少主機名稱。' };
  }

  if (
    CLOUD_METADATA_HOSTS.has(host) ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host === '0.0.0.0' ||
    host === '::'
  ) {
    return { ok: false, reason: '基於防 SSRF 安全原則，禁止將 LLM_API_BASE 指向雲端中繼資料或連結本機位址。' };
  }

  const loopback = isLoopbackHostname(host);
  if (parsed.protocol === 'http:' && !loopback) {
    return {
      ok: false,
      reason: '遠端 LLM_API_BASE 必須使用 https://；僅本機回環（127.0.0.1 / localhost）允許 http://。',
    };
  }

  return {
    ok: true,
    normalized: trimmed.replace(/\/+$/, ''),
    isLoopback: loopback,
  };
}

export function isValidGeminiKeyFormat(rawKey: string | undefined): {
  state: 'ready' | 'missing' | 'placeholder' | 'invalid_format';
} {
  const trimmed = (rawKey ?? '').trim();
  if (!trimmed) return { state: 'missing' };
  if (PLACEHOLDER_KEY_RE.test(trimmed)) return { state: 'placeholder' };
  if (/\s/.test(trimmed) || trimmed.length < 20) return { state: 'invalid_format' };
  return { state: 'ready' };
}

/**
 * Resolves the active Web Bot LLM provider (`gemini` or `openai`-compatible) and validates
 * its configuration without ever returning raw secret values.
 */
export function inspectWebLlmConfig(env: NodeJS.ProcessEnv = process.env): WebLlmInspection {
  const geminiCheck = isValidGeminiKeyFormat(env.GEMINI_API_KEY);
  const liveVoiceAvailable = geminiCheck.state === 'ready';

  const rawProvider = (env.LLM_PROVIDER ?? 'auto').trim().toLowerCase();
  const rawBase = (env.LLM_API_BASE ?? env.OPENAI_API_BASE ?? '').trim();
  const rawOpenAiKey = (env.LLM_API_KEY ?? env.OPENAI_API_KEY ?? '').trim();
  const rawModel = (env.LLM_MODEL ?? env.OPENAI_MODEL ?? '').trim();

  const explicitOpenAiEnv = Boolean((env.LLM_API_BASE ?? '').trim()) || Boolean((env.LLM_API_KEY ?? '').trim());
  const wantsOpenAi =
    rawProvider === 'openai' ||
    rawProvider === 'openai-compatible' ||
    rawProvider === 'ollama' ||
    (rawProvider === 'auto' &&
      (explicitOpenAiEnv || (!liveVoiceAvailable && (Boolean(rawBase) || Boolean(rawOpenAiKey)))));

  if (wantsOpenAi) {
    const effectiveBase = rawBase || (rawProvider === 'ollama' ? 'http://127.0.0.1:11434/v1' : 'https://api.openai.com/v1');
    const urlCheck = validateLlmApiBaseUrl(effectiveBase);
    if (!urlCheck.ok || !urlCheck.normalized) {
      return {
        provider: 'openai',
        state: 'invalid_url',
        liveVoiceAvailable,
        isLoopbackBase: false,
        hint: urlCheck.reason ?? 'LLM_API_BASE 格式不安全或無效。',
      };
    }

    const isLoopbackBase = Boolean(urlCheck.isLoopback);
    const defaultModel = isLoopbackBase ? 'llama3.2' : 'gpt-4o-mini';
    const resolvedModel = rawModel || defaultModel;

    // Local loopback Ollama / vLLM servers do not require a cloud API key
    if (isLoopbackBase && !rawOpenAiKey) {
      return {
        provider: 'openai',
        state: 'ready',
        liveVoiceAvailable,
        isLoopbackBase: true,
        apiBase: urlCheck.normalized,
        model: resolvedModel,
        hint: `已啟用本機 OpenAI 相容 LLM（${urlCheck.normalized}，模型 ${resolvedModel}，免雲端金鑰）。${
          liveVoiceAvailable ? '' : '（僅「即時通話 Live」分頁需另設 GEMINI_API_KEY）'
        }`,
      };
    }

    if (!rawOpenAiKey) {
      return {
        provider: 'openai',
        state: 'missing',
        liveVoiceAvailable,
        isLoopbackBase: false,
        apiBase: urlCheck.normalized,
        model: resolvedModel,
        hint: '已選擇 OpenAI 相容 LLM，但尚未設定 LLM_API_KEY（或 OPENAI_API_KEY）。若使用地端 Ollama，請將 LLM_API_BASE 設為 http://127.0.0.1:11434/v1（免金鑰）。',
      };
    }

    if (PLACEHOLDER_KEY_RE.test(rawOpenAiKey)) {
      return {
        provider: 'openai',
        state: 'placeholder',
        liveVoiceAvailable,
        isLoopbackBase,
        apiBase: urlCheck.normalized,
        model: resolvedModel,
        hint: '偵測到 LLM_API_KEY 仍是範例佔位字，請替換為真實金鑰（或改用本機 Ollama http://127.0.0.1:11434/v1）。',
      };
    }

    if (/\s/.test(rawOpenAiKey) || (!isLoopbackBase && rawOpenAiKey.length < 16)) {
      return {
        provider: 'openai',
        state: 'invalid_format',
        liveVoiceAvailable,
        isLoopbackBase,
        apiBase: urlCheck.normalized,
        model: resolvedModel,
        hint: 'LLM_API_KEY 格式異常（不可含空白，遠端金鑰長度至少 16 字元）。',
      };
    }

    return {
      provider: 'openai',
      state: 'ready',
      liveVoiceAvailable,
      isLoopbackBase,
      apiBase: urlCheck.normalized,
      model: resolvedModel,
      hint: `已啟用 OpenAI 相容 LLM（模型 ${resolvedModel}，僅存於伺服器環境）。${
        liveVoiceAvailable ? '' : '（僅「即時通話 Live」分頁需另設 GEMINI_API_KEY）'
      }`,
    };
  }

  // Gemini provider path (default when GEMINI_API_KEY is configured or no OpenAI settings exist)
  if (geminiCheck.state === 'missing') {
    return {
      provider: 'gemini',
      state: 'missing',
      liveVoiceAvailable: false,
      isLoopbackBase: false,
      hint: '尚未設定任何 LLM 連線。一般 Web Bot 對話可任選：(1) 任何 OpenAI 相容 API（設定 LLM_PROVIDER=openai、LLM_API_BASE、LLM_API_KEY、LLM_MODEL）；(2) 地端免金鑰 Ollama（LLM_PROVIDER=openai + LLM_API_BASE=http://127.0.0.1:11434/v1）；或 (3) Google Gemini（GEMINI_API_KEY，同時啟用「即時通話 Live」）。',
    };
  }
  if (geminiCheck.state === 'placeholder') {
    return {
      provider: 'gemini',
      state: 'placeholder',
      liveVoiceAvailable: false,
      isLoopbackBase: false,
      hint: '偵測到 GEMINI_API_KEY 仍是範例佔位字。請至 Google AI Studio（https://aistudio.google.com/apikey）或 Google Cloud Console 建立 Gemini API auth key，或改設定 LLM_PROVIDER=openai 使用其他家 LLM / 地端 Ollama。',
    };
  }
  if (geminiCheck.state === 'invalid_format') {
    return {
      provider: 'gemini',
      state: 'invalid_format',
      liveVoiceAvailable: false,
      isLoopbackBase: false,
      hint: 'GEMINI_API_KEY 格式異常（包含空白或長度不足 20 字元）。請重新複製完整 auth key，或改設定 LLM_PROVIDER=openai 使用其他家 LLM。',
    };
  }

  const geminiModel = (env.GEMINI_MODEL ?? '').trim() || 'gemini-3.1-flash-lite';
  return {
    provider: 'gemini',
    state: 'ready',
    liveVoiceAvailable: true,
    isLoopbackBase: false,
    model: geminiModel,
    hint: `已啟用 Google Gemini LLM（模型 ${geminiModel}，同時支援「即時通話 Live」）。`,
  };
}

export interface OpenAiChatOptions {
  apiBase: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  wrappedUserMessage: string;
  maxOutputTokens: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Calls an OpenAI-compatible `/chat/completions` endpoint (OpenAI, Groq, OpenRouter,
 * DeepSeek, local Ollama, vLLM, etc.) with bounded output tokens and timeout.
 */
export async function callOpenAiCompatibleChat(
  options: OpenAiChatOptions
): Promise<{ reply: string; modelUsed: string }> {
  const urlCheck = validateLlmApiBaseUrl(options.apiBase);
  if (!urlCheck.ok || !urlCheck.normalized) {
    throw new Error(urlCheck.reason ?? 'Invalid LLM_API_BASE URL');
  }

  const endpoint = `${urlCheck.normalized}/chat/completions`;
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: options.systemInstruction },
    ...options.history.map((turn) => ({
      role: (turn.role === 'model' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: turn.text,
    })),
    { role: 'user', content: options.wrappedUserMessage },
  ];

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 20_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key = options.apiKey.trim() || (urlCheck.isLoopback ? 'ollama' : '');
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  const doFetch = options.fetchImpl ?? fetch;
  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: options.model,
        messages,
        max_tokens: options.maxOutputTokens,
        stream: false,
      }),
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('OpenAI 相容 LLM 金鑰無效或權限不足（HTTP 401/403），請檢查 .env 內的 LLM_API_KEY。');
      }
      if (res.status === 429) {
        throw new Error('OpenAI 相容 LLM 已達速率上限（HTTP 429），請稍後再試。');
      }
      throw new Error(`OpenAI 相容 LLM 端點回應異常（HTTP ${res.status}）。`);
    }

    const data = (await res.json()) as {
      model?: unknown;
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    const reply = typeof content === 'string' ? content.trim() : '';
    if (!reply) {
      throw new Error('OpenAI 相容 LLM 回傳空內容。');
    }
    const modelUsed = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : options.model;
    return { reply, modelUsed };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`OpenAI 相容 LLM 回應逾時（>${Math.round(timeoutMs / 1000)}s），請檢查模型端點或網路連線。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
