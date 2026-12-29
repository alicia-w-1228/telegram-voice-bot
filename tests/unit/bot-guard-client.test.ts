import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  botGuardFetch,
  clearBotGuardToken,
  setBotGuardToken,
} from '../../src/services/botGuardClient.ts';
import { __resetApiAuthForTest } from '../../src/services/apiAuth.ts';

describe('botGuardFetch transparent PoW & 429 cooldown retry (Issue #135)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    clearBotGuardToken();
    __resetApiAuthForTest();
    globalThis.fetch = originalFetch;
  });

  it('completes transparent PoW refresh and retries POST immediately when backend returns 200', async () => {
    setBotGuardToken('stale-token', 300);
    let voiceCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/api/bot/challenge' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, token: 'fresh-pow-token', expiresInSec: 300 }),
          { status: 200 }
        );
      }
      if (url === '/api/bot/voice-stream') {
        voiceCalls += 1;
        if (voiceCalls === 1) {
          return new Response(
            JSON.stringify({
              challengeRequired: true,
              challengeMode: 'pow',
              challenge: {
                challengeId: 'ch-fast-1',
                question: 'pow',
                powNonce: 'nonce1',
                powDifficulty: 4,
                challengeSignature: 'sig1',
              },
            }),
            { status: 403 }
          );
        }
        const token = new Headers(init?.headers).get('X-Bot-Guard-Token');
        assert.equal(token, 'fresh-pow-token');
        return new Response(JSON.stringify({ ok: true, attempt: voiceCalls }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const res = await botGuardFetch('/api/bot/voice-stream', {
      method: 'POST',
      body: JSON.stringify({ audio: 'test' }),
    });
    assert.equal(res.status, 200);
    assert.equal(voiceCalls, 2);
  });

  it('retries once after remaining cooldown when a legacy server returns 429 on POST PoW retry', async () => {
    setBotGuardToken('stale-token', 300);
    let chatCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/api/bot/challenge' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, token: 'fresh-pow-token-2', expiresInSec: 300 }),
          { status: 200 }
        );
      }
      if (url === '/api/bot/chat') {
        chatCalls += 1;
        if (chatCalls === 1) {
          return new Response(
            JSON.stringify({
              challengeRequired: true,
              challengeMode: 'pow',
              challenge: {
                challengeId: 'ch-429-1',
                question: 'pow',
                powNonce: 'nonce2',
                powDifficulty: 4,
                challengeSignature: 'sig2',
              },
            }),
            { status: 403 }
          );
        }
        if (chatCalls === 2) {
          return new Response(JSON.stringify({ error: 'Too many requests, please wait.' }), {
            status: 429,
          });
        }
        return new Response(JSON.stringify({ ok: true, recoveredFrom429: true }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const t0 = Date.now();
    const res = await botGuardFetch('/api/bot/chat', {
      method: 'POST',
      body: JSON.stringify({ text: 'hello' }),
    });
    const elapsed = Date.now() - t0;
    assert.equal(res.status, 200);
    assert.equal(chatCalls, 3);
    assert.ok(elapsed >= 750, `Expected cooldown wait >= 750ms, got ${elapsed}ms`);
  });

  it('aborts cleanly via AbortSignal during the 429 cooldown wait without hanging', async () => {
    setBotGuardToken('stale-token', 300);
    const controller = new AbortController();
    let voiceCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/api/bot/challenge' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, token: 'fresh-pow-token-3', expiresInSec: 300 }),
          { status: 200 }
        );
      }
      if (url === '/api/bot/voice') {
        voiceCalls += 1;
        if (voiceCalls === 1) {
          return new Response(
            JSON.stringify({
              challengeRequired: true,
              challengeMode: 'pow',
              challenge: {
                challengeId: 'ch-abort-1',
                question: 'pow',
                powNonce: 'nonce3',
                powDifficulty: 4,
                challengeSignature: 'sig3',
              },
            }),
            { status: 403 }
          );
        }
        setTimeout(() => {
          controller.abort(new DOMException('User cancelled', 'AbortError'));
        }, 30);
        return new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        botGuardFetch('/api/bot/voice', {
          method: 'POST',
          body: JSON.stringify({ audio: 'test' }),
          signal: controller.signal,
        }),
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
    );
  });
});
