import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AddressInfo } from 'node:net';
import { createBotGuardMiddleware, verifyHumanChallenge } from '../../botGuard.js';
import { createPostDebounceMiddleware } from '../../server/postDebounce.ts';
import { solvePowChallenge } from '../../src/services/botGuardClient.ts';

describe('POST debounce ordering after BotGuard (Issues #135 & #136)', () => {
  it('does not consume the 800ms POST cooldown when BotGuard rejects with 403 challengeRequired, then enforces 429 on rapid repeat POSTs', async () => {
    const app = express();
    app.use(express.json());

    let fakeNow = 10_000;
    const getIp = () => '203.0.113.42';

    const apiLimiter = rateLimit({
      windowMs: 60_000,
      limit: 100,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
    });
    const botGuard = createBotGuardMiddleware({
      getClientIp: getIp,
      exemptPaths: ['/challenge', '/challenge/verify'],
      requireToken: true,
    });
    const postDebounce = createPostDebounceMiddleware(getIp, {
      windowMs: 800,
      exemptPaths: ['/challenge', '/challenge/verify'],
      now: () => fakeNow,
    });

    app.use('/api/bot', apiLimiter, botGuard, postDebounce);

    app.post('/api/bot/challenge', (req, res) => {
      const { challengeId, challengeSignature, powSolution } = req.body as {
        challengeId: string;
        challengeSignature: string;
        powSolution: string;
      };
      const verified = verifyHumanChallenge(getIp(), challengeId, '', {
        mode: 'pow',
        powSolution,
        challengeSignature,
        userAgent: req.headers['user-agent'],
      });
      if (!verified.ok || !verified.humanToken) {
        res.status(403).json({ ok: false, error: verified.error ?? 'challenge failed' });
        return;
      }
      res.json({ ok: true, token: verified.humanToken });
    });

    app.post('/api/bot/voice-stream', (_req, res) => {
      res.json({ ok: true, accepted: true });
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        resolve(srv);
      });
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const browserHeaders = {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-TW,zh;q=0.9',
        'X-Client-Interaction': '1',
        'Content-Type': 'application/json',
      };

      // 1. First POST without token hits BotGuard 403 challengeRequired (must NOT consume 800ms slot)
      const firstRes = await fetch(`${base}/api/bot/voice-stream`, {
        method: 'POST',
        headers: browserHeaders,
        body: JSON.stringify({ text: 'hello' }),
      });
      assert.equal(firstRes.status, 403);
      const challengePayload = (await firstRes.json()) as {
        challengeRequired?: boolean;
        challenge?: {
          challengeId: string;
          powNonce: string;
          powDifficulty: number;
          challengeSignature: string;
        };
      };
      assert.equal(challengePayload.challengeRequired, true);
      assert.ok(challengePayload.challenge);

      // 2. Solve PoW challenge and exchange for a valid browser token
      const solution = await solvePowChallenge(
        challengePayload.challenge.challengeId,
        challengePayload.challenge.powNonce,
        challengePayload.challenge.powDifficulty
      );
      assert.ok(solution);

      const verifyRes = await fetch(`${base}/api/bot/challenge`, {
        method: 'POST',
        headers: browserHeaders,
        body: JSON.stringify({
          challengeId: challengePayload.challenge.challengeId,
          challengeSignature: challengePayload.challenge.challengeSignature,
          powSolution: solution,
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyBody = (await verifyRes.json()) as { ok: boolean; token: string };
      assert.equal(verifyBody.ok, true);

      // 3. Immediate retry within 100ms (< 800ms!) succeeds with 200 OK instead of 429
      fakeNow += 100;
      const retryRes = await fetch(`${base}/api/bot/voice-stream`, {
        method: 'POST',
        headers: {
          ...browserHeaders,
          'X-Bot-Guard-Token': verifyBody.token,
        },
        body: JSON.stringify({ text: 'hello' }),
      });
      assert.equal(retryRes.status, 200);

      // 4. Rapid duplicate POST 200ms later (after BotGuard passed) IS still blocked with 429
      fakeNow += 200;
      const dupRes = await fetch(`${base}/api/bot/voice-stream`, {
        method: 'POST',
        headers: {
          ...browserHeaders,
          'X-Bot-Guard-Token': verifyBody.token,
        },
        body: JSON.stringify({ text: 'spam' }),
      });
      assert.equal(dupRes.status, 429);

      // 5. After 800ms cooldown elapses, next POST succeeds with 200 OK
      fakeNow += 850;
      const afterCooldownRes = await fetch(`${base}/api/bot/voice-stream`, {
        method: 'POST',
        headers: {
          ...browserHeaders,
          'X-Bot-Guard-Token': verifyBody.token,
        },
        body: JSON.stringify({ text: 'next' }),
      });
      assert.equal(afterCooldownRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });
});
