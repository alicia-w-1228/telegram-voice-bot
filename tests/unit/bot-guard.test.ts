import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type express from 'express';
import {
  encryptBotGuardToken,
  verifyBotGuardToken,
} from '../../guard/tokens.ts';
import {
  checkChallengeRateLimit,
  hasLeadingZeroBits,
  issueHumanChallenge,
  verifyHumanChallenge,
} from '../../guard/challenge.ts';
import {
  CHALLENGE_MAX_REQUESTS_PER_WINDOW,
  TOKEN_MAX_MUTATING_PER_WINDOW,
  TOKEN_MAX_REQUESTS_PER_WINDOW,
} from '../../guard/config.ts';
import { ipStates } from '../../guard/state.ts';
import { evaluateWebBotRequest } from '../../guard/evaluate.ts';

function fakeReq(opts: {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
} = {}): express.Request {
  return {
    method: opts.method ?? 'POST',
    path: opts.path ?? '/api/bot/chat',
    originalUrl: opts.path ?? '/api/bot/chat',
    headers: opts.headers ?? {},
  } as unknown as express.Request;
}

function solveArithmetic(question: string): string {
  const m = question.match(/(\d+)\s*([+-])\s*(\d+)/);
  assert.ok(m, `Expected arithmetic question, got: ${question}`);
  return m[2] === '+' ? String(Number(m[1]) + Number(m[3])) : String(Number(m[1]) - Number(m[3]));
}

function solvePow(challengeId: string, powNonce: string, difficulty: number): string {
  for (let i = 0; i < 250_000; i += 1) {
    const candidate = i.toString(36);
    const digest = crypto
      .createHash('sha256')
      .update(`${challengeId}:${powNonce}:${candidate}`, 'utf-8')
      .digest();
    if (hasLeadingZeroBits(digest, difficulty)) return candidate;
  }
  throw new Error('Failed to solve PoW in test');
}

