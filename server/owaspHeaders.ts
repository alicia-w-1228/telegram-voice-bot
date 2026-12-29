/**
 * OWASP Web (A02/A05) & LLM (LLM10) HTTP security headers and model output token caps.
 */

import { isAiStudioPreviewRuntime } from './runtimeHost.mjs';

const MIN_OUTPUT_TOKENS = 64;
const MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_CHAT_OUTPUT_TOKENS = 1024;
const DEFAULT_STT_OUTPUT_TOKENS = 512;

function isSafeCspSource(token: string): boolean {
  if (token === "'none'" || token === "'self'") return true;
  if (!token.startsWith('https://')) return false;
  let hostPort = token.slice('https://'.length);
  if (!hostPort || hostPort.includes('/') || hostPort.includes(';') || hostPort.includes('?')) {
    return false;
  }
  const colonIdx = hostPort.lastIndexOf(':');
  if (colonIdx !== -1) {
    const portStr = hostPort.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portStr)) return false;
    const portNum = Number.parseInt(portStr, 10);
    if (portNum < 1 || portNum > 65535) return false;
    hostPort = hostPort.slice(0, colonIdx);
  }
  if (hostPort.startsWith('*.')) {
    hostPort = hostPort.slice(2);
  }
  if (!hostPort || hostPort.includes('*')) return false;
  const labels = hostPort.split('.');
  return labels.every((label) => /^[a-zA-Z0-9-]+$/.test(label));
}

export function resolveFrameAncestors(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.CSP_FRAME_ANCESTORS ?? '').trim();
  if (!raw) return "'none'";
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => isSafeCspSource(t));
  if (tokens.length === 0) return "'none'";
  if (tokens.includes("'none'")) return "'none'";
  return tokens.join(' ');
}

export function shouldBypassAppCspForTrustedPreview(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return isAiStudioPreviewRuntime(env);
}

export function resolveReferrerPolicy(env: NodeJS.ProcessEnv = process.env): string {
  return isAiStudioPreviewRuntime(env) ? 'strict-origin-when-cross-origin' : 'no-referrer';
}

export function shouldSendXFrameOptionsDeny(env: NodeJS.ProcessEnv = process.env): boolean {
  if (shouldBypassAppCspForTrustedPreview(env)) return false;
  return resolveFrameAncestors(env) === "'none'";
}

export function buildCspHeader(
  isProdMode: boolean,
  env: NodeJS.ProcessEnv = process.env
): string {
  const scriptSrc = isProdMode
    ? "script-src 'self'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
  const frameAncestors = resolveFrameAncestors(env);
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
    `frame-ancestors ${frameAncestors}`,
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
