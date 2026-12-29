import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  probeTtsProviders,
  validatePiperModelPath,
  validateTtsApiBase,
  validateTtsConfigUpdate,
} from '../../server/ttsConfigGuard.ts';

describe('Pluggable TTS Provider Guard & Readiness Probe (OpenSpec Phase 2 / Issue #25)', () => {
  it('reports per-provider readiness without ever leaking TTS_API_KEY', () => {
    const secret = 'sk-super-secret-tts-key-999999999';
    const reportMissing = probeTtsProviders(
      {},
      { binaryExists: () => false, fileExists: () => false }
    );
    assert.deepEqual(reportMissing.providers.edge, { available: true });
    assert.deepEqual(reportMissing.providers.openai, {
      available: false,
      reason: 'missing_tts_api_key',
    });
    assert.deepEqual(reportMissing.providers.piper, {
      available: false,
      reason: 'piper_binary_not_found',
    });

    const reportReady = probeTtsProviders(
      { TTS_API_KEY: secret, PIPER_MODEL_PATH: '/models/zh.onnx' },
      { binaryExists: () => true, fileExists: () => true }
    );
    assert.deepEqual(reportReady.providers.openai, { available: true });
    assert.deepEqual(reportReady.providers.piper, { available: true });
    assert.ok(!JSON.stringify(reportReady).includes(secret));
  });

  it('rejects switching to openai when TTS_API_KEY is missing in env', () => {
    const res = validateTtsConfigUpdate({ TTS_PROVIDER: 'openai' }, {});
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /TTS_API_KEY/);

    const okRes = validateTtsConfigUpdate({ TTS_PROVIDER: 'openai' }, { TTS_API_KEY: 'sk-valid' });
    assert.equal(okRes.ok, true);
  });

  it('blocks SSRF schemes and cloud metadata / link-local hosts in TTS_API_BASE', () => {
    assert.equal(validateTtsApiBase('file:///etc/passwd').ok, false);
    assert.equal(validateTtsApiBase('gopher://127.0.0.1:6379').ok, false);
    assert.equal(validateTtsApiBase('http://169.254.169.254/latest/meta-data/').ok, false);
    assert.equal(validateTtsApiBase('http://metadata.google.internal/computeMetadata/v1/').ok, false);
    assert.equal(validateTtsApiBase('http://[fe80::1]/audio').ok, false);
    assert.equal(validateTtsApiBase('https://user:pass@api.openai.com/v1').ok, false);
    assert.equal(validateTtsApiBase('https://api.openai.com/v1/').ok, true);
    assert.equal(validateTtsApiBase('https://api.openai.com/v1/').normalized, 'https://api.openai.com/v1');
  });

  it('blocks path traversal and non-.onnx extensions in PIPER_MODEL_PATH', () => {
    assert.equal(validatePiperModelPath('../etc/passwd').ok, false);
    assert.equal(validatePiperModelPath('/models/../../secret.onnx').ok, false);
    assert.equal(validatePiperModelPath('/models/voice.bin').ok, false);
    assert.equal(validatePiperModelPath('/models/zh_CN-huayan-medium.onnx').ok, true);
  });

  it('validates TTS_FALLBACK_PROVIDER strictly as edge or none', () => {
    assert.equal(validateTtsConfigUpdate({ TTS_FALLBACK_PROVIDER: 'edge' }).ok, true);
    assert.equal(validateTtsConfigUpdate({ TTS_FALLBACK_PROVIDER: 'none' }).ok, true);
    assert.equal(validateTtsConfigUpdate({ TTS_FALLBACK_PROVIDER: 'openai' }).ok, false);
  });
});
