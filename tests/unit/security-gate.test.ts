import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  evaluateSecurityGate,
  isStrongSecretToken,
  parseValidAllowedUserIds,
} from '../../server/securityGate.ts';

// Build non-secret synthetic test fixtures at runtime (never look like real keys)
const SAMPLE_API_VALUE = `SampleRuntimeFixture_${'A'.repeat(20)}`;
const SAMPLE_STRONG_TOKEN = crypto.randomBytes(32).toString('hex');

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-gate-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('Backend Security Gate enforcement', () => {
  it('validates secret token strength strictly', () => {
    assert.equal(isStrongSecretToken('short').ok, false);
    assert.equal(isStrongSecretToken('a'.repeat(40)).ok, false);
    assert.equal(isStrongSecretToken('password').ok, false);
    assert.equal(isStrongSecretToken('has space '.repeat(5)).ok, false);
    assert.equal(isStrongSecretToken(SAMPLE_STRONG_TOKEN).ok, true);
  });

  it('rejects guessable 123456 allowlist ID and parses valid positive IDs', () => {
    assert.deepEqual(parseValidAllowedUserIds('123456'), {
      validIds: [],
      hasBannedDefault: true,
      hasInvalidEntries: false,
    });
    assert.deepEqual(parseValidAllowedUserIds('10001, 20002'), {
      validIds: [10001, 20002],
      hasBannedDefault: false,
      hasInvalidEntries: false,
    });
  });

  it('blocks startup when POSIX .env has group/world permissions (0644) and passes on 0600', () => {
    if (process.platform === 'win32') return;
    withTempDir((dir) => {
      const envFile = path.join(dir, '.env');
      fs.writeFileSync(envFile, 'HOST="127.0.0.1"\n', { mode: 0o644 });
      fs.chmodSync(envFile, 0o644);

      const bad = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(bad.startupPassed, false);
      assert.equal(bad.passed, false);
      assert.ok(bad.violations.some((v) => v.id === 'env_file_permissions'));

      fs.chmodSync(envFile, 0o600);
      const good = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(good.startupPassed, true);
      assert.equal(good.passed, true);
      assert.equal(good.violations.length, 0);
    });
  });

  it('blocks startup when HOST is non-loopback or TRUST_PROXY=1 without strong WEB_API_TOKEN', () => {
    withTempDir((dir) => {
      const exposed = evaluateSecurityGate({
        host: '0.0.0.0',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(exposed.startupPassed, false);
      assert.ok(exposed.violations.some((v) => v.id === 'non_loopback_missing_web_token'));

      const weakToken = evaluateSecurityGate({
        host: '0.0.0.0',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
          WEB_API_TOKEN: '123456',
        },
      });
      assert.equal(weakToken.startupPassed, false);
      assert.ok(weakToken.violations.some((v) => v.id === 'weak_web_api_token'));

      const proxyNoToken = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          TRUST_PROXY: '1',
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(proxyNoToken.startupPassed, false);
      assert.ok(proxyNoToken.violations.some((v) => v.id === 'trust_proxy_missing_web_token'));

      const botGuardOff = evaluateSecurityGate({
        host: '0.0.0.0',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
          WEB_API_TOKEN: SAMPLE_STRONG_TOKEN,
          BOT_GUARD_ENABLED: 'false',
        },
      });
      assert.equal(botGuardOff.startupPassed, false);
      assert.ok(botGuardOff.violations.some((v) => v.id === 'non_loopback_bot_guard_disabled'));

      const securedRemote = evaluateSecurityGate({
        host: '0.0.0.0',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
          WEB_API_TOKEN: SAMPLE_STRONG_TOKEN,
          APP_URL: 'https://voice.example.com',
        },
      });
      assert.equal(securedRemote.startupPassed, true);
      assert.equal(securedRemote.passed, true);
    });
  });

  it('blocks runtime execution when ALLOWED_USER_IDS or GEMINI_API_KEY is missing or HTTP APP_URL is used remotely', () => {
    withTempDir((dir) => {
      const missingAllowlist = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
        },
      });
      assert.equal(missingAllowlist.startupPassed, true);
      assert.equal(missingAllowlist.passed, false);
      assert.ok(missingAllowlist.violations.some((v) => v.id === 'allowed_user_ids_missing'));

      const bannedDefault = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '123456',
        },
      });
      assert.equal(bannedDefault.startupPassed, false);
      assert.ok(bannedDefault.violations.some((v) => v.id === 'banned_default_user_id'));

      const insecureHttpRemote = evaluateSecurityGate({
        host: '0.0.0.0',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
          WEB_API_TOKEN: SAMPLE_STRONG_TOKEN,
          APP_URL: 'http://public.example.com',
        },
      });
      assert.equal(insecureHttpRemote.passed, false);
      assert.ok(insecureHttpRemote.violations.some((v) => v.id === 'non_loopback_insecure_app_url'));
    });
  });

  it('accepts AQ.-prefixed Gemini auth keys without requiring AIza prefix and reports consistent remediation (Issue #148)', () => {
    withTempDir((dir) => {
      const missingKey = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          ALLOWED_USER_IDS: '10001',
        },
      });
      const violation = missingKey.violations.find((v) => v.id === 'gemini_api_key_missing');
      assert.ok(violation, 'Expected gemini_api_key_missing violation');
      assert.ok(violation.remediation.includes('Google AI Studio'));
      assert.ok(violation.remediation.includes('Google Cloud Console'));
      assert.ok(violation.remediation.includes('auth key'));
      assert.ok(violation.remediation.includes('2026 年 9 月'));

      const syntheticAuthValue = ['AQ', `Ab8RN6Fixture${'0'.repeat(20)}`].join('.');
      const validAuthKey = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          GEMINI_API_KEY: syntheticAuthValue,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(validAuthKey.startupPassed, true);
      assert.equal(validAuthKey.passed, true);
      assert.equal(validAuthKey.violations.length, 0);

      // Verify startup script allowlists also permit the '.' in AQ. auth keys
      const linuxScript = fs.readFileSync(path.resolve(process.cwd(), 'start-linux.sh'), 'utf-8');
      const winScript = fs.readFileSync(path.resolve(process.cwd(), 'start-win11.ps1'), 'utf-8');
      assert.ok(linuxScript.includes('^[A-Za-z0-9._-]{20,}$'));
      assert.ok(winScript.includes('^[A-Za-z0-9._-]{20,}$'));
    });
  });

  it('allows OpenAI-compatible or zero-key local Ollama without GEMINI_API_KEY and blocks SSRF LLM_API_BASE', () => {
    withTempDir((dir) => {
      // 1. Zero-key local Ollama passes Security Gate without GEMINI_API_KEY
      const localOllama = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'openai',
          LLM_API_BASE: 'http://127.0.0.1:11434/v1',
          LLM_MODEL: 'llama3.2',
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(localOllama.startupPassed, true);
      assert.equal(localOllama.passed, true);
      assert.equal(localOllama.violations.length, 0);

      // 2. Remote OpenAI-compatible HTTPS API passes Security Gate without GEMINI_API_KEY
      const remoteOpenAi = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'openai',
          LLM_API_BASE: 'https://api.openai.com/v1',
          LLM_API_KEY: SAMPLE_API_VALUE,
          LLM_MODEL: 'gpt-4o-mini',
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(remoteOpenAi.startupPassed, true);
      assert.equal(remoteOpenAi.passed, true);
      assert.equal(remoteOpenAi.violations.length, 0);

      // 3. SSRF cloud metadata URL in LLM_API_BASE fails startup hard
      const ssrfBlocked = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'openai',
          LLM_API_BASE: 'http://169.254.169.254/latest/meta-data',
          LLM_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(ssrfBlocked.startupPassed, false);
      assert.equal(ssrfBlocked.passed, false);
      assert.ok(ssrfBlocked.violations.some((v) => v.id === 'llm_api_base_invalid'));
    });
  });

  it('allows native Anthropic Claude without GEMINI_API_KEY and blocks SSRF or placeholder Anthropic settings', () => {
    withTempDir((dir) => {
      const nativeClaude = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'anthropic',
          ANTHROPIC_API_KEY: SAMPLE_API_VALUE,
          LLM_MODEL: 'claude-haiku-5-5',
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(nativeClaude.startupPassed, true);
      assert.equal(nativeClaude.passed, true);
      assert.equal(nativeClaude.violations.length, 0);

      const badAnthropicUrl = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'anthropic',
          ANTHROPIC_API_BASE: 'http://169.254.169.254/v1',
          ANTHROPIC_API_KEY: SAMPLE_API_VALUE,
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(badAnthropicUrl.startupPassed, false);
      assert.ok(badAnthropicUrl.violations.some((v) => v.id === 'llm_api_base_invalid'));

      const placeholderAnthropicKey = evaluateSecurityGate({
        host: '127.0.0.1',
        rootDir: dir,
        checkGitTrackedEnv: false,
        env: {
          LLM_PROVIDER: 'anthropic',
          ANTHROPIC_API_KEY: 'your_anthropic_api_key',
          ALLOWED_USER_IDS: '10001',
        },
      });
      assert.equal(placeholderAnthropicKey.startupPassed, false);
      assert.ok(placeholderAnthropicKey.violations.some((v) => v.id === 'gemini_api_key_invalid'));
    });
  });
});
