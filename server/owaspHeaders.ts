/**
 * OWASP Web (A02/A05) & LLM (LLM10) HTTP security headers and model output token caps.
 */

const MIN_OUTPUT_TOKENS = 64;
const MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_CHAT_OUTPUT_TOKENS = 1024;
const DEFAULT_STT_OUTPUT_TOKENS = 512;

export function buildCspHeader(isProdMode: boolean): string {
  const scriptSrc = isProdMode
    ? "script-src 'self'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://avatars.githubusercontent.com",
    "media-src 'self' blob: data:",
    "connect-src 'self' ws: wss: https://api.github.com https://raw.githubusercontent.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  return directives.join('; ');
}

export function shouldSendHsts(
  req: { secure?: boolean; headers: Record<string, unknown> },
  trustProxy: boolean
): boolean {
  if (req.secure === true) return true;
  if (!trustProxy) return false;
  const rawProto = req.headers['x-forwarded-proto'];
  const protoStr = Array.isArray(rawProto) ? String(rawProto[0] ?? '') : String(rawProto ?? '');
  const firstProto = protoStr.split(',')[0]?.trim().toLowerCase() ?? '';
  return firstProto === 'https';
}

export function resolveGeminiMaxOutputTokens(
  env: NodeJS.ProcessEnv = process.env,
  fallback = DEFAULT_CHAT_OUTPUT_TOKENS
): number {
  const raw = (env.GEMINI_MAX_OUTPUT_TOKENS ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, parsed));
}

export function resolveGeminiSttMaxOutputTokens(env: NodeJS.ProcessEnv = process.env): number {
  return resolveGeminiMaxOutputTokens(env, DEFAULT_STT_OUTPUT_TOKENS);
}
