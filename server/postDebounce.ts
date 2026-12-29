import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface PostDebounceOptions {
  /** Minimum interval in ms between consecutive POST requests to the same IP + path (default: 800). */
  windowMs?: number;
  /** Maximum tracked IP+path keys before LRU eviction (default: 2000). */
  maxKeys?: number;
  /** Sub-paths exempt from POST debounce (e.g. BotGuard challenge endpoints). */
  exemptPaths?: readonly string[];
  /** Optional clock provider for deterministic unit testing. */
  now?: () => number;
}

/**
 * Per-IP, per-path POST cooldown middleware.
 *
 * Mount AFTER `botGuardMiddleware` so requests rejected with `403 challengeRequired`
 * do NOT consume a cooldown slot before the client's transparent PoW retry runs
 * (Issues #135 & #136).
 */
export function createPostDebounceMiddleware(
  // eslint-disable-next-line no-unused-vars
  getClientIp: (req: Request) => string,
  options: PostDebounceOptions = {}
): RequestHandler {
  const windowMs = options.windowMs ?? 800;
  const maxKeys = options.maxKeys ?? 2000;
  const exemptSet = new Set(options.exemptPaths ?? []);
  const nowFn = options.now ?? (() => Date.now());
  const lastPostByKey = new Map<string, number>();
  let lastPruneMs = 0;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST' || exemptSet.has(req.path)) {
      next();
      return;
    }

    const key = `${getClientIp(req)}:${req.path}`;
    const now = nowFn();
    const last = lastPostByKey.get(key) ?? 0;
    if (last > 0 && now - last < windowMs) {
      res.status(429).json({ error: 'Too many requests, please wait.' });
      return;
    }

    if (lastPostByKey.size > Math.floor(maxKeys / 2) && now - lastPruneMs >= 10_000) {
      lastPruneMs = now;
      for (const [k, ts] of lastPostByKey.entries()) {
        if (now - ts > 60_000) lastPostByKey.delete(k);
      }
    }

    if (lastPostByKey.has(key)) {
      lastPostByKey.delete(key);
    } else if (lastPostByKey.size >= maxKeys) {
      const oldestKey = lastPostByKey.keys().next().value;
      if (oldestKey !== undefined) lastPostByKey.delete(oldestKey);
    }
    lastPostByKey.set(key, now);
    next();
  };
}
