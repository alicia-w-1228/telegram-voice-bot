import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

/**
 * Whether a `/api/bot/config` payload attempts to modify `ALLOWED_USER_IDS`.
 * The browser receives the allowlist masked (`****（共 N 個）`), so echoing
 * the mask back is treated as a no-op; any other value is an allowlist change
 * that requires a configured `ADMIN_API_TOKEN` + `X-Admin-Token` header.
 */
export function isAllowlistChange(body: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(body, 'ALLOWED_USER_IDS')) return false;
  const value = body.ALLOWED_USER_IDS;
  return !(typeof value === 'string' && value.trim().startsWith('****'));
}

/**
 * Dedicated per-IP rate limiter for admin mutation/diagnostic routes
 * (`/api/bot/config`, `/api/bot/bots`, `/api/bot/run-tests`) to prevent
 * brute-forcing `ADMIN_API_TOKEN`.
 */
export function createAdminRateLimiter(
  // eslint-disable-next-line no-unused-vars
  getClientIp: (req: Request) => string,
  options: { limit?: number; windowMs?: number } = {}
): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs ?? 60_000,
    limit: options.limit ?? 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    message: { ok: false, error: '管理端點請求過於頻繁，請稍後再試。' },
  });
}
