import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCloudHostedRuntime,
  isLoopbackHost,
  resolveListenHost,
} from '../../server/runtimeHost.mjs';

describe('Shared runtimeHost detection (Issue #117)', () => {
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
