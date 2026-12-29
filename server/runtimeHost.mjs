/**
 * Shared cloud-runtime and listen-host resolution helpers used by both
 * `server.ts` and `scripts/doctor.mjs` (Issue #117).
 *
 * Kept as plain ESM `.mjs` with a sibling `.d.ts` so both `node scripts/doctor.mjs`
 * and `tsx server.ts` / `tsc` consume the exact same source of truth.
 */

function isCloudAppUrl(appUrl) {
  if (!appUrl) return false;
  try {
    const hostname = new URL(appUrl).hostname.toLowerCase();
    return (
      hostname.endsWith('.run.app') ||
      hostname === 'aistudio.google.com' ||
      hostname.endsWith('.aistudio.google.com')
    );
  } catch {
    return false;
  }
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