describe('Web BotGuard: AES-256-GCM tokens, challenges, and risk evaluation', () => {
  const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const browserHeaders = (token: string): Record<string, string> => ({
    'user-agent': ua,
    'accept-language': 'zh-TW,zh;q=0.9',
    'sec-fetch-site': 'same-origin',
    'x-bot-guard-token': token,
  });

  it('encrypts and verifies IP+UA-bound AES-256-GCM tokens and rejects tampering/mismatch/expiry', () => {
    const now = Date.now();
    const token = encryptBotGuardToken('human', '198.51.100.10', ua, now, now + 60_000, 'n1');
    assert.ok(token.startsWith('v2.'));

    const ok = verifyBotGuardToken(token, '198.51.100.10', ua);
    assert.equal(ok.valid, true);
    assert.equal(ok.scope, 'human');
    assert.equal(ok.encrypted, true);

    // Different IP must fail GCM AAD authentication
    assert.equal(verifyBotGuardToken(token, '198.51.100.99', ua).valid, false);

    // Different User-Agent must fail UA binding across ALL scopes (Issue #146)
    assert.equal(verifyBotGuardToken(token, '198.51.100.10', 'python-requests/2.32.3').valid, false);

    // Tampered ciphertext must fail GCM tag verification (flip first char deterministically)
    const parts = token.split('.');
    const flipped = parts[2][0] === 'A' ? 'B' : 'A';
    const badCt = `${flipped}${parts[2].slice(1)}`;
    assert.equal(verifyBotGuardToken(`${parts[0]}.${parts[1]}.${badCt}.${parts[3]}`, '198.51.100.10', ua).valid, false);

    // Expired token must be rejected
    const expired = encryptBotGuardToken('human', '198.51.100.10', ua, now - 120_000, now - 1_000, 'n2');
    assert.equal(verifyBotGuardToken(expired, '198.51.100.10', ua).valid, false);
  });

  it('rejects automated UA and text-only arithmetic scripts without granting high-privilege tokens (Issue #146)', () => {
    const ip = '198.51.100.20';
    const ch1 = issueHumanChallenge(ip);
    const ans1 = solveArithmetic(ch1.question);

    // 1. python-requests UA solving plaintext arithmetic MUST be rejected (no token)
    const botAttempt = verifyHumanChallenge(ip, ch1.challengeId, ans1, {
      mode: 'human',
      challengeSignature: ch1.challengeSignature,
      powSolution: solvePow(ch1.challengeId, ch1.powNonce, ch1.powDifficulty),
      userAgent: 'python-requests/2.32.3',
    });
    assert.equal(botAttempt.ok, false);
    assert.equal(botAttempt.forbidden, true);
    assert.equal(botAttempt.humanToken, undefined);

    // 2. Spoofed Chrome UA submitting only { challengeId, answer } (text-only parser, missing signature) MUST fail
    const ch2 = issueHumanChallenge(ip);
    const noSigAttempt = verifyHumanChallenge(ip, ch2.challengeId, solveArithmetic(ch2.question), {
      mode: 'human',
      userAgent: ua,
    });
    assert.equal(noSigAttempt.ok, false);
    assert.equal(noSigAttempt.humanToken, undefined);

    // 3. Spoofed Chrome UA with signature + parsed answer but NO PoW solution MUST fail
    const ch3 = issueHumanChallenge(ip);
    const noPowAttempt = verifyHumanChallenge(ip, ch3.challengeId, solveArithmetic(ch3.question), {
      mode: 'human',
      challengeSignature: ch3.challengeSignature,
      userAgent: ua,
    });
    assert.equal(noPowAttempt.ok, false);
    assert.equal(noPowAttempt.humanToken, undefined);
  });

  it('issues non-privileged browser-scoped 300s token on valid PoW+answer, rejects wrong answer, and prevents replay', () => {
    const ip = '198.51.100.21';
    const ch = issueHumanChallenge(ip);
    assert.ok(ch.challengeId.length >= 16);
    assert.ok(ch.challengeSignature.length >= 32);
    const pow = solvePow(ch.challengeId, ch.powNonce, ch.powDifficulty);

    const wrong = verifyHumanChallenge(ip, ch.challengeId, '999999', {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      powSolution: pow,
      userAgent: ua,
    });
    assert.equal(wrong.ok, false);

    const ans = solveArithmetic(ch.question);
    const right = verifyHumanChallenge(ip, ch.challengeId, ans, {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      powSolution: pow,
      userAgent: ua,
    });
    assert.equal(right.ok, true);
    assert.equal(right.scope, 'browser');
    assert.equal(right.expiresInSec, 300);
    assert.equal(right.algorithm, 'aes-256-gcm');
    assert.ok(typeof right.humanToken === 'string' && right.humanToken.startsWith('v2.'));

    // Single-use: replaying the same challengeId must fail
    const replay = verifyHumanChallenge(ip, ch.challengeId, ans, {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      powSolution: pow,
      userAgent: ua,
    });
    assert.equal(replay.ok, false);
  });

  it('blocks honeypot trap hits immediately and enforces IP quarantine on subsequent requests', () => {
    const ip = '198.51.100.33';
    const trap = evaluateWebBotRequest(fakeReq({ headers: { 'user-agent': ua } }), ip, {
      honeypotValue: 'http://spam.invalid',
      requireToken: true,
    });
    assert.equal(trap.allowed, false);
    assert.equal(trap.action, 'block');
    assert.ok(trap.reasons.includes('honeypot_triggered'));

    const followUp = evaluateWebBotRequest(fakeReq({ headers: { 'user-agent': ua } }), ip, {
      requireToken: true,
    });
    assert.equal(followUp.allowed, false);
    assert.equal(followUp.action, 'block');
    assert.ok(followUp.reasons.includes('ip_quarantined'));
  });

  it('challenges missing token and allows valid AES-256-GCM token for matching IP/UA', () => {
    const ip = '198.51.100.44';
    const missing = evaluateWebBotRequest(fakeReq({ headers: { 'user-agent': ua } }), ip, {
      requireToken: true,
    });
    assert.equal(missing.allowed, false);
    assert.equal(missing.action, 'challenge');

    const ch = issueHumanChallenge(ip);
    const ver = verifyHumanChallenge(ip, ch.challengeId, '', {
      mode: 'pow',
      challengeSignature: ch.challengeSignature,
      powSolution: solvePow(ch.challengeId, ch.powNonce, ch.powDifficulty),
      userAgent: ua,
    });
    assert.ok(ver.ok && ver.humanToken);

    const allowed = evaluateWebBotRequest(
      fakeReq({ headers: browserHeaders(ver.humanToken) }),
      ip,
      { requireToken: true }
    );
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.action, 'allow');
  });

  it('continues enforcing behavioral risk scoring even after obtaining a token (including legacy human scope) (Issue #146)', () => {
    const ip = '198.51.100.55';
    const now = Date.now();
    // Even if a caller holds a legacy 'human'-scoped token, risk scoring MUST NOT be bypassed
    const legacyHumanToken = encryptBotGuardToken('human', ip, ua, now, now + 300_000, 'legacy-1');

    let lastVerdict = evaluateWebBotRequest(
      fakeReq({ method: 'POST', path: '/api/bot/chat', headers: browserHeaders(legacyHumanToken) }),
      ip,
      { requireToken: true, payloadFingerprint: 'repeated spam payload' }
    );
    assert.equal(lastVerdict.allowed, true);

    // Repeating the same payload quickly must trigger duplicate_payload_flood challenge/block
    for (let i = 0; i < 4; i += 1) {
      lastVerdict = evaluateWebBotRequest(
        fakeReq({ method: 'POST', path: '/api/bot/chat', headers: browserHeaders(legacyHumanToken) }),
        ip,
        { requireToken: true, payloadFingerprint: 'repeated spam payload' }
      );
    }
    assert.equal(lastVerdict.allowed, false);
    assert.ok(
      lastVerdict.reasons.includes('duplicate_payload_flood') ||
        lastVerdict.reasons.includes('severe_duplicate_flood'),
      `Expected duplicate flood scoring on tokenized requests, got ${JSON.stringify(lastVerdict.reasons)}`
    );
  });

  it('enforces per-token usage rate limit on GET and POST requests (Issue #146)', () => {
    const ip = '198.51.100.66';
    const ch = issueHumanChallenge(ip);
    const ver = verifyHumanChallenge(ip, ch.challengeId, '', {
      mode: 'pow',
      challengeSignature: ch.challengeSignature,
      powSolution: solvePow(ch.challengeId, ch.powNonce, ch.powDifficulty),
      userAgent: ua,
    });
    assert.ok(ver.ok && ver.humanToken);

    // Exhaust GET quota (TOKEN_MAX_REQUESTS_PER_WINDOW = 60/min) on /api/bot/status
    for (let i = 0; i < TOKEN_MAX_REQUESTS_PER_WINDOW; i += 1) {
      const res = evaluateWebBotRequest(
        fakeReq({ method: 'GET', path: '/api/bot/status', headers: browserHeaders(ver.humanToken) }),
        ip,
        { requireToken: true }
      );
      assert.equal(res.allowed, true, `GET #${i + 1} should be allowed`);
    }

    const overGet = evaluateWebBotRequest(
      fakeReq({ method: 'GET', path: '/api/bot/status', headers: browserHeaders(ver.humanToken) }),
      ip,
      { requireToken: true }
    );
    assert.equal(overGet.allowed, false);
    assert.equal(overGet.action, 'block');
    assert.equal(overGet.rateLimited, true);
    assert.ok(overGet.reasons.includes('token_rate_limit_exceeded'));

    // Separate token on a separate IP pacing POSTs below the 15s burst window still hits per-token mutating limit (20/min)
    const ip2 = '198.51.100.67';
    const token2 = encryptBotGuardToken('browser', ip2, ua, Date.now(), Date.now() + 300_000, 'tok-mut');
    let mutBlocked = false;
    for (let i = 0; i <= TOKEN_MAX_MUTATING_PER_WINDOW; i += 1) {
      // Simulate requests paced >15s apart (clearing 15s burst window while staying inside 60s token window)
      const ipState = ipStates.get(ip2);
      if (ipState && ipState.timestamps.length >= 4) {
        ipState.timestamps = [];
      }
      const r = evaluateWebBotRequest(
        fakeReq({ method: 'POST', path: '/api/bot/config', headers: browserHeaders(token2) }),
        ip2,
        { requireToken: true, authenticatedByApiToken: true }
      );
      if (r.rateLimited) {
        mutBlocked = true;
        assert.ok(r.reasons.includes('token_mutating_rate_limit_exceeded'));
        break;
      }
    }
    assert.equal(mutBlocked, true, 'Expected per-token mutating rate limit to trigger');
  });

  it('rate-limits challenge endpoint abuse per IP (Issue #146)', () => {
    const ip = '198.51.100.77';
    const baseNow = Date.now();
    for (let i = 0; i < CHALLENGE_MAX_REQUESTS_PER_WINDOW; i += 1) {
      const r = checkChallengeRateLimit(ip, baseNow + i);
      assert.equal(r.allowed, true);
    }
    const blocked = checkChallengeRateLimit(ip, baseNow + CHALLENGE_MAX_REQUESTS_PER_WINDOW + 1);
    assert.equal(blocked.allowed, false);
    assert.ok((blocked.retryAfterSec ?? 0) >= 1);

    // verifyHumanChallenge also enforces the same per-IP challenge rate limit
    const ch = issueHumanChallenge(ip);
    const verifyLimited = verifyHumanChallenge(ip, ch.challengeId, '', {
      mode: 'pow',
      challengeSignature: ch.challengeSignature,
      powSolution: solvePow(ch.challengeId, ch.powNonce, ch.powDifficulty),
      userAgent: ua,
    });
    assert.equal(verifyLimited.ok, false);
    assert.equal(verifyLimited.rateLimited, true);
  });
});
