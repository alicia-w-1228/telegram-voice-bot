import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearRecentLogs,
  formatTraceparent,
  getRecentLogs,
  getRecentSpans,
  getTraceContext,
  logJson,
  parseTraceparent,
  serverMetrics,
  withSpan,
} from '../../observability.ts';
import { fakeSecrets } from './helpers.ts';

describe('Observability: W3C TraceContext, spans, Prometheus metrics, and recursive log redaction', () => {
  it('parses and formats W3C traceparent headers strictly', () => {
    const traceId = '0123456789abcdef0123456789abcdef';
    const spanId = '0123456789abcdef';
    const parsed = parseTraceparent(`00-${traceId.toUpperCase()}-${spanId.toUpperCase()}-01`);
    assert.deepEqual(parsed, { traceId, parentSpanId: spanId });

    assert.equal(formatTraceparent({ traceId, spanId }), `00-${traceId}-${spanId}-01`);
    assert.deepEqual(parseTraceparent('invalid-header'), {});
    assert.equal(formatTraceparent({ traceId: '-', spanId: '-' }), '');
  });

  it('propagates traceId and parentSpanId across nested async spans and records ERROR status', async () => {
    let parentCtx = { traceId: '-', spanId: '-' };
    let childCtx = { traceId: '-', spanId: '-' };

    await withSpan('test.parent', { op: 'parent' }, async (p) => {
      parentCtx = p;
      await withSpan('test.child', { op: 'child' }, async () => {
        childCtx = getTraceContext();
      });
    });

    assert.equal(childCtx.traceId, parentCtx.traceId);
    assert.notEqual(childCtx.spanId, parentCtx.spanId);

    const spans = getRecentSpans(parentCtx.traceId);
    const childSpan = spans.find((s) => s.name === 'test.child');
    assert.ok(childSpan);
    assert.equal(childSpan.parentSpanId, parentCtx.spanId);
    assert.equal(childSpan.status, 'OK');

    await assert.rejects(
      () =>
        withSpan('test.fail', {}, async () => {
          throw new Error('boom');
        }),
      /boom/
    );
    const errSpan = getRecentSpans().find((s) => s.name === 'test.fail');
    assert.equal(errSpan?.status, 'ERROR');
  });

  it('recursively redacts API keys, Telegram tokens, Bearer tokens, and Redis passwords in logJson', () => {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (line: string) => lines.push(String(line));
    try {
      const apiKey = fakeSecrets.googleApiKey();
      const tgToken = fakeSecrets.telegramToken();
      const redisUrl = 'redis://default:SuperSecretPass99@10.0.0.8:6379/0';
      logJson('INFO', `Auth Bearer SecretBearerToken123456 with ${apiKey}`, {
        nested: {
          tgToken,
          redisUrl,
          list: [apiKey, tgToken],
        },
        // Attempt to spoof reserved fields
        level: 'SPOOFED',
        service: 'evil-service',
      });
    } finally {
      console.log = origLog;
    }

    assert.equal(lines.length, 1);
    const raw = lines[0];
    assert.equal(raw.includes('SecretBearerToken123456'), false);
    assert.equal(raw.includes('SuperSecretPass99'), false);
    assert.equal(raw.includes(fakeSecrets.googleApiKey()), false);
    assert.equal(raw.includes(fakeSecrets.telegramToken()), false);

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    assert.equal(parsed.level, 'INFO');
    assert.equal(parsed.service, 'web-voice-bot');
  });

  it('renders valid Prometheus v0.0.4 exposition text', () => {
    const out = serverMetrics.renderPrometheus();
    assert.ok(out.includes('# TYPE queue_depth gauge'));
    assert.ok(out.includes('# TYPE request_duration_seconds histogram'));
    assert.ok(out.includes('redis_failures_total'));
  });

  it('stores redacted entries in bounded ring buffer with level and query filtering', () => {
    clearRecentLogs();
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = () => {};
    console.warn = () => {};
    try {
      const apiKey = fakeSecrets.googleApiKey();
      logJson('INFO', `chat ok ${apiKey}`, { path: '/api/bot/chat', status: 200 });
      logJson('WARN', 'voice silent check', { path: '/api/bot/voice-stream', status: 422 });
    } finally {
      console.log = origLog;
      console.warn = origWarn;
    }

    const all = getRecentLogs({ limit: 10 });
    assert.equal(all.length, 2);
    assert.equal(all[0].level, 'WARN'); // newest first
    assert.equal(all[1].message.includes(fakeSecrets.googleApiKey()), false);

    const warns = getRecentLogs({ level: 'WARN' });
    assert.equal(warns.length, 1);
    assert.equal(warns[0].status, 422);

    const matched = getRecentLogs({ q: '422' });
    assert.equal(matched.length, 1);

    clearRecentLogs();
    assert.equal(getRecentLogs().length, 0);
  });
});
