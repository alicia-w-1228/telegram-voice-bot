// 後端非公開路由（/api/*、/metrics）要求 WEB_API_TOKEN。
// 這裡在程式進入點包裝 window.fetch：只對「同源」且「受保護」的路徑自動帶上
// `Authorization: Bearer <token>`，並在伺服器回 401（或要求 WEB_API_TOKEN 的 403）時通知 UI 要使用者輸入。
// 其他網域（GitHub、Google 等）完全不處理，token 不會送出去。

const TOKEN_KEY = 'webApiToken';
export const API_AUTH_REQUIRED_EVENT = 'web-api-auth-required';
export const API_SERVER_TOKEN_UNCONFIGURED_EVENT = 'web-api-server-token-unconfigured';

const PROTECTED_PATHS = [/^\/api\//, /^\/metrics$/];

type FetchFn = typeof window.fetch;
let capturedRawFetch: FetchFn | null = null;

// sessionStorage：關閉分頁就清除，比 localStorage 保留更短，被讀走的時間窗也更小。
export function getApiToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setApiToken(token: string): void {
  try {
    const value = token.trim();
    if (value) window.sessionStorage.setItem(TOKEN_KEY, value);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // sessionStorage 不可用（隱私模式等）時略過：只影響需要 token 的遠端連線
  }
}

function protectedSameOriginPath(input: RequestInfo | URL): string | null {
  try {
    const origin =
      typeof window !== 'undefined' && Boolean(window.location.origin)
        ? window.location.origin
        : 'http://localhost';
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw, origin);
    if (url.origin !== origin) return null;
    return PROTECTED_PATHS.some((re) => re.test(url.pathname)) ? url.pathname : null;
  } catch {
    return null;
  }
}

async function classifyAuthFailure(
  res: Response
): Promise<'token_required' | 'server_unconfigured' | null> {
  if (res.status === 401) return 'token_required';
  if (res.status !== 403) return null;
  try {
    const body = (await res.clone().json()) as { code?: unknown; error?: unknown };
    if (body.code === 'server_missing_web_api_token') {
      return 'server_unconfigured';
    }
    if (typeof body.error === 'string' && body.error.includes('WEB_API_TOKEN')) {
      return 'server_unconfigured';
    }
    return null;
  } catch {
    return null;
  }
}

async function runAuthedFetch(
  baseFetch: FetchFn,
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  if (!protectedSameOriginPath(input)) return baseFetch(input, init);

  const token = getApiToken();
  let nextInput = input;
  let nextInit = init;
  if (token) {
    const base = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(base);
    if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    if (input instanceof Request) nextInput = new Request(input, { headers });
    else nextInit = { ...init, headers };
  }

  const res = await baseFetch(nextInput, nextInit);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const failure = await classifyAuthFailure(res);
    if (failure === 'token_required') {
      window.dispatchEvent(new CustomEvent(API_AUTH_REQUIRED_EVENT));
    } else if (failure === 'server_unconfigured') {
      window.dispatchEvent(new CustomEvent(API_SERVER_TOKEN_UNCONFIGURED_EVENT));
    }
  }
  return res;
}

/**
 * Explicit auth-aware fetch wrapper. Safe to use directly even in preview/sandbox
 * environments where `window.fetch` is a non-configurable getter-only property.
 */
export function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const baseFetch =
    capturedRawFetch ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : globalThis.fetch.bind(globalThis));
  return runAuthedFetch(baseFetch, input, init);
}

/**
 * Best-effort installation of `window.fetch` auth interceptor.
 * Handles getter-only descriptors via `Object.defineProperty` and never throws if the
 * runtime freezes `window.fetch` (callers using `apiFetch` continue to work).
 */
export function installApiAuthFetch(target: Window = window): boolean {
  const w = target as Window & { __apiAuthFetchInstalled?: boolean };
  if (w.__apiAuthFetchInstalled) return true;
  w.__apiAuthFetchInstalled = true;

  const originalFetch = target.fetch.bind(target);
  if (target === window) {
    capturedRawFetch = originalFetch;
  }

  const wrappedFetch: FetchFn = (input: RequestInfo | URL, init?: RequestInit) =>
    runAuthedFetch(originalFetch, input, init);

  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, 'fetch');
    const canAssign =
      descriptor === undefined ||
      descriptor.writable === true ||
      typeof descriptor.set === 'function';
    if (canAssign) {
      target.fetch = wrappedFetch;
      return true;
    }
    if (descriptor.configurable) {
      Object.defineProperty(target, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
      });
      return true;
    }
    console.warn(
      '[apiAuth] window.fetch is getter-only and non-configurable; falling back to explicit apiFetch().'
    );
    return false;
  } catch (err) {
    console.warn('[apiAuth] Unable to patch window.fetch; falling back to explicit apiFetch():', err);
    return false;
  }
}

export function __resetApiAuthForTest(): void {
  capturedRawFetch = null;
}

