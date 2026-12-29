import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type express from 'express';
import {
  encryptBotGuardToken,
  verifyBotGuardToken,
} from '../../guard/tokens.ts';
import {
  issueHumanChallenge,
  verifyHumanChallenge,
} from '../../guard/challenge.ts';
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

describe('Web BotGuard: AES-256-GCM tokens, challenges, and risk evaluation', () => {
  const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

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

    // Tampered ciphertext must fail GCM tag verification (flip first char deterministically)
    const parts = token.split('.');
    const flipped = parts[2][0] === 'A' ? 'B' : 'A';
    const badCt = `${flipped}${parts[2].slice(1)}`;
    assert.equal(verifyBotGuardToken(`${parts[0]}.${parts[1]}.${badCt}.${parts[3]}`, '198.51.100.10', ua).valid, false);

    // Expired token must be rejected
    const expired = encryptBotGuardToken('human', '198.51.100.10', ua, now - 120_000, now - 1_000, 'n2');
    assert.equal(verifyBotGuardToken(expired, '198.51.100.10', ua).valid, false);
  });

  it('issues human challenge, rejects wrong answer, and consumes challenge on success', () => {
    const ip = '198.51.100.21';
    const ch = issueHumanChallenge(ip);
    assert.ok(ch.challengeId.length >= 16);
    assert.ok(ch.challengeSignature.length >= 32);

    const wrong = verifyHumanChallenge(ip, ch.challengeId, '999999', {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      userAgent: ua,
    });
    assert.equal(wrong.ok, false);

    const ans = solveArithmetic(ch.question);
    const right = verifyHumanChallenge(ip, ch.challengeId, ans, {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      userAgent: ua,
    });
    assert.equal(right.ok, true);
    assert.equal(right.algorithm, 'aes-256-gcm');
    assert.ok(typeof right.humanToken === 'string' && right.humanToken.startsWith('v2.'));

    // Single-use: replaying the same challengeId must fail
    const replay = verifyHumanChallenge(ip, ch.challengeId, ans, {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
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
    const ver = verifyHumanChallenge(ip, ch.challengeId, solveArithmetic(ch.question), {
      mode: 'human',
      challengeSignature: ch.challengeSignature,
      userAgent: ua,
    });
    assert.ok(ver.ok && ver.humanToken);

    const allowed = evaluateWebBotRequest(
      fakeReq({ headers: { 'user-agent': ua, 'x-bot-guard-token': ver.humanToken } }),
      ip,
      { requireToken: true }
    );
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.action, 'allow');
  });
});
