import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  callOpenAiCompatibleChat,
  inspectWebLlmConfig,
  validateLlmApiBaseUrl,
} from '../../server/llmProvider.ts';

// Build non-secret synthetic test fixtures at runtime (never look like real keys)
const SAMPLE_REMOTE_KEY = `SampleOpenAiFixture_${'K'.repeat(20)}`;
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
