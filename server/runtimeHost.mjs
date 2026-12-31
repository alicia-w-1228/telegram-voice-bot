/**
 * Shared cloud-runtime, AI Studio iframe preview, and listen-host helpers used by
 * `server.ts`, `vite.config.ts`, `server/owaspHeaders.ts`, and `scripts/doctor.mjs`
 * (Issues #117, #132, #133).
 *
 * Kept as plain ESM `.mjs` with a sibling `.d.ts` so both `node scripts/doctor.mjs`
 * and `tsx server.ts` / `tsc` consume the exact same source of truth.
 */

const AI_STUDIO_RUN_APP_HOST_RE = /^ais-(?:dev|pre)-[a-z0-9-]+(?:\.[a-z0-9-]+)?\.run\.app$/i;

function parseAppUrlHostname(appUrl) {
  if (!appUrl) return '';
  try {
    return new URL(appUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isCloudAppUrl(appUrl) {
  const hostname = parseAppUrlHostname(appUrl);
  if (!hostname) return false;
  return (
    hostname.endsWith('.run.app') ||
    hostname === 'aistudio.google.com' ||
    hostname.endsWith('.aistudio.google.com')
  );
}

/**
 * Detect trusted AI Studio iframe preview environments (e.g. `ais-dev-*.run.app`,
 * `ais-pre-*.run.app`, `aistudio.google.com`, or explicit `TRUSTED_IFRAME_PREVIEW=1`).
 * Never matches ordinary self-hosted or standard Cloud Run production URLs.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isAiStudioPreviewRuntime(env = process.env) {
  const explicit = (env.TRUSTED_IFRAME_PREVIEW ?? '').trim().toLowerCase();
  if (explicit === '1' || explicit === 'true') return true;
  const hostname = parseAppUrlHostname((env.APP_URL ?? '').trim());
  if (!hostname) return false;
  return (
    AI_STUDIO_RUN_APP_HOST_RE.test(hostname) ||
    hostname === 'aistudio.google.com' ||
    hostname.endsWith('.aistudio.google.com')
  );
}

/**
 * Determine whether Vite HMR WebSocket and file watching should be disabled
 * (`DISABLE_HMR=true` or AI Studio preview proxy that does not forward HMR WS).
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function shouldDisableViteHmr(env = process.env) {
  return (env.DISABLE_HMR ?? '').trim().toLowerCase() === 'true' || isAiStudioPreviewRuntime(env);
}

/**
 * Detect managed cloud runtimes (Google Cloud Run / AI Studio) where the platform
 * reverse-proxies HTTPS traffic and injects secrets via environment variables.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isCloudHostedRuntime(env = process.env) {
  const kService = (env.K_SERVICE ?? '').trim();
  const cloudRunJob = (env.CLOUD_RUN_JOB ?? '').trim();
  const appUrl = (env.APP_URL ?? '').trim();
  return Boolean(kService) || Boolean(cloudRunJob) || isCloudAppUrl(appUrl);
}

/**
 * Resolve the effective bind host matching `server.ts`.
 * Explicit `HOST` (process.env or `.env`) wins; otherwise cloud runtimes default
 * to `0.0.0.0` and local workstations default to `127.0.0.1`.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {Record<string, string | undefined>} [envMap]
 * @returns {string}
 */
export function resolveListenHost(env = process.env, envMap = {}) {
  const explicit = (env.HOST ?? envMap.HOST ?? '').trim();
  if (explicit) return explicit;
  return isCloudHostedRuntime(env) ? '0.0.0.0' : '127.0.0.1';
}

/**
 * @param {string} host
 * @returns {boolean}
 */
export function isLoopbackHost(host) {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}
