import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCspHeader,
  resolveFrameAncestors,
  resolveGeminiMaxOutputTokens,
  resolveGeminiSttMaxOutputTokens,
  resolveReferrerPolicy,
  shouldBypassAppCspForTrustedPreview,
  shouldSendHsts,
  shouldSendXFrameOptionsDeny,
} from '../../server/owaspHeaders.ts';

describe('OWASP Web (A02/A05) & LLM (LLM10) Hardening Helpers', () => {
  it('emits strict script-src self CSP in production mode without unsafe-inline or unsafe-eval', () => {
    const prodCsp = buildCspHeader(true, {});
    assert.ok(prodCsp.includes("default-src 'self'"));
    assert.ok(prodCsp.includes("script-src 'self';"));
    assert.ok(!prodCsp.includes("script-src 'self' 'unsafe-inline'"));
    assert.ok(!prodCsp.includes("'unsafe-eval'"));
    assert.ok(prodCsp.includes("object-src 'none'"));
    assert.ok(prodCsp.includes("frame-ancestors 'none'"));
    assert.ok(prodCsp.includes("base-uri 'self'"));
    assert.ok(prodCsp.includes("form-action 'self'"));
    assert.equal(shouldSendXFrameOptionsDeny({}), true);
  });

  it('permits Vite HMR inline/eval scripts only in non-production dev mode', () => {
    const devCsp = buildCspHeader(false, {});
    assert.ok(devCsp.includes("script-src 'self' 'unsafe-inline' 'unsafe-eval'"));
    assert.ok(devCsp.includes("object-src 'none'"));
    assert.ok(devCsp.includes("frame-ancestors 'none'"));
  });

  it('supports explicit CSP_FRAME_ANCESTORS allowlist and rejects unsafe tokens (Issue #114)', () => {
    assert.equal(resolveFrameAncestors({}), "'none'");
    assert.equal(
      resolveFrameAncestors({ CSP_FRAME_ANCESTORS: "'self' https://aistudio.google.com" }),
      "'self' https://aistudio.google.com"
    );
    assert.equal(
      shouldSendXFrameOptionsDeny({ CSP_FRAME_ANCESTORS: "'self' https://aistudio.google.com" }),
      false
    );
    const previewCsp = buildCspHeader(true, {
      CSP_FRAME_ANCESTORS: "'self' https://aistudio.google.com",
    });
    assert.ok(previewCsp.includes("frame-ancestors 'self' https://aistudio.google.com;"));

    // Unsafe characters or wildcard tokens are stripped / fall back safely to 'none'
    assert.equal(
      resolveFrameAncestors({
        CSP_FRAME_ANCESTORS: '* javascript:alert(1) https://* https://aistudio.google.com',
      }),
      'https://aistudio.google.com'
    );
    assert.equal(
      resolveFrameAncestors({ CSP_FRAME_ANCESTORS: 'https://aistudio.google.com; evil' }),
      "'none'"
    );
    assert.equal(resolveFrameAncestors({ CSP_FRAME_ANCESTORS: '*' }), "'none'");
    assert.equal(shouldSendXFrameOptionsDeny({ CSP_FRAME_ANCESTORS: '*' }), true);
  });

  it('enables HSTS only for HTTPS direct or trusted-proxy requests', () => {
    assert.equal(shouldSendHsts({ secure: true, headers: {} }, false), true);
    assert.equal(shouldSendHsts({ secure: false, headers: { 'x-forwarded-proto': 'https' } }, false), false);
    assert.equal(shouldSendHsts({ secure: false, headers: { 'x-forwarded-proto': 'https' } }, true), true);
    assert.equal(shouldSendHsts({ secure: false, headers: { 'x-forwarded-proto': 'https, http' } }, true), true);
    assert.equal(shouldSendHsts({ secure: false, headers: { 'x-forwarded-proto': 'http' } }, true), false);
  });

  it('clamps GEMINI_MAX_OUTPUT_TOKENS safely between 64 and 4096 (OWASP LLM10)', () => {
    assert.equal(resolveGeminiMaxOutputTokens({}), 1024);
    assert.equal(resolveGeminiSttMaxOutputTokens({}), 512);
    assert.equal(resolveGeminiMaxOutputTokens({ GEMINI_MAX_OUTPUT_TOKENS: '2048' }), 2048);
    assert.equal(resolveGeminiMaxOutputTokens({ GEMINI_MAX_OUTPUT_TOKENS: '10' }), 64);
    assert.equal(resolveGeminiMaxOutputTokens({ GEMINI_MAX_OUTPUT_TOKENS: '999999' }), 4096);
    assert.equal(resolveGeminiMaxOutputTokens({ GEMINI_MAX_OUTPUT_TOKENS: 'not-a-number' }), 1024);
  });

  it('bypasses conflicting app CSP/XFO and relaxes Referrer-Policy only in trusted AI Studio preview (Issue #132)', () => {
    assert.equal(shouldBypassAppCspForTrustedPreview({}), false);
    assert.equal(resolveReferrerPolicy({}), 'no-referrer');
    assert.equal(shouldSendXFrameOptionsDeny({}), true);

    const previewEnv = { APP_URL: 'https://ais-dev-demo123.run.app' };
    assert.equal(shouldBypassAppCspForTrustedPreview(previewEnv), true);
    assert.equal(resolveReferrerPolicy(previewEnv), 'strict-origin-when-cross-origin');
    assert.equal(shouldSendXFrameOptionsDeny(previewEnv), false);

    // Normal Cloud Run production stays strictly locked down
    const prodCloudEnv = { APP_URL: 'https://my-voice-bot-abc.us-central1.run.app' };
    assert.equal(shouldBypassAppCspForTrustedPreview(prodCloudEnv), false);
    assert.equal(resolveReferrerPolicy(prodCloudEnv), 'no-referrer');
    assert.equal(shouldSendXFrameOptionsDeny(prodCloudEnv), true);
  });
});
