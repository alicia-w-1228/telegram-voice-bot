import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowlistChange } from '../../server/adminAllowlist.ts';

describe('adminAllowlist helper (PR #78 hardening)', () => {
  it('returns false when ALLOWED_USER_IDS is omitted or echoes the masked placeholder', () => {
    assert.equal(isAllowlistChange({ TTS_VOICE: 'zh-TW-HsiaoChenNeural' }), false);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '****（共 2 個）' }), false);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '  ****  ' }), false);
  });

  it('returns true whenever ALLOWED_USER_IDS is modified to an unmasked value or cleared', () => {
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '987654321' }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: '' }), true);
    assert.equal(isAllowlistChange({ ALLOWED_USER_IDS: [987654321] }), true);
  });
});
