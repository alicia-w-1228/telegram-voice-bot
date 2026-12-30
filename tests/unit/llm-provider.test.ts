import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAnthropicMessages,
  callAnthropicMessagesChat,
  callOpenAiCompatibleChat,
  inspectWebLlmConfig,
  resolveLlmTimeoutMs,
  sanitizeAnthropicWorkspaceId,
  validateLlmApiBaseUrl,
} from '../../server/llmProvider.ts';

// Build non-secret synthetic test fixtures at runtime (never look like real keys)
const SAMPLE_REMOTE_KEY = `SampleOpenAiFixture_${'K'.repeat(20)}`;
const SAMPLE_ANTHROPIC_KEY = `SampleAnthropicFixture_${'C'.repeat(24)}`;
const SAMPLE_GEMINI_KEY = ['AQ', `Ab8RN6Fixture${'0'.repeat(20)}`].join('.');

describe('Pluggable Web LLM Provider & SSRF Guard', () => {
  it('validates LLM_API_BASE strictly against SSRF and remote plaintext HTTP', () => {
    // Allowed remote HTTPS endpoints
    const openAi = validateLlmApiBaseUrl('https://api.openai.com/v1/');
    assert.equal(openAi.ok, true);
    assert.equal(openAi.normalized, 'https://api.openai.com/v1');
    assert.equal(openAi.isLoopback, false);

    const groq = validateLlmApiBaseUrl('https://api.groq.com/openai/v1');
    assert.equal(groq.ok, true);
    assert.equal(groq.isLoopback, false);

    const anthropic = validateLlmApiBaseUrl('https://api.anthropic.com/v1/');
    assert.equal(anthropic.ok, true);
    assert.equal(anthropic.normalized, 'https://api.anthropic.com/v1');
    assert.equal(anthropic.isLoopback, false);

    // Allowed local loopback HTTP endpoints (Ollama / vLLM / LM Studio)
    const ollamaIp = validateLlmApiBaseUrl('http://127.0.0.1:11434/v1/');
    assert.equal(ollamaIp.ok, true);
    assert.equal(ollamaIp.normalized, 'http://127.0.0.1:11434/v1');
    assert.equal(ollamaIp.isLoopback, true);

    const ollamaHost = validateLlmApiBaseUrl('http://localhost:11434/v1');
    assert.equal(ollamaHost.ok, true);
    assert.equal(ollamaHost.isLoopback, true);

    // Blocked SSRF / metadata / link-local / plaintext remote / credentials / non-HTTP schemes
    assert.equal(validateLlmApiBaseUrl('http://169.254.169.254/latest/meta-data').ok, false);
    assert.equal(validateLlmApiBaseUrl('https://metadata.google.internal/computeMetadata/v1').ok, false);
    assert.equal(validateLlmApiBaseUrl('http://remote.example.com/v1').ok, false);
    assert.equal(validateLlmApiBaseUrl('file:///etc/passwd').ok, false);
    assert.equal(validateLlmApiBaseUrl('https://user:pass@api.openai.com/v1').ok, false);
    assert.equal(validateLlmApiBaseUrl('http://0.0.0.0:11434/v1').ok, false);
  });

  it('supports zero-key local Ollama and remote OpenAI-compatible providers without GEMINI_API_KEY', () => {
    // 1. Zero-key local Ollama via explicit LLM_API_BASE (no GEMINI_API_KEY)
    const ollama = inspectWebLlmConfig({
      LLM_API_BASE: 'http://127.0.0.1:11434/v1',
      LLM_MODEL: 'llama3.2',
    });
    assert.equal(ollama.provider, 'openai');
    assert.equal(ollama.state, 'ready');
    assert.equal(ollama.isLoopbackBase, true);
    assert.equal(ollama.liveVoiceAvailable, false);
    assert.equal(ollama.apiBase, 'http://127.0.0.1:11434/v1');
    assert.equal(ollama.model, 'llama3.2');

    // 2. Remote OpenAI-compatible API without GEMINI_API_KEY
    const groq = inspectWebLlmConfig({
      LLM_API_BASE: 'https://api.groq.com/openai/v1',
      LLM_API_KEY: SAMPLE_REMOTE_KEY,
      LLM_MODEL: 'llama-3.3-70b-versatile',
    });
    assert.equal(groq.provider, 'openai');
    assert.equal(groq.state, 'ready');
    assert.equal(groq.isLoopbackBase, false);
    assert.equal(groq.liveVoiceAvailable, false);

    // 3. Explicit OpenAI LLM + optional GEMINI_API_KEY enables BOTH OpenAI chat AND Live Voice
    const hybrid = inspectWebLlmConfig({
      LLM_PROVIDER: 'auto',
      LLM_API_BASE: 'https://api.openai.com/v1',
      LLM_API_KEY: SAMPLE_REMOTE_KEY,
      GEMINI_API_KEY: SAMPLE_GEMINI_KEY,
    });
    assert.equal(hybrid.provider, 'openai');
    assert.equal(hybrid.state, 'ready');
    assert.equal(hybrid.liveVoiceAvailable, true);

    // 4. Gemini-only configuration works as before and enables Live Voice
    const geminiOnly = inspectWebLlmConfig({
      GEMINI_API_KEY: SAMPLE_GEMINI_KEY,
    });
    assert.equal(geminiOnly.provider, 'gemini');
    assert.equal(geminiOnly.state, 'ready');
    assert.equal(geminiOnly.liveVoiceAvailable, true);

    // 5. Remote OpenAI base without key fails cleanly
    const missingOpenAiKey = inspectWebLlmConfig({
      LLM_PROVIDER: 'openai',
      LLM_API_BASE: 'https://api.openai.com/v1',
    });
    assert.equal(missingOpenAiKey.provider, 'openai');
    assert.equal(missingOpenAiKey.state, 'missing');
  });

  it('supports native Anthropic Claude configuration (explicit, alias, auto, hybrid, and failure states)', () => {
    // 1. Explicit LLM_PROVIDER=anthropic without GEMINI_API_KEY
    const claudeExplicit = inspectWebLlmConfig({
      LLM_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: SAMPLE_ANTHROPIC_KEY,
      LLM_MODEL: 'claude-sonnet-5-6',
    });
    assert.equal(claudeExplicit.provider, 'anthropic');
    assert.equal(claudeExplicit.state, 'ready');
    assert.equal(claudeExplicit.apiBase, 'https://api.anthropic.com/v1');
    assert.equal(claudeExplicit.model, 'claude-sonnet-5-6');
    assert.equal(claudeExplicit.liveVoiceAvailable, false);

    // 2. Alias LLM_PROVIDER=claude defaults to claude-haiku-5-5 and accepts LLM_API_KEY
    const claudeAlias = inspectWebLlmConfig({
      LLM_PROVIDER: 'claude',
      LLM_API_KEY: SAMPLE_ANTHROPIC_KEY,
    });
    assert.equal(claudeAlias.provider, 'anthropic');
    assert.equal(claudeAlias.state, 'ready');
    assert.equal(claudeAlias.model, 'claude-haiku-5-5');

    // 3. Auto-detect ANTHROPIC_API_KEY when no GEMINI_API_KEY / LLM_API_KEY is present
    const claudeAuto = inspectWebLlmConfig({
      ANTHROPIC_API_KEY: SAMPLE_ANTHROPIC_KEY,
    });
    assert.equal(claudeAuto.provider, 'anthropic');
    assert.equal(claudeAuto.state, 'ready');

    // 4. Hybrid mode: explicit Claude chat + optional Gemini Live Voice
    const claudeHybrid = inspectWebLlmConfig({
      LLM_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: SAMPLE_ANTHROPIC_KEY,
      GEMINI_API_KEY: SAMPLE_GEMINI_KEY,
    });
    assert.equal(claudeHybrid.provider, 'anthropic');
    assert.equal(claudeHybrid.state, 'ready');
    assert.equal(claudeHybrid.liveVoiceAvailable, true);

    // 5. Missing & placeholder & invalid URL fail closed
    assert.equal(inspectWebLlmConfig({ LLM_PROVIDER: 'anthropic' }).state, 'missing');
    assert.equal(
      inspectWebLlmConfig({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'your_anthropic_api_key' }).state,
      'placeholder'
    );
    assert.equal(
      inspectWebLlmConfig({
        LLM_PROVIDER: 'anthropic',
        ANTHROPIC_API_BASE: 'http://169.254.169.254/v1',
        ANTHROPIC_API_KEY: SAMPLE_ANTHROPIC_KEY,
      }).state,
      'invalid_url'
    );
  });

  it('clamps LLM_TIMEOUT_MS and validates ANTHROPIC_WORKSPACE_ID against header injection', () => {
    assert.equal(resolveLlmTimeoutMs({}), 20_000);
    assert.equal(resolveLlmTimeoutMs({ LLM_TIMEOUT_MS: '45000' }), 45_000);
    assert.equal(resolveLlmTimeoutMs({ LLM_TIMEOUT_MS: '100' }), 5_000);
    assert.equal(resolveLlmTimeoutMs({ LLM_TIMEOUT_MS: '999999' }), 120_000);
    assert.equal(resolveLlmTimeoutMs({ LLM_TIMEOUT_MS: 'not-a-number' }), 20_000);

    assert.equal(sanitizeAnthropicWorkspaceId('wrkspc_01AbC-9.test'), 'wrkspc_01AbC-9.test');
    assert.equal(sanitizeAnthropicWorkspaceId('bad\r\nX-Injected: 1'), undefined);
    assert.equal(sanitizeAnthropicWorkspaceId('has space'), undefined);
    assert.equal(sanitizeAnthropicWorkspaceId(''), undefined);
  });

  it('normalizes history into strict alternating user/assistant messages for Anthropic Messages API', () => {
    const normalized = buildAnthropicMessages(
      [
        { role: 'model', text: 'leading assistant should be dropped' },
        { role: 'user', text: 'u1' },
        { role: 'user', text: 'u2' },
        { role: 'model', text: 'a1' },
        { role: 'model', text: 'a2' },
      ],
      '<user_message>u3</user_message>'
    );
    assert.deepEqual(normalized, [
      { role: 'user', content: 'u1\n\nu2' },
      { role: 'assistant', content: 'a1\n\na2' },
      { role: 'user', content: '<user_message>u3</user_message>' },
    ]);
  });

  it('calls native Anthropic /v1/messages with x-api-key, anthropic-version, system, prompt caching, and workspace header', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model: 'claude-sonnet-5-6',
          content: [
            { type: 'text', text: '你好！' },
            { type: 'text', text: '這是原生 Claude Messages API 回覆。' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await callAnthropicMessagesChat({
      apiBase: 'https://api.anthropic.com/v1/',
      apiKey: SAMPLE_ANTHROPIC_KEY,
      model: 'claude-sonnet-5-6',
      systemInstruction: 'You are a helpful voice assistant.',
      history: [
        { role: 'user', text: 'Hi' },
        { role: 'model', text: 'Hello!' },
      ],
      wrappedUserMessage: '<user_message>Test</user_message>',
      maxOutputTokens: 512,
      workspaceId: 'wrkspc_demo_01',
      promptCache: true,
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
    assert.equal(capturedHeaders['x-api-key'], SAMPLE_ANTHROPIC_KEY);
    assert.equal(capturedHeaders['anthropic-version'], '2023-06-01');
    assert.equal(capturedHeaders['anthropic-workspace-id'], 'wrkspc_demo_01');
    assert.equal(capturedBody.model, 'claude-sonnet-5-6');
    assert.equal(capturedBody.max_tokens, 512);
    assert.deepEqual(capturedBody.system, [
      {
        type: 'text',
        text: 'You are a helpful voice assistant.',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    assert.deepEqual(capturedBody.messages, [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: '<user_message>Test</user_message>' },
    ]);
    assert.equal(result.reply, '你好！這是原生 Claude Messages API 回覆。');
    assert.equal(result.modelUsed, 'claude-sonnet-5-6');
  });

  it('rejects SSRF targets and maps HTTP 401/529 cleanly in callAnthropicMessagesChat without leaking secrets', async () => {
    let called = false;
    const ssrfFetch: typeof fetch = async () => {
      called = true;
      return new Response('{}', { status: 200 });
    };

    await assert.rejects(
      () =>
        callAnthropicMessagesChat({
          apiBase: 'http://169.254.169.254/latest/meta-data',
          apiKey: SAMPLE_ANTHROPIC_KEY,
          model: 'claude-haiku-5-5',
          systemInstruction: 'sys',
          history: [],
          wrappedUserMessage: 'hi',
          maxOutputTokens: 64,
          fetchImpl: ssrfFetch,
        }),
      /SSRF/
    );
    assert.equal(called, false);

    await assert.rejects(
      () =>
        callAnthropicMessagesChat({
          apiKey: SAMPLE_ANTHROPIC_KEY,
          model: 'claude-haiku-5-5',
          systemInstruction: 'sys',
          history: [],
          wrappedUserMessage: 'hi',
          maxOutputTokens: 64,
          fetchImpl: async () => new Response('unauthorized', { status: 401 }),
        }),
      (err: Error) => {
        assert.match(err.message, /HTTP 401\/403/);
        assert.equal(err.message.includes(SAMPLE_ANTHROPIC_KEY), false);
        return true;
      }
    );

    await assert.rejects(
      () =>
        callAnthropicMessagesChat({
          apiKey: SAMPLE_ANTHROPIC_KEY,
          model: 'claude-haiku-5-5',
          systemInstruction: 'sys',
          history: [],
          wrappedUserMessage: 'hi',
          maxOutputTokens: 64,
          fetchImpl: async () => new Response('overloaded', { status: 529 }),
        }),
      /HTTP 529/
    );
  });

  it('calls OpenAI-compatible /chat/completions with system prompt, history, wrapped user turn, and max_tokens', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model: 'llama3.2:latest',
          choices: [{ message: { content: '你好！這是本機 Ollama 回覆。' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await callOpenAiCompatibleChat({
      apiBase: 'http://127.0.0.1:11434/v1/',
      apiKey: '',
      model: 'llama3.2',
      systemInstruction: 'You are a helpful voice assistant.',
      history: [
        { role: 'user', text: 'Hi' },
        { role: 'model', text: 'Hello!' },
      ],
      wrappedUserMessage: '<user_message>Test</user_message>',
      maxOutputTokens: 256,
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal(capturedHeaders.Authorization, 'Bearer ollama');
    assert.equal(capturedBody.model, 'llama3.2');
    assert.equal(capturedBody.max_tokens, 256);
    assert.equal(capturedBody.stream, false);
    assert.deepEqual(capturedBody.messages, [
      { role: 'system', content: 'You are a helpful voice assistant.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: '<user_message>Test</user_message>' },
    ]);
    assert.equal(result.reply, '你好！這是本機 Ollama 回覆。');
    assert.equal(result.modelUsed, 'llama3.2:latest');
  });

  it('rejects SSRF targets inside callOpenAiCompatibleChat before issuing any network request', async () => {
    let called = false;
    const mockFetch: typeof fetch = async () => {
      called = true;
      return new Response('{}', { status: 200 });
    };

    await assert.rejects(
      () =>
        callOpenAiCompatibleChat({
          apiBase: 'http://169.254.169.254/latest/meta-data',
          apiKey: SAMPLE_REMOTE_KEY,
          model: 'gpt-4o-mini',
          systemInstruction: 'sys',
          history: [],
          wrappedUserMessage: 'hi',
          maxOutputTokens: 64,
          fetchImpl: mockFetch,
        }),
      /SSRF/
    );
    assert.equal(called, false);
  });
});
