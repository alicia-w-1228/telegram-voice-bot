import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractStrictString,
  parseVoiceBase64Buffer,
  toStrictAudioBuffer,
} from '../../server/voiceInputGuard.ts';
import { parseGitHubUrl } from '../../src/services/github/githubUrlAndTreeUtils.ts';

describe('CodeQL hardening: strict parameter-tampering guards', () => {
  it('rejects tampered strings, arrays, objects, and primitives in toStrictAudioBuffer', () => {
    assert.equal(toStrictAudioBuffer('not-a-buffer').byteLength, 0);
    assert.equal(toStrictAudioBuffer(['tampered', 'array']).byteLength, 0);
    assert.equal(toStrictAudioBuffer({ length: 999999 }).byteLength, 0);
    assert.equal(toStrictAudioBuffer(null).byteLength, 0);
    assert.equal(toStrictAudioBuffer(undefined).byteLength, 0);
    assert.equal(toStrictAudioBuffer(12345).byteLength, 0);
  });

  it('copies valid Buffer and sub-slice safely in toStrictAudioBuffer', () => {
    const parent = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    const slice = parent.subarray(2, 6);
    const copied = toStrictAudioBuffer(slice);

    assert.equal(copied.byteLength, 4);
    assert.deepEqual([...copied], [2, 3, 4, 5]);
    // Mutating original does not mutate the isolated copy
    parent[2] = 99;
    assert.equal(copied[0], 2);
  });

  it('rejects non-string tampered payloads in extractStrictString and parseVoiceBase64Buffer', () => {
    assert.equal(extractStrictString(['inject']), '');
    assert.equal(extractStrictString({ toString: () => 'x' }), '');
    assert.equal(extractStrictString('hello'), 'hello');

    assert.equal(parseVoiceBase64Buffer(['AQID']).byteLength, 0);
    assert.equal(parseVoiceBase64Buffer({ length: 100 }).byteLength, 0);
    const valid = parseVoiceBase64Buffer(Buffer.from('audio-bytes').toString('base64'));
    assert.equal(valid.toString('utf-8'), 'audio-bytes');
  });
});

describe('CodeQL hardening: strict GitHub URL parsing (no substring check)', () => {
  it('parses valid shorthand, HTTPS, and SSH GitHub repository references', () => {
    for (const raw of [
      'alicia-w-1228/telegram-voice-bot',
      'https://github.com/alicia-w-1228/telegram-voice-bot.git',
      'git@github.com:alicia-w-1228/telegram-voice-bot.git',
      'github.com/alicia-w-1228/telegram-voice-bot',
    ]) {
      const parsed = parseGitHubUrl(raw);
      assert.equal(parsed.owner, 'alicia-w-1228');
      assert.equal(parsed.repo, 'telegram-voice-bot');
      assert.equal(parsed.canonicalUrl, 'https://github.com/alicia-w-1228/telegram-voice-bot');
    }
  });

  it('rejects spoofed hosts and partial domain paths containing github.com', () => {
    assert.throws(() => parseGitHubUrl('github.com/alicia-w-1228'), /Incomplete GitHub URL/i);
    assert.throws(
      () => parseGitHubUrl('evil-github.com/alicia-w-1228/telegram-voice-bot'),
      /Only github\.com/i
    );
    assert.throws(
      () => parseGitHubUrl('https://github.com.evil.com/alicia-w-1228/telegram-voice-bot'),
      /Only github\.com/i
    );
    assert.throws(
      () => parseGitHubUrl('https://evil.com/github.com/alicia-w-1228/telegram-voice-bot'),
      /Only github\.com/i
    );
    assert.throws(() => parseGitHubUrl('evil.com/repo'), /Only github\.com/i);
  });
});
