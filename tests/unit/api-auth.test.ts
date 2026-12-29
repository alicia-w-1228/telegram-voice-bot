import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_AUTH_REQUIRED_EVENT,
  API_SERVER_TOKEN_UNCONFIGURED_EVENT,
  __resetApiAuthForTest,
  apiFetch,
  installApiAuthFetch,
} from '../../src/services/apiAuth.ts';

type MockWindow = {
  location: { origin: string };
  sessionStorage: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  dispatchEvent: (event: Event) => boolean;
  fetch: typeof fetch;
  __apiAuthFetchInstalled?: boolean;
};

function createMockWindow(
  rawFetch: typeof fetch,
  events: string[],
  storage = new Map<string, string>()
): MockWindow {
  return {
    location: { origin: 'https://preview.example.run.app' },
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => {
        storage.set(k, v);
      },
      removeItem: (k) => {
        storage.delete(k);
      },
    },
    dispatchEvent: (evt: Event) => {
      events.push(evt.type);
      return true;
    },
    fetch: rawFetch,
  };
}

describe('apiAuth fetch installation & auth event classification (Issues #123 & #124)', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    __resetApiAuthForTest();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('installs safely when window.fetch is getter-only but configurable (Issue #123)', async () => {
    const events: string[] = [];
    const storage = new Map<string, string>([['webApiToken', 'secret-token-value']]);
    let seenAuthHeader: string | null = null;

    const rawFetch: typeof fetch = async (_input, init) => {
      seenAuthHeader = new Headers(init?.headers).get('Authorization');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const mockWin = createMockWindow(rawFetch, events, storage);
    delete (mockWin as { fetch?: typeof fetch }).fetch;
    Object.defineProperty(mockWin, 'fetch', {
      get: () => rawFetch,
      configurable: true,
      enumerable: true,
    });
    (globalThis as { window?: unknown }).window = mockWin;

    const installed = installApiAuthFetch(mockWin as unknown as Window);
    assert.equal(installed, true);

    await mockWin.fetch('/api/bot/status');
    assert.equal(seenAuthHeader, 'Bearer secret-token-value');
  });

  it('does not crash when window.fetch is getter-only and non-configurable, and apiFetch still attaches Bearer token', async () => {
    const events: string[] = [];
    const storage = new Map<string, string>([['webApiToken', 'frozen-token-123']]);
    let seenAuthHeader: string | null = null;

    const rawFetch: typeof fetch = async (_input, init) => {
      seenAuthHeader = new Headers(init?.headers).get('Authorization');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const mockWin = createMockWindow(rawFetch, events, storage);
    delete (mockWin as { fetch?: typeof fetch }).fetch;
    Object.defineProperty(mockWin, 'fetch', {
      get: () => rawFetch,
      configurable: false,
      enumerable: true,
    });
    (globalThis as { window?: unknown }).window = mockWin;

    const installed = installApiAuthFetch(mockWin as unknown as Window);
    assert.equal(installed, false);

    // Explicit apiFetch still attaches Authorization even without patching window.fetch
    await apiFetch('/api/bot/status');
    assert.equal(seenAuthHeader, 'Bearer frozen-token-123');
  });

  it('emits API_AUTH_REQUIRED_EVENT on 401 and API_SERVER_TOKEN_UNCONFIGURED_EVENT on 403 server_missing_web_api_token (Issue #124)', async () => {
    const events: string[] = [];
    let mode: '401' | '403-missing' | '403-other' = '401';

    const rawFetch: typeof fetch = async () => {
      if (mode === '401') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (mode === '403-missing') {
        return new Response(
          JSON.stringify({
            code: 'server_missing_web_api_token',
            error: 'Forbidden: non-loopback access requires WEB_API_TOKEN to be configured.',
          }),
          { status: 403 }
        );
      }
      return new Response(JSON.stringify({ error: 'BotGuard challenge required' }), { status: 403 });
    };

    const mockWin = createMockWindow(rawFetch, events);
    (globalThis as { window?: unknown }).window = mockWin;
    installApiAuthFetch(mockWin as unknown as Window);

    mode = '401';
    await mockWin.fetch('/api/bot/status');
    assert.deepEqual(events, [API_AUTH_REQUIRED_EVENT]);

    mode = '403-missing';
    await mockWin.fetch('/api/bot/status');
    assert.deepEqual(events, [API_AUTH_REQUIRED_EVENT, API_SERVER_TOKEN_UNCONFIGURED_EVENT]);

    mode = '403-other';
    await mockWin.fetch('/api/bot/status');
    assert.deepEqual(events, [API_AUTH_REQUIRED_EVENT, API_SERVER_TOKEN_UNCONFIGURED_EVENT]);
  });
});
