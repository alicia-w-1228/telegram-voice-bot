import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAiStudioPreviewRuntime,
  isCloudHostedRuntime,
  isLoopbackHost,
  resolveListenHost,
  shouldDisableViteHmr,
} from '../../server/runtimeHost.mjs';

describe('Shared runtimeHost detection (Issues #117, #132, #133)', () => {
  it('detects Cloud Run and AI Studio cloud-hosted runtimes accurately', () => {
    assert.equal(isCloudHostedRuntime({}), false);
    assert.equal(isCloudHostedRuntime({ APP_URL: 'http://localhost:3000' }), false);
    assert.equal(isCloudHostedRuntime({ K_SERVICE: 'voice-bot' }), true);
    assert.equal(isCloudHostedRuntime({ CLOUD_RUN_JOB: 'nightly' }), true);
    assert.equal(
      isCloudHostedRuntime({ APP_URL: 'https://demo-123.us-central1.run.app' }),
      true
    );
    assert.equal(
      isCloudHostedRuntime({ APP_URL: 'https://preview.aistudio.google.com/app' }),
      true
    );
    // Reject deceptive path/query spoofing
    assert.equal(
      isCloudHostedRuntime({ APP_URL: 'https://evil.example/?next=x.run.app' }),
      false
    );
  });

  it('detects AI Studio preview hosts without matching standard Cloud Run or local dev (Issues #132 & #133)', () => {
    assert.equal(isAiStudioPreviewRuntime({}), false);
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://my-prod-bot-12345.us-central1.run.app' }),
      false
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://ais-dev-abc123.run.app/' }),
      true
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://ais-pre-xyz789.run.app' }),
      true
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://ais-dev-abc123.asia-east1.run.app' }),
      true
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://ais-pre-xyz789.us-central1.run.app' }),
      true
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://ais-dev-abc123.evil.example.run.app' }),
      false
    );
    assert.equal(
      isAiStudioPreviewRuntime({ APP_URL: 'https://aistudio.google.com/apps' }),
      true
    );
    assert.equal(isAiStudioPreviewRuntime({ TRUSTED_IFRAME_PREVIEW: '1' }), true);

    assert.equal(shouldDisableViteHmr({}), false);
    assert.equal(shouldDisableViteHmr({ DISABLE_HMR: 'true' }), true);
    assert.equal(
      shouldDisableViteHmr({ APP_URL: 'https://ais-dev-abc123.run.app' }),
      true
    );
  });

  it('resolves listen host consistently between server and doctor', () => {
    assert.equal(resolveListenHost({}, {}), '127.0.0.1');
    assert.equal(resolveListenHost({ K_SERVICE: 'voice-bot' }, {}), '0.0.0.0');
    assert.equal(resolveListenHost({ HOST: '127.0.0.1', K_SERVICE: 'voice-bot' }, {}), '127.0.0.1');
    assert.equal(resolveListenHost({}, { HOST: '0.0.0.0' }), '0.0.0.0');
  });

  it('identifies loopback host addresses strictly', () => {
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('::1'), true);
    assert.equal(isLoopbackHost('0.0.0.0'), false);
    assert.equal(isLoopbackHost('192.168.1.50'), false);
  });
});
